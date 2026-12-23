import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RunStatus, type Status } from "./status.mts";

const read = (dir: string): Status => JSON.parse(readFileSync(path.join(dir, "status.json"), "utf8"));
const run = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "status-"));
  const status = new RunStatus(42);
  return { dir, status };
};

test("nothing is written before attach; attach writes the whole state at once", () => {
  const { dir, status } = run();
  status.update((s) => {
    s.base = "dev";
  });
  assert.deepEqual(readdirSync(dir), []);
  status.attach(dir, { slug: "demo", command: "auto" });
  const s = read(dir);
  assert.equal(s.schema, 1);
  assert.equal(s.pid, 42);
  assert.equal(s.base, "dev");
  assert.equal(s.phase, "startup");
  assert.equal(s.outcome, null);
  assert.equal(s.tickets.remaining, null, "an unread queue is not a drained one");
  assert.deepEqual(readdirSync(dir), ["status.json"], "no temporary file is left");
});

test("every change is on disk at once, and a milestone line changes it in the same call", () => {
  const { dir, status } = run();
  status.attach(dir, { slug: "demo", command: "auto" });
  status.say("→ ticket 3 (attempt 1/3): A", (s) => {
    s.current = { ticket: 3, attempt: 1 };
  });
  assert.deepEqual(read(dir).current, { ticket: 3, attempt: 1 });
  status.say("✓ ticket 3 closed", (s) => {
    s.current = null;
    s.tickets.closed.push(3);
  });
  assert.deepEqual(read(dir).tickets.closed, [3]);
  assert.equal(read(dir).current, null);
});

test("the outcome's reason has no leading spaces; the console line keeps its indent", (t) => {
  const { dir, status } = run();
  status.attach(dir, { slug: "demo", command: "auto" });
  const printed = t.mock.method(console, "error", () => {});
  status.say("   PR #7 is missing a verdict:\n   - none posted", undefined, { reason: true });
  status.end(1);
  assert.equal(read(dir).outcome?.reason, "PR #7 is missing a verdict:\n   - none posted");
  assert.deepEqual(printed.mock.calls.map((c) => c.arguments), [["   PR #7 is missing a verdict:\n   - none posted"]]);
});

test("the outcome: refused before any phase, stopped after one, finished on exit 0; written once", () => {
  for (const [phase, code, result] of [
    ["startup", 2, "refused"],
    ["implementer-3", 1, "stopped"],
    ["pr-reviewer", 0, "finished"],
  ] as const) {
    const { dir, status } = run();
    status.attach(dir, { slug: "demo", command: "auto" });
    status.update((s) => {
      s.phase = phase;
    });
    status.say("Incomplete: why", undefined, { reason: true });
    status.say("Stopped early. PR #7 left at `needs-info`.");
    status.end(code);
    status.end(0);
    assert.deepEqual(read(dir).outcome, { result, exitCode: code, reason: "Incomplete: why" });
  }
});

test("attention starts empty, and one call prints a line and records it without its indent", (t) => {
  const { dir, status } = run();
  status.attach(dir, { slug: "demo", command: "auto" });
  assert.deepEqual(read(dir).attention, []);
  const printed = t.mock.method(console, "error", () => {});
  status.attend("   kept agent/demo.wip-3-1: why\n   - more");
  assert.deepEqual(read(dir).attention, ["kept agent/demo.wip-3-1: why\n   - more"]);
  assert.deepEqual(printed.mock.calls.map((c) => c.arguments), [["   kept agent/demo.wip-3-1: why\n   - more"]]);
});

test("an entry has one line, is not repeated, and goes once it is settled", (t) => {
  const { dir, status } = run();
  status.attach(dir, { slug: "demo", command: "auto" });
  const printed = t.mock.method(console, "error", () => {});
  status.attend("skipping ticket 1: a", "ticket 1");
  status.attend("skipping ticket 1: a", "ticket 1");
  status.attend("Warning: w");
  assert.equal(printed.mock.callCount(), 2, "the same line is said once");
  status.attend("skipping ticket 1: b", "ticket 1");
  assert.deepEqual(read(dir).attention, ["skipping ticket 1: b", "Warning: w"]);
  status.settle("ticket 1");
  assert.deepEqual(read(dir).attention, ["Warning: w"]);
});

test("a line said while the run exits still reaches the file", (t) => {
  const { dir, status } = run();
  status.attach(dir, { slug: "demo", command: "auto" });
  t.mock.method(console, "error", () => {});
  status.end(0);
  status.attend("Warning: late");
  assert.deepEqual(read(dir).attention, ["Warning: late"]);
  assert.equal(read(dir).outcome?.result, "finished");
});
