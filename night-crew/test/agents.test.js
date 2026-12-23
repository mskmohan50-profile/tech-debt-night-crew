import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  alreadyHandled, buildQueue, maxIssuesPerNight, scoreIssue, scoutRun
} from "../agents/scout.js";
import {
  branchName, buildTask, fixIssue, reviewDiff
} from "../agents/fixer.js";
import {
  finalizeReady, gateReason, gateWithRetry, pushAndDraftPr, revertAfterGateFailure,
  runLocalTests, waitForGate
} from "../agents/gatekeeper.js";

const ISSUE = {
  key: "AX1",
  rule: "javascript:S1116",
  file: "src/base.js",
  line: 4,
  message: "Remove the empty statement",
  severity: "MINOR",
  type: "CODE_SMELL"
};

function git(repoDir, ...args) {
  const result = spawnSync("git", args, { cwd: repoDir, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function createRepo(withRemote = false) {
  const repoDir = mkdtempSync(join(tmpdir(), "nightcrew-agent-repo-"));
  git(repoDir, "init", "-b", "main");
  git(repoDir, "config", "user.email", "test@example.com");
  git(repoDir, "config", "user.name", "Night Crew Test");
  mkdirSync(join(repoDir, "src"), { recursive: true });
  mkdirSync(join(repoDir, "test"), { recursive: true });
  writeFileSync(join(repoDir, "src", "base.js"), "export const base = true;\n");
  writeFileSync(join(repoDir, "test", "base.test.js"), "export const testFile = true;\n");
  git(repoDir, "add", "-A");
  git(repoDir, "commit", "-m", "fixture");

  let remoteDir = null;
  if (withRemote) {
    remoteDir = mkdtempSync(join(tmpdir(), "nightcrew-agent-remote-"));
    git(repoDir, "init", "--bare", "-b", "main", remoteDir);
    git(repoDir, "remote", "add", "origin", remoteDir);
    git(repoDir, "push", "-u", "origin", "main");
  }
  return { repoDir, remoteDir };
}

function removeRepo({ repoDir, remoteDir }) {
  rmSync(repoDir, { recursive: true, force: true });
  if (remoteDir !== null) rmSync(remoteDir, { recursive: true, force: true });
}

function createFixBranch(repoDir, branch = "fix/AX1") {
  git(repoDir, "checkout", "-b", branch, "main");
  writeFileSync(join(repoDir, "src", "fix.js"), "export const fixed = true;\n");
  git(repoDir, "add", "-A");
  git(repoDir, "commit", "-m", "fixture fix");
  git(repoDir, "push", "-u", "origin", branch);
  git(repoDir, "checkout", "main");
}

function response(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

test("scout validates limits, scores risk, and recognizes handled issues", () => {
  assert.equal(maxIssuesPerNight({}), 12);
  assert.equal(maxIssuesPerNight({ MAX_ISSUES_PER_NIGHT: "4.8" }), 4);
  assert.equal(maxIssuesPerNight({ MAX_ISSUES_PER_NIGHT: "-1" }), 12);
  assert.equal(maxIssuesPerNight({ MAX_ISSUES_PER_NIGHT: "bad" }), 12);
  assert.equal(scoreIssue(ISSUE, { hasTest: true, lineCount: 20 }), 75);
  assert.equal(scoreIssue({ ...ISSUE, severity: "BLOCKER" }, { lineCount: 301 }), -65);
  assert.equal(scoreIssue({ ...ISSUE, type: "SECURITY_HOTSPOT" }), -40);
  assert.equal(alreadyHandled({ done: [{ issue: ISSUE }], reverted: [], queue: [] }, "AX1"), true);
  assert.equal(alreadyHandled({ done: [], reverted: [{ issue: "AX1" }], queue: [] }, "AX1"), true);
  assert.equal(alreadyHandled({ done: [], reverted: [], queue: [{ key: "AX1" }] }, "AX1"), true);
  assert.equal(alreadyHandled({ done: [], reverted: [], queue: [] }, "AX1"), false);
});

test("scout builds a sorted queue and fetches issues through the injected client", async () => {
  const issues = [
    { ...ISSUE, key: "LOW" },
    { ...ISSUE, key: "BLOCK", severity: "BLOCKER" },
    { ...ISSUE, key: "DONE" }
  ];
  const state = { done: ["DONE"].map((issue) => ({ issue })), reverted: [], queue: [] };
  const queue = buildQueue({
    issues,
    state,
    describeFile: (issue) => ({ hasTest: issue.key === "LOW" }),
    limit: 1
  });
  assert.deepEqual(queue.map((issue) => issue.key), ["LOW"]);

  const fetchedState = { done: [], reverted: [], queue: [] };
  const result = await scoutRun({
    sonarConfig: { host: "https://sonar.example", token: "test", componentKey: "demo" },
    state: fetchedState,
    fetchFn: async () => response({ issues: [{ ...ISSUE, key: "FETCHED" }] })
  });
  assert.equal(result[0].key, "FETCHED");
  assert.deepEqual(fetchedState.queue, result);
});

test("fixer builds scoped instructions and accepts a small committed change", async () => {
  const fixture = createRepo();
  try {
    assert.equal(branchName("AX1"), "fix/AX1");
    const task = buildTask(ISSUE);
    for (const text of [ISSUE.key, ISSUE.rule, ISSUE.file, "Line: 4", ISSUE.message, "Fix only this issue"]) {
      assert.ok(task.includes(text));
    }
    const result = await fixIssue({
      issue: ISSUE,
      repoDir: fixture.repoDir,
      runner: {
        run: async () => {
          writeFileSync(join(fixture.repoDir, "src", "fix.js"), "export const fixed = true;\n");
          return { exitCode: 0, timedOut: false, stdout: "done", stderr: "" };
        }
      }
    });
    assert.equal(result.ok, true);
    assert.equal(result.branch, "fix/AX1");
    assert.equal(result.files.length, 1);
    assert.match(result.diff, /fixed = true/);
  } finally {
    removeRepo(fixture);
  }
});

test("fixer rejects timeouts, oversized diffs, and deleted tests", async () => {
  const timed = createRepo();
  try {
    const result = await fixIssue({
      issue: ISSUE,
      repoDir: timed.repoDir,
      runner: { run: async () => ({ exitCode: 124, timedOut: true, stdout: "", stderr: "" }) }
    });
    assert.match(result.reason, /timed out/);
  } finally {
    removeRepo(timed);
  }

  const large = createRepo();
  try {
    const result = await fixIssue({
      issue: ISSUE,
      repoDir: large.repoDir,
      runner: {
        run: async () => {
          for (let index = 0; index < 4; index += 1) {
            writeFileSync(join(large.repoDir, "src", `fix-${index}.js`), "export const fixed = true;\n");
          }
          return { exitCode: 0, timedOut: false, stdout: "", stderr: "" };
        }
      }
    });
    assert.match(result.reason, /too many files changed/);
  } finally {
    removeRepo(large);
  }

  const deleted = createRepo();
  try {
    const result = await fixIssue({
      issue: ISSUE,
      repoDir: deleted.repoDir,
      runner: {
        run: async () => {
          git(deleted.repoDir, "rm", "test/base.test.js");
          return { exitCode: 0, timedOut: false, stdout: "", stderr: "" };
        }
      }
    });
    assert.match(result.reason, /test file deleted/);
    assert.equal(reviewDiff(deleted.repoDir, "main").deleted.length, 1);
  } finally {
    removeRepo(deleted);
  }
});

test("gatekeeper runs local checks and formats gate outcomes", async () => {
  const success = await runLocalTests(process.cwd(), {
    testCommand: ["node", "-e", "process.stdout.write('ok')"]
  });
  assert.equal(success.ok, true);
  assert.match(success.output, /ok/);
  const failure = await runLocalTests(process.cwd(), {
    testCommand: ["node", "-e", "process.exit(3)"]
  });
  assert.equal(failure.ok, false);

  const gate = await waitForGate({
    sonarConfig: { host: "https://sonar.example", token: "test", projectKey: "demo" },
    prNumber: 8,
    fetchFn: async () => response({ projectStatus: { status: "OK" } })
  });
  assert.equal(gate.status, "OK");
  assert.match(gateReason({ status: "ERROR", conditions: [{ metricKey: "coverage", status: "ERROR" }] }), /coverage/);
  assert.match(gateReason({ status: "TIMEOUT" }), /15 minutes/);
  assert.match(gateReason({ status: "TIMEOUT" }, true), /after retry/);
});

test("gatekeeper retries once, pushes a branch, and reuses or creates a draft PR", async () => {
  const fixture = createRepo(true);
  try {
    createFixBranch(fixture.repoDir);
    let attempts = 0;
    const retried = await gateWithRetry({
      branch: "fix/AX1",
      prNumber: 9,
      sonarConfig: { host: "https://sonar.example", token: "test", projectKey: "demo" },
      repoDir: fixture.repoDir,
      retryFix: async () => { attempts += 1; },
      fetchFn: async () => {
        attempts += 1;
        return response({ projectStatus: { status: attempts === 1 ? "ERROR" : "OK" } });
      }
    });
    assert.equal(retried.gate.status, "OK");
    assert.equal(retried.retried, true);

    let listed = 0;
    const githubConfig = {
      owner: "owner", repo: "demo", token: "test", repoDir: fixture.repoDir,
      fetchFn: async (url, options = {}) => {
        if (options.method === "POST") {
          return response({ number: 7, html_url: "https://example.test/pull/7" });
        }
        listed += 1;
        return response(listed === 1 ? [] : [{
          number: 7, html_url: "https://example.test/pull/7",
          head: { ref: "fix/AX1" }, draft: true
        }]);
      }
    };
    const created = await pushAndDraftPr({ githubConfig, branch: "fix/AX1", title: "fix", body: "details" });
    const reused = await pushAndDraftPr({ githubConfig, branch: "fix/AX1", title: "fix", body: "details" });
    assert.equal(created.reused, false);
    assert.equal(reused.reused, true);
    assert.equal(reused.number, 7);
  } finally {
    removeRepo(fixture);
  }
});

test("gatekeeper finalizes a passing PR and reports cleanup failures", async () => {
  const calls = [];
  const githubConfig = {
    owner: "owner", repo: "demo", token: "test",
    fetchFn: async (url, options = {}) => {
      calls.push({ url, method: options.method });
      return response({});
    }
  };
  await finalizeReady({ githubConfig, prNumber: 7 });
  assert.deepEqual(calls.map((call) => call.method), ["PATCH", "POST"]);

  const fixture = createRepo(true);
  try {
    createFixBranch(fixture.repoDir);
    const reason = await revertAfterGateFailure({
      githubConfig: {
        ...githubConfig,
        repoDir: fixture.repoDir,
        fetchFn: async () => response({}, 500)
      },
      branch: "fix/AX1",
      prNumber: 7,
      reason: "gate failed"
    });
    assert.match(reason, /close PR failed/);
    assert.match(reason, /delete branch failed/);
  } finally {
    removeRepo(fixture);
  }
});
