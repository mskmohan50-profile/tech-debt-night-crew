import { ensureBranch, changedFiles, deletedTests, diffText, currentBranch, commitAll } from "../lib/git.js";
import { runTirion, tirionTimeoutMs } from "../lib/tirion.js";

export const FIX_INSTRUCTION =
  "Fix only this issue, keep behavior identical, add or adjust a test, do not touch other files";
export const MAX_CHANGED_FILES = 3;

export function branchName(issueKey) {
  return `fix/${issueKey}`;
}

export function buildTask(issue) {
  return [
    `SonarQube issue ${issue.key}`,
    `Rule: ${issue.rule}`,
    `File: ${issue.file}`,
    `Line: ${issue.line}`,
    `Sonar message: ${issue.message}`,
    FIX_INSTRUCTION
  ].join("\n");
}

export function reviewDiff(repoDir, base) {
  const files = changedFiles(repoDir, base);
  const deleted = deletedTests(repoDir, base);
  const rejected = files.length > MAX_CHANGED_FILES
    ? `too many files changed (${files.length})`
    : deleted.length > 0
      ? `test file deleted (${deleted.map((entry) => entry.path).join(", ")})`
      : null;
  return { files, deleted, rejected, diff: diffText(repoDir, base) };
}

/**
 * Idempotent fix step: reuse the branch if it exists, run Tirion headless,
 * commit whatever changed, and auto-reject diffs that break the guardrails.
 */
export async function fixIssue({ issue, repoDir, base = "main", timeoutMs, runner }) {
  const branch = branchName(issue.key);
  const branchInfo = ensureBranch(repoDir, base, branch);
  const afterTirion = currentBranch(repoDir) === branch;
  if (!afterTirion) {
    return { ok: false, branch, reason: `checkout left ${currentBranch(repoDir)}`, diff: "" };
  }
  const outcome = await runTirion({
    task: buildTask(issue),
    repoDir,
    timeoutMs: timeoutMs ?? tirionTimeoutMs(),
    runner
  });
  if (!outcome.ok) {
    return { ok: false, branch, reason: `tirion ${outcome.timedOut ? "timed out" : `exited ${outcome.exitCode}`}`, diff: "" };
  }
  commitAll(repoDir, `night-crew: fix ${issue.key} (${issue.rule})`);
  const review = reviewDiff(repoDir, base);
  if (review.rejected !== null) {
    return { ok: false, branch, reason: `auto-rejected: ${review.rejected}`, diff: review.diff };
  }
  return { ok: true, branch, reused: branchInfo.reused, files: review.files, diff: review.diff };
}
