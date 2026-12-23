import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as checkpoint from "../lib/checkpoint.js";
import { runSteps, runCrew, buildOmegaCrew } from "../crew.js";
import { createRunLogger } from "../lib/log.js";

function scratchRunsDir() {
  return mkdtempSync(join(tmpdir(), "nightcrew-resume-"));
}

const ISSUE = { key: "AY1", rule: "javascript:S1488", file: "src/cart.js", line: 12, message: "unused variable", severity: "MINOR", type: "CODE_SMELL" };

/**
 * Fake step dependencies. `calls` records every step that runs; `hangAt`
 * makes that step never resolve, which is exactly what a SIGKILL looks like
 * to the on-disk state; `failAt` makes a step genuinely fail.
 */
function fakeDeps({ calls, hangAt = null, failAt = null, gateStatus = "OK" }) {
  const note = (name, arg) => calls.push({ name, arg });
  const guard = async (step, what) => {
    if (hangAt === step) return new Promise(() => {});
    if (failAt === step) throw new Error(what);
  };
  return {
    scout: async (state) => note("scout", state.queue.length),
    step1: async (issue) => { await guard(1, "branch failed"); note("step1", issue.key); },
    step2: async (issue) => { await guard(2, "tirion fix failed"); note("step2", issue.key); return { ok: true }; },
    step3: async () => { await guard(3, "local tests failed"); note("step3", null); return { ok: true, output: "all passing" }; },
    step4: async ({ branch }) => {
      await guard(4, "push failed");
      note("step4", branch);
      return { number: 42, url: "https://github.com/x/y/pull/42", reused: false };
    },
    step5: async ({ prNumber }) => {
      await guard(5, "gate poll failed");
      note("step5", prNumber);
      return { status: gateStatus, failure: gateStatus === "OK" ? null : "coverage: ERROR" };
    },
    finalize: async ({ prNumber, gateStatus: status }) => {
      note("finalize", `${prNumber}:${status}`);
      return status === "OK"
        ? { outcome: "ready" }
        : { outcome: "reverted", reason: "coverage: ERROR" };
    },
    onFailure: async (state, { issue, reason }) => {
      note("reverted", `${issue.key}:${reason}`);
      checkpoint.recordReverted(state, { issue, reason });
    }
  };
}

