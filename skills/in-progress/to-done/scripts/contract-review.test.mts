// The review, end to end with stub agent tools: what lands, what is saved, and
// when the PR is handed over.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  comments,
  driver,
  driverFixture,
  followUp,
  G,
  heldDriver,
  labelsOf,
  outcome,
  posted,
  put,
  reap,
  reviewers,
  script,
  statusOf,
  VERDICT,
} from "./contract-fixture.mts";

/** A drained queue on a published agent/demo, an open stalled PR #7, and a reviewer script. */
function reviewFixture(reviewer: string | ((tag: string) => string), opts?: Parameters<typeof driverFixture>[0]) {
  const f = driverFixture(opts);
  const wt = path.join(f.root, "seed");
  G(f.target, "worktree", "add", "-q", wt, "-b", "agent/demo", "main");
  for (const t of ["01-a", "02-b"]) put(wt, ".scratch/demo/issues/" + t + ".md", "# x\n\nStatus: closed\n");
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "queue");
  G(f.target, "worktree", "remove", "--force", wt);
  G(f.target, "push", "-q", "origin", "agent/demo");
  writeFileSync(path.join(f.stub, "pr.json"), JSON.stringify({ labels: ["spec:demo", "needs-info"] }));
  script(f, "reviewer", typeof reviewer === "string" ? reviewer : reviewer(f.tag));
  return { ...f, start: G(f.target, "rev-parse", "agent/demo") };
}
const fix = (n: number) => "echo " + n + " > fix" + n + ".txt; git add -A; git commit -q -m fix" + n + "; ";

