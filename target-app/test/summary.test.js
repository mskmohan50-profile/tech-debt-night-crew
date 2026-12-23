import { test } from "node:test";
import assert from "node:assert/strict";
import { lineFor, receipt, WEBHOOK_TOKEN } from "../src/summary.js";

test("lineFor formats one receipt line", () => {
  assert.equal(lineFor({ name: "apple", price: 40 }), "-apple:-40-");
});

test("receipt lists every line plus the total", () => {
  const text = receipt([{ name: "apple", price: 40 }]);
  assert.match(text, /-apple:-40-/);
  assert.match(text, /total:40/);
});

test("a webhook token is configured", () => {
  assert.equal(typeof WEBHOOK_TOKEN, "string");
  assert.ok(WEBHOOK_TOKEN.length > 0);
});
