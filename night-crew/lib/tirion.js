import { CommandSubagentRunner, LocalSandbox, createShellSubagentProfile } from "@future-agi/omega-core";
import { InMemoryTraceSink } from "@future-agi/omega-core";

export const DEFAULT_TIRION_TIMEOUT_MS = 300000;

export function tirionTimeoutMs(env = process.env) {
  const raw = env.TIRION_TIMEOUT_MS;
  if (raw === undefined || raw === "") return DEFAULT_TIRION_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIRION_TIMEOUT_MS;
  return parsed;
}

export function tirionProfile({ task, timeoutMs }) {
  return createShellSubagentProfile({
    id: "tirion-fixer",
    name: "Tirion coding agent",
    command: "tirion",
    args: ["--prompt", task],
    env: {},
    timeoutMs
  });
}

export function sandboxFor(root) {
  return new LocalSandbox({ mode: "local", root, inheritEnv: false });
}

export async function runTirion({ task, repoDir, timeoutMs = DEFAULT_TIRION_TIMEOUT_MS, runner = new CommandSubagentRunner() }) {
  const trace = new InMemoryTraceSink();
  const profile = tirionProfile({ task, timeoutMs });
  const result = await runner.run({
    task,
    profile,
    sandbox: sandboxFor(repoDir),
    trace,
    parent: { agentId: "fixer" }
  });
  return {
    ok: result.exitCode === 0 && !result.timedOut && !result.cancelled,
    exitCode: result.exitCode,
    timedOut: result.timedOut === true,
    cancelled: result.cancelled === true,
    stdout: result.stdout,
    stderr: result.stderr,
    status: result.status,
    traceEvents: trace.events
  };
}
