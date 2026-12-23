import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { postSummary } from "../lib/notify.js";

const AMP = "&" + "amp;";
const LT = "&" + "lt;";
const GT = "&" + "gt;";
const QUOT = "&" + "quot;";
const SQUOT = "&" + "#39;";
const HTML_ENTITIES = { "&": AMP, "<": LT, ">": GT, '"': QUOT, "'": SQUOT };

export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => HTML_ENTITIES[char]);
}

export function buildReportModel(state, endedAt = new Date().toISOString()) {
  const startMs = Date.parse(state.startedAt);
  const endMs = Date.parse(endedAt);
  const durationHours = Number.isFinite(startMs) && Number.isFinite(endMs)
    ? Math.max(0, (endMs - startMs) / 3_600_000)
    : 0;
  const fixed = state.needsYou ?? [];
  const reverted = state.reverted ?? [];
  const failures = [
    ...reverted.map((record) => `${issueLabel(record)}: ${record.reason ?? "gate failed"}`),
    ...(state.events ?? []).filter((event) => String(event).startsWith("error"))
  ];
  return {
    runId: state.runId,
    startedAt: state.startedAt,
    endedAt,
    durationHours,
    fixed,
    reverted,
    resumeEvents: (state.events ?? []).filter((event) => String(event).startsWith("resumed from step")),
    failures,
    pending: state.queue ?? []
  };
}

function issueLabel(record) {
  return typeof record.issue === "object" ? record.issue.key : String(record.issue);
}

function issueRow(record) {
  const issue = typeof record.issue === "object" ? record.issue : { key: record.issue, rule: "", file: "" };
  return {
    key: issue.key,
    rule: issue.rule ?? "",
    file: issue.file ?? "",
    prUrl: record.prUrl ?? "",
    reason: record.reason ?? "",
    gate: record.gate ?? ""
  };
}

export function renderMarkdown(model) {
  const lines = [];
  lines.push(`# Night crew report — ${model.runId}`);
  lines.push("");
  lines.push(`Run: ${model.startedAt} → ${model.endedAt} (${model.durationHours.toFixed(2)} h)`);
  lines.push(`Fixed (PR ready for you): ${model.fixed.length} | Reverted: ${model.reverted.length} | Still queued: ${model.pending.length}`);
  lines.push(`Resume events: ${model.resumeEvents.length}`);
  lines.push("");
  lines.push("| Issue | Rule | File | Status | PR | Gate |");
  lines.push("| --- | --- | --- | --- | --- | --- |");
  for (const record of model.fixed) {
    const row = issueRow(record);
    lines.push(`| ${row.key} | ${row.rule} | ${row.file} | fixed, needs you | ${row.prUrl} | OK |`);
  }
  for (const record of model.reverted) {
    const row = issueRow(record);
    lines.push(`| ${row.key} | ${row.rule} | ${row.file} | reverted | — | failed |`);
  }
  lines.push("");
  lines.push("## What went wrong");
  if (model.failures.length === 0) {
    lines.push("Nothing. No failures this run.");
  } else {
    for (const failure of model.failures) lines.push(`- ${failure}`);
  }
  lines.push("");
  if (model.resumeEvents.length > 0) {
    lines.push("## Resume events");
    for (const event of model.resumeEvents) lines.push(`- ${event}`);
    lines.push("");
  }
  return lines.join("\n");
}

function tableRows(model) {
  const row = (cells) => `<tr>${cells.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`;
  const rows = [];
  for (const record of model.fixed) {
    const parsed = issueRow(record);
    rows.push(row([parsed.key, parsed.rule, parsed.file, "fixed, needs you", parsed.prUrl, "OK"]));
  }
  for (const record of model.reverted) {
    const parsed = issueRow(record);
    rows.push(row([parsed.key, parsed.rule, parsed.file, "reverted", parsed.reason, "failed"]));
  }
  return rows.join("\n");
}

export function renderHtml(model) {
  const failures = model.failures.length === 0
    ? "<p>Nothing. No failures this run.</p>"
    : `<ul>${model.failures.map((failure) => `<li>${escapeHtml(failure)}</li>`).join("")}</ul>`;
  const resumes = model.resumeEvents.length === 0
    ? "<p>None.</p>"
    : `<ul>${model.resumeEvents.map((event) => `<li>${escapeHtml(event)}</li>`).join("")}</ul>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Night crew ${escapeHtml(model.runId)}</title>
<style>
body{font-family:system-ui,sans-serif;max-width:880px;margin:2rem auto;padding:0 1rem;color:#1b1f24}
h1{font-size:1.5rem} .cards{display:flex;gap:1rem;flex-wrap:wrap;margin:1rem 0}
.card{border:1px solid #d0d7de;border-radius:8px;padding:0.75rem 1.25rem;min-width:9rem}
.card b{display:block;font-size:1.6rem}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #d0d7de;padding:0.4rem 0.6rem;text-align:left;font-size:0.9rem}
</style></head><body>
<h1>Tech Debt Night Crew — ${escapeHtml(model.runId)}</h1>
<p>Run ${escapeHtml(model.startedAt)} to ${escapeHtml(model.endedAt)} (${model.durationHours.toFixed(2)} h). Resumes: ${model.resumeEvents.length}.</p>
<div class="cards">
<div class="card"><b>${model.fixed.length}</b>fixed (PR ready)</div>
<div class="card"><b>${model.reverted.length}</b>reverted</div>
<div class="card"><b>${model.pending.length}</b>still queued</div>
</div>
<table><thead><tr><th>Issue</th><th>Rule</th><th>File</th><th>Status</th><th>PR / reason</th><th>Gate</th></tr></thead>
<tbody>
${tableRows(model)}
</tbody></table>
<h2>What went wrong</h2>
${failures}
<h2>Resume events</h2>
${resumes}
</body></html>
`;
}

export function writeReports(reportDir, model) {
  mkdirSync(reportDir, { recursive: true });
  writeFileSync(join(reportDir, "latest.md"), renderMarkdown(model), "utf8");
  writeFileSync(join(reportDir, "report.html"), renderHtml(model), "utf8");
  return { markdown: join(reportDir, "latest.md"), html: join(reportDir, "report.html") };
}

export function summaryLine(model) {
  return `Night crew ${model.runId}: fixed ${model.fixed.length}, reverted ${model.reverted.length}, resumes ${model.resumeEvents.length}, ${model.durationHours.toFixed(1)}h`;
}

export async function notify({ webhookUrl, model, fetchFn = fetch }) {
  return postSummary({ webhookUrl, text: summaryLine(model), fetchFn });
}
