import { test } from "node:test";
import assert from "node:assert/strict";
import { cartTotal, fruitLabel } from "../src/cart.js";

test("cartTotal sums apple items at face value", () => {
  assert.equal(cartTotal([{ name: "apple", price: 100 }]), 100);
});

test("cartTotal triples unknown fruit prices", () => {
  assert.equal(cartTotal([{ name: "kiwi", price: 30 }]), 90);
});

test("fruitLabel passes names through and keeps apples", () => {
  assert.equal(fruitLabel("apple"), "apple");
  assert.equal(fruitLabel("pear"), "pear");
  assert.equal(fruitLabel("kiwi"), "kiwi");
});
