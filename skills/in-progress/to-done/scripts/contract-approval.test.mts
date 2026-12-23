// When an approval is current, end to end with stub agent tools: what a run,
// or the relaunch after one that stopped, hands over, and what it reviews first.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import {
  allowPushes,
  APPROVES,
  calls,
  comments,
  driver,
  fix,
  flag,
  followUp,
  G,
  ghBlips,
  heldDriver,
  labelsOf,
  onOrigin,
  outcome,
  OVERLOADED,
  posted,
  reap,
  refusePushes,
  reviewers,
  reviewFixture,
  script,
  statusOf,
  test,
  unflag,
  VERDICT,
  verdictFrom,
  waits,
} from "./contract-fixture.mts";

type Fixture = ReturnType<typeof reviewFixture>;
const START = "hooks; init; transcript; ";
const HEAD = outcome("$(git rev-parse HEAD)");
/** A review that posts nothing, and leaves nothing. */
const SILENT = START + HEAD;
const main = (f: Fixture): string => G(f.target, "rev-parse", "main");
const copies = (f: Fixture): string => G(f.target, "branch", "--list", "--format=%(refname:lstrip=2)", "agent/demo.review*");
const setComments = (f: Fixture, list: object[]): void => flag(f, "comments.json", JSON.stringify(list));
/** Adds a person's comment `id` to the PR. */
const remark = (f: Fixture, id: string): void => setComments(f, [...comments(f), { id, body: "rename it", viewerDidAuthor: false }]);
/** What remark does, as JavaScript in a stub. */
const REMARK = 'const f=process.env.STUB_DIR+"/comments.json";const c=JSON.parse(fs.readFileSync(f));c.push({id:"h1",body:"rename it",viewerDidAuthor:false});fs.writeFileSync(f,JSON.stringify(c));';

const handedOver = (f: Fixture, r: Awaited<ReturnType<typeof driver>>, sessions: number): void => {
  assert.deepEqual([r.status, statusOf(r).handed, reviewers(f)], [0, true, sessions], r.stderr);
  assert.deepEqual(labelsOf(f).sort(), ["ready-for-human", "spec:demo"]);
};
const stalled = (f: Fixture, r: Awaited<ReturnType<typeof driver>>, reason: RegExp, sessions: number): void => {
  assert.deepEqual([r.status, statusOf(r).handed, reviewers(f)], [2, false, sessions], r.stderr);
  assert.match(statusOf(r).outcome.reason, reason);
  assert.ok(labelsOf(f).includes("needs-info") && !labelsOf(f).includes("ready-for-human"));
};
/** Starts a review that stops at <stub>/started, and kills the run there. */
const killedReview = async (f: Fixture, body: string): Promise<void> => {
  script(f, "reviewer", START + body + 'touch "$STUB_DIR/started"; exec -a ' + f.tag + "-review sleep 60");
  const child = await heldDriver(f, "review");
  child.kill("SIGKILL");
  await new Promise((r) => child.once("exit", r));
  await reap(f.tag);
};

for (const command of [["auto"], ["review", "since=approved"]]) {
  test("a PR approved by a run that then could not label it is handed over by the next " + command.join(" ") + ", with no session", async () => {
    const f = reviewFixture(START + VERDICT + '; touch "$STUB_DIR/pr-edit-fails"; ' + HEAD);
    stalled(f, await driver(f, "review"), /HTTP 403/, 1);
    unflag(f, "pr-edit-fails");
    const { warnings } = JSON.parse((await driver(f, "plan")).stdout);
    assert.deepEqual(warnings, ["a launch would hand over PR #7: its approval is current, and no review work is left over"]);
    const before = calls(f.stub);
    handedOver(f, await driver(f, ...command), 1);
    assert.deepEqual(calls(f.stub), before);
  });
}

