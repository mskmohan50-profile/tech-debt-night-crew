/**
 * Reads runs/ and prints the proof of the overnight run: start time, end
 * time, total hours, number of steps, resume events. Exits with an error
 * if the run did not last six hours.
 */
import { readdirSync, readFileSync, existsSync, realpathSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const RUNS_DIR = join(SCRIPT_DIR, "..", "runs");

const TIMESTAMP = /\[(.+?)\]/;

export function summarizeLog(logText) {
  const lines = logText.split("\n").filter((line) => line.length > 0);
  const stamps = lines
    .map((line) => TIMESTAMP.exec(line)?.[1])
    .filter((stamp) => stamp !== undefined)
    .map((stamp) => Date.parse(stamp))
    .filter((time) => Number.isFinite(time));
  if (stamps.length === 0) return { start: null, end: null, hours: 0, steps: 0, resumes: 0 };
  const start = stamps[0];
  const end = stamps.at(-1);
  return {
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    hours: (end - start) / 3_600_000,
    steps: lines.filter((line) => line.includes("step-start")).length,
    resumes: lines.filter((line) => line.includes("resumed from step")).length
  };
}

export function summarizeRuns(runsDir = RUNS_DIR) {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir)
    .filter((name) => name.endsWith(".log"))
    .map((name) => {
      const summary = summarizeLog(readFileSync(join(runsDir, name), "utf8"));
      return { run: name.replace(/\.log$/, ""), ...summary };
    });
}

export function verify(runs = summarizeRuns()) {
  const totalHours = runs.reduce((sum, run) => sum + run.hours, 0);
  const steps = runs.reduce((sum, run) => sum + run.steps, 0);
  const resumes = runs.reduce((sum, run) => sum + run.resumes, 0);
  const ok = totalHours >= 6;
  return { runs, totalHours, steps, resumes, ok };
}

export function printReport(result) {
  for (const run of result.runs) {
    console.log(`run ${run.run}`);
    console.log(`  start: ${run.start ?? "n/a"}`);
    console.log(`  end:   ${run.end ?? "n/a"}`);
    console.log(`  hours: ${run.hours.toFixed(2)}`);
    console.log(`  steps: ${run.steps}`);
    console.log(`  resumes: ${run.resumes}`);
  }
  console.log(`total hours: ${result.totalHours.toFixed(2)}`);
  console.log(`total steps: ${result.steps}`);
  console.log(`resume events: ${result.resumes}`);
  return result;
}

export function main(runsDir = RUNS_DIR) {
  const result = printReport(verify(summarizeRuns(runsDir)));
  if (!result.ok) {
    console.error("FAIL: total run time under 6 hours");
    process.exitCode = 1;
  }
}

function invokedDirectly() {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}
if (invokedDirectly()) main();
