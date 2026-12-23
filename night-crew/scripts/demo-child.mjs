/**
 * The crew process that demo-kill.js starts, kills and restarts.
 * It runs the real runCrew() against a demo runs dir, with demo deps:
 * the steps do no network work, and step 4 sits in flight long enough
 * for the parent to land a SIGKILL mid-step.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCrew } from "../crew.js";

const DEMO_ISSUE = {
  key: "DEMO-1",
  rule: "javascript:S1488",
  file: "src/demo.js",
  line: 7,
  message: "unused variable",
  severity: "MINOR",
  type: "CODE_SMELL"
};

function demoDeps() {
  return {
    scout: async (state) => {
      const settled = state.needsYou.length + state.reverted.length + state.done.length;
      if (settled === 0 && state.queue.length === 0) state.queue.push(DEMO_ISSUE);
    },
    step1: async () => {},
    step2: async () => ({ ok: true }),
    step3: async () => ({ ok: true, output: "demo tests pass" }),
    step4: async () => {
      await new Promise((resolve) => setTimeout(resolve, 30_000));
      return { number: 101, url: "https://github.com/demo/target-app/pull/101", reused: false };
    },
    step5: async () => ({ status: "OK", failure: null }),
    finalize: async () => ({ outcome: "ready" }),
    onFailure: async () => {}
  };
}

const runsDir = process.env.DEMO_RUNS_DIR
  ?? mkdtempSync(join(tmpdir(), "nightcrew-demo-"));
const state = await runCrew({ runsDir, deps: demoDeps(), env: { targetRepoDir: ".", baseBranch: "main", maxIssues: 1 } });
const resume = state.events.filter((event) => String(event).startsWith("resumed from step")).at(-1);
console.log(resume ?? "no resume needed");