test("plan waits out a passing fault while it reads the approval", async () => {
  const f = reviewFixture("");
  posted(f, "approved", main(f), f.start);
  ghBlips(f, 'a.startsWith("pr view")');
  const r = await driver(f, "plan");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([JSON.parse(r.stdout).warnings, waits(f)], [["a launch would hand over PR #7: its approval is current, and no review work is left over"], [30]]);
});

test("an approved PR whose label a passing fault kept off at the launch gets it before it is handed over", async () => {
  const f = reviewFixture("");
  posted(f, "approved", main(f), f.start);
  flag(f, "pr.json", JSON.stringify({ labels: ["needs-info"] }));
  ghBlips(f, 'a.startsWith("pr edit")');
  const r = await driver(f, "auto");
  handedOver(f, r, 0);
  assert.deepEqual([calls(f.stub), statusOf(r).attention], [[], []]);
});

test("a run killed right after its review approved the head: the relaunch drops the empty review branch and hands over", async () => {
  const f = reviewFixture("");
  await killedReview(f, VERDICT + "; ");
  assert.equal(copies(f), "agent/demo.review");
  assert.deepEqual(JSON.parse((await driver(f, "plan")).stdout).warnings, ["a launch would hand over PR #7: its approval is current, and no review work is left over"]);
  handedOver(f, await driver(f, "auto"), 1);
  assert.equal(copies(f), "");
});

for (const [label, since] of [
  ["a commit", (f: Fixture) => void followUp(f, "follow-up")],
  ["a comment", (f: Fixture) => remark(f, "h1")],
  ["a verdict that does not approve", (f: Fixture) => void posted(f, "unavailable (no login)", main(f), f.start)],
] as const) {
  test("an approved PR that is not handed over yet is reviewed in full once " + label + " came since", async () => {
    const f = reviewFixture(APPROVES);
    posted(f, "approved", main(f), f.start);
    since(f);
    handedOver(f, await driver(f, "auto"), 1);
  });
}

test("a run killed after its review approved a fix that had not landed: the fix is saved, and a review comes first", async () => {
  const f = reviewFixture("");
  await killedReview(f, fix(1) + VERDICT + "; ");
  script(f, "reviewer", 'git for-each-ref --format="%(subject)" "refs/heads/agent/demo.review-*" > "$STUB_DIR/copies"; ' + APPROVES);
  const r = await driver(f, "auto");
  handedOver(f, r, 2);
  assert.match(r.stderr, /deleted agent\/demo\.review-1 \(was [0-9a-f]{40}\)/);
  assert.equal(copies(f), "");
  assert.equal(onOrigin(f, "agent/demo"), f.start);
});

test("a run that stopped before it could push the approved fixes: the relaunch pushes them and hands over", async () => {
  const f = reviewFixture(START + fix(1) + VERDICT + "; " + HEAD);
  refusePushes(f, "no pushes today");
  stalled(f, await driver(f, "review"), /no pushes today/, 1);
  assert.equal(onOrigin(f, "agent/demo"), f.start);
  allowPushes(f);
  handedOver(f, await driver(f, "auto"), 1);
  assert.equal(G(f.root + "/origin.git", "log", "-1", "--format=%s", "agent/demo"), "fix1");
});

