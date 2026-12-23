import { test } from "node:test";
import assert from "node:assert/strict";
import { applyDiscounts, customerTier } from "../src/pricing.js";

test("long-standing vip customers get the deep discount plus the bonus", () => {
  const customer = { isVip: true, years: 6 };
  assert.equal(applyDiscounts({ total: 600 }, customer), 455);
});

test("newer vip customers get the smaller discount", () => {
  const customer = { isVip: true, years: 3 };
  assert.equal(applyDiscounts({ total: 300 }, customer), 285);
});

test("regular customers get the big-cart discount", () => {
  assert.equal(applyDiscounts({ total: 1200 }, { isVip: false, years: 1 }), 1140);
});

test("small carts for regular customers stay full price", () => {
  assert.equal(applyDiscounts({ total: 100 }, { isVip: false, years: 1 }), 100);
});

test("customerTier classifies customers", () => {
  assert.equal(customerTier({ isVip: true, years: 0 }), "vip");
  assert.equal(customerTier({ isVip: true, tier: "vip" }, {}), "vip");
  assert.equal(customerTier({ isVip: false, years: 4 }), "loyal");
  assert.equal(customerTier({ isVip: false, years: 1 }), "standard");
});
