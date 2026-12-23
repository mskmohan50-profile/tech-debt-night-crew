import { spawn } from "node:child_process";
import { pushBranch, deleteBranch } from "../lib/git.js";
import { pollProjectStatus, gateFailures } from "../lib/sonar.js";
import {
  findOpenPrForBranch, createDraftPr, markReady, addLabel, closePr, deleteBranchRef
} from "../lib/github.js";

export const NEEDS_YOU_LABEL = "night-crew: needs you";
export const GATE_POLL_MAX_MS = 15 * 60 * 1000;

export function runLocalTests(repoDir, { testCommand = ["npm", "test"] } = {}) {
  return new Promise((resolve) => {
    const child = spawn(testCommand[0], testCommand.slice(1), { cwd: repoDir, shell: true });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("error", (error) => resolve({ ok: false, output: String(error.message) }));
    child.on("close", (code) => resolve({ ok: code === 0, output }));
  });
}

/**
 * Idempotent push + draft PR: reuse an open PR for the branch if one exists.
 */
export async function pushAndDraftPr({ githubConfig, branch, title, body }) {
  pushBranch(githubConfig.repoDir, branch);
  const existing = await findOpenPrForBranch({ ...githubConfig, branch });
  if (existing !== null) {
    return { number: existing.number, url: existing.url, reused: true };
  }
  const pull = await createDraftPr({ ...githubConfig, branch, title, body });
  return { number: pull.number, url: pull.url, reused: false };
}

export async function waitForGate({ sonarConfig, prNumber, fetchFn = fetch, maxMs = GATE_POLL_MAX_MS }) {
  return pollProjectStatus({
    host: sonarConfig.host,
    token: sonarConfig.token,
    projectKey: sonarConfig.projectKey,
    pullRequest: prNumber,
    fetchFn,
    maxMs
  });
}

export function gateReason(gate, retried = false) {
  if (gate.status === "TIMEOUT") {
    return retried ? "gate did not finish in 15 minutes after retry" : "gate did not finish in 15 minutes";
  }
  return gateFailures(gate);
}

/**
 * Step 5: wait for the PR quality gate. On a failure, hand the reason back to
 * `retryFix` (Tirion's one retry), push again and re-poll once. Returns the
 * final gate result; finalizing is step 6's job.
 */
export async function gateWithRetry({ branch, prNumber, sonarConfig, repoDir, retryFix = null, fetchFn = fetch }) {
  const gate = await waitForGate({ sonarConfig, prNumber, fetchFn });
  if (gate.status === "OK") return { gate, retried: false };
  if (retryFix === null || retryFix === undefined) return { gate, retried: false };
  await retryFix(gateReason(gate));
  pushBranch(repoDir, branch);
  const retryGate = await waitForGate({ sonarConfig, prNumber, fetchFn });
  return { gate: retryGate, retried: true };
}

export async function finalizeReady({ githubConfig, prNumber }) {
  await markReady({ ...githubConfig, number: prNumber });
  await addLabel({ ...githubConfig, number: prNumber, label: NEEDS_YOU_LABEL });
}

/**
 * Step 6 on failure: close the PR, drop the branch locally and on the remote,
 * and return the reason so the issue can be recorded as reverted.
 */
export async function revertAfterGateFailure({ githubConfig, branch, prNumber, reason }) {
  const notes = [];
  if (prNumber !== null && prNumber !== undefined) {
    try {
      await closePr({ ...githubConfig, number: prNumber });
    } catch (error) {
      notes.push(`close PR failed: ${String(error?.message ?? error)}`);
    }
  }
  try {
    await deleteBranchRef({ ...githubConfig, branch });
    deleteBranch(githubConfig.repoDir, branch);
  } catch (error) {
    notes.push(`delete branch failed: ${String(error?.message ?? error)}`);
  }
  return notes.length > 0 ? `${reason} (${notes.join("; ")})` : reason;
}
