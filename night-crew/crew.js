/**
 * The night crew: four Omega agents wired as an Omega app, one crew per run.
 *
 * The agents are declared with the real Omega API (`agent()` + `createOmega()` +
 * `defineCrew()` from @future-agi/omega-core). Each agent carries one tool that
 * runs its phase against the checkpointed run state, so the crew's behavior is
 * deterministic and testable (the built-in echo model drives the conversation;
 * the tools do the work — the pattern cookbook 52 uses for CLI workers).
 *
 * Every step is checkpointed to runs/state.json (temp file + rename), so a
 * SIGKILL mid-run resumes at the same step on restart. Tirion is the only
 * thing that writes code in the target repo.
 */
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { agent, createOmega, defineCrew, tool } from "@future-agi/omega-core";
import * as checkpoint from "./lib/checkpoint.js";
import { createRunLogger } from "./lib/log.js";
import { scoutRun, maxIssuesPerNight } from "./agents/scout.js";
import { fixIssue, branchName, buildTask } from "./agents/fixer.js";
import { ensureBranch } from "./lib/git.js";
import { runLocalTests, pushAndDraftPr, gateWithRetry, gateReason, finalizeReady, revertAfterGateFailure } from "./agents/gatekeeper.js";
import { buildReportModel, writeReports } from "./agents/reporter.js";
import { tirionTimeoutMs } from "./lib/tirion.js";

export const ROOT = dirname(fileURLToPath(import.meta.url));
export const RUNS_DIR = join(ROOT, "runs");
export const REPORT_DIR = join(ROOT, "report");
export const CREW_IDS = ["scout", "fixer", "gatekeeper", "reporter"];

export function readEnv() {
  const env = process.env;
  return {
    sonarHost: env.SONAR_HOST ?? "https://sonarcloud.io",
    sonarToken: env.SONAR_TOKEN ?? "",
    targetSonarKey: env.TARGET_SONAR_KEY ?? "",
    githubToken: env.GITHUB_TOKEN ?? "",
    githubOwner: env.TARGET_GITHUB_OWNER ?? "",
    githubRepo: env.TARGET_GITHUB_REPO ?? "",
    targetRepoDir: env.TARGET_REPO_DIR ?? join(dirname(ROOT), "target-app"),
    baseBranch: env.TARGET_BASE_BRANCH ?? "main",
    webhookUrl: env.NOTIFY_WEBHOOK_URL ?? "",
    maxIssues: maxIssuesPerNight(env)
  };
}

/** Idempotent step definitions, so a resume can re-run any step safely. */
export function buildDeps({ env, fetchFn = fetch, tirionRunner = null, log }) {
  const githubConfig = {
    owner: env.githubOwner,
    repo: env.githubRepo,
    token: env.githubToken,
    repoDir: env.targetRepoDir,
    fetchFn
  };
  const sonarConfig = {
    host: env.sonarHost,
    token: env.sonarToken,
    projectKey: env.targetSonarKey,
    fetchFn
  };
  const repoDir = env.targetRepoDir;
  const base = env.baseBranch;
  const tirionFix = (issue) => fixIssue({ issue, repoDir, base, runner: tirionRunner });
  return {
    repoDir,
    base,
    githubConfig,
    sonarConfig,
    scout: async (state) => {
      state.queue = await scoutRun({
        sonarConfig, state, describeFile: () => ({}), limit: env.maxIssues, fetchFn
      });
      log.info(`scout queued ${state.queue.length} issues`);
    },
    step1: (issue) => ensureBranch(repoDir, base, branchName(issue.key)),
    step2: tirionFix,
    step3: () => runLocalTests(repoDir),
    step4: ({ issue, branch }) => pushAndDraftPr({
      githubConfig,
      branch,
      title: `night-crew: fix ${issue.key} (${issue.rule})`,
      body: `Fixes SonarQube issue ${issue.key}\n\n${buildTask(issue)}`
    }),
    step5: ({ issue, branch, prNumber }) => gateStep({
      issue, branch, prNumber, sonarConfig, repoDir, retry: tirionFix, fetchFn, log
    }),
    finalize: ({ issue, branch, prNumber, gateStatus, gateFailure }) => finalizeStep({
      githubConfig, issue, branch, prNumber, gateStatus, gateFailure
    }),
    onFailure: async (state, { issue, branch, prNumber, reason }) => {
      const fullReason = await safeRevert({ githubConfig, branch, prNumber, reason });
      checkpoint.recordReverted(state, { issue, reason: fullReason, gate: "failed", prNumber });
    }
  };
}

