import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import {
  fetchOpenIssues,
  pollProjectStatus,
  gateFailures,
  issuesUrl,
  projectStatusUrl,
  SonarError
} from "../lib/sonar.js";
import {
  git, requireGit, branchExists, ensureBranch, currentBranch, checkout,
  changedFiles, deletedTests, diffText, pushBranch, commitAll, deleteBranch,
  GitError
} from "../lib/git.js";
import {
  findOpenPrForBranch, createDraftPr, markReady, addLabel, closePr, deleteBranchRef, GitHubError
} from "../lib/github.js";
import { runTirion, tirionTimeoutMs } from "../lib/tirion.js";
import {
  emptyState, loadState, saveState, beginIssue, updateCurrent, advanceStep,
  clearCurrent, recordDone, recordReverted, recordNeedsYou, applyResume, resumeMarker,
  appendEvent, stateFile, STEPS_OF_ISSUE
} from "../lib/checkpoint.js";
import { postSummary } from "../lib/notify.js";
import { log, logPath, createRunLogger, isoNow } from "../lib/log.js";

function fakeResponse({ ok = true, status = 200, body = {} } = {}) {
  return { ok, status, json: async () => body };
}

function tmpRepo() {
  const dir = mkdtempSync(join(tmpdir(), "nightcrew-git-"));
  spawnSync("git", ["init", "-b", "main"], { cwd: dir });
  spawnSync("git", ["config", "user.email", "t@example.com"], { cwd: dir });
  spawnSync("git", ["config", "user.name", "t"], { cwd: dir });
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "a.txt"), "hello\n");
  writeFileSync(join(dir, "test", "base.test.js"), "test('base', () => {});\n");
  spawnSync("git", ["add", "-A"], { cwd: dir });
  spawnSync("git", ["commit", "-m", "init"], { cwd: dir });
  return dir;
}

test("sonar builds urls and maps issues", () => {
  assert.match(issuesUrl("https://sonar.example", "proj-key", 100), /componentKeys=proj-key/);
  assert.match(issuesUrl("https://sonar.example/", "k", 50), /ps=50/);
  assert.match(projectStatusUrl("https://sonar.example", "k", 7), /pullRequest=7/);
  assert.equal(projectStatusUrl("https://sonar.example", "k").includes("pullRequest"), false);
});

test("sonar fetchOpenIssues maps payload", async () => {
  const issues = await fetchOpenIssues({
    host: "https://sonar.example", token: "t", componentKey: "k",
    fetchFn: async () => fakeResponse({ body: { issues: [{ key: "AX1", rule: "js:S1119", component: "repo:src/a.js", line: 3, message: "m", severity: "MINOR", type: "CODE_SMELL" }] } })
  });
  assert.equal(issues[0].key, "AX1");
  assert.equal(issues[0].file, "repo:src/a.js");
  assert.equal(issues[0].severity, "MINOR");
});

test("sonar fetchOpenIssues throws on http error", async () => {
  await assert.rejects(
    () => fetchOpenIssues({ host: "https://s", token: "t", componentKey: "k", fetchFn: async () => fakeResponse({ ok: false, status: 401 }) }),
    SonarError
  );
});

test("sonar pollProjectStatus returns finished status", async () => {
  const result = await pollProjectStatus({
    host: "https://s", token: "t", projectKey: "k", pullRequest: 3,
    fetchFn: async () => fakeResponse({ body: { projectStatus: { status: "OK", conditions: [] } } }),
    pollMs: 1, maxMs: 1000
  });
  assert.equal(result.status, "OK");
});

test("sonar pollProjectStatus times out", async () => {
  const result = await pollProjectStatus({
    host: "https://s", token: "t", projectKey: "k", pullRequest: 3,
    fetchFn: async () => fakeResponse({ body: { projectStatus: { status: "PENDING" } } }),
    pollMs: 1, maxMs: 50
  });
  assert.equal(result.status, "TIMEOUT");
});

test("gateFailures joins failed conditions", () => {
  const result = { conditions: [{ metricKey: "coverage", status: "ERROR" }, { metricKey: "x", status: "OK" }] };
  assert.match(gateFailures(result), /coverage/);
  assert.equal(gateFailures({ conditions: [] }), "quality gate failed");
});

