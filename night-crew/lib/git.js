import { spawnSync } from "node:child_process";

export class GitError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "GitError";
    this.code = code;
  }
}

export function git(repoDir, args) {
  const run = spawnSync("git", args, { cwd: repoDir, encoding: "utf8" });
  return { code: run.status, stdout: (run.stdout ?? "").trim(), stderr: (run.stderr ?? "").trim() };
}

export function requireGit(repoDir, args) {
  const result = git(repoDir, args);
  if (result.code !== 0) {
    throw new GitError(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`, result.code);
  }
  return result;
}

export function branchExists(repoDir, branch) {
  const result = git(repoDir, ["rev-parse", "--verify", `refs/heads/${branch}`]);
  return result.code === 0;
}

export function ensureBranch(repoDir, base, branch) {
  if (branchExists(repoDir, branch)) {
    requireGit(repoDir, ["checkout", branch]);
    return { reused: true };
  }
  requireGit(repoDir, ["checkout", base]);
  requireGit(repoDir, ["checkout", "-b", branch, base]);
  return { reused: false };
}

export function currentBranch(repoDir) {
  const result = requireGit(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return result.stdout;
}

export function checkout(repoDir, ref) {
  requireGit(repoDir, ["checkout", ref]);
}

export function changedFiles(repoDir, base) {
  const result = requireGit(repoDir, ["diff", "--name-status", base]);
  const lines = result.stdout.split("\n").filter((line) => line.length > 0);
  return lines.map((line) => {
    const [status, ...rest] = line.split("\t");
    return { status: status.trim(), path: rest.join("\t") };
  });
}

export function deletedTests(repoDir, base) {
  return changedFiles(repoDir, base).filter((entry) => entry.status.startsWith("D") && /test|spec|__tests__/i.test(entry.path));
}

export function diffText(repoDir, base) {
  const result = requireGit(repoDir, ["diff", base]);
  return result.stdout;
}

export function pushBranch(repoDir, branch, remote = "origin") {
  requireGit(repoDir, ["push", remote, branch]);
}

export function commitAll(repoDir, message) {
  const status = git(repoDir, ["status", "--porcelain"]);
  if (status.stdout.length === 0) return { committed: false };
  requireGit(repoDir, ["add", "-A"]);
  requireGit(repoDir, ["commit", "-m", message]);
  return { committed: true };
}

export function deleteBranch(repoDir, branch, remote = "origin") {
  git(repoDir, ["push", remote, "--delete", branch]);
  git(repoDir, ["branch", "-D", branch]);
}
