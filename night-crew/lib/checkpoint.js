import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const STEPS_OF_ISSUE = 6;
export const STATE_FILE_NAME = "state.json";

export function stateFile(runsDir) {
  return join(runsDir, STATE_FILE_NAME);
}

export function emptyState(runId) {
  return {
    runId,
    startedAt: new Date().toISOString(),
    queue: [],
    current: null,
    done: [],
    reverted: [],
    needsYou: [],
    events: []
  };
}

export function loadState(runsDir) {
  const file = stateFile(runsDir);
  if (!existsSync(file)) return null;
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  if (parsed.current !== undefined && parsed.current !== null) {
    parsed.current.of = parsed.current.of ?? STEPS_OF_ISSUE;
  }
  return parsed;
}

export function saveState(runsDir, state) {
  mkdirSync(runsDir, { recursive: true });
  const file = stateFile(runsDir);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  renameSync(tmp, file);
}

export function appendEvent(state, event) {
  state.events.push(event);
}

export function beginIssue(state, issue) {
  state.current = { issue, step: 1, of: STEPS_OF_ISSUE, branch: null, prNumber: null };
  state.queue = state.queue.filter((queued) => queued.key !== issue.key);
}

export function updateCurrent(state, patch) {
  if (state.current === null) throw new Error("no current issue");
  Object.assign(state.current, patch);
}

export function advanceStep(state) {
  if (state.current === null) throw new Error("no current issue");
  state.current.step += 1;
}

export function clearCurrent(state) {
  state.current = null;
}

export function recordDone(state, record) {
  state.done.push(record);
  clearCurrent(state);
}

export function recordReverted(state, record) {
  state.reverted.push(record);
  clearCurrent(state);
}

export function recordNeedsYou(state, record) {
  state.needsYou.push(record);
  clearCurrent(state);
}

export function resumeMarker(state) {
  if (state.current === null) return null;
  return `resumed from step ${state.current.step} of ${state.current.of}`;
}

export function applyResume(state) {
  const marker = resumeMarker(state);
  if (marker === null) return false;
  appendEvent(state, marker);
  return true;
}
