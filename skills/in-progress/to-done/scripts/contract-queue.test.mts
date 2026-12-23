// What a run reads before it works, end to end with stub agent tools: each
// ticket's blockers and status, the limits on dispatching, and the base.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import path from "node:path";
import { dispatches, driver, driverFixture, flag, G, github, LANDS, lateOnceTouched, OVERLOADED, put, script, setIssue, statusOf, test, withWork, type Issue } from "./contract-fixture.mts";

type Plan = { workable: Issue[]; remaining: Issue[]; excluded: { number: number; reason: string }[] };
/** What plan makes of the queue; no branch exists yet, so it ranks nothing and prints only this. */
const plan = async (f: ReturnType<typeof driverFixture>) => {
  const p: Plan = JSON.parse((await driver(f, "plan")).stdout);
  return { workable: p.workable.map((t) => t.number), remaining: p.remaining.map((t) => t.number), excluded: p.excluded };
};
/** A local queue of these ticket bodies, numbered from 01. */
const localTickets = (...bodies: string[]) => {
  const f = driverFixture();
  rmSync(path.join(f.target, ".scratch/demo/issues"), { recursive: true });
  bodies.forEach((body, i) => put(f.target, ".scratch/demo/issues/0" + (i + 1) + "-t.md", "# 0" + (i + 1) + ": T\n\n" + body + "\n"));
  return f;
};
const UNREADABLE = "its `Blocked by:` line could not be parsed";

test("a local ticket waits for the blockers its line names by number, whatever their titles hold", async () => {
  const f = localTickets(
    "**Blocked by:** None (can start immediately)\n\n**Status:** closed",
    "**Blocked by:** 01 (Add login, logout and session expiry)\n\n**Status:** ready-for-agent",
    "**Blocked by:** 01 (Add login, logout and session expiry), 02 (Import and export)\n\n**Status:** ready-for-agent",
    "**Blocked by:** 01 (Add login, logout\n\n**Status:** ready-for-agent",
  );
  assert.deepEqual(await plan(f), { workable: [2], remaining: [2, 3, 4], excluded: [{ number: 4, reason: UNREADABLE }] });
});

test("a local ticket's status is read past a sentence that starts with the word", async () => {
  const f = localTickets("Status codes come from the table below.\n\n**Status:** ready-for-agent", "Status codes come from the table below.\n\nStatus: closed");
  assert.deepEqual(await plan(f), { workable: [1], remaining: [1], excluded: [] });
});

test("GitHub: a blocker line that cannot be read excludes its ticket, unless GitHub already reports an open blocker", async () => {
  const f = github(
    { number: 11 },
    { number: 12 },
    { number: 13, body: "**Blocked by:** #11 (Add login, logout and session expiry)" },
    { number: 14, body: "**Blocked by:** #12 (unfinished" },
    { number: 15, body: "**Blocked by:** #12 (unfinished", blockedBy: [12] },
  );
  setIssue(f, 11, { state: "closed" });
  assert.deepEqual(await plan(f), { workable: [12, 13], remaining: [12, 13, 14, 15], excluded: [{ number: 14, reason: UNREADABLE }] });
  assert.equal(statusOf(await driver(f, "implement", "14")).outcome.reason, "Refusing to start: ticket 14 is not workable: " + UNREADABLE + ".");
});

test("a queue whose last ticket lands past the wall-time limit is still reviewed and handed over", async () => {
  const f = github({ number: 1 });
  lateOnceTouched(f);
  script(f, "implementer", LANDS.replace("done_", 'touch "$STUB_DIR/late"; done_'));
  const r = await driver(f, "auto");
  assert.deepEqual([r.status, statusOf(r).handed, statusOf(r).tickets.closed], [0, true, [1]], r.stderr);
});

test("a try a service's fault stopped counts as an attempt", async () => {
  const f = github({ number: 1 });
  lateOnceTouched(f);
  script(f, "implementer", 'hooks; init; transcript; touch "$STUB_DIR/late"; ' + OVERLOADED);
  const r = await driver(f, "auto");
  assert.equal(r.status, 1, r.stderr);
  assert.equal(statusOf(r).outcome.reason, "Incomplete: wall-time limit of 6h reached after 1 attempt(s)");
});

for (const [label, known] of [
  ["an earlier run stored", (f: ReturnType<typeof driverFixture>) => void G(f.target, "config", "branch.agent/demo.toDoneBase", "main")],
  ["the open PR names", (f: ReturnType<typeof driverFixture>) => flag(f, "pr.json", JSON.stringify({ labels: ["spec:demo", "needs-info"] }))],
] as const) {
  test("a run launched from a detached HEAD works against the base " + label, async () => {
    const f = github({ number: 1 });
    withWork(f);
    known(f);
    G(f.target, "checkout", "-q", "--detach");
    const r = await driver(f, "auto");
    assert.deepEqual([r.status, statusOf(r).base, dispatches(r), statusOf(r).handed], [0, "main", ["1"], true], r.stderr);
  });
}
