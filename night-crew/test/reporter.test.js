import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  buildReportModel, escapeHtml, renderHtml, renderMarkdown, summaryLine, writeReports
} from "../agents/reporter.js";

test("reporter escapes HTML and builds an honest report model", () => {
  assert.equal(escapeHtml(`&<>"'`), "&amp;&lt;&gt;&quot;&#39;");
  assert.equal(escapeHtml(42), "42");

  const empty = buildReportModel({ runId: "empty", startedAt: "invalid" }, "also-invalid");
  assert.equal(empty.durationHours, 0);
  assert.deepEqual(empty.failures, []);
  assert.deepEqual(empty.resumeEvents, []);

  const model = buildReportModel({
    runId: "night-1",
    startedAt: "2026-12-22T22:00:00.000Z",
    needsYou: [{ issue: { key: "AX<&", rule: "js:S1", file: "src/<unsafe>.js" }, prUrl: "https://example.test/pr" }],
    reverted: [{ issue: "AX2", reason: "quality gate failed <threshold>" }],
    queue: [{ key: "AX3" }],
    events: ["resumed from step 4 of 6", "error step=5 issue=AX2"]
  }, "2026-12-23T04:00:00.000Z");
  assert.equal(model.durationHours, 6);
  assert.equal(model.fixed.length, 1);
  assert.equal(model.reverted.length, 1);
  assert.equal(model.pending.length, 1);
  assert.equal(model.resumeEvents.length, 1);
  assert.equal(model.failures.length, 2);
  assert.match(summaryLine(model), /fixed 1, reverted 1, resumes 1/);
  assert.match(renderMarkdown(model), /AX<&/);
  assert.match(renderHtml(model), /AX&lt;&amp;/);
  assert.match(renderHtml(model), /quality gate failed &lt;threshold&gt;/);
});

test("reporter writes both report formats to the requested directory", () => {
  const reportDir = mkdtempSync(join(tmpdir(), "nightcrew-report-"));
  try {
    const model = buildReportModel({
      runId: "night-2",
      startedAt: "2026-12-22T22:00:00.000Z",
      needsYou: [],
      reverted: [],
      queue: [],
      events: []
    }, "2026-12-23T04:00:00.000Z");
    const files = writeReports(reportDir, model);
    assert.match(readFileSync(files.markdown, "utf8"), /Nothing\. No failures this run\./);
    assert.match(readFileSync(files.html, "utf8"), /<h2>Resume events<\/h2>\s*<p>None\.<\/p>/);
    assert.equal(files.markdown, join(reportDir, "latest.md"));
    assert.equal(files.html, join(reportDir, "report.html"));
  } finally {
    rmSync(reportDir, { recursive: true, force: true });
  }
});