test("git helpers operate on a scratch repo", () => {
  const dir = tmpRepo();
  try {
    assert.equal(branchExists(dir, "main"), true);
    assert.equal(branchExists(dir, "nope"), false);
    const created = ensureBranch(dir, "main", "fix/AX1");
    assert.equal(created.reused, false);
    assert.equal(currentBranch(dir), "fix/AX1");
    const reused = ensureBranch(dir, "main", "fix/AX1");
    assert.equal(reused.reused, true);
    writeFileSync(join(dir, "b.txt"), "x\n");
    spawnSync("git", ["add", "-A"], { cwd: dir });
    const files = changedFiles(dir, "main");
    assert.ok(files.some((entry) => entry.path === "b.txt"));
    assert.equal(deletedTests(dir, "main").length, 0);
    spawnSync("git", ["rm", "-f", "test/base.test.js"], { cwd: dir });
    const deleted = deletedTests(dir, "main");
    assert.ok(deleted.some((entry) => entry.path.includes("test")), `expected deleted test, got ${JSON.stringify(deleted)}`);
    assert.equal(diffText(dir, "main").length > 0, true);
    const committed = commitAll(dir, "fix AX1");
    assert.equal(committed.committed, true);
    assert.equal(commitAll(dir, "again").committed, false);
    checkout(dir, "main");
    deleteBranch(dir, "fix/AX1");
    assert.equal(branchExists(dir, "fix/AX1"), false);
    assert.throws(() => requireGit(dir, ["rev-parse", "--verify", "refs/heads/missing"]), GitError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("git pushBranch works against a bare remote", (t) => {
  const dir = tmpRepo();
  const remote = mkdtempSync(join(tmpdir(), "nightcrew-remote-"));
  try {
    spawnSync("git", ["init", "--bare", "-b", "main", join(remote, "r.git")]);
    spawnSync("git", ["remote", "add", "origin", join(remote, "r.git")], { cwd: dir });
    try {
      pushBranch(dir, "main", "origin");
    } catch (error) {
      if (/msys|NtCreateDirectoryObject|Could not read from remote/i.test(String(error?.message))) {
        t.skip(`local git push unavailable in this sandbox: ${String(error?.message).split("\n")[0]}`);
        return;
      }
      throw error;
    }
    assert.ok(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(remote, { recursive: true, force: true });
  }
});

test("github client calls apis", async () => {
  const token = "tok";
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url, method: opts.method ?? "GET" });
    if (url.endsWith("/pulls?" + "head=o%3Afix%2FAX1&state=open") || /\/pulls\?/.test(url)) {
      return fakeResponse({ body: [{ number: 5, html_url: "https://pr", head: { ref: "fix/AX1" }, draft: true }] });
    }
    return fakeResponse({ body: { number: 5, html_url: "https://pr", head: { ref: "fix/AX1" }, draft: true } });
  };
  const pr = await findOpenPrForBranch({ owner: "o", repo: "r", branch: "fix/AX1", token, fetchFn });
  assert.equal(pr.number, 5);
  assert.equal(pr.draft, true);
  const created = await createDraftPr({ owner: "o", repo: "r", branch: "fix/AX1", title: "t", body: "b", token, fetchFn });
  assert.equal(created.number, 5);
  await markReady({ owner: "o", repo: "r", number: 5, token, fetchFn });
  await addLabel({ owner: "o", repo: "r", number: 5, label: "night-crew: needs you", token, fetchFn });
  await closePr({ owner: "o", repo: "r", number: 5, token, fetchFn });
  await deleteBranchRef({ owner: "o", repo: "r", branch: "fix/AX1", token, fetchFn });
  assert.ok(calls.length >= 6);
  await assert.rejects(() => findOpenPrForBranch({ owner: "o", repo: "r", branch: "x", token, fetchFn: async () => fakeResponse({ ok: false, status: 403 }) }), GitHubError);
});

test("tirion timeout default reads env", () => {
  assert.equal(tirionTimeoutMs({}), 300000);
  assert.equal(tirionTimeoutMs({ TIRION_TIMEOUT_MS: "120000" }), 120000);
  assert.equal(tirionTimeoutMs({ TIRION_TIMEOUT_MS: "abc" }), 300000);
});

test("runTirion wraps runner result", async () => {
  const fakeRunner = { run: async () => ({ exitCode: 0, timedOut: false, cancelled: false, stdout: "ok", stderr: "", status: "succeeded" }) };
  const outcome = await runTirion({ task: "fix", repoDir: ".", timeoutMs: 1000, runner: fakeRunner });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.stdout, "ok");
});

test("runTirion reports timeout", async () => {
  const fakeRunner = { run: async () => ({ exitCode: 124, timedOut: true, cancelled: false, stdout: "", stderr: "", status: "timeout" }) };
  const outcome = await runTirion({ task: "fix", repoDir: ".", timeoutMs: 1000, runner: fakeRunner });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.timedOut, true);
});