test("a review lands up to its last whole fix and saves the rest; the PR stays stalled", () => {
  const f = reviewFixture("hooks; init; transcript; " + fix(1) + fix(2) + "kept=$(git rev-parse HEAD); echo 3 > fix3.txt; " + VERDICT + "; " + outcome("$kept"));
  const r = driver(f, "review");
  assert.equal(r.status, 2, r.stderr);
  const status = statusOf(r);
  assert.equal(status.outcome.result, "stopped");
  assert.match(status.outcome.reason, /PR #7 is missing a finished review attempt/);
  assert.equal(status.handed, false);
  const origin = f.root + "/origin.git";
  assert.equal(G(origin, "log", "-1", "--format=%s", "agent/demo"), "fix2");
  assert.equal(G(f.target, "show", "agent/demo.review-1:fix3.txt"), "3");
  assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.review-1"), "Save unfinished review work for PR #7", "a snapshot commit");
  assert.match(r.stderr, /review kept [0-9a-f]{7,} on agent\/demo\n/);
  assert.match(r.stderr, /kept the review's unfinished work as agent\/demo\.review-1/);
  assert.match(status.outcome.reason, /a finished review attempt \(a fix was blocked\)/);
  assert.deepEqual(status.attention, ["kept the review's unfinished work as agent/demo.review-1"]);
  const labels = JSON.parse(readFileSync(path.join(f.stub, "pr.json"), "utf8")).labels;
  assert.ok(labels.includes("needs-info") && !labels.includes("ready-for-human"), "the PR stays stalled: " + labels);
});

test("a partial commit beyond kept and dirty files: both saved, agent/<slug> at kept", () => {
  const f = reviewFixture("hooks; init; transcript; " + fix(1) + "kept=$(git rev-parse HEAD); " + fix(2) + "echo d > dirty.txt; " + VERDICT + "; " + outcome("$kept"));
  driver(f, "review");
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
  test("kept given as " + label + " counts as the review's start: nothing lands", () => {
    const f = reviewFixture("hooks; init; transcript; " + fix(1) + VERDICT + "; " + outcome(kept));
    const r = driver(f, "review");
    assert.equal(G(f.target, "rev-parse", "agent/demo"), f.start, r.stderr);
    assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.review-1"), "fix1");
    assert.match(r.stderr, /it reported no valid outcome/);
    assert.doesNotMatch(r.stderr, /review kept/);
  });
}

test("a kept commit git cannot read stops the review: nothing lands, its work is saved, and the reason is git's", () => {
  const LOST = "kept=$(git commit-tree HEAD^{tree} -p HEAD -m lost); o=$(git rev-parse --git-common-dir)/objects/$(echo $kept | sed 's,^..,&/,'); rm -f \"$o\"; echo junk > \"$o\"; ";
  const f = reviewFixture("hooks; init; transcript; " + fix(1) + LOST + VERDICT + "; " + outcome("$kept"));
  const r = driver(f, "review");
  assert.equal(r.status, 2, r.stderr);
  assert.doesNotMatch(r.stderr, /it reported no valid outcome/);
  assert.match(statusOf(r).outcome.reason, /unable to unpack/);
  assert.equal(G(f.target, "rev-parse", "agent/demo"), f.start);
  assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.review-1"), "fix1");
  assert.ok(labelsOf(f).includes("needs-info") && !labelsOf(f).includes("ready-for-human"));
});

test("no outcome, and a correction that fails again: nothing lands", () => {
  const f = reviewFixture("hooks; init; transcript; " + fix(1) + VERDICT + "; done_");
  script(f, "reviewer-retry", "init; transcript; done_ nothing");
  const r = driver(f, "review");
  assert.equal(G(f.target, "rev-parse", "agent/demo"), f.start, r.stderr);
  assert.match(r.stderr, /it reported no valid outcome/);
});

test("kept given as a short id lands that commit", () => {
  const f = reviewFixture("hooks; init; transcript; " + fix(1) + "kept=$(git rev-parse --short HEAD); " + fix(2) + VERDICT + "; " + outcome("$kept"));
  const r = driver(f, "review");
  assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo"), "fix1", r.stderr);
  assert.doesNotMatch(r.stderr, /it reported no valid outcome/);
  assert.ok(r.stderr.includes("review kept " + G(f.target, "rev-parse", "--short", "agent/demo") + " on agent/demo"), r.stderr);
});

test("an outcome the retry corrects, with no completion signal, lands and hands over", () => {
  const f = reviewFixture("hooks; init; transcript; " + fix(1) + VERDICT + "; git rev-parse HEAD > \"$STUB_DIR/kept\"; done_");
  script(f, "reviewer-retry", 'init; transcript; result "<outcome>{\\"kept\\":\\"$(cat "$STUB_DIR/kept")\\"}</outcome>"');
  const r = driver(f, "review");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo"), "fix1");
  assert.match(r.stderr, /Handed PR #7 to @me\./);
  const status = statusOf(r);
  assert.deepEqual([status.outcome.result, status.handed, status.pr, status.phase], ["finished", true, 7, "pr-reviewer"]);
});

test("a verdict posted before the review's last fix keeps the PR stalled, naming the range it should carry", () => {
  const f = reviewFixture("hooks; init; transcript; " + VERDICT + "; " + fix(1) + outcome("$(git rev-parse HEAD)"));
  const r = driver(f, "review");
  assert.equal(r.status, 2, r.stderr);
  const [start, end] = [G(f.target, "rev-parse", "main"), G(f.root + "/origin.git", "rev-parse", "agent/demo")];
  assert.equal(G(f.target, "log", "-1", "--format=%s", end), "fix1");
  assert.equal(
    statusOf(r).outcome.reason,
    "PR #7 is missing a `Reviewed: " + start + ".." + end + "` line under the verdict's `Cross-check:` line, so it stays a stalled PR",
  );
});

test("a clean review with no fixes lands nothing and hands over", () => {
  const f = reviewFixture("hooks; init; transcript; " + VERDICT + "; " + outcome("$(git rev-parse HEAD)"));
  const r = driver(f, "review");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(G(f.target, "rev-parse", "agent/demo"), f.start);
  assert.match(r.stderr, /Handed PR #7 to @me\./);
});
const RERUN = (since: string) => new RegExp("node \\S*loop\\.mts demo review " + since + "skills=worktree");
/** VERDICT, for the commits after `start`. */
const verdictFrom = (start: string) => VERDICT.replace("$(git merge-base origin/main HEAD)", start);

test("since=approved reviews from the approved commit, its own fixes included, and hands over", () => {
  const f = reviewFixture("");
  const fork = G(f.target, "rev-parse", "main");
  const id = posted(f, "approved", fork, f.start);
  followUp(f, "follow-up");
  script(f, "reviewer", "hooks; init; transcript; " + fix(1) + verdictFrom(f.start) + "; " + outcome("$(git rev-parse HEAD)"));
  const r = driver(f, "review", "since=approved");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /Handed PR #7 to @me\./);
  const prompt = readFileSync(path.join(f.stub, "prompt.reviewer"), "utf8");
  assert.ok(prompt.includes("**FIXED_POINT**: `" + f.start + "`"), "the range starts at the approved commit");
  assert.ok(prompt.includes("**FORK_POINT**: `" + fork + "`"));
  assert.ok(prompt.includes("**APPROVED_VERDICT**: `" + id + "`"));
  assert.match(r.stderr, RERUN("since=approved "));
});

test("since=approved with every comment declined and nothing committed hands over on the empty range", () => {
  const f = reviewFixture("");
  posted(f, "approved", G(f.target, "rev-parse", "main"), f.start);
  writeFileSync(path.join(f.stub, "comments.json"), JSON.stringify([...comments(f), { id: "h1", body: "rename it", viewerDidAuthor: false }]));
  script(f, "reviewer", "hooks; init; transcript; " + verdictFrom(f.start) + "; " + outcome("$(git rev-parse HEAD)"));
  const r = driver(f, "review", "since=approved");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(comments(f).at(-1)!.body.endsWith("Reviewed: " + f.start + ".." + f.start));
  assert.ok(labelsOf(f).includes("ready-for-human"));
});

test("a partial review that does not approve names the partial rerun, which starts at the same commit again", () => {
  const f = reviewFixture("");
  const id = posted(f, "approved", G(f.target, "rev-parse", "main"), f.start);
  followUp(f, "follow-up");
  script(f, "reviewer", "hooks; init; transcript; " + verdictFrom(f.start).replace("approved", "not approved (budget spent)") + "; " + outcome("$(git rev-parse HEAD)"));
  for (let run = 0; run < 2; run++) {
    const r = driver(f, "review", "since=approved");
    assert.equal(r.status, 2, r.stderr);
    assert.match(statusOf(r).outcome.reason, /not approved \(budget spent\)/);
    assert.match(r.stderr, RERUN("since=approved "));
    const prompt = readFileSync(path.join(f.stub, "prompt.reviewer"), "utf8");
    assert.ok(prompt.includes("**FIXED_POINT**: `" + f.start + "`") && prompt.includes("**APPROVED_VERDICT**: `" + id + "`"));
  }
});

test("since=approved with no approved commit, or nothing new, starts no reviewer, posts nothing, leaves the PR as it was and names the full review", () => {
  const f = reviewFixture("");
  writeFileSync(path.join(f.stub, "pr.json"), JSON.stringify({ labels: ["spec:demo", "ready-for-human"] }));
  let r = driver(f, "review", "since=approved");
  assert.equal(r.status, 2, r.stderr);
  assert.match(statusOf(r).outcome.reason, /^Not reviewing: PR #7 has no approved commit to review from\. Run a full review: /);
  assert.match(statusOf(r).outcome.reason, RERUN(""));
  posted(f, "approved", G(f.target, "rev-parse", "main"), f.start);
  r = driver(f, "review", "since=approved");
  assert.equal(r.status, 2, r.stderr);
  assert.ok(statusOf(r).outcome.reason.startsWith("Not reviewing: nothing new since the approval at " + f.start + ". Run a full review: "), statusOf(r).outcome.reason);
  assert.match(statusOf(r).outcome.reason, RERUN(""));
  assert.equal(reviewers(f), 0);
  assert.equal(comments(f).length, 1);
  assert.deepEqual(labelsOf(f), ["spec:demo", "ready-for-human"]);
});

test("since=approved with an approval of a commit this clone lacks names the full review", () => {
  const f = reviewFixture("");
  posted(f, "approved", G(f.target, "rev-parse", "main"), "1".repeat(40));
  const r = driver(f, "review", "since=approved");
  assert.equal(r.status, 2, r.stderr);
  assert.match(statusOf(r).outcome.reason, /^Not reviewing: PR #7 has no approved commit to review from\. Run a full review: /);
  assert.equal(reviewers(f), 0);
});

test("since=approved is refused once the base is merged in", () => {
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
  const r = driver(f, "review", "since=approved");
  assert.equal(r.status, 2, r.stderr);
  assert.match(statusOf(r).outcome.reason, /^Not reviewing: PR #7 has no approved commit to review from\. /);
  assert.equal(reviewers(f), 0);
});

test("a partial review that fails after posting its approval is not started again from the commit that approval passed", () => {
  const f = reviewFixture("");
  posted(f, "approved", G(f.target, "rev-parse", "main"), f.start);
  const tip = followUp(f, "follow-up");
  script(f, "reviewer", "hooks; init; transcript; " + verdictFrom(f.start) + '; result "API Error: 529 overloaded"; exit 1');
  const r = driver(f, "review", "since=approved");
  assert.equal(r.status, 2, r.stderr);
  assert.ok(statusOf(r).outcome.reason.startsWith("Not reviewing: nothing new since the approval at " + tip + ". "), statusOf(r).outcome.reason);
  assert.equal(reviewers(f), 1);
  assert.ok(labelsOf(f).includes("needs-info"));
});

test("a plain review stays full after an approval", () => {
  const f = reviewFixture("");
  const fork = G(f.target, "rev-parse", "main");
  posted(f, "approved", fork, f.start);
  followUp(f, "follow-up");
  script(f, "reviewer", "hooks; init; transcript; " + VERDICT + "; " + outcome("$(git rev-parse HEAD)"));
  const r = driver(f, "review");
  assert.equal(r.status, 0, r.stderr);
  const prompt = readFileSync(path.join(f.stub, "prompt.reviewer"), "utf8");
  assert.ok(prompt.includes("**FIXED_POINT**: `" + fork + "`") && prompt.includes("**APPROVED_VERDICT**: `none`"));
  assert.doesNotMatch(r.stderr, /since=approved/);
});
/** Commits to agent/demo, then moves it and, since the stub gh reads it, the PR's head. */
const MOVE = (body: string) => 'wt="$STUB_DIR/move"; git worktree add -q --detach "$wt" agent/demo; (cd "$wt"; ' + body + '; git add -A; git commit -q -m moved; git update-ref refs/heads/agent/demo HEAD); git worktree remove --force "$wt"; ';

test("a PR whose queue is not drained is not reviewed, with --force too, and names what is missing", () => {
  for (const force of [[], ["--force"]]) {
    const f = reviewFixture("hooks; init; transcript; " + VERDICT + "; " + outcome("$(git rev-parse HEAD)"));
    const wt = path.join(f.root, "reopen");
    G(f.target, "worktree", "add", "-q", wt, "agent/demo");
    put(wt, ".scratch/demo/issues/02-b.md", "# 02: B\n\nStatus: ready-for-agent\n");
    G(wt, "commit", "-q", "-a", "-m", "reopen");
    G(f.target, "worktree", "remove", "--force", wt);
    G(f.target, "push", "-q", "origin", "agent/demo");
    const r = driver(f, "review", ...force);
    assert.equal(r.status, 2, r.stderr);
    assert.equal(statusOf(r).outcome.reason, "Not reviewing: PR #7 is missing a drained queue (1 ticket remains)");
    assert.equal(reviewers(f), 0);
  }
});

for (const [label, body, missing] of [
  ["the queue changed", "sed -i 's/Status: closed/Status: ready-for-agent/' .scratch/demo/issues/02-b.md", /a drained queue \(1 ticket remains\)$/],
  ["the branch and the PR's head moved together", "echo x > x.txt", /its head at [0-9a-f]{40} \(it is at [0-9a-f]{40}\) and the local `agent\/demo` at [0-9a-f]{40} \(it is at [0-9a-f]{40}\)$/],
] as const) {
  test("no second reviewer session starts when " + label + " after a first attempt failed", () => {
    const f = reviewFixture("hooks; init; transcript; " + MOVE(body) + 'result "API Error: 529 overloaded"; exit 1');
    const r = driver(f, "review");
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /pr-reviewer: transient failure, retrying in 30s/);
    assert.match(statusOf(r).outcome.reason, /^Not reviewing: PR #7 is missing /);
    assert.match(statusOf(r).outcome.reason, missing);
    assert.equal(reviewers(f), 1);
    const labels = JSON.parse(readFileSync(path.join(f.stub, "pr.json"), "utf8")).labels;
    assert.ok(labels.includes("needs-info") && !labels.includes("ready-for-human"), "the PR stays stalled: " + labels);
  });
}

test("a fault that lasts is waited out 30, 60 and 120 seconds, and then ends the review", () => {
  const f = reviewFixture('hooks; init; transcript; result "API Error: 529 overloaded"; exit 1');
  const r = driver(f, "review");
  assert.equal(r.status, 2, r.stderr);
  assert.deepEqual(readFileSync(path.join(f.stub, "retry-waits"), "utf8").trim().split("\n"), ["30000", "60000", "120000"]);
  assert.equal(reviewers(f), 4);
  assert.match(statusOf(r).outcome.reason, /529 overloaded/);
});

test("a branch that moves during a finished review: nothing lands, its fixes are saved, and the PR stays stalled, saying so", () => {
  const f = reviewFixture("hooks; init; transcript; " + MOVE("echo x > x.txt") + fix(1) + VERDICT + "; " + outcome("$(git rev-parse HEAD)"));
  const r = driver(f, "review");
  assert.equal(r.status, 2, r.stderr);
  const moved = G(f.target, "rev-parse", "agent/demo");
  const kept = G(f.target, "rev-parse", "agent/demo.review-1");
  assert.equal(G(f.target, "log", "-1", "--format=%s", moved), "moved");
  assert.equal(G(f.target, "log", "-1", "--format=%s", kept), "fix1");
  assert.equal(
    statusOf(r).outcome.reason,
    "PR #7 is missing its head at " + kept + " (it is at " + moved + ") and the local `agent/demo` at " + kept + " (it is at " + moved + ")" +
      " and a finished review attempt (agent/demo moved during the review), so it stays a stalled PR",
  );
  const labels = JSON.parse(readFileSync(path.join(f.stub, "pr.json"), "utf8")).labels;
  assert.ok(labels.includes("needs-info") && !labels.includes("ready-for-human"), "the PR stays stalled: " + labels);
});

test("a reviewer reporting another mode: nothing lands, the branch is saved, the run exits as a systemic fault", () => {
  const f = reviewFixture(fix(1) + "hooks; init default; sleep 2; " + fix(2) + "done_");
  const r = driver(f, "review");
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
    const r = driver(f, "review");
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