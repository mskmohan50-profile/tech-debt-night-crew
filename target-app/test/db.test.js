import { test } from "node:test";
import assert from "node:assert/strict";
import { findUserQuery, findOrdersQuery } from "../src/db.js";

test("findUserQuery builds the lookup for a username", () => {
  assert.equal(findUserQuery("ada"), "SELECT * FROM users WHERE name = 'ada'");
});

test("findOrdersQuery builds the lookup for a user id", () => {
  assert.equal(findOrdersQuery(7), "SELECT * FROM orders WHERE user_id = 7");
});