function freshIssue(runsDir, runId) {
  const state = checkpoint.emptyState(runId);
  checkpoint.beginIssue(state, ISSUE);
  return state;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("a kill while step 4 runs restarts at step 4 and never redoes steps 1-3", async () => {
  const runsDir = scratchRunsDir();
  try {
    const firstCalls = [];
    const state = freshIssue(runsDir, "resume-run-1");
    const logger = createRunLogger(runsDir, "resume-run-1");
    const save = (next) => checkpoint.saveState(runsDir, next);

    // First life: steps 1-3 complete, then the process is killed while
    // step 4 (push + draft PR) is in flight — the call never settles.
    const firstLife = runSteps({
      state, issue: ISSUE, fromStep: 1,
      deps: fakeDeps({ calls: firstCalls, hangAt: 4 }), logger, save
    });
    await sleep(30);
    assert.deepEqual(firstCalls.map((c) => c.name), ["step1", "step2", "step3"]);

    // The kill left the state file mid-step-4.
    const reloaded = checkpoint.loadState(runsDir);
    assert.equal(reloaded.current.step, 4);
    assert.equal(reloaded.current.prNumber, null);

    // Second life: restart resumes at step 4.
    const secondCalls = [];
    assert.equal(checkpoint.applyResume(reloaded), true);
    assert.equal(checkpoint.resumeMarker(reloaded), "resumed from step 4 of 6");
    const result = await runSteps({
      state: reloaded, issue: reloaded.current.issue, fromStep: reloaded.current.step,
      deps: fakeDeps({ calls: secondCalls }), logger, save
    });
    assert.equal(result.ok, true);
    assert.deepEqual(secondCalls.map((c) => c.name), ["step4", "step5", "finalize"]);
    assert.equal(secondCalls[0].name, "step4");
    assert.deepEqual(reloaded.needsYou.map((r) => r.issue.key), ["AY1"]);
    assert.equal(reloaded.current, null);
    assert.equal(firstLife instanceof Promise, true);
    assert.match(reloaded.events.at(-1), /^resumed from step 4 of 6$/);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("a kill while step 5 runs restarts at step 5 with the PR number intact", async () => {
  const runsDir = scratchRunsDir();
  try {
    const state = freshIssue(runsDir, "resume-run-5");
    const logger = createRunLogger(runsDir, "resume-run-5");
    const save = (next) => checkpoint.saveState(runsDir, next);

    const firstLife = runSteps({
      state, issue: ISSUE, fromStep: 1,
      deps: fakeDeps({ calls: [], hangAt: 5 }), logger, save
    });
    await sleep(30);
    const reloaded = checkpoint.loadState(runsDir);
    assert.equal(reloaded.current.step, 5);
    assert.equal(reloaded.current.prNumber, 42);

    const secondCalls = [];
    checkpoint.applyResume(reloaded);
    const result = await runSteps({
      state: reloaded, issue: reloaded.current.issue, fromStep: 5,
      deps: fakeDeps({ calls: secondCalls }), logger, save
    });
    assert.equal(result.ok, true);
    assert.deepEqual(secondCalls.map((c) => c.name), ["step5", "finalize"]);
    assert.equal(secondCalls[0].arg, 42, "step 5 must reuse the existing PR, not open a second");
    assert.equal(firstLife instanceof Promise, true);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("a full run completes all six steps and records the issue as needs-you", async () => {
  const runsDir = scratchRunsDir();
  try {
    const calls = [];
    const state = freshIssue(runsDir, "resume-run-full");
    const save = (next) => checkpoint.saveState(runsDir, next);
    const result = await runSteps({
      state, issue: ISSUE, fromStep: 1,
      deps: fakeDeps({ calls }), logger: createRunLogger(runsDir, "resume-run-full"), save
    });
    assert.equal(result.ok, true);
    assert.deepEqual(calls.map((c) => c.name), ["step1", "step2", "step3", "step4", "step5", "finalize"]);
    assert.equal(state.current, null);
    assert.deepEqual(state.needsYou.map((r) => r.issue.key), ["AY1"]);
    assert.deepEqual(state.reverted, []);
    const saved = checkpoint.loadState(runsDir);
    assert.equal(saved.needsYou.length, 1);
    assert.equal(saved.needsYou[0].prNumber, 42);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("a gate failure at step 5 finalizes as reverted with the reason at step 6", async () => {
  const runsDir = scratchRunsDir();
  try {
    const calls = [];
    const state = freshIssue(runsDir, "resume-run-gate");
    const save = (next) => checkpoint.saveState(runsDir, next);
    const result = await runSteps({
      state, issue: ISSUE, fromStep: 1,
      deps: fakeDeps({ calls, gateStatus: "ERROR" }),
      logger: createRunLogger(runsDir, "resume-run-gate"), save
    });
    assert.equal(result.ok, true);
    assert.deepEqual(calls.map((c) => c.name), ["step1", "step2", "step3", "step4", "step5", "finalize"]);
    assert.equal(calls.at(-1).arg, "42:ERROR");
    assert.deepEqual(state.reverted.map((r) => r.reason), ["coverage: ERROR"]);
    assert.equal(state.current, null);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("a hard step failure records the issue as reverted and stops the issue", async () => {
  const runsDir = scratchRunsDir();
  try {
    const calls = [];
    const state = freshIssue(runsDir, "resume-run-err");
    const save = (next) => checkpoint.saveState(runsDir, next);
    const result = await runSteps({
      state, issue: ISSUE, fromStep: 1,
      deps: fakeDeps({ calls, failAt: 2 }),
      logger: createRunLogger(runsDir, "resume-run-err"), save
    });
    assert.equal(result.ok, false);
    assert.equal(result.step, 2);
    assert.match(result.reason, /tirion fix failed/);
    const saved = checkpoint.loadState(runsDir);
    assert.equal(saved.current, null);
    assert.deepEqual(saved.reverted.map((r) => r.reason), ["tirion fix failed"]);
    assert.match(saved.events.at(-1), /error step=2 issue=AY1/);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("runCrew resumes a saved current issue at its step, then drains the queue", async () => {
  const runsDir = scratchRunsDir();
  try {
    const state = checkpoint.emptyState("resume-run-crew");
    state.queue = [ISSUE, { ...ISSUE, key: "AY2" }];
    checkpoint.beginIssue(state, ISSUE);
    checkpoint.updateCurrent(state, { step: 4 });
    checkpoint.saveState(runsDir, state);

    const calls = [];
    const deps = fakeDeps({ calls });
    deps.scout = async (queueState) => {
      queueState.queue = queueState.queue.filter((queued) => queued.key !== "AY1");
    };
    const finalState = await runCrew({
      runsDir,
      env: { targetRepoDir: ".", baseBranch: "main", maxIssues: 15 },
      deps,
      fetchFn: async () => { throw new Error("network must not be touched by this test"); }
    });
    assert.ok(finalState.events.some((event) => String(event).startsWith("resumed from step 4 of 6")));
    const names = calls.map((c) => c.name);
    assert.deepEqual(names.slice(0, 3), ["step4", "step5", "finalize"], "resumed issue continues at step 4");
    assert.deepEqual(names.slice(3), ["step1", "step2", "step3", "step4", "step5", "finalize"], "next issue runs its own full pass");
    assert.deepEqual(finalState.needsYou.map((r) => r.issue.key).sort(), ["AY1", "AY2"]);
    const logText = readFileSync(join(runsDir, "resume-run-crew.log"), "utf8");
    assert.match(logText, /resume resumed from step 4 of 6/);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("buildOmegaCrew wires four agents and validates as a crew", () => {
  const state = checkpoint.emptyState("omega-crew-1");
  const { app, crew, tools } = buildOmegaCrew({ state, save: () => {}, reportDir: join(tmpdir(), "nightcrew-report-") });
  assert.equal(typeof crew.kickoff, "function");
  assert.equal(Object.keys(tools).length, 4);
  assert.equal(app.getAgent("scout").id, "scout");
  assert.equal(app.getAgent("fixer").id, "fixer");
  assert.equal(app.getAgent("gatekeeper").id, "gatekeeper");
  assert.equal(app.getAgent("reporter").id, "reporter");
});
