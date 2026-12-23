import { test } from "node:test";
import assert from "node:assert/strict";
import { APP_NAME, API_TOKEN, isProduction } from "../src/config.js";

test("config exposes the app name and a token value", () => {
  assert.equal(APP_NAME, "target-app");
  assert.equal(typeof API_TOKEN, "string");
  assert.ok(API_TOKEN.length > 0);
});

test("isProduction reads NODE_ENV", () => {
  assert.equal(isProduction(), process.env.NODE_ENV === "production");
});
