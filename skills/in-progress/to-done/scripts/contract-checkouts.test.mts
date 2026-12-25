// Rule 8 through the real loop: a checkout of agent/demo shows the branch.
// Every move of it (a landing, the queue seed, a hand-back record, a fetch from
// origin) takes its checkouts along, or leaves one detached with an attention line.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { quote } from "./git.mts";
import {
  APPROVES,
  ASKS_OR_CLOSES,
  CLOSES,
  driver,
  driverFixture,
  G,
  github,
  LANDS,
  LOOP,
  localQueue,
  noted,
  OPENS_PR,
  PLANS,
  put,
  runNode,
  script,
  statusOf,
  test,
  TICKET_1,
  withWork,
} from "./contract-fixture.mts";

/** A checkout of agent/demo beside the target. */
const seatOf = (f: { root: string; target: string }, name = "seat"): string => {
  const seat = path.join(f.root, name);
  G(f.target, "worktree", "add", "-q", seat, "agent/demo");
  return seat;
};
const on = (wt: string): string => G(wt, "branch", "--show-current");
const head = (wt: string): string => G(wt, "rev-parse", "HEAD");
const tip = (f: { target: string }): string => G(f.target, "rev-parse", "agent/demo");
/** The one attention line about `wt`. */
const about = (r: { stderr: string }, wt: string): string => {
  const lines = (statusOf(r).attention as string[]).filter((l) => l.includes("checkout at " + wt + " "));
  assert.equal(lines.length, 1, JSON.stringify(statusOf(r).attention));
  return lines[0]!;
};
/** Runs the command a line gives to go back, as a person would. */
const goBack = (line: string): void => {
  const cmd = line.match(/go back with: (git -C '.*' switch --no-overwrite-ignore --ignore-other-worktrees agent\/demo)$/)?.[1];
  assert.ok(cmd, line);
  const r = spawnSync("/bin/sh", ["-c", cmd], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
};

test("a clean checkout of agent/demo follows each landing", async () => {
  const f = github({ number: 1 }, { number: 2 });
  withWork(f);
  const seat = seatOf(f);
  script(f, "implementer", "{ git -C " + quote(seat) + " branch --show-current; git -C " + quote(seat) + ' rev-parse HEAD; } >> "$STUB_DIR/seat"; ' + LANDS);
  const r = await driver(f, "implement", "1");
  assert.equal(r.status, 0, r.stderr);
  const first = tip(f);
  const r2 = await driver(f, "implement", "2");
  assert.equal(r2.status, 0, r2.stderr);
  assert.deepEqual(noted(f, "seat").split("\n").slice(2), ["agent/demo", first], "the second implementer saw the seat at the first landing");
  assert.deepEqual([on(seat), head(seat), G(seat, "status", "--porcelain"), statusOf(r).attention, statusOf(r2).attention], ["agent/demo", tip(f), "", [], []]);
});

test("an edit a landing conflicts with leaves the checkout detached, unchanged, with an attention line whose command brings it back", async () => {
  const f = github({ number: 1 });
  const before = withWork(f);
  const seat = seatOf(f);
  put(seat, "work.txt", "mine\n");
  script(f, "implementer", LANDS.replace("git add -A", "echo $n >> work.txt; git add -A"));
  const r = await driver(f, "implement", "1");
  assert.deepEqual([r.status, statusOf(r).tickets.closed], [0, [1]], r.stderr);
  const line = about(r, seat);
  assert.match(line, /work\.txt/);
  assert.deepEqual([on(seat), head(seat), G(seat, "status", "--porcelain"), readFileSync(path.join(seat, "work.txt"), "utf8")], ["", before, "M work.txt", "mine\n"]);
  G(seat, "checkout", "--", "work.txt");
  goBack(line);
  assert.deepEqual([on(seat), head(seat)], ["agent/demo", tip(f)]);
});

test("launched from a checkout of agent/demo whose uncommitted queue the seed copies, as Agent Hub does, the checkout follows the seed and every landing", async () => {
  const f = driverFixture({ fresh: true });
  for (const [role, body] of [["planner", PLANS], ["implementer", CLOSES], ["composer", OPENS_PR], ["reviewer", APPROVES]] as const) script(f, role, body);
  G(f.target, "branch", "agent/demo", "main");
  const seat = seatOf(f);
  for (const t of ["01-a.md", "02-b.md"]) put(seat, ".scratch/demo/issues/" + t, readFileSync(path.join(f.target, ".scratch/demo/issues", t), "utf8"));
  const r = await runNode([LOOP, "demo", "implement", "1", "base=main", "skills=worktree"], { cwd: seat, env: f.env, timeout: 180_000 });
  assert.deepEqual([r.status, statusOf(r).tickets.closed, statusOf(r).attention], [0, [1], []], r.stderr);
  assert.match(G(f.target, "log", "--format=%s", "main..agent/demo"), /Seed the demo ticket queue/);
  assert.deepEqual([on(seat), head(seat), G(seat, "status", "--porcelain", "--untracked-files=all")], ["agent/demo", tip(f), ""]);
  assert.match(readFileSync(path.join(seat, ".scratch/demo/issues/01-a.md"), "utf8"), /Status: closed/);
});

test("the seed reports a checkout it cannot move: an ignored file of other content where a ticket file arrives is kept", async () => {
  const f = driverFixture({ fresh: true });
  script(f, "implementer", CLOSES);
  G(f.target, "branch", "agent/demo", "main");
  const seat = seatOf(f);
  put(seat, ".scratch/demo/issues/01-a.md", "mine\n");
  const r = await driver(f, "implement", "1");
  assert.deepEqual([r.status, statusOf(r).tickets.closed], [0, [1]], r.stderr);
  assert.match(about(r, seat), /01-a\.md/);
  assert.deepEqual([on(seat), head(seat), readFileSync(path.join(seat, ".scratch/demo/issues/01-a.md"), "utf8")], ["", G(f.target, "rev-parse", "main"), "mine\n"]);
});

test("a hand-back record reports a checkout it cannot move", async () => {
  const f = localQueue();
  script(f, "implementer", ASKS_OR_CLOSES);
  const seat = seatOf(f);
  put(seat, TICKET_1, "mine\n");
  const r = await driver(f, "implement", "1");
  assert.equal(r.status, 2, r.stderr);
  assert.match(G(f.target, "log", "--format=%s", f.before + "..agent/demo"), /^\[Chore\] Hand back ticket 01$/m);
  assert.ok(statusOf(r).attention.includes("ticket 1 was handed back; leaving it for a human"));
  assert.match(about(r, seat), new RegExp(TICKET_1.replaceAll(".", "\\.")));
  assert.deepEqual([on(seat), head(seat), readFileSync(path.join(seat, TICKET_1), "utf8")], ["", f.before, "mine\n"]);
});

test("a fetch of agent/demo from origin moves its checkouts too, and reports one it cannot", async () => {
  const f = github({ number: 1 });
  const before = withWork(f);
  const clean = seatOf(f, "clean");
  const edited = path.join(f.root, "edited");
  G(f.target, "worktree", "add", "-q", "--detach", edited, "agent/demo");
  const elsewhere = path.join(f.root, "elsewhere");
  G(f.target, "worktree", "add", "-q", "--detach", elsewhere, "agent/demo");
  put(elsewhere, "work.txt", "theirs\n");
  G(elsewhere, "commit", "-q", "-am", "theirs");
  G(elsewhere, "push", "-q", "origin", "HEAD:refs/heads/agent/demo");
  const theirs = head(elsewhere);
  G(f.target, "worktree", "remove", "--force", elsewhere);
  G(edited, "switch", "-q", "--ignore-other-worktrees", "agent/demo");
  put(edited, "work.txt", "mine\n");
  const r = await driver(f, "implement", "1");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /fetched agent\/demo: 1 commit from origin/);
  assert.match(about(r, edited), /work\.txt/);
  assert.deepEqual([on(edited), head(edited), readFileSync(path.join(edited, "work.txt"), "utf8")], ["", before, "mine\n"]);
  assert.deepEqual([on(clean), head(clean), readFileSync(path.join(clean, "work.txt"), "utf8")], ["agent/demo", tip(f), "theirs\n"]);
  assert.ok(G(f.target, "merge-base", "--is-ancestor", theirs, "agent/demo") === "");
});

test("a launch from main whose checkout is switched to agent/demo mid-run follows the landings", async () => {
  const f = github({ number: 1 }, { number: 2 });
  withWork(f);
  script(f, "implementer", "git -C " + quote(f.target) + " switch -q agent/demo 2>/dev/null; " + LANDS);
  const r = await driver(f, "auto");
  assert.deepEqual([r.status, statusOf(r).tickets.closed, statusOf(r).attention], [0, [1, 2], []], r.stderr);
  assert.deepEqual([on(f.target), head(f.target), G(f.target, "status", "--porcelain")], ["agent/demo", tip(f), ""]);
  assert.equal(readFileSync(path.join(f.target, "work-2.txt"), "utf8"), "2\n");
});

test("plan moves nothing and touches no checkout", async () => {
  const f = localQueue();
  const seat = seatOf(f);
  put(seat, TICKET_1, "mine\n");
  const state = () => [G(f.target, "for-each-ref"), on(seat), head(seat), G(seat, "status", "--porcelain"), G(seat, "ls-files", "-s")];
  const before = state();
  const r = await driver(f, "plan");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(state(), before);
});