test("checkpoint state machine", () => {
  const runsDir = mkdtempSync(join(tmpdir(), "nightcrew-state-"));
  try {
    const state = emptyState("run-1");
    assert.equal(state.current, null);
    assert.equal(STEPS_OF_ISSUE, 6);
    beginIssue(state, { key: "AX1", rule: "r", file: "f", line: 1, message: "m" });
    assert.equal(state.current.step, 1);
    assert.equal(state.current.of, 6);
    updateCurrent(state, { branch: "fix/AX1", prNumber: 4 });
    assert.equal(state.current.prNumber, 4);
    advanceStep(state);
    assert.equal(state.current.step, 2);
    appendEvent(state, "e1");
    assert.equal(state.events.includes("e1"), true);
    saveState(runsDir, state);
    const loaded = loadState(runsDir);
    assert.equal(loaded.current.step, 2);
    assert.equal(loaded.runId, "run-1");
    assert.equal(resumeMarker(loaded), "resumed from step 2 of 6");
    assert.equal(applyResume(loaded), true);
    assert.equal(loaded.events.at(-1), "resumed from step 2 of 6");
    recordDone(state, { issue: "AX1", prUrl: "u" });
    assert.equal(state.current, null);
    assert.equal(state.done.length, 1);
    recordReverted(state, { issue: "AX2", reason: "r" });
    recordNeedsYou(state, { issue: "AX3", prUrl: "u" });
    assert.equal(state.reverted.length, 1);
    assert.equal(state.needsYou.length, 1);
    clearCurrent(state);
    assert.equal(applyResume(state), false);
    assert.throws(() => advanceStep(state), Error);
    assert.ok(stateFile(runsDir).endsWith("state.json"));
    const fresh = loadState(join(tmpdir(), "does-not-exist-xyz"));
    assert.equal(fresh, null);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("notify skips unset and posts both keys", async () => {
  assert.deepEqual(await postSummary({ webhookUrl: "", fetchFn: async () => fakeResponse() }), { skipped: true });
  let body = null;
  await postSummary({ webhookUrl: "https://hook", text: "hi", fetchFn: async (url, opts) => { body = JSON.parse(opts.body); return fakeResponse(); } });
  assert.equal(body.text, "hi");
  assert.equal(body.content, "hi");
  const failed = await postSummary({ webhookUrl: "https://hook", text: "hi", fetchFn: async () => fakeResponse({ ok: false, status: 500 }) });
  assert.match(failed.error, /500/);
  const crashed = await postSummary({ webhookUrl: "https://hook", text: "hi", fetchFn: async () => { throw new Error("boom"); } });
  assert.match(crashed.error, /boom/);
});

test("logger writes timestamped lines", () => {
  const runsDir = mkdtempSync(join(tmpdir(), "nightcrew-log-"));
  try {
    const logger = createRunLogger(runsDir, "run-9");
    logger.stepStart(1, "AX1");
    logger.stepEnd(1, "AX1");
    logger.error(2, "AX1", "boom");
    logger.resume(4);
    logger.heartbeat("watch");
    logger.info("hi");
    const text = logPath(runsDir, "run-9");
    const content = readFileSync(text, "utf8");
    assert.match(content, /step-start step=1 issue=AX1/);
    assert.match(content, /resumed from step 4 of 6/);
    assert.match(content, /heartbeat watch/);
    assert.match(content, /info hi/);
    assert.ok(/^\[\d{4}-\d{2}-\d{2}T/.test(content.split("\n")[0]));
    log(runsDir, "run-9", "direct");
    assert.match(readFileSync(text, "utf8"), /direct/);
    assert.ok(isoNow().endsWith("Z"));
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
  }
});