/** Step 5: wait for the PR quality gate; one Tirion retry on failure. */
async function gateStep({ issue, branch, prNumber, sonarConfig, repoDir, retry, fetchFn, log }) {
  const { gate, retried } = await gateWithRetry({
    branch, prNumber, sonarConfig, repoDir,
    retryFix: async (reason) => {
      log.info(`retrying ${issue.key} after gate failure: ${reason}`);
      await retry(issue);
    },
    fetchFn
  });
  return gate.status === "OK"
    ? { status: "OK", failure: null }
    : { status: gate.status, failure: gateReason(gate, retried) };
}

/** Step 6: mark the PR ready (gate OK) or revert the whole attempt. */
async function finalizeStep({ githubConfig, issue, branch, prNumber, gateStatus, gateFailure }) {
  if (gateStatus === "OK") {
    await finalizeReady({ githubConfig, prNumber });
    return { outcome: "ready" };
  }
  const reason = await revertAfterGateFailure({
    githubConfig, branch, prNumber, reason: gateFailure ?? "quality gate failed"
  });
  return { outcome: "reverted", reason };
}

async function safeRevert({ githubConfig, branch, prNumber, reason }) {
  try {
    return await revertAfterGateFailure({ githubConfig, branch, prNumber, reason });
  } catch (error) {
    return `${reason} (cleanup failed: ${String(error?.message ?? error)})`;
  }
}

/**
 * The step engine: run steps `fromStep`..6 for one issue, saving state at
 * every transition (enter a step, finish a step). `current.step` is the step
 * in progress, so a kill mid-step resumes at that step; every step is
 * idempotent, so re-running it after a crash is safe.
 */
export async function runSteps({ state, issue, fromStep, deps, logger, save }) {
  const branch = branchName(issue.key);
  for (let step = fromStep; step <= 6; step += 1) {
    checkpoint.updateCurrent(state, { step });
    save(state);
    logger.stepStart(step, issue.key);
    try {
      await runOneStep({ state, issue, branch, step, deps });
      save(state);
      logger.stepEnd(step, issue.key);
    } catch (error) {
      const reason = String(error?.message ?? error);
      logger.error(step, issue.key, reason);
      checkpoint.appendEvent(state, `error step=${step} issue=${issue.key} reason=${reason}`);
      await deps.onFailure(state, { issue, branch, prNumber: state.current?.prNumber ?? null, reason });
      save(state);
      return { ok: false, step, reason };
    }
  }
  return { ok: true, step: 6 };
}

async function runOneStep({ state, issue, branch, step, deps }) {
  if (step === 1) {
    await deps.step1(issue);
  } else if (step === 2) {
    const fix = await deps.step2(issue);
    if (!fix.ok) throw new Error(fix.reason);
  } else if (step === 3) {
    const tests = await deps.step3();
    if (!tests.ok) throw new Error(`local tests failed:\n${tests.output.slice(-2000)}`);
  } else if (step === 4) {
    const pull = await deps.step4({ issue, branch });
    checkpoint.updateCurrent(state, { prNumber: pull.number, prUrl: pull.url });
  } else if (step === 5) {
    const gate = await deps.step5({ issue, branch, prNumber: state.current.prNumber });
    checkpoint.updateCurrent(state, { gateStatus: gate.status, gateFailure: gate.failure });
  } else {
    const current = state.current;
    const outcome = await deps.finalize({
      issue, branch, prNumber: current.prNumber,
      gateStatus: current.gateStatus, gateFailure: current.gateFailure
    });
    if (outcome.outcome === "ready") {
      checkpoint.recordNeedsYou(state, { issue, prUrl: current.prUrl, gate: "OK", prNumber: current.prNumber });
    } else {
      checkpoint.recordReverted(state, { issue, reason: outcome.reason, gate: "failed", prNumber: current.prNumber });
    }
  }
}

/**
 * Resume-on-start: load state, resume the current issue at its saved step,
 * then process the rest of the queue. Returns the final state.
 */
export async function runCrew({ runsDir = RUNS_DIR, env = readEnv(), logger = null, fetchFn = fetch, tirionRunner = null, deps = null, issueBudget = null } = {}) {
  const existing = checkpoint.loadState(runsDir);
  const state = existing ?? checkpoint.emptyState(randomUUID());
  const log = logger ?? createRunLogger(runsDir, state.runId);
  checkpoint.saveState(runsDir, state);

  if (checkpoint.applyResume(state)) {
    log.resume(state.current.step);
    checkpoint.saveState(runsDir, state);
  }

  const crewDeps = deps ?? buildDeps({ env, fetchFn, tirionRunner, log });
  const save = (next) => checkpoint.saveState(runsDir, next);

  if (state.current !== null) {
    const issue = state.current.issue;
    const fromStep = state.current.step;
    await runSteps({ state, issue, fromStep, deps: crewDeps, logger: log, save });
  }

  await crewDeps.scout(state);
  save(state);

  let processed = 0;
  while (state.queue.length > 0 && (issueBudget === null || processed < issueBudget)) {
    const issue = state.queue[0];
    checkpoint.beginIssue(state, issue);
    checkpoint.updateCurrent(state, { branch: branchName(issue.key), step: 1 });
    save(state);
    await runSteps({ state, issue, fromStep: 1, deps: crewDeps, logger: log, save });
    processed += 1;
  }
  return state;
}

