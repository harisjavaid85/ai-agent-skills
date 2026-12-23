// Tickets on GitHub, end to end with stub agent tools: when each is closed,
// retried or left, and when the run stops.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  allowPushes,
  APPROVES,
  CLOSE_403,
  composed,
  dispatches,
  driver,
  driverFixture,
  flag,
  G,
  github,
  heldDriver,
  implementers,
  issue,
  LANDS,
  OPENS_PR,
  reap,
  refusePushes,
  script,
  setIssue,
  statusOf,
  test,
  unflag,
} from "./contract-fixture.mts";

test("GitHub: each ticket is closed once its work is published, never redispatched while GitHub lags, and the drained queue is handed over", async () => {
  const f = driverFixture({ issues: [{ number: 1 }, { number: 2, blockedBy: [1] }] });
  script(f, "implementer", LANDS);
  script(f, "composer", OPENS_PR);
  script(f, "reviewer", APPROVES);
  writeFileSync(path.join(f.stub, "lag"), "1");
  writeFileSync(path.join(f.stub, "blocked-lag"), "1");
  const r = await driver(f, "auto");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(implementers(f), 2);
  const closes = readFileSync(path.join(f.stub, "closes"), "utf8").trim().split("\n").map((l) => l.split(" "));
  assert.deepEqual(closes.map(([n]) => n), ["1", "2"]);
  for (const [n, published] of closes) assert.equal(G(f.target, "show", published + ":work-" + n + ".txt"), n, "published before the close");
  for (const n of [1, 2]) assert.deepEqual([issue(f, n).state, issue(f, n).labels], ["closed", ["spec:demo"]]);
  assert.deepEqual([statusOf(r).tickets.closed, statusOf(r).handed], [[1, 2], true]);
});

test("GitHub: an attempt that fails the loop's checks leaves its issue open and ready", async () => {
  const f = driverFixture({ issues: [{ number: 1 }] });
  script(f, "implementer", LANDS.replace("done_", "echo left > left.txt; done_"));
  const r = await driver(f, "implement", "1");
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /ticket 1 did not close: left uncommitted changes/);
  assert.deepEqual([issue(f, 1).state, issue(f, 1).labels], ["open", ["spec:demo", "ready-for-agent"]]);
});

test("GitHub: a ticket reported closed with nothing committed did not close", async () => {
  const f = github({ number: 1 });
  script(f, "implementer", LANDS.replace(/^echo .*$/m, ""));
  const r = await driver(f, "implement", "1");
  assert.equal(r.status, 2, r.stderr);
  assert.equal(statusOf(r).outcome.reason, "ticket 1 did not close: reported the ticket closed but committed nothing");
  assert.deepEqual([issue(f, 1).state, statusOf(r).tickets.closed], ["open", []]);
});

test("four attempts in a row that fail, whichever tickets they were for, stop the run", async () => {
  const f = github({ number: 1 }, { number: 2 });
  script(f, "implementer", LANDS.replace("done_", "echo left > left.txt; done_"));
  const r = await driver(f, "auto");
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(dispatches(r), ["1", "1", "1", "2"]);
  assert.match(statusOf(r).outcome.reason, /^Incomplete: 4 attempts in a row failed to close: the environment is likely broken, not the tickets$/);
});

test("GitHub: a push refused mid-run ends it as a crash that still files the partial PR; the relaunch publishes and closes, building nothing again", async () => {
  const f = github({ number: 1 }, { number: 2 });
  refusePushes(f, "no pushes today");
  let r = await driver(f, "auto");
  assert.equal(r.status, 2, r.stderr);
  let s = statusOf(r);
  assert.match(s.outcome.reason, /no pushes today/);
  assert.match(s.attention.join("\n"), /^Could not file the partial PR: [^]*no pushes today/);
  assert.deepEqual([issue(f, 1).state, s.tickets.closed, s.tickets.remaining], ["open", [], [1, 2]]);

  allowPushes(f);
  r = await driver(f, "auto");
  s = statusOf(r);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(dispatches(r), ["2"]);
  assert.match(r.stderr, /^   published agent\/demo: 1 commit an earlier run left\n[^]*^✓ ticket 1 closed\n→ ticket 2 \(attempt 1\/3\)/m);
  assert.deepEqual([s.tickets, s.handed, s.attention, s.outcome], [{ closed: [1, 2], stuck: [], remaining: [] }, true, [], { result: "finished", exitCode: 0, reason: "" }]);
});

