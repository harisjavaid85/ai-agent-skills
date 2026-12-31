// Saved copies and hand-backs, end to end with stub agent tools: what is kept
// of a ticket that did not close, where, and what the run says of it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  allowPushes,
  APPROVES,
  ASKS,
  ASKS_OR_CLOSES,
  BAILS,
  CLOSE_403,
  CLOSES,
  dispatches,
  driver,
  driverFixture,
  flag,
  G,
  github,
  heldDriver,
  labelsOf,
  LANDS,
  lateOnceTouched,
  localQueue,
  onOrigin,
  OPENS_PR,
  put,
  reap,
  refusePushes,
  script,
  statusOf,
  test,
  TICKET_1,
  withWork,
} from "./contract-fixture.mts";
import { runsDir } from "./run.mts";

const saved = (dir: string): string[] => G(dir, "for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/agent/demo.wip-*").split("\n").filter(Boolean);

test("a stuck ticket's copies stay while it is open, and are deleted on both sides once a relaunch closes it", async () => {
  const f = driverFixture({ issues: [{ number: 3 }] });
  script(f, "implementer", LANDS.replace("done_", "echo left > left.txt; done_"));
  script(f, "composer", OPENS_PR);
  script(f, "reviewer", APPROVES);
  const origin = f.root + "/origin.git";
  let r = await driver(f, "auto");
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(saved(f.target), [1, 2, 3].map((k) => "agent/demo.wip-3-" + k));
  assert.equal(G(origin, "rev-parse", "agent/demo.wip-3"), G(f.target, "rev-parse", "agent/demo.wip-3-3"));
  assert.deepEqual(statusOf(r).tickets.stuck, [{ ticket: 3, branch: "agent/demo.wip-3" }]);

  script(f, "implementer", 'if [ -f "$STUB_DIR/again" ]; then ' + LANDS + '\nelse touch "$STUB_DIR/again"; ' + LANDS.replace("done_", "echo left > left.txt; done_") + "\nfi");
  r = await driver(f, "auto");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([saved(f.target), saved(origin)], [[], []], r.stderr);
  for (const name of ["wip-3 on origin", "wip-3-1", "wip-3-2", "wip-3-3", "wip-3-4"]) {
    assert.match(r.stderr, new RegExp("deleted agent/demo\\." + name + " \\(was [0-9a-f]{40}\\)"));
  }
  assert.deepEqual(statusOf(r).tickets.stuck, []);
});

test("a ticket's leftover is saved, and the ticket built, after agent/demo was deleted to start over; plan says so", async () => {
  const f = github({ number: 1 });
  const wt = path.join(f.root, "left");
  G(f.target, "worktree", "add", "-q", wt, "-b", "agent/demo.1", withWork(f));
  put(wt, "half.txt");
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "half");
  G(f.target, "worktree", "remove", wt);
  G(f.target, "branch", "-D", "agent/demo");
  G(f.target, "push", "-q", "origin", ":agent/demo");
  const p = JSON.parse((await driver(f, "plan")).stdout);
  assert.ok(p.warnings.includes("a launch would save what an earlier run left of ticket 1, which can hand the ticket back"), p.warnings.join("\n"));
  const r = await driver(f, "implement", "1");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /kept ticket 1's earlier attempt as agent\/demo\.wip-1-1/);
  assert.deepEqual([dispatches(r), statusOf(r).tickets.closed], [["1"], [1]]);
  assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.wip-1-1"), "half");
});

