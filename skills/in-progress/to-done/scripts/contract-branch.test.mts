// The shared branch and the launch, end to end with stub agent tools: how the
// two sides are brought level, what a launch refuses, and how it reads the queue.
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import {
  ASKS_OR_CLOSES,
  calls,
  CLOSES,
  comments,
  driver,
  driverFixture,
  flag,
  followUp,
  G,
  github,
  implementers,
  type Issue,
  issue,
  labelsOf,
  LANDS,
  localQueue,
  onOrigin,
  PLANS,
  posted,
  put,
  refusePushes,
  reviewers,
  script,
  setIssue,
  statusOf,
  test,
  TICKET_1,
  unflag,
  withWork,
} from "./contract-fixture.mts";

/** Shell: commits `file` on top of `from`, without a checkout, and leaves the commit in $c. */
const COMMIT = (file: string, from: string) =>
  "b=$(echo x | git hash-object -w --stdin); c=$(export GIT_INDEX_FILE=$(mktemp -u); git read-tree " + from + "; git update-index --add --cacheinfo 100644,$b," + file + "; git commit-tree $(git write-tree) -p " + from + " -m " + file + "); ";
const reflessPush = (to: string) => "git push -q origin $c:refs/heads/" + to + "; ";
/** LANDS for every ticket; while ticket 2 is first built, `meanwhile` runs. */
const MEANWHILE = (meanwhile: string) => '[ "$(git branch --show-current)" = agent/demo.2 ] && [ ! -f "$STUB_DIR/meanwhile" ] && { touch "$STUB_DIR/meanwhile"; ' + meanwhile + "}\n" + LANDS;

for (const [label, meanwhile, line] of [
  ["made only on origin", COMMIT("theirs.txt", "agent/demo") + reflessPush("agent/demo"), "fetched agent/demo: 1 commit from origin"],
  ["made locally", COMMIT("theirs.txt", "agent/demo") + "git update-ref refs/heads/agent/demo $c; ", "published agent/demo: 1 commit origin lacked"],
] as const) {
  test("a commit " + label + " on agent/demo while a ticket is built: the attempt is saved and the ticket built again on top of it", async () => {
    const f = github({ number: 1 }, { number: 2 });
    script(f, "implementer", MEANWHILE(meanwhile));
    const r = await driver(f, "auto");
    const s = statusOf(r);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stderr.includes("   " + line + "\n   ticket 2 did not close: agent/demo moved while it was being built\n→ ticket 2 (attempt 2/3)"), r.stderr);
    assert.deepEqual([s.tickets, s.attention], [{ closed: [1, 2], stuck: [], remaining: [] }, []]);
    for (const file of ["theirs.txt", "work-1.txt", "work-2.txt"]) G(f.root + "/origin.git", "cat-file", "-e", "agent/demo:" + file);
  });
}

test("a standalone implement whose branch moved did not close, as for any failed attempt", async () => {
  const f = github({ number: 2 });
  withWork(f);
  script(f, "implementer", MEANWHILE(COMMIT("theirs.txt", "agent/demo") + reflessPush("agent/demo")));
  const r = await driver(f, "implement", "2");
  assert.equal(r.status, 2, r.stderr);
  assert.equal(statusOf(r).outcome.reason, "ticket 2 did not close: agent/demo moved while it was being built");
  assert.deepEqual(statusOf(r).tickets.stuck, [{ ticket: 2, branch: "agent/demo.wip-2-1" }], "the local copy: nothing published it");
});

for (const [label, meanwhile, reason] of [
  ["both sides get a commit the other lacks", COMMIT("theirs.txt", "agent/demo") + reflessPush("agent/demo") + COMMIT("ours.txt", "agent/demo") + "git update-ref refs/heads/agent/demo $c; ", /^Incomplete: agent\/demo and its remote have diverged/],
  ["origin can no longer be read", "mv \"$(git remote get-url origin)\" \"$STUB_DIR/gone.git\"; ", /^Incomplete: could not read agent\/demo on its push remote/],
] as const) {
  test("when " + label + " while a ticket is built, the run stops, moves neither side and saves the attempt", async () => {
    const f = github({ number: 1 }, { number: 2 });
    script(f, "implementer", MEANWHILE(meanwhile + 'git rev-parse agent/demo > "$STUB_DIR/ours"; '));
    const r = await driver(f, "auto");
    const s = statusOf(r);
    assert.equal(r.status, 1, r.stderr);
    assert.match(s.outcome.reason, reason);
    assert.equal(G(f.target, "rev-parse", "agent/demo"), readFileSync(path.join(f.stub, "ours"), "utf8").trim());
    if (label.startsWith("both")) assert.equal(G(f.root + "/origin.git", "log", "-1", "--format=%s", "agent/demo"), "theirs.txt");
    assert.deepEqual(s.tickets, { closed: [1], stuck: [{ ticket: 2, branch: "agent/demo.wip-2-1" }], remaining: [2] });
    assert.match(s.attention.join("\n"), /^Could not file the partial PR: /m);
  });
}

