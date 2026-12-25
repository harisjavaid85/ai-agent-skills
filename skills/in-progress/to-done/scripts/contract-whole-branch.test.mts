// The sessions about the whole branch (planner, composer, reviewer), end to end
// with stub agent tools: which branch each is on, and what becomes of what one
// leaves, killed or not. None is on agent/demo.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  APPROVES,
  calls,
  CLOSES,
  driver,
  driverFixture,
  G,
  github,
  heldDriver,
  LANDS,
  localQueue,
  noted,
  OPENS_PR,
  PLANS,
  put,
  reap,
  script,
  statusOf,
  test,
  withWork,
} from "./contract-fixture.mts";

const branches = (f: { target: string }): string[] => G(f.target, "for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/agent").split("\n").filter(Boolean);
const worktrees = (f: { target: string }): string => G(f.target, "worktree", "list", "--porcelain");
/** Prefixed to a role's script: adds to $STUB_DIR/seen.<role> the branch it is on and its uncommitted paths. */
const SEEN = (role: string) => '{ git branch --show-current; git status --porcelain; } >> "$STUB_DIR/seen.' + role + '"; ';
/** LANDS, changing CLAUDE.md too, which stops a session that finds it uncommitted. */
const LANDS_RULE = LANDS.replace("git add -A", 'echo "rule $n" >> CLAUDE.md; git add -A');
/** Leaves a checkout of `branch` where sandcastle would reuse it. */
const checkout = (f: { target: string }, branch: string, ...from: string[]): string => {
  const dir = path.join(f.target, ".sandcastle/worktrees", branch.replaceAll("/", "-"));
  mkdirSync(path.dirname(dir), { recursive: true });
  G(f.target, "worktree", "add", "-q", dir, ...(from.length ? ["-b", branch, ...from] : [branch]));
  return dir;
};
/** Kills a run by SIGTERM while its planner works. */
const killInPlanner = async (f: ReturnType<typeof driverFixture>, left = ""): Promise<void> => {
  script(f, "planner", "hooks; init; transcript; " + left + 'touch "$STUB_DIR/started"; exec -a ' + f.tag + "-held sleep 60");
  const child = await heldDriver(f, "auto");
  child.kill("SIGTERM");
  await new Promise((r) => child.once("exit", r));
  await reap(f.tag);
};

test("the planner, the composer and the reviewer each work on agent/demo.review, the implementer on its ticket's branch, and none is left", async () => {
  const f = github({ number: 1 }, { number: 2 });
  for (const [role, body] of [["planner", PLANS], ["implementer", LANDS], ["composer", OPENS_PR], ["reviewer", APPROVES]] as const) script(f, role, SEEN(role) + body);
  const r = await driver(f, "auto");
  assert.deepEqual([r.status, statusOf(r).handed], [0, true], r.stderr);
  assert.deepEqual(["planner", "implementer", "composer", "reviewer"].map((role) => noted(f, "seen." + role)), ["agent/demo.review", "agent/demo.1\nagent/demo.2", "agent/demo.review", "agent/demo.review"]);
  assert.match(noted(f, "prompt.composer"), /`[^`\n]* head=agent\/demo [^`\n]*`/, "the PR is agent/demo's");
  assert.deepEqual([branches(f), worktrees(f).match(/^worktree /gm)?.length], [["agent/demo"], 1]);
});