function findIssue(state, issueKey) {
  return state.queue.find((queued) => queued.key === issueKey) ?? state.current?.issue ?? null;
}

/**
 * The Omega wiring: four agents, one crew. Each agent carries the tool that
 * runs its phase (scout queues, fixer runs steps 1-3, gatekeeper 4-6,
 * reporter writes the report), all against the checkpointed run state.
 */
export function buildOmegaCrew({ env = readEnv(), fetchFn = fetch, tirionRunner = null, state, save, log, reportDir = REPORT_DIR } = {}) {
  const deps = buildDeps({ env, fetchFn, tirionRunner, log: log ?? { info: () => {} } });
  const persist = save ?? (() => {});

  const phaseTool = (name, description, inputSchema, execute) => tool({
    name,
    description,
    inputSchema,
    execute: async (input) => execute(input)
  });

  const scoutTool = phaseTool(
    "scout_step",
    "Queue tonight's safe SonarQube issues.",
    {},
    async () => {
      await deps.scout(state);
      persist(state);
      return { queued: state.queue.length };
    }
  );
  const fixerTool = phaseTool(
    "fixer_step",
    "Branch and fix one issue with Tirion, then run local tests (steps 1-3).",
    { issueKey: "string" },
    async ({ issueKey }) => {
      const issue = findIssue(state, issueKey);
      if (issue === null) return { ok: false, reason: `unknown issue ${issueKey}` };
      if (state.current?.issue?.key !== issue.key) {
        checkpoint.beginIssue(state, issue);
      }
      const result = await runSteps({ state, issue, fromStep: state.current.step, deps, logger: silentLogger, save: persist });
      persist(state);
      return result;
    }
  );
  const gatekeeperTool = phaseTool(
    "gatekeeper_step",
    "Push the draft PR, wait for the gate, finalize (steps 4-6).",
    { issueKey: "string" },
    async ({ issueKey }) => {
      const issue = findIssue(state, issueKey);
      if (issue === null) return { ok: false, reason: `unknown issue ${issueKey}` };
      const fromStep = state.current !== null ? Math.max(4, state.current.step) : 4;
      const result = await runSteps({ state, issue, fromStep, deps, logger: silentLogger, save: persist });
      persist(state);
      return result;
    }
  );
  const reporterTool = phaseTool(
    "reporter_step",
    "Write the morning report files.",
    {},
    async () => {
      const model = buildReportModel(state);
      const paths = writeReports(reportDir, model);
      return { markdown: paths.markdown, html: paths.html };
    }
  );

  const scout = agent({ id: "scout", name: "Scout", instructions: "You read open SonarQube issues and queue the safe ones. Call scout_step.", tools: [scoutTool] });
  const fixer = agent({ id: "fixer", name: "Fixer", instructions: "You branch and have Tirion fix one SonarQube issue. Call fixer_step.", tools: [fixerTool] });
  const gatekeeper = agent({ id: "gatekeeper", name: "Gatekeeper", instructions: "You gate the pull request on the SonarQube quality gate. Call gatekeeper_step.", tools: [gatekeeperTool] });
  const reporter = agent({ id: "reporter", name: "Reporter", instructions: "You write the honest morning report. Call reporter_step.", tools: [reporterTool] });

  const app = createOmega({ agents: [scout, fixer, gatekeeper, reporter] });

  const crew = defineCrew({
    app,
    tasks: [
      { id: "scout-issues", agent: "scout", description: "Queue tonight's SonarQube issues.", expectedOutput: "The queued issue keys." },
      { id: "fix-issues", agent: "fixer", description: "Fix every queued issue with Tirion.", expectedOutput: "Which issues were fixed." },
      { id: "gate-issues", agent: "gatekeeper", description: "Push draft PRs and wait for the quality gate.", expectedOutput: "Which PRs passed the gate." },
      { id: "report-run", agent: "reporter", description: "Write the honest morning report.", expectedOutput: "The report path." }
    ]
  });

  return { app, crew, deps, tools: { scoutTool, fixerTool, gatekeeperTool, reporterTool } };
}

const silentLogger = {
  stepStart: () => {},
  stepEnd: () => {},
  error: () => {},
  resume: () => {},
  heartbeat: () => {},
  info: () => {}
};
