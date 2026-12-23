import { test } from "node:test";
import assert from "node:assert/strict";
import { limitReached } from "./limits.mts";

const HOUR = 3_600_000;

test("the 50th attempt is the last a run dispatches", () => {
  assert.equal(limitReached(49, HOUR), undefined);
  assert.equal(limitReached(50, HOUR), "limit of 50 attempts reached");
});

test("no attempt is dispatched past six hours", () => {
  assert.equal(limitReached(3, 6 * HOUR), undefined);
  assert.equal(limitReached(3, 6 * HOUR + 1), "wall-time limit of 6h reached after 3 attempt(s)");
});