test("a branch deleted on origin mid-run is pushed again, since it has work", async () => {
  const f = github({ number: 1 }, { number: 2 });
  script(f, "implementer", MEANWHILE("git push -q origin :refs/heads/agent/demo; "));
  const r = await driver(f, "auto");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(onOrigin(f, "agent/demo"), G(f.target, "rev-parse", "agent/demo"));
});

test("a repository's own push settings never send agent/demo elsewhere", async () => {
  const f = github({ number: 1 });
  const main = onOrigin(f, "main");
  G(f.target, "config", "remote.origin.push", "refs/heads/agent/demo:refs/heads/main");
  const r = await driver(f, "implement", "1");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([onOrigin(f, "main"), onOrigin(f, "agent/demo")], [main, G(f.target, "rev-parse", "agent/demo")]);
});

/** Commits to agent/demo without publishing it. */
const aheadOfOrigin = (f: ReturnType<typeof driverFixture>): void => {
  const ahead = path.join(f.root, "ahead");
  G(f.target, "worktree", "add", "-q", ahead, "agent/demo");
  G(ahead, "commit", "-q", "--allow-empty", "-m", "ahead");
  G(f.target, "worktree", "remove", "--force", ahead);
};

test("a ready PR that cannot be stalled blocks the push, and the launch stops", async () => {
  const f = github({ number: 1 });
  const published = withWork(f);
  aheadOfOrigin(f);
  flag(f, "pr.json", JSON.stringify({ labels: ["spec:demo", "ready-for-human"] }));
  flag(f, "pr-edit-fails");
  const r = await driver(f, "auto");
  assert.equal(r.status, 2, r.stderr);
  assert.match(statusOf(r).outcome.reason, /^Refusing to start: [^]*HTTP 403/);
  assert.deepEqual([onOrigin(f, "agent/demo"), calls(f.stub)], [published, []]);
});

test("a local queue whose branch is missing here is fetched and worked", async () => {
  const f = driverFixture({ fresh: true });
  script(f, "implementer", CLOSES);
  assert.equal((await driver(f, "implement", "1")).status, 0);
  G(f.target, "branch", "-D", "agent/demo");
  rmSync(path.join(f.target, ".scratch"), { recursive: true });
  const r = await driver(f, "implement", "2");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^   fetched agent\/demo: 2 commits from origin$/m);
  assert.deepEqual(statusOf(r).tickets.closed, [2]);
});

/** agent/demo with one commit of work, and PR #7 of it merged into main: squashed, or with a merge commit. */
const mergedPr = (f: ReturnType<typeof driverFixture>, how: "squash" | "merge"): string => {
  const head = withWork(f);
  const wt = path.join(f.root, "merge");
  G(f.target, "worktree", "add", "-q", "--detach", wt, "main");
  if (how === "squash") {
    G(wt, "merge", "-q", "--squash", head);
    G(wt, "commit", "-q", "-m", "squashed (#7)");
  } else G(wt, "merge", "-q", "--no-ff", "-m", "merged #7", head);
  G(wt, "push", "-q", "origin", "HEAD:main", head + ":refs/pull/7/head");
  G(f.target, "worktree", "remove", "--force", wt);
  flag(f, "merged.json", JSON.stringify([{ number: 7, headRefOid: head }]));
  return head;
};
const SQUASHED = "Refusing to start: PR #7 was merged, but not with the commits agent/demo holds (a squash or rebase merge), so a new PR would contain them again. ";

