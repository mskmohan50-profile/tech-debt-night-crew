/**
 * The night shift driver: nightly schedule (or --now), paced issue passes,
 * watch mode with heartbeats after the queue drains, a minimum run time,
 * a hard end-of-window deadline, and the Reporter at the end.
 *
 * The clocks are injectable so tests can run a whole "night" in milliseconds.
 */
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import { runCrew, readEnv, RUNS_DIR, REPORT_DIR } from "./crew.js";
import { buildReportModel, writeReports, notify as postNotify } from "./agents/reporter.js";
import { createRunLogger } from "./lib/log.js";
import * as checkpoint from "./lib/checkpoint.js";

export const DEFAULT_SCHEDULE = {
  paceMinutes: 25,
  watchIntervalMinutes: 10,
  minRunHours: 6.5,
  windowHours: 9,
  nightlyAt: "22:00"
};

function envNumber(env, name, fallback) {
  const parsed = Number(env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function scheduleFromEnv(env = process.env) {
  return {
    paceMs: envNumber(env, "PACE_MINUTES", DEFAULT_SCHEDULE.paceMinutes) * 60_000,
    watchIntervalMs: envNumber(env, "WATCH_INTERVAL_MINUTES", DEFAULT_SCHEDULE.watchIntervalMinutes) * 60_000,
    minRunMs: envNumber(env, "MIN_RUN_HOURS", DEFAULT_SCHEDULE.minRunHours) * 3_600_000,
    windowMs: envNumber(env, "WINDOW_HOURS", DEFAULT_SCHEDULE.windowHours) * 3_600_000,
    nightlyAt: env.NIGHTLY_AT ?? DEFAULT_SCHEDULE.nightlyAt
  };
}

/** The next Date the nightly run starts (default 22:00 local, tomorrow if passed). */
export function nextNightlyStart(nightlyAt = DEFAULT_SCHEDULE.nightlyAt, from = new Date()) {
  const [hours, minutes] = String(nightlyAt).split(":").map((part) => Number(part));
  const start = new Date(from);
  start.setHours(Number.isFinite(hours) ? hours : 22, Number.isFinite(minutes) ? minutes : 0, 0, 0);
  if (start.getTime() <= from.getTime()) start.setDate(start.getDate() + 1);
  return start;
}

export const realTimers = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
};

export function settledCount(state) {
  return (state.needsYou?.length ?? 0) + (state.reverted?.length ?? 0) + (state.done?.length ?? 0);
}

/**
 * One night: paced single-issue passes until the minimum run time is met,
 * watch-mode heartbeats whenever a pass finds nothing to do, a hard stop at
 * the window deadline, then the morning report.
 */
export async function runNight({
  cfg = scheduleFromEnv(),
  runsDir = RUNS_DIR,
  env = readEnv(),
  deps = null,
  fetchFn = fetch,
  tirionRunner = null,
  timers = realTimers,
  reportDir = REPORT_DIR
} = {}) {
  const state = checkpoint.loadState(runsDir) ?? checkpoint.emptyState(`night-${timers.now()}`);
  checkpoint.saveState(runsDir, state);
  const logger = createRunLogger(runsDir, state.runId);
  const startedAt = timers.now();
  let latest = state;
  let settled = settledCount(state);
  let idlePasses = 0;

  for (;;) {
    const elapsed = timers.now() - startedAt;
    if (elapsed >= cfg.minRunMs) break;
    latest = await runCrew({ runsDir, env, deps, fetchFn, tirionRunner, issueBudget: 1, logger });
    const after = settledCount(latest);
    const didWork = after > settled;
    settled = Math.max(settled, after);
    const remaining = cfg.windowMs - (timers.now() - startedAt);
    if (remaining <= 0) break;
    if (!didWork) {
      idlePasses += 1;
      logger.heartbeat(`watch mode, queue empty (${latest.queue.length} queued)`);
    }
    const waitMs = Math.min(didWork ? cfg.paceMs : cfg.watchIntervalMs, remaining);
    await timers.sleep(waitMs);
  }

  const model = buildReportModel(latest, new Date().toISOString());
  const paths = writeReports(reportDir, model);
  await postNotify({ webhookUrl: env.webhookUrl, model, fetchFn });
  logger.info(`night finished: ${model.fixed.length} fixed, ${model.reverted.length} reverted, report at ${paths.markdown}`);
  return { state: latest, model, paths, idlePasses, elapsedMs: timers.now() - startedAt };
}

function invokedDirectly() {
  try {
    return process.argv[1] !== undefined && import.meta.url === fileURLToPath(realpathSync(process.argv[1]));
  } catch {
    return false;
  }
}

export async function main(argv = process.argv, timers = realTimers) {
  const cfg = scheduleFromEnv();
  if (!argv.includes("--now")) {
    const startAt = nextNightlyStart(cfg.nightlyAt);
    console.log(`night crew: next run at ${startAt.toISOString()} (use --now to start immediately)`);
    await timers.sleep(Math.max(0, startAt.getTime() - Date.now()));
  }
  const result = await runNight({ cfg });
  console.log(`night crew: run done in ${(result.elapsedMs / 3_600_000).toFixed(2)}h — fixed ${result.model.fixed.length}, reverted ${result.model.reverted.length}, report at ${result.paths.markdown}`);
}

if (invokedDirectly()) {
  main().catch((error) => {
    console.error(`night crew failed: ${String(error?.message ?? error)}`);
    process.exitCode = 1;
  });
}