/** LANDS, but every attempt at ticket 3 leaves uncommitted changes, so it never closes. */
const STUCK_3 = LANDS.replace("done_", '[ "$n" = 3 ] && echo left > left.txt; done_');
/** What the composer was told of the stuck tickets. */
const stuckWork = (f: { stub: string }): unknown => JSON.parse(readFileSync(path.join(f.stub, "prompt.composer"), "utf8").match(/^- \*\*WIP_BRANCHES\*\*.*?: `(\[.*?\])`/m)![1]!);
/** Puts another machine's commit on agent/demo.wip-3 on origin. */
const foreignCopy = (f: ReturnType<typeof driverFixture>): string => {
  const origin = f.root + "/origin.git";
  const other = G(origin, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit-tree", "-p", "main", "-m", "another machine", "main^{tree}");
  G(origin, "update-ref", "refs/heads/agent/demo.wip-3", other);
  return other;
};

test("a stuck attempt stays local when origin holds another machine's work, and status.json and the PR say where and why", async () => {
  const f = github({ number: 1 }, { number: 3 });
  script(f, "implementer", STUCK_3);
  const other = foreignCopy(f);
  const r = await driver(f, "auto");
  const why = "agent/demo.wip-3 on origin holds other work (" + other + ")";
  const s = statusOf(r);
  assert.deepEqual([s.tickets, s.pr, s.handed], [{ closed: [1], stuck: [{ ticket: 3, branch: "agent/demo.wip-3-3" }], remaining: [3] }, 7, false], r.stderr);
  assert.deepEqual(s.attention, ["ticket 3 failed 3 times; leaving it in the queue for a human", "kept agent/demo.wip-3-3 local: " + why]);
  assert.deepEqual([s.outcome.result, s.outcome.exitCode], ["stopped", 1]);
  assert.match(s.outcome.reason, /^Incomplete: 1 ticket\(s\) remain, none workable: 1 skipped after 3 attempts \(3\)/);
  assert.match(r.stderr, /^   kept agent\/demo\.wip-3-3 local: [^\n]*\nStopped early\. PR #7 left at `needs-info`\.$/m);
  assert.deepEqual(stuckWork(f), [{ ticket: 3, branch: "agent/demo.wip-3-3", why }]);
  assert.equal(onOrigin(f, "agent/demo.wip-3"), other);
});

test("a stuck attempt whose push is refused stays local, and the PR is filed all the same", async () => {
  const f = github({ number: 1 }, { number: 3 });
  script(f, "implementer", STUCK_3);
  refusePushes(f, "no copies here", "refs/heads/agent/demo.wip-*");
  const s = statusOf(await driver(f, "auto"));
  assert.deepEqual([s.pr, s.tickets.stuck], [7, [{ ticket: 3, branch: "agent/demo.wip-3-3" }]]);
  assert.match(s.attention[1], /^kept agent\/demo\.wip-3-3 local: could not push it to agent\/demo\.wip-3: [^]*no copies here[^]*hook declined/);
});

test("a ticket handed back before any change is stuck without a branch, and stays so while others are built and the PR is opened", async () => {
  const f = github({ number: 1 }, { number: 2 });
  script(f, "implementer", LANDS.replace("hooks; init; transcript", "hooks; init; transcript\n[ \"$(git branch --show-current)\" = agent/demo.1 ] && { " + BAILS + "; exit 0; }"));
  const s = statusOf(await driver(f, "auto"));
  assert.deepEqual([s.tickets, s.pr], [{ closed: [2], stuck: [{ ticket: 1, branch: null }], remaining: [1] }, 7]);
  assert.deepEqual(stuckWork(f), [{ ticket: 1, branch: null }]);
});

test("a tried ticket that a person closed meanwhile is not stuck", async () => {
  const f = github({ number: 1 }, { number: 2 });
  const close = "node -e 'const fs=require(\"fs\");const p=process.env.STUB_DIR+\"/issues.json\";fs.writeFileSync(p,JSON.stringify(JSON.parse(fs.readFileSync(p)).map((i)=>i.number===1?{...i,state:\"closed\"}:i)))'";
  script(f, "implementer", LANDS.replace("hooks; init; transcript", "hooks; init; transcript\n[ \"$(git branch --show-current)\" = agent/demo.1 ] && { " + close + "; " + BAILS + "; exit 0; }"));
  const r = await driver(f, "auto");
  assert.deepEqual([dispatches(r), statusOf(r).tickets], [["1", "2"], { closed: [2], stuck: [], remaining: [] }], r.stderr);
});

test("a tried ticket that a person closes in the run's last try is not stuck, and its copy is deleted", async () => {
  const f = github({ number: 1 }, { number: 3 });
  const close = "node -e 'const fs=require(\"fs\");const p=process.env.STUB_DIR+\"/issues.json\";fs.writeFileSync(p,JSON.stringify(JSON.parse(fs.readFileSync(p)).map((i)=>i.number===1?{...i,state:\"closed\"}:i)))'";
  withWork(f);
  script(f, "implementer", 'hooks; init; transcript\nif [ "$(git branch --show-current)" = agent/demo.1 ]; then echo half > half.txt; ' + BAILS + "; else " + close + '; result "API Error: 401 unauthorized"; exit 1; fi');
  const r = await driver(f, "auto");
  assert.match(r.stderr, /deleted agent\/demo\.wip-1-1 \(was /);
  assert.deepEqual([statusOf(r).tickets.stuck, stuckWork(f)], [[{ ticket: 3, branch: null }], [{ ticket: 3, branch: null }]], r.stderr);
});

test("a ticket reopened after its work landed is not stuck: its try left nothing unfinished", async () => {
  const f = github({ number: 1 });
  const reopen = "node -e 'const fs=require(\"fs\");const p=process.env.STUB_DIR+\"/issues.json\";fs.writeFileSync(p,JSON.stringify(JSON.parse(fs.readFileSync(p)).map((i)=>({...i,labels:[\"spec:demo\",\"needs-info\"],reopened:[new Date(Date.now()+60000).toISOString()]}))))'";
  script(f, "implementer", LANDS.replace("done_", reopen + "; done_"));
  const r = await driver(f, "auto");
  assert.match(r.stderr, /ticket 1 was reopened after its work landed/);
  assert.deepEqual([dispatches(r), statusOf(r).tickets], [["1"], { closed: [], stuck: [], remaining: [1] }], r.stderr);
});

test("the ticket in flight when a signal stops the run is stuck, without a branch: the next launch saves what it left", async () => {
  const f = github({ number: 1 });
  script(f, "implementer", 'hooks; init; transcript; echo half > half.txt; touch "$STUB_DIR/started"; exec -a ' + f.tag + "-held sleep 60");
  const child = await heldDriver(f, "auto");
  child.kill("SIGTERM");
  await new Promise((r) => child.once("exit", r));
  await reap(f.tag);
  const [run] = readdirSync(runsDir(f.target));
  const s = JSON.parse(readFileSync(path.join(runsDir(f.target), run!, "status.json"), "utf8"));
  assert.deepEqual([s.current, s.tickets.stuck, s.outcome.reason], [null, [{ ticket: 1, branch: null }], "stopped by SIGTERM"]);
});

test("a push of agent/demo refused with a 401 leaves the PR out of date, and an earlier run's stuck work is still named", async () => {
  const f = github({ number: 1 }, { number: 3, blockedBy: [1] });
  withWork(f);
  for (const k of [1, 2]) G(f.target, "branch", "agent/demo.wip-3-" + k, "agent/demo");
  refusePushes(f, "401 unauthorized");
  const s = statusOf(await driver(f, "auto"));
  assert.deepEqual(s.tickets, { closed: [], stuck: [{ ticket: 3, branch: "agent/demo.wip-3-2" }], remaining: [1, 3] });
  assert.equal(s.attention.length, 1);
  assert.match(s.attention[0], /^Could not file the partial PR: push hit a systemic fault: [^]*401 unauthorized/);
  assert.match(s.outcome.reason, /^Incomplete: push hit a systemic fault: [^]*401 unauthorized/);
  assert.deepEqual([s.outcome.result, s.outcome.exitCode], ["stopped", 1]);
});

test("an attempt that cannot be saved is reported, and the session's fault stays the reason", async () => {
  const f = github({ number: 1 }, { number: 3 });
  script(f, "implementer", LANDS.replace("done_", '[ "$n" = 3 ] && { echo left > left.txt; touch "$(git rev-parse --git-dir)/index.lock"; result "API Error: 401 unauthorized"; exit 1; }; done_'));
  const r = await driver(f, "auto");
  const s = statusOf(r);
  assert.deepEqual(s.tickets, { closed: [1], stuck: [{ ticket: 3, branch: null }], remaining: [3] }, r.stderr);
  assert.equal(s.attention.length, 1, s.attention.join("\n"));
  assert.match(s.attention[0], /^could not save ticket 3: could not snapshot ticket 3's unfinished work in \S[^:]*: [^]*; left intact for recovery$/);
  assert.match(s.outcome.reason, /^Incomplete: implementer-3 hit a systemic fault: /);
});

test("a ticket whose work landed is not stuck, though an earlier attempt was saved and its close fails", async () => {
  const f = github({ number: 1 });
  script(f, "implementer", 'if [ -f "$STUB_DIR/again" ]; then ' + LANDS + '\nelse touch "$STUB_DIR/again"; ' + LANDS.replace("done_", "echo left > left.txt; done_") + "\nfi");
  flag(f, "close-fails");
  const s = statusOf(await driver(f, "auto"));
  assert.deepEqual([s.tickets, s.attention], [{ closed: [], stuck: [], remaining: [1] }, [CLOSE_403]]);
  assert.deepEqual(stuckWork(f), []);
  assert.deepEqual(saved(f.target), ["agent/demo.wip-1-1"], "its copy stays while the issue is open");
});

test("a local ticket whose push failed counts as closed by the push that later publishes it: the run's last, or a relaunch's", async () => {
  let f = localQueue();
  script(f, "implementer", CLOSES);
  writeFileSync(path.join(f.root, "origin.git/hooks/pre-receive"), "#!/bin/sh\n[ -f pushed-once ] && exit 0\ntouch pushed-once\necho 401 unauthorized >&2\nexit 1\n", { mode: 0o755 });
  let r = await driver(f, "auto");
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual([statusOf(r).tickets.closed, statusOf(r).tickets.remaining], [[1], [2]]);
  assert.match(readFileSync(path.join(f.stub, "prompt.composer"), "utf8"), /\*\*REMAINING\*\*[^\n]*: `\[\{"number":2,/);

  f = localQueue();
  script(f, "implementer", CLOSES);
  refusePushes(f, "401 unauthorized");
  r = await driver(f, "implement", "1");
  assert.deepEqual([r.status, statusOf(r).tickets.closed], [1, []], r.stderr);
  allowPushes(f);
  r = await driver(f, "implement", "1");
  assert.deepEqual([r.status, dispatches(r), statusOf(r).tickets.closed], [0, [], [1]], r.stderr);
});

test("a failed implement also tries again to set the PR's label", async () => {
  const f = github({ number: 1 });
  withWork(f);
  flag(f, "pr.json", JSON.stringify({ labels: ["needs-info"] }));
  flag(f, "pr-edit-fails");
  script(f, "implementer", 'rm "$STUB_DIR/pr-edit-fails"\n' + LANDS.replace("done_", "echo left > left.txt; done_"));
  const r = await driver(f, "implement", "1");
  assert.equal(r.status, 2, r.stderr);
  assert.deepEqual([statusOf(r).attention, labelsOf(f)], [[], ["needs-info", "spec:demo"]]);
});

test("a line of .to-done/secrets that cannot be parsed is reported by number, never by its text", async () => {
  const f = github({ number: 1 });
  put(f.target, ".to-done/secrets", readFileSync(path.join(f.target, ".to-done/secrets"), "utf8") + "s3cret line\n");
  const s = statusOf(await driver(f, "plan"));
  assert.deepEqual(s.attention, ["Warning: ignoring unparseable line 4 in " + path.join(f.target, ".to-done/secrets")]);
});

test("a success lists what is left over: a closed ticket's copy that origin's other work keeps", async () => {
  const f = github({ number: 3 });
  script(f, "implementer", 'if [ -f "$STUB_DIR/again" ]; then ' + LANDS + '\nelse touch "$STUB_DIR/again"; ' + STUCK_3 + "\nfi");
  const other = foreignCopy(f);
  const r = await driver(f, "auto");
  const s = statusOf(r);
  assert.deepEqual([s.tickets, s.pr, s.handed, s.outcome], [{ closed: [3], stuck: [], remaining: [] }, 7, true, { result: "finished", exitCode: 0, reason: "" }], r.stderr);
  assert.deepEqual(s.attention, ["kept agent/demo.wip-3-1: ticket 3 is closed, but agent/demo.wip-3 on origin holds other work (" + other + ")"]);
});

test("a run stopped early keeps its reason when no PR was opened; what is missing is attention", async () => {
  const f = github({ number: 1 }, { number: 3 });
  script(f, "implementer", STUCK_3);
  script(f, "composer", "hooks; init; transcript; done_");
  const s = statusOf(await driver(f, "auto"));
  assert.match(s.outcome.reason, /none workable/);
  assert.equal(s.attention.at(-1), "no open pull request for agent/demo");
  assert.equal(s.pr, null);
});

test("a run stopped early whose PR cannot be labelled says so, and does not claim the stalled label", async () => {
  const f = github({ number: 1 }, { number: 3 });
  script(f, "implementer", STUCK_3);
  flag(f, "pr-edit-fails");
  const r = await driver(f, "auto");
  assert.match(statusOf(r).outcome.reason, /none workable/);
  assert.equal(statusOf(r).attention.at(-1), "PR #7 is missing the `spec:demo` label and the `needs-info` label");
  assert.match(r.stderr, /^Stopped early\. PR #7 could not be confirmed at `needs-info`\.$/m);
});

test("a handed-back ticket is named when the wall-time limit ends the run", async () => {
  const f = github({ number: 1 }, { number: 2 });
  lateOnceTouched(f);
  script(f, "implementer", "hooks; init; transcript; touch \"$STUB_DIR/late\"; done_ '<outcome>{\"result\":\"bailed\",\"reason\":\"which format?\"}</outcome>'");
  const r = await driver(f, "auto");
  assert.equal(r.status, 1, r.stderr);
  assert.match(statusOf(r).outcome.reason, /^Incomplete: wall-time limit of 6h reached after 1 attempt\(s\)$/);
  assert.deepEqual(statusOf(r).attention, ["ticket 1 was handed back; leaving it for a human"]);
});

test("nobody to hand the PR to is reported, and the hand-over goes on", async () => {
  const f = github({ number: 1 });
  const gh = path.join(f.stub, "bin/gh");
  writeFileSync(gh, readFileSync(gh, "utf8").replace('console.log("me");', 'refuse("HTTP 500");'));
  const s = statusOf(await driver(f, "auto"));
  assert.equal(s.handed, true);
  assert.match(s.attention.join("\n"), /^could not resolve who to hand the PR to: [^]*HTTP 500$/);
});

test("a local ticket closed only on an unpublished agent/demo keeps its copies", async () => {
  const f = localQueue();
  G(f.target, "branch", "agent/demo.wip-1-1", "agent/demo");
  script(f, "implementer", CLOSES);
  writeFileSync(path.join(f.root, "origin.git/hooks/update"), '#!/bin/sh\n[ "$1" = refs/heads/agent/demo ] || exit 0\necho 401 unauthorized >&2\nexit 1\n', { mode: 0o755 });
  const r = await driver(f, "auto");
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /push hit a systemic fault/);
  assert.match(G(f.target, "show", "agent/demo:" + TICKET_1), /^Status: closed$/m);
  assert.deepEqual(saved(f.target), ["agent/demo.wip-1-1"], r.stderr);
});
// --- a hand-back on the local tracker ------------------------------------------

/** Ticket 1's hand-back is one published commit that touches only its file. */
const recorded = (f: ReturnType<typeof localQueue>): void => {
  const origin = f.root + "/origin.git";
  const commits = G(origin, "rev-list", "--reverse", f.before + "..agent/demo", "--", TICKET_1).split("\n");
  assert.equal(commits.length, 1);
  assert.equal(G(origin, "diff-tree", "--no-commit-id", "--name-only", "-r", commits[0]!), TICKET_1);
  assert.match(G(origin, "show", "agent/demo:" + TICKET_1), /^Status: waiting$[^]*Which date format\?/m);
  assert.equal(G(origin, "ls-tree", "--name-only", "agent/demo", "half.txt"), "", "its code is not on the shared branch");
  assert.equal(G(f.target, "show", "agent/demo.wip-1-1:half.txt"), "half");
};
const dispatched = (r: { stderr: string }): string[] => [...r.stderr.matchAll(/^→ ticket (\d+)/gm)].map((m) => m[1]!);

test("local, auto: a handed-back ticket is recorded, the rest is worked, and only an answer dispatches it again", async () => {
  const f = localQueue();
  script(f, "implementer", ASKS_OR_CLOSES);
  let r = await driver(f, "auto");
  assert.equal(r.status, 1, r.stderr);
  recorded(f);
  assert.deepEqual(statusOf(r).attention, ["ticket 1 was handed back; leaving it for a human"]);
  assert.deepEqual(statusOf(r).tickets.stuck, [{ ticket: 1, branch: "agent/demo.wip-1" }]);
  assert.deepEqual(dispatched(r), ["1", "2"]);
  assert.match(readFileSync(path.join(f.stub, "prompt.implementer"), "utf8"), /`waiting`/, "the implementer is given the repo's own label");

  r = await driver(f, "auto", "--force");
  assert.deepEqual([r.status, dispatched(r)], [1, []], r.stderr);
  assert.doesNotMatch(r.stderr, /disagree/, "the loop's own changes to the tickets are no local edit");

  const copy = readFileSync(path.join(f.target, TICKET_1), "utf8");
  put(f.target, TICKET_1, copy + "\nUse ISO dates.\n");
  r = await driver(f, "plan");
  assert.match(r.stderr, /Warning: your working tree and agent\/demo disagree on 01-a\.md\. /);
  put(f.target, TICKET_1, copy);

  const wt = path.join(f.root, "answer");
  G(f.target, "worktree", "add", "-q", wt, "agent/demo");
  put(wt, TICKET_1, readFileSync(path.join(wt, TICKET_1), "utf8").replace("Status: waiting", "Status: ready-for-agent") + "\nISO.\n");
  G(wt, "commit", "-q", "-a", "-m", "answer");
  G(wt, "push", "-q", "origin", "agent/demo");
  G(f.target, "worktree", "remove", wt);
  script(f, "implementer", CLOSES);
  r = await driver(f, "implement", "1");
  assert.equal(r.status, 0, r.stderr);
});

test("local, implement: a handed-back ticket is recorded", async () => {
  const f = localQueue();
  script(f, "implementer", ASKS(BAILS));
  const r = await driver(f, "implement", "1");
  assert.equal(r.status, 2, r.stderr);
  assert.deepEqual([statusOf(r).attention, statusOf(r).tickets.stuck], [["ticket 1 was handed back; leaving it for a human"], [{ ticket: 1, branch: "agent/demo.wip-1-1" }]]);
  recorded(f);
});

for (const command of [["auto"], ["implement", "1"]]) {
  test("local, " + command[0] + " stopped by a systemic fault after the hand-back: it is recorded", async () => {
    const f = localQueue();
    script(f, "implementer", ASKS('result "API Error: 401 unauthorized"; exit 1'));
    const r = await driver(f, ...command);
    assert.equal(r.status, 1, r.stderr);
    assert.match(statusOf(r).outcome.reason, /^Incomplete: implementer-1 hit a systemic fault: [^]*401 unauthorized/);
    recorded(f);
  });
}

for (const command of [["auto"], ["implement", "1"]]) {
  test("local, a driver killed after the hand-back: the relaunched " + command[0] + " records it before reading the queue", async () => {
    const f = localQueue();
    script(f, "implementer", ASKS('touch "$STUB_DIR/started"; exec -a ' + f.tag + "-held sleep 60"));
    const child = await heldDriver(f, "auto");
    child.kill("SIGKILL");
    await new Promise((r) => child.once("exit", r));
    await reap(f.tag);
    script(f, "implementer", ASKS_OR_CLOSES);
    const r = await driver(f, ...command);
    recorded(f);
    assert.deepEqual(dispatched(r), command[0] === "auto" ? ["2"] : [], r.stderr);
    if (command[0] === "implement") assert.match(statusOf(r).outcome.reason, /ticket 1 is not workable: it is not agent-ready/);
  });
}