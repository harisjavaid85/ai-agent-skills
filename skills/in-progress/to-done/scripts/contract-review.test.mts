// The review, end to end with stub agent tools: what lands, what is saved, and
// when the PR is handed over.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  APPROVES,
  comments,
  driver,
  fix,
  followUp,
  G,
  heldDriver,
  labelsOf,
  outcome,
  OVERLOADED,
  posted,
  put,
  reap,
  reviewers,
  reviewFixture,
  script,
  statusOf,
  test,
  VERDICT,
  verdictFrom,
  waits,
} from "./contract-fixture.mts";

test("a review lands up to its last whole fix and saves the rest; the PR stays stalled", async () => {
  const f = reviewFixture("hooks; init; transcript; " + fix(1) + fix(2) + "kept=$(git rev-parse HEAD); echo 3 > fix3.txt; " + VERDICT + "; " + outcome("$kept"));
  const r = await driver(f, "review");
  assert.equal(r.status, 2, r.stderr);
  const status = statusOf(r);
  assert.equal(status.outcome.result, "stopped");
  assert.equal(status.outcome.reason, "PR #7 is missing a review that settles the unfinished work in agent/demo.review-1, so it stays a stalled PR");
  assert.equal(status.handed, false);
  const origin = f.root + "/origin.git";
  assert.equal(G(origin, "log", "-1", "--format=%s", "agent/demo"), "fix2");
  assert.equal(G(f.target, "show", "agent/demo.review-1:fix3.txt"), "3");
  assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.review-1"), "Save unfinished review work for PR #7", "a snapshot commit");
  assert.match(r.stderr, /review kept [0-9a-f]{7,} on agent\/demo\n/);
  assert.match(r.stderr, /kept the review's unfinished work as agent\/demo\.review-1/);
  assert.deepEqual(status.attention, ["kept the review's unfinished work as agent/demo.review-1"]);
  const labels = JSON.parse(readFileSync(path.join(f.stub, "pr.json"), "utf8")).labels;
  assert.ok(labels.includes("needs-info") && !labels.includes("ready-for-human"), "the PR stays stalled: " + labels);

  script(f, "reviewer", APPROVES);
  const again = await driver(f, "auto");
  assert.deepEqual([again.status, statusOf(again).handed, reviewers(f)], [0, true, 2], again.stderr);
  assert.equal(G(f.target, "branch", "--list", "agent/demo.review*"), "", "a review came first, and settled the copy");
});

test("a partial commit beyond kept and dirty files: both saved, agent/<slug> at kept", async () => {
  const f = reviewFixture("hooks; init; transcript; " + fix(1) + "kept=$(git rev-parse HEAD); " + fix(2) + "echo d > dirty.txt; " + VERDICT + "; " + outcome("$kept"));
  await driver(f, "review");
  assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo"), "fix1");
  assert.equal(G(f.target, "show", "agent/demo.review-1:dirty.txt"), "d");
  assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.review-1~1"), "fix2");
});

for (const [label, kept] of [
  ["HEAD", "HEAD"],
  ["a branch name", "agent/x"],
  ["an id naming no object", "1111111111111111111111111111111111111111"],
  ["a tree id", "$(git rev-parse HEAD^{tree})"],
  ["a commit outside the review", "$(git rev-parse main)"],
] as const) {
  test("kept given as " + label + " counts as the review's start: nothing lands", async () => {
    const f = reviewFixture("hooks; init; transcript; " + fix(1) + VERDICT + "; " + outcome(kept));
    const r = await driver(f, "review");
    assert.equal(G(f.target, "rev-parse", "agent/demo"), f.start, r.stderr);
    assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.review-1"), "fix1");
    assert.match(r.stderr, /it reported no valid outcome/);
    assert.doesNotMatch(r.stderr, /review kept/);
  });
}

test("a kept commit git cannot read stops the review: nothing lands, its work is saved, and the reason is git's", async () => {
  const LOST = "kept=$(git commit-tree HEAD^{tree} -p HEAD -m lost); o=$(git rev-parse --git-common-dir)/objects/$(echo $kept | sed 's,^..,&/,'); rm -f \"$o\"; echo junk > \"$o\"; ";
  const f = reviewFixture("hooks; init; transcript; " + fix(1) + LOST + VERDICT + "; " + outcome("$kept"));
  const r = await driver(f, "review");
  assert.equal(r.status, 2, r.stderr);
  assert.doesNotMatch(r.stderr, /it reported no valid outcome/);
  assert.match(statusOf(r).outcome.reason, /unable to unpack/);
  assert.equal(G(f.target, "rev-parse", "agent/demo"), f.start);
  assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.review-1"), "fix1");
  assert.ok(labelsOf(f).includes("needs-info") && !labelsOf(f).includes("ready-for-human"));
});

test("no outcome, and a correction that fails again: nothing lands", async () => {
  const f = reviewFixture("hooks; init; transcript; " + fix(1) + VERDICT + "; done_");
  script(f, "reviewer-retry", "init; transcript; done_ nothing");
  const r = await driver(f, "review");
  assert.equal(G(f.target, "rev-parse", "agent/demo"), f.start, r.stderr);
  assert.match(r.stderr, /it reported no valid outcome/);
});

test("kept given as a short id lands that commit", async () => {
  const f = reviewFixture("hooks; init; transcript; " + fix(1) + "kept=$(git rev-parse --short HEAD); " + fix(2) + VERDICT + "; " + outcome("$kept"));
  const r = await driver(f, "review");
  assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo"), "fix1", r.stderr);
  assert.doesNotMatch(r.stderr, /it reported no valid outcome/);
  assert.ok(r.stderr.includes("review kept " + G(f.target, "rev-parse", "--short", "agent/demo") + " on agent/demo"), r.stderr);
});

test("an outcome the retry corrects, with no completion signal, lands and hands over", async () => {
  const f = reviewFixture("hooks; init; transcript; " + fix(1) + VERDICT + "; git rev-parse HEAD > \"$STUB_DIR/kept\"; done_");
  script(f, "reviewer-retry", 'init; transcript; result "<outcome>{\\"kept\\":\\"$(cat "$STUB_DIR/kept")\\"}</outcome>"');
  const r = await driver(f, "review");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo"), "fix1");
  assert.match(r.stderr, /Handed PR #7 to @me\./);
  const status = statusOf(r);
  assert.deepEqual([status.outcome.result, status.handed, status.pr, status.phase], ["finished", true, 7, "pr-reviewer"]);
});

test("a verdict posted before the review's last fix keeps the PR stalled, naming the range it lacks", async () => {
  const f = reviewFixture("hooks; init; transcript; " + VERDICT + "; " + fix(1) + outcome("$(git rev-parse HEAD)"));
  const r = await driver(f, "review");
  assert.equal(r.status, 2, r.stderr);
  const [start, end] = [G(f.target, "rev-parse", "main"), G(f.root + "/origin.git", "rev-parse", "agent/demo")];
  assert.equal(G(f.target, "log", "-1", "--format=%s", end), "fix1");
  assert.equal(
    statusOf(r).outcome.reason,
    "PR #7 is missing an approval of " + start + ".." + end + " (the last verdict names `Reviewed: " + start + ".." + f.start + "`), so it stays a stalled PR",
  );
});

test("a clean review with no fixes lands nothing and hands over", async () => {
  const f = reviewFixture("hooks; init; transcript; " + VERDICT + "; " + outcome("$(git rev-parse HEAD)"));
  const r = await driver(f, "review");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(G(f.target, "rev-parse", "agent/demo"), f.start);
  assert.match(r.stderr, /Handed PR #7 to @me\./);
});
const RERUN = (since: string) => new RegExp("node \\S*loop\\.mts demo review " + since + "skills=worktree");

test("since=approved reviews from the approved commit, its own fixes included, and hands over", async () => {
  const f = reviewFixture("");
  const fork = G(f.target, "rev-parse", "main");
  const id = posted(f, "approved", fork, f.start);
  followUp(f, "follow-up");
  script(f, "reviewer", "hooks; init; transcript; " + fix(1) + verdictFrom(f.start) + "; " + outcome("$(git rev-parse HEAD)"));
  const r = await driver(f, "review", "since=approved");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /Handed PR #7 to @me\./);
  const prompt = readFileSync(path.join(f.stub, "prompt.reviewer"), "utf8");
  assert.ok(prompt.includes("**FIXED_POINT**: `" + f.start + "`"), "the range starts at the approved commit");
  assert.ok(prompt.includes("**FORK_POINT**: `" + fork + "`"));
  assert.ok(prompt.includes("**APPROVED_VERDICT**: `" + id + "`"));
  assert.match(r.stderr, RERUN("since=approved "));
});

test("since=approved with every comment declined and nothing committed hands over on the empty range", async () => {
  const f = reviewFixture("");
  posted(f, "approved", G(f.target, "rev-parse", "main"), f.start);
  writeFileSync(path.join(f.stub, "comments.json"), JSON.stringify([...comments(f), { id: "h1", body: "rename it", viewerDidAuthor: false }]));
  script(f, "reviewer", "hooks; init; transcript; " + verdictFrom(f.start) + "; " + outcome("$(git rev-parse HEAD)"));
  const r = await driver(f, "review", "since=approved");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(comments(f).at(-1)!.body.split("\n").includes("Reviewed: " + f.start + ".." + f.start));
  assert.ok(labelsOf(f).includes("ready-for-human"));
});

test("a partial review that does not approve names the partial rerun, which starts at the same commit again", async () => {
  const f = reviewFixture("");
  const id = posted(f, "approved", G(f.target, "rev-parse", "main"), f.start);
  followUp(f, "follow-up");
  script(f, "reviewer", "hooks; init; transcript; " + verdictFrom(f.start).replace("approved", "not approved (budget spent)") + "; " + outcome("$(git rev-parse HEAD)"));
  for (let run = 0; run < 2; run++) {
    const r = await driver(f, "review", "since=approved");
    assert.equal(r.status, 2, r.stderr);
    assert.match(statusOf(r).outcome.reason, /not approved \(budget spent\)/);
    assert.match(r.stderr, RERUN("since=approved "));
    const prompt = readFileSync(path.join(f.stub, "prompt.reviewer"), "utf8");
    assert.ok(prompt.includes("**FIXED_POINT**: `" + f.start + "`") && prompt.includes("**APPROVED_VERDICT**: `" + id + "`"));
  }
});

test("since=approved with no approved commit, or nothing new, starts no reviewer, posts nothing, leaves the PR as it was and names the full review", async () => {
  const f = reviewFixture("");
  writeFileSync(path.join(f.stub, "pr.json"), JSON.stringify({ labels: ["spec:demo", "ready-for-human"] }));
  let r = await driver(f, "review", "since=approved");
  assert.equal(r.status, 2, r.stderr);
  assert.match(statusOf(r).outcome.reason, /^Not reviewing: PR #7 has no approved commit to review from\. Run a full review: /);
  assert.match(statusOf(r).outcome.reason, RERUN(""));
  posted(f, "approved", G(f.target, "rev-parse", "main"), f.start);
  r = await driver(f, "review", "since=approved");
  assert.equal(r.status, 2, r.stderr);
  assert.ok(statusOf(r).outcome.reason.startsWith("Not reviewing: nothing new since the approval at " + f.start + ". Run a full review: "), statusOf(r).outcome.reason);
  assert.match(statusOf(r).outcome.reason, RERUN(""));
  assert.equal(reviewers(f), 0);
  assert.equal(comments(f).length, 1);
  assert.deepEqual(labelsOf(f), ["spec:demo", "ready-for-human"]);
});

test("since=approved with an approval of a commit this clone lacks names the full review", async () => {
  const f = reviewFixture("");
  posted(f, "approved", G(f.target, "rev-parse", "main"), "1".repeat(40));
  const r = await driver(f, "review", "since=approved");
  assert.equal(r.status, 2, r.stderr);
  assert.match(statusOf(r).outcome.reason, /^Not reviewing: PR #7 has no approved commit to review from\. Run a full review: /);
  assert.equal(reviewers(f), 0);
});

test("since=approved is refused once the base is merged in", async () => {
  const f = reviewFixture("");
  posted(f, "approved", G(f.target, "rev-parse", "main"), f.start);
  const wt = path.join(f.root, "merge");
  G(f.target, "worktree", "add", "-q", "--detach", wt, "main");
  put(wt, "base-change");
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "base moves");
  G(wt, "push", "-q", "origin", "HEAD:main");
  const moved = G(wt, "rev-parse", "HEAD");
  G(wt, "checkout", "-q", "agent/demo");
  G(wt, "merge", "-q", "--no-edit", moved);
  G(wt, "push", "-q", "origin", "agent/demo");
  G(f.target, "worktree", "remove", "--force", wt);
  const r = await driver(f, "review", "since=approved");
  assert.equal(r.status, 2, r.stderr);
  assert.match(statusOf(r).outcome.reason, /^Not reviewing: PR #7 has no approved commit to review from\. /);
  assert.equal(reviewers(f), 0);
});

test("a partial review that fails after posting its approval hands over, and is not started again from the commit that approval passed", async () => {
  const f = reviewFixture("");
  posted(f, "approved", G(f.target, "rev-parse", "main"), f.start);
  followUp(f, "follow-up");
  script(f, "reviewer", "hooks; init; transcript; " + verdictFrom(f.start) + '; result "API Error: 529 overloaded"; exit 1');
  const r = await driver(f, "review", "since=approved");
  assert.deepEqual([r.status, statusOf(r).handed, reviewers(f)], [0, true, 1], r.stderr);
  assert.ok(labelsOf(f).includes("ready-for-human"));
});

test("a plain review stays full after an approval", async () => {
  const f = reviewFixture("");
  const fork = G(f.target, "rev-parse", "main");
  posted(f, "approved", fork, f.start);
  followUp(f, "follow-up");
  script(f, "reviewer", "hooks; init; transcript; " + VERDICT + "; " + outcome("$(git rev-parse HEAD)"));
  const r = await driver(f, "review");
  assert.equal(r.status, 0, r.stderr);
  const prompt = readFileSync(path.join(f.stub, "prompt.reviewer"), "utf8");
  assert.ok(prompt.includes("**FIXED_POINT**: `" + fork + "`") && prompt.includes("**APPROVED_VERDICT**: `none`"));
  assert.doesNotMatch(r.stderr, /since=approved/);
});
/** Commits to agent/demo, then moves it and, since the stub gh reads it, the PR's head. */
const MOVE = (body: string) => 'wt="$STUB_DIR/move"; git worktree add -q --detach "$wt" agent/demo; (cd "$wt"; ' + body + '; git add -A; git commit -q -m moved; git update-ref refs/heads/agent/demo HEAD); git worktree remove --force "$wt"; ';

test("a PR whose queue is not drained is not reviewed, with --force too, and names what is missing", async () => {
  for (const force of [[], ["--force"]]) {
    const f = reviewFixture("hooks; init; transcript; " + VERDICT + "; " + outcome("$(git rev-parse HEAD)"));
    const wt = path.join(f.root, "reopen");
    G(f.target, "worktree", "add", "-q", wt, "agent/demo");
    put(wt, ".scratch/demo/issues/02-b.md", "# 02: B\n\nStatus: ready-for-agent\n");
    G(wt, "commit", "-q", "-a", "-m", "reopen");
    G(f.target, "worktree", "remove", "--force", wt);
    G(f.target, "push", "-q", "origin", "agent/demo");
    const r = await driver(f, "review", ...force);
    assert.equal(r.status, 2, r.stderr);
    assert.equal(statusOf(r).outcome.reason, "Not reviewing: PR #7 is missing a drained queue (1 ticket remains)");
    assert.equal(reviewers(f), 0);
  }
});

for (const [label, body, missing] of [
  ["the queue changed", "sed -i 's/Status: closed/Status: ready-for-agent/' .scratch/demo/issues/02-b.md", /a drained queue \(1 ticket remains\)$/],
  ["the branch and the PR's head moved together", "echo x > x.txt", /its head at [0-9a-f]{40} \(it is at [0-9a-f]{40}\) and the local `agent\/demo` at [0-9a-f]{40} \(it is at [0-9a-f]{40}\)$/],
] as const) {
  test("no second reviewer session starts when " + label + " after a first attempt failed", async () => {
    const f = reviewFixture("hooks; init; transcript; " + MOVE(body) + 'result "API Error: 529 overloaded"; exit 1');
    const r = await driver(f, "review");
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /pr-reviewer: transient failure, retrying in 30s/);
    assert.match(statusOf(r).outcome.reason, /^Not reviewing: PR #7 is missing /);
    assert.match(statusOf(r).outcome.reason, missing);
    assert.equal(reviewers(f), 1);
    const labels = JSON.parse(readFileSync(path.join(f.stub, "pr.json"), "utf8")).labels;
    assert.ok(labels.includes("needs-info") && !labels.includes("ready-for-human"), "the PR stays stalled: " + labels);
  });
}

test("a fault that lasts is waited out 30, 60 and 120 seconds, and then ends the review", async () => {
  const f = reviewFixture("hooks; init; transcript; " + OVERLOADED);
  const r = await driver(f, "review");
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(waits(f), [30, 60, 120]);
  assert.equal(reviewers(f), 4);
  assert.equal(statusOf(r).outcome.reason, "Incomplete: API Error: 529 overloaded");
});

test("a branch that moves during a finished review: nothing lands, its fixes are saved, and the PR stays stalled, saying so", async () => {
  const f = reviewFixture("hooks; init; transcript; " + MOVE("echo x > x.txt") + fix(1) + VERDICT + "; " + outcome("$(git rev-parse HEAD)"));
  const r = await driver(f, "review");
  assert.equal(r.status, 2, r.stderr);
  const moved = G(f.target, "rev-parse", "agent/demo");
  const kept = G(f.target, "rev-parse", "agent/demo.review-1");
  assert.equal(G(f.target, "log", "-1", "--format=%s", moved), "moved");
  assert.equal(G(f.target, "log", "-1", "--format=%s", kept), "fix1");
  assert.equal(
    statusOf(r).outcome.reason,
    "PR #7 is missing an approval of " + G(f.target, "rev-parse", "main") + ".." + moved + " (the last verdict names `Reviewed: " + G(f.target, "rev-parse", "main") + ".." + kept + "`)" +
      " and a review that settles the unfinished work in agent/demo.review-1, so it stays a stalled PR",
  );
  const labels = JSON.parse(readFileSync(path.join(f.stub, "pr.json"), "utf8")).labels;
  assert.ok(labels.includes("needs-info") && !labels.includes("ready-for-human"), "the PR stays stalled: " + labels);
});

test("a reviewer reporting another mode: nothing lands, the branch is saved, the run exits as a systemic fault", async () => {
  const f = reviewFixture(fix(1) + "hooks; init default; sleep 2; " + fix(2) + "done_");
  const r = await driver(f, "review");
  assert.equal(r.status, 1, r.stderr);
  assert.equal(G(f.target, "rev-parse", "agent/demo"), f.start);
  assert.equal(G(f.root + "/origin.git", "rev-parse", "agent/demo"), f.start);
  assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.review-1"), "fix1", "the branch is saved");
  assert.match(r.stderr, /kept the review's unfinished work as agent\/demo\.review-1/);
});

for (const space of [false, true]) {
  test("a driver killed mid-review" + (space ? ", the target under a path holding a space" : "") + ": the next review saves the leftover branch first, and the prompt reopens an unlanded fix", async () => {
    const f = reviewFixture((tag) => "hooks; init; transcript; " + fix(1) + "touch \"$STUB_DIR/started\"; exec -a " + tag + "-review sleep 60", { space });
    assert.equal(f.target.includes(" "), space);
    const child = await heldDriver(f, "review");
    child.kill("SIGKILL");
    await new Promise((r) => child.once("exit", r));
    await reap(f.tag);
    script(f, "reviewer", "hooks; init; transcript; " + VERDICT + "; " + outcome("$(git rev-parse HEAD)"));
    const r = await driver(f, "review");
    assert.match(r.stderr, /kept an interrupted planner, composer or review session's unfinished work as agent\/demo\.review-1/);
    assert.match(r.stderr, /Handed PR #7 to @me\./);
    const saved = r.stderr.match(/deleted agent\/demo\.review-1 \(was ([0-9a-f]{40})\)/)?.[1];
    assert.ok(saved, "the hand-over deletes the copy and names its sha: " + r.stderr);
    assert.equal(G(f.target, "log", "-1", "--format=%s", saved), "fix1");
    assert.equal(G(f.target, "branch", "--list", "agent/demo.review*"), "");
    assert.deepEqual(statusOf(r).attention, [], "the copy's entry went with it");
    assert.equal(G(f.root + "/origin.git", "rev-parse", "agent/demo"), f.start);
    assert.match(readFileSync(path.join(f.stub, "prompt.reviewer"), "utf8"), /leaves the comment open/);
  });
}