import { test } from "node:test";
import assert from "node:assert/strict";
import { stockDelta, inStock } from "../src/inventory.js";

test("stockDelta subtracts sold units from current stock", () => {
  assert.equal(stockDelta(10, 3), 7);
});

test("stockDelta returns the current count on bad input", () => {
  assert.equal(stockDelta(5, undefined), 5);
});

test("inStock is positive-only", () => {
  assert.equal(inStock(1), true);
  assert.equal(inStock(0), false);
});
