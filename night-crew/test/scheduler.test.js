import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, copyFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  scheduleFromEnv, nextNightlyStart, runNight, settledCount, realTimers
} from "../scheduler.js";
import { summarizeLog, summarizeRuns, verify, printReport } from "../scripts/verify-log.js";

function fakeClock() {
  let now = 0;
  return { now: () => now, sleep: async (ms) => { now += ms; } };
}

const ISSUE = { key: "SC1", rule: "javascript:S1116", file: "src/a.js", line: 3, message: "empty statement", severity: "MINOR", type: "CODE_SMELL" };

function demoDeps({ log = () => {} } = {}) {
  return {
    scout: async (state) => {
      const settled = state.needsYou.length + state.reverted.length + state.done.length;
      if (settled === 0 && state.queue.length === 0) {
        state.queue.push(ISSUE);
        log("queued");
      }
    },
    step1: async () => {},
    step2: async () => ({ ok: true }),
    step3: async () => ({ ok: true, output: "pass" }),
    step4: async () => ({ number: 7, url: "https://github.com/x/y/pull/7", reused: false }),
    step5: async () => ({ status: "OK", failure: null }),
    finalize: async () => ({ outcome: "ready" }),
    onFailure: async () => {}
  };
}

test("scheduleFromEnv applies defaults and overrides", () => {
  const defaults = scheduleFromEnv({});
  assert.equal(defaults.paceMs, 25 * 60_000);
  assert.equal(defaults.watchIntervalMs, 10 * 60_000);
  assert.equal(defaults.minRunMs, 6.5 * 3_600_000);
  assert.equal(defaults.windowMs, 9 * 3_600_000);
  assert.equal(defaults.nightlyAt, "22:00");
  const tuned = scheduleFromEnv({ PACE_MINUTES: "5", WATCH_INTERVAL_MINUTES: "2", MIN_RUN_HOURS: "7", WINDOW_HOURS: "8", NIGHTLY_AT: "23:30" });
  assert.equal(tuned.paceMs, 5 * 60_000);
  assert.equal(tuned.minRunMs, 7 * 3_600_000);
  assert.equal(tuned.nightlyAt, "23:30");
  const garbage = scheduleFromEnv({ PACE_MINUTES: "abc", WINDOW_HOURS: "-1" });
  assert.equal(garbage.paceMs, 25 * 60_000);
  assert.equal(garbage.windowMs, 9 * 3_600_000);
});

test("nextNightlyStart picks today or tomorrow", () => {
  const noon = new Date("2026-12-22T12:00:00");
  const tonight = nextNightlyStart("22:00", noon);
  assert.equal(tonight.toISOString(), new Date("2026-12-22T22:00:00").toISOString());
  const late = new Date("2026-12-22T23:00:00");
  const tomorrow = nextNightlyStart("22:00", late);
  assert.equal(tomorrow.toISOString(), new Date("2026-12-23T22:00:00").toISOString());
  assert.equal(realTimers.now() > 0, true);
});

test("settledCount adds the outcome buckets", () => {
  assert.equal(settledCount({ needsYou: [1], reverted: [2, 3], done: [4] }), 4);
  assert.equal(settledCount({}), 0);
});

test("runNight paces work, heartbeats in watch mode, and writes the report", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "nightcrew-sched-"));
  const reportDir = mkdtempSync(join(tmpdir(), "nightcrew-report-"));
  try {
    const calls = [];
    const result = await runNight({
      cfg: { paceMs: 3000, watchIntervalMs: 1000, minRunMs: 10000, windowMs: 20000, nightlyAt: "22:00" },
      runsDir,
      env: { webhookUrl: "", targetRepoDir: ".", baseBranch: "main", maxIssues: 1 },
      deps: demoDeps({ log: (m) => calls.push(m) }),
      timers: fakeClock(),
      reportDir
    });
    assert.equal(result.model.fixed.length, 1);
    assert.equal(result.model.fixed[0].issue.key, "SC1");
    assert.ok(result.idlePasses >= 1, "watch mode must heartbeat while the queue is empty");
    assert.ok(result.elapsedMs >= 10000, "run must not end before MIN_RUN_HOURS");
    assert.ok(result.elapsedMs <= 20000, "run must respect the window");
    const markdown = readFileSync(join(reportDir, "latest.md"), "utf8");
    assert.match(markdown, /# Night crew report/);
    const html = readFileSync(join(reportDir, "report.html"), "utf8");
    assert.match(html, /<!doctype html>/);
    const logText = readFileSync(join(runsDir, `${result.state.runId}.log`), "utf8");
    assert.match(logText, /heartbeat watch mode/);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
    rmSync(reportDir, { recursive: true, force: true });
  }
});