test("a squash-merged branch is refused before anything is written, whether or not origin still has it; plan says so", async () => {
  for (const kept of [true, false]) {
    const f = github({ number: 1 });
    const head = mergedPr(f, "squash");
    if (!kept) G(f.root + "/origin.git", "update-ref", "-d", "refs/heads/agent/demo");
    const refs = () => [G(f.target, "for-each-ref", "refs/heads"), G(f.root + "/origin.git", "for-each-ref")];
    const before = refs();
    const r = await driver(f, "auto");
    const where = "Delete agent/demo here" + (kept ? " and on origin" : "") + ", then relaunch.";
    const s = statusOf(r);
    assert.deepEqual([s.tickets, s.attention, s.outcome], [{ closed: [], stuck: [], remaining: null }, [], { result: "refused", exitCode: 2, reason: SQUASHED + where }]);
    assert.deepEqual(refs(), before);
    assert.equal(G(f.target, "rev-parse", "agent/demo"), head);
    const { warnings } = JSON.parse((await driver(f, "plan")).stdout);
    assert.equal(warnings[0], "a launch would refuse: " + SQUASHED.replace("Refusing to start: ", "") + where);
  }
});

test("a squash-merged branch is refused though the PR's last commit never reached this clone", async () => {
  const f = github({ number: 1 });
  const head = mergedPr(f, "squash");
  const origin = f.root + "/origin.git";
  const later = G(origin, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit-tree", "-p", head, "-m", "pushed by a person", head + "^{tree}");
  G(origin, "update-ref", "refs/pull/7/head", later);
  flag(f, "merged.json", JSON.stringify([{ number: 7, headRefOid: later }]));
  assert.equal(statusOf(await driver(f, "auto")).outcome.reason, SQUASHED + "Delete agent/demo here and on origin, then relaunch.");
});

test("a squash-merged branch with a commit added since says to keep it first, naming it", async () => {
  const f = github({ number: 1 });
  mergedPr(f, "squash");
  const wt = path.join(f.root, "later");
  G(f.target, "worktree", "add", "-q", wt, "agent/demo");
  G(wt, "commit", "-q", "--allow-empty", "-m", "added later");
  const [tip, short] = [G(wt, "rev-parse", "HEAD"), G(wt, "rev-parse", "--short", "HEAD")];
  G(f.target, "worktree", "remove", "--force", wt);
  assert.equal(
    statusOf(await driver(f, "auto")).outcome.reason,
    SQUASHED + "First keep the 1 commit(s) added since on another branch (git branch <name> " + tip + "): " + short + " added later. Then delete agent/demo here and on origin, and relaunch.",
  );
});

test("a branch merged with a merge commit starts normally", async () => {
  const f = github({ number: 1 });
  mergedPr(f, "merge");
  const r = await driver(f, "implement", "1");
  assert.deepEqual([r.status, statusOf(r).tickets.closed], [0, [1]], r.stderr);
});

// --- a launch with nothing to build ----------------------------------------------

const READY_PR = JSON.stringify({ labels: ["spec:demo", "ready-for-human"] });
test("nothing open, and the branch has work no approved PR holds: auto composes the PR and reviews it", async () => {
  const f = github({ number: 1 });
  setIssue(f, 1, { state: "closed" });
  withWork(f);
  const r = await driver(f, "auto");
  assert.deepEqual([r.status, statusOf(r).handed, statusOf(r).pr], [0, true, 7], r.stderr);
  assert.equal(implementers(f), 0);
});

test("nothing open, and a ready PR approved at its head: auto refuses as handed over; pushed to since, it reviews again", async () => {
  const f = github({ number: 1 });
  setIssue(f, 1, { state: "closed" });
  const tip = withWork(f);
  posted(f, "approved", G(f.target, "rev-parse", "main"), tip);
  flag(f, "pr.json", READY_PR);
  let r = await driver(f, "auto");
  assert.equal(r.status, 2, r.stderr);
  assert.ok(statusOf(r).outcome.reason.startsWith("Refusing to start: the demo queue has no open ticket, and PR #7 is already handed over, approved at " + tip), statusOf(r).outcome.reason);
  assert.deepEqual([labelsOf(f), calls(f.stub), statusOf(r).attention], [["spec:demo", "ready-for-human"], [], []]);
  followUp(f, "follow-up");
  r = await driver(f, "auto");
  assert.deepEqual([r.status, statusOf(r).handed, reviewers(f)], [0, true, 1], r.stderr);
});

test("nothing open, and a PR comment since the approval: auto reviews the whole PR again", async () => {
  const f = github({ number: 1 });
  setIssue(f, 1, { state: "closed" });
  const tip = withWork(f);
  posted(f, "approved", G(f.target, "rev-parse", "main"), tip);
  flag(f, "pr.json", READY_PR);
  flag(f, "comments.json", JSON.stringify([...comments(f), { id: "h1", body: "use x instead", viewerDidAuthor: true }]));
  const r = await driver(f, "auto");
  assert.deepEqual([r.status, statusOf(r).handed, reviewers(f)], [0, true, 1], r.stderr);
  assert.ok(readFileSync(path.join(f.stub, "prompt.reviewer"), "utf8").includes("**APPROVED_VERDICT**: `none`"), "a full review");
});

test("GitHub: a slug no spec or ticket carries is refused in every phase, before anything is written", async () => {
  const f = github();
  withWork(f);
  aheadOfOrigin(f);
  flag(f, "pr.json", JSON.stringify({ labels: ["ready-for-human"] }));
  const refs = () => [G(f.target, "for-each-ref"), G(f.root + "/origin.git", "for-each-ref")];
  const before = refs();
  for (const phase of [["auto"], ["pr"], ["review"], ["implement", "1"], ["plan"]]) {
    const r = await driver(f, ...phase);
    assert.deepEqual([r.status, statusOf(r).outcome.result, statusOf(r).outcome.reason], [2, "refused", "No open spec and no ticket carries spec:demo. Wrong slug?"], phase + r.stderr);
  }
  assert.deepEqual([calls(f.stub), labelsOf(f), refs()], [[], ["ready-for-human"], before]);
});

test("GitHub: a spec with no ticket goes on, judged against the spec", async () => {
  const f = github({ number: 1 });
  setIssue(f, 1, { labels: ["spec:demo", "kind:spec"] });
  withWork(f);
  const r = await driver(f, "auto");
  assert.deepEqual([r.status, statusOf(r).handed], [0, true], r.stderr);
  assert.ok(readFileSync(path.join(f.stub, "prompt.reviewer"), "utf8").includes("**SPEC**: `#1`"));
});

test("GitHub: a ticket lookup that fails refuses with the reason, and is not taken for a wrong slug", async () => {
  const f = github({ number: 1 });
  setIssue(f, 1, { state: "closed" });
  withWork(f);
  flag(f, "list-fails", "state=all");
  const r = await driver(f, "auto");
  assert.deepEqual([r.status, calls(f.stub)], [2, []], r.stderr);
  assert.match(statusOf(r).outcome.reason, /^Refusing to start: could not look up the demo queue's tickets: [^]*HTTP 500/);
});

/** A commit of a person's, adding `file`, pushed to origin's agent/demo from a detached worktree, so the local branch is behind it. */
const pushedElsewhere = (f: ReturnType<typeof driverFixture>, file = "fix.txt"): string => {
  withWork(f);
  const wt = path.join(f.root, "elsewhere");
  G(f.target, "worktree", "add", "-q", "--detach", wt, "agent/demo");
  put(wt, file);
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "fix");
  G(wt, "push", "-q", "origin", "HEAD:agent/demo");
  return G(wt, "rev-parse", "HEAD");
};

test("a branch behind origin is fetched, and the ticket is built on top of the pushed commit", async () => {
  const f = github({ number: 1 }, { number: 2 });
  setIssue(f, 1, { state: "closed" });
  const fix = pushedElsewhere(f);
  const r = await driver(f, "auto");
  assert.deepEqual([r.status, statusOf(r).handed, statusOf(r).tickets.closed], [0, true, [2]], r.stderr);
  assert.match(r.stderr, /^   fetched agent\/demo: 1 commit from origin$/m);
  assert.deepEqual([G(f.target, "log", "-1", "--format=%s", "agent/demo"), G(f.target, "rev-parse", "agent/demo^")], ["work 2", fix]);
  assert.equal(onOrigin(f, "agent/demo"), G(f.target, "rev-parse", "agent/demo"));
});

test("a branch behind origin with nothing open is fetched, and its PR refreshed and reviewed", async () => {
  const f = github({ number: 1 });
  setIssue(f, 1, { state: "closed" });
  const fix = pushedElsewhere(f);
  flag(f, "pr.json", JSON.stringify({ labels: ["spec:demo", "needs-info"] }));
  const r = await driver(f, "auto");
  assert.deepEqual([r.status, statusOf(r).handed, reviewers(f), implementers(f)], [0, true, 1, 0], r.stderr);
  assert.ok(calls(f.stub).includes("composer mode=auto"), "the PR is refreshed");
  assert.equal(G(f.target, "rev-parse", "agent/demo"), fix);
});

test("a local queue whose branch is behind origin is read as origin has it, its spec included", async () => {
  const f = driverFixture();
  script(f, "implementer", CLOSES);
  pushedElsewhere(f, ".scratch/demo/spec.md");
  const r = await driver(f, "implement", "1");
  assert.deepEqual([r.status, statusOf(r).tickets.closed], [0, [1]], r.stderr);
  assert.ok(readFileSync(path.join(f.stub, "prompt.implementer"), "utf8").includes("**SPEC**: `.scratch/demo/spec.md`"));
});

test("nothing open and no work on the branch: auto refuses, and pr too", async () => {
  const f = github({ number: 1 });
  setIssue(f, 1, { state: "closed" });
  let r = await driver(f, "auto");
  assert.deepEqual([r.status, statusOf(r).outcome.result], [2, "refused"], r.stderr);
  assert.match(statusOf(r).outcome.reason, /wrong slug, or nothing to do$/);
  r = await driver(f, "pr");
  assert.match(statusOf(r).outcome.reason, /^Refusing to start: agent\/demo has no commits origin\/main lacks/);
  assert.deepEqual([calls(f.stub), G(f.target, "branch", "--list", "agent/*")], [[], ""]);
});

test("tickets open but none workable: auto refreshes the partial PR when the branch has work, and only stops when it has none; both exit 1", async () => {
  for (const work of [true, false]) {
    const f = github({ number: 1 });
    setIssue(f, 1, { labels: ["spec:demo", "needs-info"] });
    if (work) withWork(f);
    const r = await driver(f, "auto");
    const s = statusOf(r);
    assert.equal(r.status, 1, r.stderr);
    assert.deepEqual([calls(f.stub), s.outcome.result, s.pr], work ? [["composer mode=auto"], "stopped", 7] : [[], "refused", null]);
    assert.equal(s.outcome.reason, "Incomplete: 1 ticket(s) remain, none workable: 1 handed back (1). Left for a human.");
    assert.deepEqual(s.attention, ["ticket 1 was handed back; leaving it for a human"], "handed back by an earlier run");
  }
});

test("a run that builds nothing starts no composer session for a branch without work", async () => {
  const f = github({ number: 1 });
  script(f, "implementer", "hooks; init; transcript; done_ '<outcome>{\"result\":\"bailed\",\"reason\":\"which format?\"}</outcome>'");
  const r = await driver(f, "auto");
  assert.equal(r.status, 1, r.stderr);
  assert.ok(!calls(f.stub).includes("composer mode=auto"));
  assert.deepEqual(statusOf(r).attention, ["ticket 1 was handed back; leaving it for a human"]);
  assert.deepEqual(statusOf(r).tickets.stuck, [{ ticket: 1, branch: null }], "it left nothing to save");
});

test("an unreadable ticket and a PR label that cannot be set do not keep a run from starting; each is reported", async () => {
  const f = github({ number: 1 }, { number: 2 });
  withWork(f);
  flag(f, "issue-fails", "2");
  flag(f, "pr.json", JSON.stringify({ labels: ["needs-info"] }));
  flag(f, "pr-edit-fails");
  const r = await driver(f, "implement", "1");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(statusOf(r).attention.length, 2);
  assert.equal(statusOf(r).attention[0], "PR #7 is missing the `spec:demo` label");
  assert.match(statusOf(r).attention[1], /^skipping ticket 2: blocker state unreadable: [^]*HTTP 500$/);
});

test("a PR label that is set later takes its entry back, and one the review refuses for moves to the reason", async () => {
  let f = github({ number: 1 });
  withWork(f);
  flag(f, "pr.json", JSON.stringify({ labels: ["needs-info"] }));
  flag(f, "pr-edit-fails");
  script(f, "implementer", 'rm "$STUB_DIR/pr-edit-fails"\n' + LANDS);
  let r = await driver(f, "implement", "1");
  assert.match(r.stderr, /PR #7 is missing the `spec:demo` label/);
  assert.deepEqual([r.status, statusOf(r).attention, labelsOf(f)], [0, [], ["needs-info", "spec:demo"]]);

  f = github({ number: 1 });
  setIssue(f, 1, { state: "closed" });
  withWork(f);
  flag(f, "pr.json", JSON.stringify({ labels: ["needs-info"] }));
  flag(f, "pr-edit-fails");
  r = await driver(f, "review");
  assert.deepEqual([statusOf(r).outcome.reason, statusOf(r).attention], ["Not reviewing: PR #7 is missing the `spec:demo` label", []]);
});

test("an unpushed local base refuses only the launch that would cut agent/demo", async () => {
  const f = github({ number: 1 });
  G(f.target, "commit", "-q", "--allow-empty", "-m", "mine");
  let r = await driver(f, "implement", "1");
  assert.equal(statusOf(r).outcome.reason, "Refusing to start: main has commits origin/main lacks; push main first.");
  G(f.target, "branch", "agent/demo", "origin/main");
  r = await driver(f, "implement", "1");
  assert.equal(r.status, 0, r.stderr);
});

test("a local queue beside open GitHub issues is refused in every phase, seeding and saving nothing, until it is on the branch", async () => {
  const f = driverFixture({ fresh: true });
  flag(f, "issues.json", JSON.stringify([{ number: 9, title: "T", body: "", labels: ["spec:demo"], state: "open", blockedBy: [] }]));
  script(f, "implementer", CLOSES);
  G(f.target, "branch", "agent/demo.2", "main");
  const refs = G(f.target, "for-each-ref");
  const DOUBLED = ".scratch/demo/issues makes this a local run, but GitHub also has open spec:demo issues";
  const phases = [["auto"], ["implement", "1"], ["pr"], ["review"]];
  for (const phase of phases) {
    assert.equal(statusOf(await driver(f, ...phase)).outcome.reason, "Refusing to start: " + DOUBLED + ". Only one queue can be worked: remove the other, or pass --force to use the local one.");
  }
  flag(f, "list-fails");
  for (const phase of phases) assert.match(statusOf(await driver(f, ...phase)).outcome.reason, /^Refusing to start: [^]*GitHub could not be checked for open spec:demo issues: HTTP 500/);
  assert.equal(G(f.target, "for-each-ref"), refs);
  unflag(f, "list-fails");
  let r = await driver(f, "implement", "1", "--force");
  assert.deepEqual([r.status, statusOf(r).attention], [0, ["Warning: " + DOUBLED + ". The loop works the local queue."]], r.stderr);
  flag(f, "list-fails");
  r = await driver(f, "implement", "2");
  assert.equal(r.status, 0, r.stderr);
  assert.match(statusOf(r).attention.join(), /^Warning: [^]*could not be checked/);
});

test("a local ticket whose file name git quotes stays in the queue", async () => {
  const f = driverFixture();
  G(f.target, "mv", ".scratch/demo/issues/02-b.md", ".scratch/demo/issues/02-café.md");
  G(f.target, "commit", "-q", "-m", "rename");
  G(f.target, "push", "-q", "origin", "main", "main:refs/heads/agent/demo");
  script(f, "implementer", CLOSES.replace(/^f=.*\nfor .*$/m, "f=.scratch/demo/issues/02-café.md"));
  const r = await driver(f, "implement", "2");
  assert.deepEqual([r.status, statusOf(r).tickets], [0, { closed: [2], stuck: [], remaining: [1] }], r.stderr);
});

test("plan reads the queue at the commit a launch would work from, moves no branch, and says what a launch would do", async () => {
  const f = localQueue();
  script(f, "implementer", ASKS_OR_CLOSES);
  const seat = path.join(f.root, "seat");
  G(f.target, "worktree", "add", "-q", seat, "-b", "agent/demo.2", "agent/demo");
  put(seat, "half.txt");
  const wt = path.join(f.root, "theirs");
  G(f.target, "worktree", "add", "-q", "--detach", wt, "agent/demo");
  put(wt, TICKET_1, "# 01: A\n\nStatus: closed\n");
  G(wt, "commit", "-q", "-a", "-m", "closed elsewhere");
  G(wt, "push", "-q", "origin", "HEAD:refs/heads/agent/demo");
  G(f.target, "worktree", "remove", "--force", wt);
  const plan = async () => {
    const refs = G(f.target, "for-each-ref", "refs/heads");
    const r = await driver(f, "plan");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(G(f.target, "for-each-ref", "refs/heads"), refs, "no branch moved");
    return JSON.parse(r.stdout);
  };
  const saves = "a launch would save what an earlier run left of ticket 2, which can hand the ticket back";
  const order = "workable is in creation order: agent/demo here is not at the commit a launch would work from";
  let p = await plan();
  assert.deepEqual([p.workable.map((t: Issue) => t.number), p.warnings], [[2], ["a launch would fetch agent/demo: 1 commit from origin", saves, order]]);
  G(f.target, "update-ref", "-d", "refs/heads/agent/demo");
  p = await plan();
  assert.deepEqual([p.workable.map((t: Issue) => t.number), p.warnings.slice(1)], [[2], [saves, order]]);
  assert.match(p.warnings[0], /^a launch would fetch agent\/demo: /);
  assert.deepEqual(calls(f.stub), [], "no planner where it cannot rank");
});

/** What `plan` printed, after what sandcastle prints of a planner session. */
const planOf = (r: { stdout: string }) => JSON.parse(r.stdout.slice(r.stdout.indexOf("{\n")));

test("plan ranks the tickets as the planner orders them, and in creation order when that is no permutation of them", async () => {
  const f = localQueue();
  for (const [order, workable] of [["2,1", [2, 1]], ["1", [1, 2]], ["2,2", [1, 2]]] as const) {
    script(f, "planner", PLANS.replace("1,2", order));
    const r = await driver(f, "plan");
    assert.deepEqual(planOf(r).workable.map((t: Issue) => t.number), workable, order + "\n" + r.stderr);
    assert.equal(r.stderr.includes("planner fell back to creation order: the ranking was not a permutation of the workable set"), order !== "2,1");
  }
});

test("a local ticket whose blocker line cannot be read is not worked, and says so", async () => {
  const f = driverFixture();
  put(f.target, TICKET_1, "# 01: A\n\nStatus: ready-for-agent\n**Blocked by:** the payments API\n");
  G(f.target, "commit", "-q", "-a", "-m", "blocked");
  G(f.target, "push", "-q", "origin", "main");
  const reason = "its `Blocked by:` line could not be parsed";
  const p = planOf(await driver(f, "plan"));
  assert.deepEqual([p.workable.map((t: Issue) => t.number), p.excluded], [[2], [{ number: 1, reason }]]);
  assert.equal(statusOf(await driver(f, "implement", "1")).outcome.reason, "Refusing to start: ticket 1 is not workable: " + reason + ".");
});

test("GitHub: a ticket whose body names an open blocker GitHub has no link for is not worked, and says so", async () => {
  const f = github({ number: 1 }, { number: 2, body: "**Blocked by:** #1" });
  const reason = "its body declares blocker(s) #1 that the tracker holds no dependency link for";
  const p = planOf(await driver(f, "plan"));
  assert.deepEqual([p.workable.map((t: Issue) => t.number), p.excluded], [[1], [{ number: 2, reason }]]);
  assert.equal(statusOf(await driver(f, "implement", "2")).outcome.reason, "Refusing to start: ticket 2 is not workable: " + reason + ".");
});

test("plan names a push and a close a launch would make", async () => {
  // What ticket 1 blocks may be free after the close, so plan claims no stop.
  for (const [blockedBy, workable] of [[[], [2]], [[1], []]]) {
    const f = github({ number: 1 }, { number: 2, blockedBy });
    refusePushes(f, "no pushes today");
    await driver(f, "implement", "1");
    const p = JSON.parse((await driver(f, "plan")).stdout);
    assert.deepEqual([p.workable.map((t: Issue) => t.number), p.warnings], [workable, ["a launch would push agent/demo: 1 commit origin lacks", "a launch would close ticket 1, whose work is on agent/demo, which can free the tickets it blocks"]]);
    assert.equal(issue(f, 1).state, "open");
  }
});