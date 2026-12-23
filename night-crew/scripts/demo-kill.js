/**
 * The pull-the-plug demo: start the crew, SIGKILL it while an issue sits at
 * step 4, restart it, and print the resume marker so it can be shown live.
 *
 * Usage: node scripts/demo-kill.js
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { realpathSync } from "node:fs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const CHILD = join(SCRIPT_DIR, "demo-child.mjs");
const POLL_MS = 150;
const POLL_TIMEOUT_MS = 45_000;
const EXIT_TIMEOUT_MS = 45_000;

function readState(runsDir) {
  const file = join(runsDir, "state.json");
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null; // torn read: the writer may be mid-rename
  }
}

function currentStep(state) {
  return state?.current?.step ?? 0;
}

async function waitForStep(child, runsDir, step) {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const state = readState(runsDir);
    if (currentStep(state) >= step && state.current !== null) return state;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`demo child never reached step ${step}`);
}

function startChild(runsDir) {
  const child = spawn(process.execPath, [CHILD], {
    env: { ...process.env, DEMO_RUNS_DIR: runsDir },
    stdio: ["ignore", "inherit", "inherit"]
  });
  return child;
}

function waitForExit(child) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), EXIT_TIMEOUT_MS);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolve(signal ?? code);
    });
  });
}

export async function main() {
  const runsDir = mkdtempSync(join(tmpdir(), "nightcrew-demo-run-"));
  mkdirSync(runsDir, { recursive: true });
  console.log(`demo: runs dir ${runsDir}`);
  try {
    console.log("demo: starting crew (first life)");
    const child = startChild(runsDir);
    const state = await waitForStep(child, runsDir, 4);
    console.log(`demo: issue ${state.current.issue.key} is at step ${state.current.step} of 6 — killing process (pid ${child.pid})`);
    child.kill("SIGKILL");
    const how = await waitForExit(child);
    console.log(`demo: crew died with ${String(how)}; nothing after step ${state.current.step} ran`);

    console.log("demo: restarting crew (second life)");
    const restart = startChild(runsDir);
    const exit = await waitForExit(restart);
    if (exit !== 0) throw new Error(`restart exited with ${String(exit)}`);

    const final = readState(runsDir);
    const marker = (final?.events ?? []).filter((event) => String(event).startsWith("resumed from step")).at(-1);
    if (marker === undefined) throw new Error("restart did not record a resume event");
    console.log(`demo: ${marker}`);
    console.log(`demo: settled issues: ${final.needsYou.length} ready for you, ${final.reverted.length} reverted`);
    console.log("demo complete");
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
  }
}

function invokedDirectly() {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}
if (invokedDirectly()) {
  main().catch((error) => {
    console.error(`demo-kill failed: ${String(error?.message ?? error)}`);
    process.exitCode = 1;
  });
}