test("a run with agent/demo checked out and edited elsewhere finishes, and that checkout follows the branch with its edits kept", async () => {
  const f = github({ number: 1 }, { number: 2 });
  withWork(f);
  const seat = path.join(f.root, "seat");
  G(f.target, "worktree", "add", "-q", seat, "agent/demo");
  put(seat, "work.txt", "mine\n");
  put(seat, "new.txt", "mine\n");
  const r = await driver(f, "auto");
  assert.deepEqual([r.status, statusOf(r).handed, statusOf(r).tickets.closed, statusOf(r).attention], [0, true, [1, 2], []], r.stderr);
  assert.doesNotMatch(r.stderr, /planner fell back/);
  assert.deepEqual(
    [G(seat, "branch", "--show-current"), G(seat, "rev-parse", "HEAD"), G(seat, "diff", "--cached", "--name-only"), G(seat, "status", "--porcelain"), readFileSync(path.join(seat, "work.txt"), "utf8"), readFileSync(path.join(seat, "new.txt"), "utf8"), readFileSync(path.join(seat, "work-2.txt"), "utf8")],
    ["agent/demo", G(f.target, "rev-parse", "agent/demo"), "", "M work.txt\n?? new.txt", "mine\n", "mine\n", "2\n"],
  );
});

test("a stale checkout of agent/demo that an earlier version left follows the branch, keeps its staged differences, and is never opened, reused or removed", async () => {
  const f = github({ number: 1 }, { number: 2 }, { number: 3 });
  withWork(f);
  const stale = checkout(f, "agent/demo");
  // Stale as an earlier version left it: the branch moved without it.
  const ahead = path.join(f.root, "ahead");
  G(f.target, "worktree", "add", "-q", "--detach", ahead, "agent/demo");
  put(ahead, "stale.txt");
  G(ahead, "add", "-A");
  G(ahead, "commit", "-q", "-m", "moved without the checkout");
  G(f.target, "update-ref", "refs/heads/agent/demo", G(ahead, "rev-parse", "HEAD"));
  G(f.target, "worktree", "remove", "--force", ahead);
  const differences = G(stale, "diff", "--cached");
  assert.match(differences, /stale\.txt/);
  script(f, "planner", SEEN("planner") + PLANS.replace("1,2", "1,2,3"));
  script(f, "implementer", LANDS_RULE);
  script(f, "composer", SEEN("composer") + 'ls > "$STUB_DIR/ls"; ' + OPENS_PR);
  const r = await driver(f, "auto");
  assert.deepEqual([r.status, statusOf(r).handed, statusOf(r).tickets.closed], [0, true, [1, 2, 3]], r.stderr);
  assert.deepEqual([noted(f, "seen.planner"), noted(f, "seen.composer")], ["agent/demo.review\nagent/demo.review", "agent/demo.review"], "no session sees landed work as deleted");
  assert.deepEqual(noted(f, "ls").match(/^work-\d\.txt$/gm), ["work-1.txt", "work-2.txt", "work-3.txt"]);
  assert.ok(worktrees(f).includes("worktree " + stale + "\n"));
  assert.deepEqual([G(stale, "branch", "--show-current"), G(stale, "rev-parse", "HEAD"), G(stale, "diff", "--cached"), statusOf(r).attention], ["agent/demo", G(f.target, "rev-parse", "agent/demo"), differences, []]);
});

test("a run killed while its planner worked leaves the next runs nothing stale", async () => {
  const f = github({ number: 1 }, { number: 2 }, { number: 3 });
  withWork(f);
  await killInPlanner(f);
  script(f, "implementer", LANDS_RULE);
  let r = await driver(f, "implement", "1");
  assert.deepEqual([r.status, branches(f)], [0, ["agent/demo"]], r.stderr);
  script(f, "planner", SEEN("planner") + PLANS.replace("1,2", "2,3"));
  script(f, "composer", SEEN("composer") + OPENS_PR);
  r = await driver(f, "auto");
  assert.deepEqual([r.status, statusOf(r).handed, statusOf(r).tickets.closed], [0, true, [2, 3]], r.stderr);
  assert.deepEqual([noted(f, "seen.planner"), noted(f, "seen.composer"), branches(f)], ["agent/demo.review", "agent/demo.review", ["agent/demo"]]);
});

