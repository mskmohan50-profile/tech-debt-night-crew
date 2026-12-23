import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export function isoNow() {
  return new Date().toISOString();
}

export function logPath(runsDir, runId) {
  return join(runsDir, `${runId}.log`);
}

export function log(runsDir, runId, message) {
  mkdirSync(runsDir, { recursive: true });
  appendFileSync(logPath(runsDir, runId), `[${isoNow()}] ${message}\n`, "utf8");
}

export function createRunLogger(runsDir, runId) {
  const emit = (tag, detail) => log(runsDir, runId, `${tag} ${detail}`);
  return {
    stepStart(step, issueKey) {
      emit("step-start", `step=${step} issue=${issueKey}`);
    },
    stepEnd(step, issueKey) {
      emit("step-end", `step=${step} issue=${issueKey}`);
    },
    error(step, issueKey, reason) {
      emit("error", `step=${step} issue=${issueKey} reason=${reason}`);
    },
    resume(step) {
      emit("resume", `resumed from step ${step} of 6`);
    },
    heartbeat(phase) {
      emit("heartbeat", phase);
    },
    info(message) {
      emit("info", message);
    }
  };
}