test("runNight stops hard at the window deadline even before the minimum run time", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "nightcrew-window-"));
  const reportDir = mkdtempSync(join(tmpdir(), "nightcrew-report-"));
  try {
    const result = await runNight({
      cfg: { paceMs: 3000, watchIntervalMs: 1000, minRunMs: 10000, windowMs: 5000, nightlyAt: "22:00" },
      runsDir,
      env: { webhookUrl: "", targetRepoDir: ".", baseBranch: "main", maxIssues: 1 },
      deps: demoDeps(),
      timers: fakeClock(),
      reportDir
    });
    assert.ok(result.elapsedMs <= 5000, `elapsed ${result.elapsedMs} must not pass the window`);
    assert.equal(result.model.fixed.length, 1);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
    rmSync(reportDir, { recursive: true, force: true });
  }
});

test("runNight notifies the webhook when one is set", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "nightcrew-notify-"));
  const reportDir = mkdtempSync(join(tmpdir(), "nightcrew-report-"));
  try {
    let posted = null;
    const result = await runNight({
      cfg: { paceMs: 1000, watchIntervalMs: 500, minRunMs: 1200, windowMs: 5000, nightlyAt: "22:00" },
      runsDir,
      env: { webhookUrl: "https://hooks.example", targetRepoDir: ".", baseBranch: "main", maxIssues: 1 },
      deps: demoDeps(),
      timers: fakeClock(),
      reportDir,
      fetchFn: async (url, opts) => {
        posted = { url, body: JSON.parse(opts.body) };
        return { ok: true };
      }
    });
    assert.equal(posted.url, "https://hooks.example");
    assert.match(posted.body.text, /Night crew/);
    assert.equal(result.model.fixed.length, 1);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
    rmSync(reportDir, { recursive: true, force: true });
  }
});

test("verify-log summarizes logs and enforces the six-hour minimum", () => {
  const runsDir = mkdtempSync(join(tmpdir(), "nightcrew-vlog-"));
  try {
    const sixHours = 6 * 3_600_000;
    const start = Date.UTC(2026, 11, 22, 22, 0, 0);
    const lines = [];
    for (let i = 0; i < 20; i += 1) {
      const ts = new Date(start + (sixHours * i) / 20).toISOString();
      lines.push(`[${ts}] step-start step=${i + 1} issue=I${i}`);
    }
    lines.push(`[${new Date(start + sixHours).toISOString()}] info done`);
    writeFileSync(join(runsDir, "night-1.log"), `${lines.join("\n")}\n`);
    const short = ["[2026-12-22T22:00:00.000Z] step-start step=1 issue=I1", "[2026-12-22T22:10:00.000Z] step-end step=1 issue=I1"].join("\n");
    writeFileSync(join(runsDir, "night-2.log"), `${short}\n`);
    const runs = summarizeRuns(runsDir);
    assert.equal(runs.length, 2);
    assert.equal(runs[0].steps, 20);
    assert.ok(runs[0].hours >= 6 - 1e-9);
    const result = verify(runs);
    assert.equal(result.ok, true, "total across runs must clear six hours");
    assert.equal(result.totalHours > 6, true);
    const onlyShort = verify([runs[1]]);
    assert.equal(onlyShort.ok, false);
    const empty = summarizeLog("");
    assert.deepEqual(empty, { start: null, end: null, hours: 0, steps: 0, resumes: 0 });
    const resumeText = [
      "[2026-12-22T22:00:00.000Z] step-start step=4 issue=I1",
      "[2026-12-22T22:01:00.000Z] resume resumed from step 4 of 6"
    ].join("\n");
    assert.equal(summarizeLog(`${resumeText}\n`).resumes, 1);
    const verdict = verify(runs);
    assert.deepEqual(printReport(verdict), verdict);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("verify-log handles a missing runs dir", () => {
  const missing = join(tmpdir(), "nightcrew-missing-dir");
  assert.deepEqual(summarizeRuns(missing), []);
  assert.equal(verify([]).ok, false);
});

test("verify-log executable reports when no six-hour evidence exists", () => {
  const projectDir = mkdtempSync(join(tmpdir(), "nightcrew-verify-cli-"));
  const scriptDir = join(projectDir, "scripts");
  mkdirSync(scriptDir, { recursive: true });
  mkdirSync(join(projectDir, "runs"));
  const source = fileURLToPath(new URL("../scripts/verify-log.js", import.meta.url));
  const script = join(scriptDir, "verify-log.js");
  copyFileSync(source, script);
  try {
    const result = spawnSync(process.execPath, [script], { cwd: projectDir, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /total hours: 0\.00/);
    assert.match(result.stderr, /under 6 hours/);
  } finally {
    rmSync(projectDir, { recursive: true, force: true });
  }
});
