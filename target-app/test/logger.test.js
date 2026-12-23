import { test } from "node:test";
import assert from "node:assert/strict";
import { logEvent, safeLength } from "../src/logger.js";

test("logEvent returns the event it logs", () => {
  assert.equal(logEvent("checkout"), "checkout");
});

test("safeLength measures text", () => {
  assert.equal(safeLength("abc"), 3);
});

test("safeLength falls back to zero on bad input", () => {
  assert.equal(safeLength(null), 0);
});
