import { test } from "node:test";
import assert from "node:assert/strict";
import { baseRefusal, compareToOrigin, prBaseFailure, resolveBase } from "./base.mts";

test("defaults to the launched branch", () => {
  assert.deepEqual(resolveBase({ head: "dev" }), { base: "dev", source: "launched branch" });
});

test("base= beats the launched branch", () => {
  assert.deepEqual(resolveBase({ explicit: "v2", head: "main" }), { base: "v2", source: "base=" });
});

test("a re-run without base= uses the stored base from any checkout", () => {
  assert.deepEqual(resolveBase({ stored: "dev", head: "main" }), { base: "dev", source: "stored" });
});

test("an open PR's base beats the stored base and the launched branch", () => {
  assert.deepEqual(resolveBase({ pr: { number: 7, base: "v2" }, stored: "dev", head: "main" }), {
    base: "v2",
    source: "PR #7",
  });
});

test("base= that matches the PR's base is accepted", () => {
  assert.deepEqual(resolveBase({ explicit: "v2", pr: { number: 7, base: "v2" }, head: "main" }), {
    base: "v2",
    source: "PR #7",
  });
});

test("base= that differs from the PR's base refuses, naming the retarget", () => {
  const r = resolveBase({ explicit: "dev", pr: { number: 7, base: "v2" }, head: "dev" });
  assert.ok("refusal" in r);
  assert.match(r.refusal, /PR #7 targets v2/);
  assert.match(r.refusal, /gh pr edit 7 --base dev/);
});

test("base= that differs from the stored base refuses", () => {
  const r = resolveBase({ explicit: "dev", stored: "main", head: "dev" });
  assert.ok("refusal" in r);
  assert.match(r.refusal, /stored base main/);
});

test("a detached HEAD with no base named refuses", () => {
  const r = resolveBase({});
  assert.ok("refusal" in r);
  assert.match(r.refusal, /detached/);
  assert.match(r.refusal, /base=<branch>/);
});

test("a detached HEAD without base= uses the base an open PR or an earlier run names", () => {
  assert.deepEqual(resolveBase({ stored: "dev" }), { base: "dev", source: "stored" });
  assert.deepEqual(resolveBase({ pr: { number: 1, base: "dev" } }), { base: "dev", source: "PR #1" });
});

test("a detached HEAD with base= resolves", () => {
  assert.deepEqual(resolveBase({ explicit: "dev" }), { base: "dev", source: "base=" });
});

test("an agent/* base refuses, launched or named", () => {
  for (const input of [{ head: "agent/other" }, { explicit: "agent/other", head: "main" }]) {
    const r = resolveBase(input);
    assert.ok("refusal" in r);
    assert.match(r.refusal, /agent\/other is a to-done branch/);
  }
});

test("compareToOrigin classifies the local base against origin", () => {
  const facts = { localInOrigin: false, originInLocal: false };
  assert.equal(compareToOrigin({ origin: undefined, local: "a", ...facts }), "absent");
  assert.equal(compareToOrigin({ origin: "o", local: undefined, ...facts }), "missing");
  assert.equal(compareToOrigin({ origin: "o", local: "o", ...facts }), "level");
  assert.equal(compareToOrigin({ origin: "o", local: "l", localInOrigin: true, originInLocal: false }), "behind");
  assert.equal(compareToOrigin({ origin: "o", local: "l", localInOrigin: false, originInLocal: true }), "ahead");
  assert.equal(compareToOrigin({ origin: "o", local: "l", ...facts }), "diverged");
});

test("a base missing on origin refuses", () => {
  assert.match(baseRefusal("dev", "absent")!, /origin\/dev does not exist/);
});

test("a local base ahead of or diverged from origin refuses", () => {
  assert.match(baseRefusal("dev", "ahead")!, /push dev first/);
  assert.match(baseRefusal("dev", "diverged")!, /diverged/);
});

test("a local base that is behind, level, or missing is fine", () => {
  for (const cmp of ["behind", "level", "missing"] as const) assert.equal(baseRefusal("dev", cmp), undefined);
});

test("a PR targeting another base is refused", () => {
  assert.equal(prBaseFailure({ number: 7, baseRefName: "dev" }, "dev"), undefined);
  assert.match(prBaseFailure({ number: 7, baseRefName: "main" }, "dev")!, /PR #7 targets main, not dev/);
});