test("a crash inside the loop files the partial PR and keeps its reason and exit code 2", async () => {
  const f = github({ number: 1 }, { number: 2 });
  writeFileSync(path.join(f.root, "origin.git/hooks/pre-receive"), "#!/bin/sh\n[ -f pushed-once ] && exit 0\ntouch pushed-once\necho not now >&2\nexit 1\n", { mode: 0o755 });
  const r = await driver(f, "auto");
  assert.equal(r.status, 2, r.stderr);
  composed(f, /not now/);
  assert.match(statusOf(r).outcome.reason, /not now/);
  assert.deepEqual([statusOf(r).outcome.result, statusOf(r).tickets.closed, statusOf(r).tickets.remaining], ["stopped", [1], [2]]);
  assert.match(r.stderr, /^Stopped early\. PR #7 left at `needs-info`\.$/m);
});

test("GitHub: a landed ticket whose push failed is closed by the push that later publishes it", async () => {
  const f = driverFixture({ issues: [{ number: 1 }] });
  script(f, "implementer", LANDS);
  script(f, "composer", OPENS_PR);
  writeFileSync(path.join(f.root, "origin.git/hooks/pre-receive"), "#!/bin/sh\n[ -f pushed-once ] && exit 0\ntouch pushed-once\necho 401 unauthorized >&2\nexit 1\n", { mode: 0o755 });
  const r = await driver(f, "auto");
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /push hit a systemic fault/);
  assert.equal(G(f.root + "/origin.git", "show", "agent/demo:work-1.txt"), "1");
  assert.deepEqual([issue(f, 1).state, issue(f, 1).labels], ["closed", ["spec:demo"]]);
  assert.deepEqual([statusOf(r).tickets.closed, statusOf(r).tickets.remaining], [[1], []], "the last push closed it");
  assert.match(readFileSync(path.join(f.stub, "prompt.composer"), "utf8"), /\*\*REMAINING\*\*[^\n]*: `\[\]`/);
});

test("GitHub: a close that fails is reported and the rest goes on; none workable counts it, and a relaunch closes it without building it", async () => {
  const f = github({ number: 1 }, { number: 2 });
  flag(f, "close-fails", "1");
  let r = await driver(f, "auto");
  let s = statusOf(r);
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(dispatches(r), ["1", "2"]);
  assert.deepEqual([s.tickets, s.pr, s.handed, s.attention], [{ closed: [2], stuck: [], remaining: [1] }, 7, false, [CLOSE_403]]);
  assert.deepEqual(s.outcome, { result: "stopped", exitCode: 1, reason: "Incomplete: 1 ticket(s) remain, none workable: 1 built but not closed (1). Left for a human." });
  assert.doesNotMatch(r.stderr, /✓ ticket 1/);

  unflag(f, "close-fails");
  r = await driver(f, "auto");
  s = statusOf(r);
  assert.deepEqual([r.status, dispatches(r), s.tickets.closed, s.handed, s.attention], [0, [], [1], true, []], r.stderr);
});

test("GitHub: a failed close is tried again before the next ticket is picked, and its entry goes once it works", async () => {
  const f = github({ number: 1 }, { number: 2 });
  flag(f, "close-fails", "1");
  script(f, "implementer", LANDS.replace("n=$(git", '[ "$(git branch --show-current)" = agent/demo.1 ] || rm "$STUB_DIR/close-fails"\nn=$(git'));
  const r = await driver(f, "auto");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stderr.includes(CLOSE_403));
  assert.deepEqual([dispatches(r), statusOf(r).tickets.closed.sort(), statusOf(r).attention], [["1", "2"], [1, 2], []]);
});

test("GitHub: a 401 on a close stops the run", async () => {
  const f = github({ number: 1 }, { number: 2 });
  const gh = path.join(f.stub, "bin/gh");
  writeFileSync(gh, readFileSync(gh, "utf8").replaceAll("HTTP 403", "HTTP 401"));
  flag(f, "close-fails");
  const r = await driver(f, "auto");
  assert.equal(r.status, 1, r.stderr);
  assert.match(statusOf(r).outcome.reason, /^Incomplete: close ticket 1 hit a systemic fault: [^]*HTTP 401/);
  assert.deepEqual(dispatches(r), ["1"]);
});

test("GitHub: a ticket whose label cannot be removed, or whose close lost its response, is closed", async () => {
  for (const name of ["label-fails", "close-lost"]) {
    const f = github({ number: 1 });
    flag(f, name);
    const r = await driver(f, "implement", "1");
    assert.equal(r.status, 0, r.stderr);
    const label = "ticket 1 is closed, but its ready-for-agent label could not be removed: HTTP 403: Resource not accessible by personal access token";
    assert.deepEqual([statusOf(r).tickets.closed, issue(f, 1).state, statusOf(r).attention], [[1], "closed", name === "label-fails" ? [label] : []]);
  }
});