test("what a killed planner left is saved at the relaunch, claiming no session it cannot know", async () => {
  const f = github({ number: 1 }, { number: 2 });
  withWork(f);
  await killInPlanner(f, "echo half > half.txt; ");
  const r = await driver(f, "implement", "1");
  assert.deepEqual([r.status, statusOf(r).attention], [0, ["kept an interrupted planner, composer or review session's unfinished work as agent/demo.review-1"]], r.stderr);
  assert.equal(G(f.target, "show", "agent/demo.review-1:half.txt"), "half");
  assert.match(G(f.target, "log", "-1", "--format=%B", "agent/demo.review-1"), /^Save unfinished planner, composer or review work\n\nAn interrupted planner, composer or review session did not finish: /);
});

test("what a planner and a composer commit is never published: each is saved under its name, and goes once a review approves", async () => {
  const f = github({ number: 1 }, { number: 2 });
  const COMMITS = (name: string) => "echo x > " + name + ".txt; git add -A; git commit -q -m " + name + "; echo y > dirty.txt; ";
  script(f, "planner", COMMITS("planner") + PLANS);
  script(f, "composer", COMMITS("composer") + OPENS_PR);
  script(f, "reviewer", 'git for-each-ref --format="%(refname:lstrip=2) %(subject)" "refs/heads/agent/demo.review-*" > "$STUB_DIR/copies"; ' + APPROVES);
  const r = await driver(f, "auto");
  assert.deepEqual([r.status, statusOf(r).handed, statusOf(r).attention], [0, true, []], r.stderr);
  assert.equal(noted(f, "copies"), "agent/demo.review-1 Save unfinished planner work\nagent/demo.review-2 Save unfinished composer work");
  assert.match(r.stderr, /^   kept the planner's unfinished work as agent\/demo\.review-1$[^]*^   kept the composer's unfinished work as agent\/demo\.review-2$/m);
  assert.deepEqual(G(f.root + "/origin.git", "log", "--format=%s", "main..agent/demo").split("\n"), ["work 2", "work 1"]);
  assert.deepEqual(branches(f), ["agent/demo"]);
});

test("a session starts at agent/demo's tip, not at a published branch of its own branch's name; plan leaves every ref and checkout as it was", async () => {
  const f = localQueue();
  const other = G(f.target, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit-tree", "-p", "main", "-m", "published", "main^{tree}");
  for (const branch of ["agent/demo.1", "agent/demo.review"]) G(f.target, "update-ref", "refs/remotes/origin/" + branch, other);
  const state = () => [G(f.target, "for-each-ref"), worktrees(f)];
  const before = state();
  const TIP = 'git rev-parse HEAD > "$STUB_DIR/tip"; ';
  script(f, "planner", TIP + SEEN("planner") + PLANS.replace("1,2", "2,1"));
  let r = await driver(f, "plan");
  assert.match(r.stdout, /"workable": \[\s*\{\s*"number": 2,/, r.stderr);
  assert.deepEqual([noted(f, "seen.planner"), noted(f, "tip"), state()], ["agent/demo.review", f.before, before]);
  script(f, "implementer", TIP + CLOSES);
  r = await driver(f, "implement", "1");
  assert.deepEqual([r.status, noted(f, "tip")], [0, f.before], r.stderr);
});

test("plan ranks nothing while an interrupted session's branch is there: every branch, checkout and edit stays, and it names the work a launch would save", async () => {
  for (const edited of [true, false]) {
    const f = localQueue();
    const left = checkout(f, "agent/demo.review", "agent/demo");
    if (edited) put(left, "half.txt", "half\n");
    const state = () => [G(f.target, "for-each-ref"), worktrees(f), G(left, "status", "--porcelain")];
    const before = state();
    const r = await driver(f, "plan");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([state(), calls(f.stub)], [before, []]);
    const p = JSON.parse(r.stdout);
    assert.deepEqual(p.workable.map((t: { number: number }) => t.number), [1, 2]);
    assert.deepEqual(p.warnings, [
      ...(edited ? ["a launch would save what an interrupted planner, composer or review session left"] : []),
      "workable is in creation order: agent/demo.review is left from an interrupted session, and ranking would move it",
    ]);
  }
});
