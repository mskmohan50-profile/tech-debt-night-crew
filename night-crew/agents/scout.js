import { fetchOpenIssues } from "../lib/sonar.js";

export const DEFAULT_MAX_ISSUES_PER_NIGHT = 15;

export function maxIssuesPerNight(env = process.env) {
  const raw = env.MAX_ISSUES_PER_NIGHT;
  const parsed = Number(raw);
  return raw === undefined || raw === "" || !Number.isFinite(parsed) || parsed <= 0
    ? DEFAULT_MAX_ISSUES_PER_NIGHT
    : Math.floor(parsed);
}

/**
 * Score one issue. Higher is better.
 * - BLOCKER severities and security hotspots are pushed to the back (-100).
 * - Files over 300 lines are deprioritized (-25).
 * - Files that have a test file get +15; issues with a concrete line get +10.
 */
export function scoreIssue(issue, fileMeta = {}) {
  let score = 50;
  if (issue.severity === "BLOCKER" || issue.type === "SECURITY_HOTSPOT") score -= 100;
  if ((fileMeta.lineCount ?? 0) > 300) score -= 25;
  if (fileMeta.hasTest === true) score += 15;
  if ((issue.line ?? 0) > 0) score += 10;
  return score;
}

export function alreadyHandled(state, issueKey) {
  const done = state.done.some((record) => record.issue?.key === issueKey || record.issue === issueKey);
  const reverted = state.reverted.some((record) => record.issue?.key === issueKey || record.issue === issueKey);
  const queued = state.queue.some((queued) => queued.key === issueKey);
  return done || reverted || queued;
}

/**
 * Build tonight's queue from raw Sonar issues.
 * `describeFile(issue)` returns { lineCount, hasTest } for the issue's component,
 * so callers can read the target checkout or stub it in tests.
 */
export function buildQueue({ issues, state, describeFile = () => ({}), limit = DEFAULT_MAX_ISSUES_PER_NIGHT }) {
  return issues
    .filter((issue) => !alreadyHandled(state, issue.key))
    .map((issue) => ({ issue, score: scoreIssue(issue, describeFile(issue)) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.issue);
}

export async function scoutRun({ sonarConfig, state, describeFile, limit, fetchFn = fetch }) {
  const issues = await fetchOpenIssues({ ...sonarConfig, fetchFn });
  const queue = buildQueue({
    issues,
    state,
    describeFile,
    limit: limit ?? maxIssuesPerNight()
  });
  state.queue = queue;
  return queue;
}