test("a comment that arrives after the verdict keeps the PR stalled and is named; a review of what is new then hands it over", async () => {
  const f = reviewFixture("");
  script(f, "reviewer", START + VERDICT + "; node -e 'const fs=require(\"fs\");" + REMARK + "'; " + HEAD);
  stalled(f, await driver(f, "review"), /^PR #7 is missing a review of the PR comment h1, posted at 2026-01-01T00:00:01Z after the approval, so it stays a stalled PR$/, 1);
  script(f, "reviewer", START + verdictFrom(f.start) + "; " + HEAD);
  handedOver(f, await driver(f, "review", "since=approved"), 2);
});

test("a comment that arrives between two tries of a hand-over keeps the PR stalled", async () => {
  const f = reviewFixture(APPROVES);
  ghBlips(f, 'a.includes("--add-label ready-for-human")', { first: REMARK });
  const r = await driver(f, "review");
  stalled(f, r, /a review of the PR comment h1, /, 1);
  assert.deepEqual(waits(f), [30]);
});

test("a review whose outcome is malformed hands over when its verdict approves the head and it left nothing", async () => {
  const f = reviewFixture(START + VERDICT + "; done_");
  script(f, "reviewer-retry", "init; transcript; done_ nothing");
  const r = await driver(f, "review");
  handedOver(f, r, 1);
  assert.match(r.stderr, /it reported no valid outcome/);
});

for (const command of [["review"], ["auto"]]) {
  test(command[0] + ": a review stopped by an overload after it approved the head is not run again", async () => {
    const f = reviewFixture(START + VERDICT + "; " + OVERLOADED);
    if (command[0] === "review") posted(f, "approved", main(f), f.start);
    const r = await driver(f, ...command);
    handedOver(f, r, 1);
    assert.deepEqual(waits(f), [30]);
  });
}

test("a plain review of an approved PR runs one, also when it could not begin at the first try", async () => {
  const f = reviewFixture(APPROVES);
  posted(f, "approved", main(f), f.start);
  ghBlips(f, 'a.startsWith("pr view")');
  const r = await driver(f, "review");
  handedOver(f, r, 1);
  assert.deepEqual(waits(f), [30]);
});

for (const deleted of [false, true]) {
  test("a review that posts nothing leaves an earlier approval standing for no hand-over" + (deleted ? ", also once the comment between them is deleted" : ""), async () => {
    const f = reviewFixture(SILENT);
    posted(f, "approved", main(f), f.start);
    if (deleted) remark(f, "h1");
    stalled(f, await driver(f, "review"), /^PR #7 is missing a verdict comment, so it stays a stalled PR$/, 1);
    if (deleted) setComments(f, comments(f).filter((c) => c.id !== "h1"));
    stalled(f, await driver(f, "review", "since=approved"), /^Not reviewing: nothing new since the approval at [0-9a-f]{40}\. Run a full review: /, 1);
    script(f, "reviewer", APPROVES);
    handedOver(f, await driver(f, "auto"), 2);
  });
}

test("what a review left over goes only once a later one approves, not after one that posts nothing", async () => {
  const f = reviewFixture(START + "kept=$(git rev-parse HEAD); echo half > half.txt; " + VERDICT + "; " + HEAD);
  stalled(f, await driver(f, "review"), /^PR #7 is missing a review that settles the unfinished work in agent\/demo\.review-1, so it stays a stalled PR$/, 1);
  stalled(f, await driver(f, "review", "since=approved"), /^Not reviewing: nothing new since the approval at [0-9a-f]{40}\. Run a full review: /, 1);
  script(f, "reviewer", SILENT);
  stalled(f, await driver(f, "review"), /a verdict comment and a review that settles the unfinished work in agent\/demo\.review-1/, 2);
  assert.equal(copies(f), "agent/demo.review-1");
  script(f, "reviewer", APPROVES);
  handedOver(f, await driver(f, "review"), 3);
  assert.equal(copies(f), "");
});

test("a copy a person changed or checked out keeps nothing from being handed over, and stays", async () => {
  const f = reviewFixture(APPROVES);
  posted(f, "approved", main(f), f.start);
  for (const k of [1, 2]) G(f.target, "branch", "agent/demo.review-" + k, "agent/demo");
  const seat = path.join(f.root, "seat");
  G(f.target, "worktree", "add", "-q", seat, "agent/demo.review-1");
  writeFileSync(path.join(seat, "mine.txt"), "mine\n");
  G(seat, "add", "-A");
  G(seat, "commit", "-q", "-m", "mine");
  G(seat, "checkout", "-q", "agent/demo.review-2");
  handedOver(f, await driver(f, "auto"), 0);
  assert.equal(copies(f), "agent/demo.review-1\nagent/demo.review-2");
  assert.equal(G(seat, "log", "-1", "--format=%s", "agent/demo.review-1"), "mine");
});