for (const [label, hold] of [
  ["the push", (f: ReturnType<typeof driverFixture>) => writeFileSync(path.join(f.root, "origin.git/hooks/pre-receive"), '#!/bin/bash\n[ -f "' + f.root + '/open" ] && exit 0\ntouch "$STUB_DIR/started"; exec -a ' + f.tag + "-held sleep 60\n", { mode: 0o755 })],
  ["the close", (f: ReturnType<typeof driverFixture>) => flag(f, "close-hangs", f.tag + "-held")],
] as const) {
  test("GitHub: a ticket whose run was killed before " + label + " is closed by the relaunch, not built again", async () => {
    const f = github({ number: 1 });
    hold(f);
    const child = await heldDriver(f, "auto");
    child.kill("SIGKILL");
    await new Promise((r) => child.once("exit", r));
    await reap(f.tag);
    rmSync(path.join(f.stub, "close-hangs"), { force: true });
    allowPushes(f);
    const r = await driver(f, "implement", "1");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([dispatches(r), statusOf(r).tickets.closed, implementers(f)], [[], [1], 1]);
    assert.equal(G(f.root + "/origin.git", "show", "agent/demo:work-1.txt"), "1");
    assert.equal(G(f.target, "branch", "--list", "agent/demo.1"), "");
  });
}

test("GitHub: an attempt killed before its first commit is not taken for a landed one", async () => {
  const f = github({ number: 1 });
  script(f, "implementer", 'hooks; init; transcript; touch "$STUB_DIR/started"; exec -a ' + f.tag + "-held sleep 60");
  const child = await heldDriver(f, "auto");
  child.kill("SIGKILL");
  await new Promise((r) => child.once("exit", r));
  await reap(f.tag);
  script(f, "implementer", LANDS);
  const r = await driver(f, "implement", "1");
  assert.deepEqual([r.status, dispatches(r)], [0, ["1"]], r.stderr);
});

test("GitHub: implement exits 1 when its ticket's close fails, at the launch too, and that is the reason", async () => {
  const f = github({ number: 1 });
  flag(f, "close-fails");
  for (const built of [["1"], []]) {
    const r = await driver(f, "implement", "1");
    assert.deepEqual([r.status, dispatches(r)], [1, built], r.stderr);
    assert.deepEqual([statusOf(r).outcome.reason, statusOf(r).attention, statusOf(r).tickets.closed], ["Incomplete: " + CLOSE_403, [], []]);
    assert.doesNotMatch(r.stderr, /✓ ticket 1/);
  }
});

test("GitHub: a ticket this run landed is closed when git keeps no reflogs", async () => {
  const f = github({ number: 1 });
  G(f.target, "config", "core.logAllRefUpdates", "false");
  const r = await driver(f, "implement", "1");
  assert.deepEqual([r.status, statusOf(r).tickets.closed], [0, [1]], r.stderr);
});

for (const [label, offset, built] of [["after", 3600_000, ["1"]], ["before", -3600_000, []]] as const) {
  test("GitHub: an issue reopened " + label + " its work landed is " + (built.length ? "built again" : "closed"), async () => {
    const f = github({ number: 1 });
    flag(f, "close-fails");
    await driver(f, "implement", "1");
    unflag(f, "close-fails");
    setIssue(f, 1, { reopened: [new Date(Date.now() + offset).toISOString()] });
    // Built again, it lands now, before the reopening the stub still lists: only the first build is what this looks at.
    script(f, "implementer", LANDS.replace('git add -A', 'git add -A; echo again >> "work-$n.txt"; git add -A'));
    const r = await driver(f, "implement", "1");
    assert.deepEqual(dispatches(r), built, r.stderr);
    if (built.length === 0) assert.deepEqual([r.status, issue(f, 1).state], [0, "closed"]);
  });
}

test("GitHub: a ticket this run closed is not dispatched again when the list never stops showing it open", async () => {
  const f = driverFixture({ issues: [{ number: 1 }] });
  script(f, "implementer", LANDS);
  script(f, "composer", OPENS_PR);
  writeFileSync(path.join(f.stub, "lag"), "1000");
  const r = await driver(f, "auto");
  assert.equal(r.status, 1, r.stderr);
  assert.equal(implementers(f), 1);
  assert.match(r.stderr, /skipping ticket 1: this run closed it, but GitHub still lists it as open/);
});