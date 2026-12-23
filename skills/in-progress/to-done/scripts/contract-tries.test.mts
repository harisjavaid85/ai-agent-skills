// One try at a ticket, end to end with stub agent tools: what a try after a
// service's fault starts from, what it costs, and where its work goes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  allowPushes,
  ASKS,
  calls,
  dispatches,
  driver,
  driverFixture,
  G,
  github,
  implementers,
  issue,
  labelsOf,
  LANDS,
  localQueue,
  noted,
  onOrigin,
  OPENS_PR,
  refusePushes,
  script,
  statusOf,
  withWork,
} from "./contract-fixture.mts";

/** Ends a session as Claude Code does at an overload. */
const OVERLOADED = 'result "API Error: 529 overloaded"; exit 1';
/** LANDS, counting the sessions in $k; before anything else, each session runs what `tries` holds for it. */
const NTH = (tries: Record<number, string>): string =>
  'k=$(cat "$STUB_DIR/tries" 2>/dev/null || echo 0); k=$((k+1)); echo $k > "$STUB_DIR/tries"; ' +
  'git status --porcelain > "$STUB_DIR/dirt.$k"; git log -1 --format=%s > "$STUB_DIR/tip.$k"\ncase $k in\n' +
  Object.entries(tries).map(([k, body]) => k + ") hooks; init; transcript; " + body + " ;;\n").join("") +
  "esac\n" + LANDS;
const waits = (f: { stub: string }): number[] => (existsSync(path.join(f.stub, "retry-waits")) ? noted(f, "retry-waits").split("\n").map((ms) => Number(ms) / 1000) : []);
const wips = (f: { target: string }): string => G(f.target, "branch", "--list", "agent/demo.wip-*");

for (const [label, left] of [
  ["commits", 'echo 1 > work-1.txt; git add -A; git commit -q -m "work 1"'],
  ["a half-done file", "echo half > half.txt"],
  ["a changed CLAUDE.md", "echo rule > CLAUDE.md"],
] as const) {
  test("a try after an overload that left " + label + " starts on a branch cut new, and the copy goes once the ticket is closed", () => {
    const f = github({ number: 1 });
    script(f, "implementer", NTH({ 1: left + "; " + OVERLOADED }));
    const r = driver(f, "auto");
    assert.deepEqual([r.status, statusOf(r).handed, statusOf(r).tickets, statusOf(r).attention], [0, true, { closed: [1], stuck: [], remaining: [] }, []], r.stderr);
    assert.deepEqual([noted(f, "tip.2"), noted(f, "dirt.2"), waits(f)], ["seed", "", [30]]);
    assert.deepEqual(G(f.root + "/origin.git", "diff", "--name-only", "main", "agent/demo").split("\n"), ["work-1.txt"]);
    assert.match(r.stderr, /deleted agent\/demo\.wip-1-1 \(was [0-9a-f]{40}\)/);
    assert.equal(wips(f), "");
  });
}

for (const [command, exit] of [["auto", 1], ["implement", 2]] as const) {
  const args = command === "auto" ? ["auto"] : ["implement", "1"];

  test("GitHub, " + command + ": a ticket handed back before an overload gets no second session", () => {
    const f = github({ number: 1 });
    script(f, "implementer", "hooks; init; transcript; echo half > half.txt; gh issue edit 1 --remove-label ready-for-agent --add-label needs-info; " + OVERLOADED);
    const r = driver(f, ...args);
    assert.deepEqual([r.status, implementers(f), waits(f)], [exit, 1, [30]], r.stderr);
    assert.match(statusOf(r).outcome.reason, command === "auto" ? /none workable: 1 handed back \(1\)/ : /^ticket 1 was handed back/);
    assert.deepEqual(statusOf(r).attention, command === "auto" ? ["ticket 1 was handed back; leaving it for a human"] : []);
    assert.equal(G(f.target, "show", "agent/demo.wip-1-1:half.txt"), "half");
  });

  test("local, " + command + ": a ticket handed back before an overload is recorded and gets no second session", () => {
    const f = localQueue();
    script(f, "implementer", 'case "$(git branch --show-current)" in *.1) ' + ASKS(OVERLOADED) + '\n;; *) hooks; init; transcript; exit 1;; esac');
    const r = driver(f, ...args);
    assert.deepEqual([r.status, dispatches(r).filter((t) => t === "1")], [exit, ["1"]], r.stderr);
    assert.match(statusOf(r).outcome.reason, command === "auto" ? /handed back \(1\)/ : /^ticket 1 was handed back/);
    assert.match(G(f.root + "/origin.git", "show", "agent/demo:.scratch/demo/issues/01-a.md"), /^Status: waiting$/m);
  });
}

test("a ticket blocked during a fault waits for its blocker, and is built in the same run", () => {
  const f = github({ number: 1 }, { number: 2 });
  const BLOCK = `node -e 'const fs=require("fs");const p=process.env.STUB_DIR+"/issues.json";fs.writeFileSync(p,JSON.stringify(JSON.parse(fs.readFileSync(p)).map((i)=>i.number===1?{...i,blockedBy:[2]}:i)))'; `;
  script(f, "implementer", NTH({ 1: BLOCK + OVERLOADED }));
  const r = driver(f, "auto");
  assert.deepEqual([r.status, dispatches(r), statusOf(r).tickets.closed], [0, ["1", "2", "1"], [2, 1]], r.stderr);
});

test("a fault is no failed attempt, and a try that ends without one starts the waits again", () => {
  const f = github({ number: 1 });
  const NOTHING = "done_ '<outcome>{\"result\":\"closed\",\"reason\":\"\"}</outcome>'; exit 0";
  script(f, "implementer", NTH({ 1: OVERLOADED, 2: OVERLOADED, 3: NOTHING, 4: OVERLOADED, 5: OVERLOADED }));
  const r = driver(f, "auto");
  assert.deepEqual([r.status, waits(f)], [0, [30, 60, 30, 60]], r.stderr);
  assert.deepEqual([...r.stderr.matchAll(/^→ ticket 1 \(attempt (\d)\/3\)/gm)].map((m) => m[1]), ["1", "1", "1", "2", "2", "2"]);
});

test("a try that crashes after an overload costs its ticket one try, and the other tickets are built", () => {
  const f = github({ number: 1 }, { number: 2 });
  script(f, "implementer", 'case "$(git branch --show-current)" in *.1)\n' + NTH({ 1: OVERLOADED, 2: "exit 1", 3: "exit 1", 4: "exit 1" }) + "\n;; *) " + LANDS + "\n;; esac");
  const r = driver(f, "auto");
  assert.deepEqual([r.status, waits(f), statusOf(r).tickets.closed], [1, [30], [2]], r.stderr);
  assert.deepEqual(statusOf(r).attention, ["ticket 1 failed 3 times; leaving it in the queue for a human"]);
});

for (const [command, exit] of [["auto", 1], ["implement", 2]] as const) {
  test(command + ": a fault that lasts through three waits stops the run, and no ticket is blamed", () => {
    const f = github({ number: 1 }, { number: 2 });
    script(f, "implementer", "hooks; init; transcript; echo half > half.txt; " + OVERLOADED);
    const r = driver(f, ...(command === "auto" ? ["auto"] : ["implement", "1"]));
    const s = statusOf(r);
    assert.deepEqual([r.status, waits(f), implementers(f)], [exit, [30, 60, 120], 4], r.stderr);
    assert.match(s.outcome.reason, /529 overloaded/);
    assert.deepEqual([s.outcome.result, s.attention, s.tickets.closed, s.tickets.remaining], ["stopped", [], [], [1, 2]]);
    assert.equal(G(f.target, "show", "agent/demo.wip-1-4:half.txt"), "half");
  });
}

test("implement waits out an overload and builds its ticket", () => {
  const f = github({ number: 1 });
  script(f, "implementer", NTH({ 1: OVERLOADED }));
  const r = driver(f, "implement", "1");
  assert.deepEqual([r.status, statusOf(r).tickets.closed, implementers(f), waits(f)], [0, [1], 2, [30]], r.stderr);
});

test("a ticket that landed before its push failed is published and closed by the relaunch, with no second session", () => {
  const f = github({ number: 1 });
  refusePushes(f, "HTTP 503: Service Unavailable");
  let r = driver(f, "auto");
  assert.notEqual(r.status, 0, r.stderr);
  assert.match(statusOf(r).outcome.reason, /503/);
  assert.deepEqual([issue(f, 1).state, wips(f), G(f.target, "log", "-1", "--format=%s", "agent/demo.1")], ["open", "", "work 1"], "nothing of a landed try is saved as failed");
  allowPushes(f);
  r = driver(f, "auto");
  assert.deepEqual([r.status, dispatches(r), statusOf(r).tickets.closed, statusOf(r).handed, implementers(f)], [0, [], [1], true, 1], r.stderr);
  assert.equal(onOrigin(f, "agent/demo"), G(f.target, "rev-parse", "agent/demo"));
});

test("a finished ticket git cannot compare with agent/demo is saved, and the reason is git's", () => {
  const f = github({ number: 1 });
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(path.join(f.stub, "bin/git"), '#!/bin/sh\ncase "$*" in "merge-base --is-ancestor "*" refs/heads/agent/demo.1") echo "fatal: unable to unpack" >&2; exit 128;; esac\nexec ' + JSON.stringify(real) + ' "$@"\n', { mode: 0o755 });
  const r = driver(f, "implement", "1");
  assert.equal(r.status, 2, r.stderr);
  assert.match(statusOf(r).outcome.reason, /unable to unpack/);
  assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.wip-1-1"), "work 1");
  assert.equal(G(f.target, "branch", "--list", "agent/demo.1"), "");
});

/** Refuses gh's next listing of the PR with a 502 once a session has touched $STUB_DIR/blip. */
const blips = (f: ReturnType<typeof driverFixture>): void => {
  const gh = path.join(f.stub, "bin/gh");
  writeFileSync(gh, readFileSync(gh, "utf8").replace('else if (a.startsWith("pr list")) {', 'else if (a.startsWith("pr list")) {\n  if (has("blip")) { fs.rmSync(dir + "/blip"); refuse("HTTP 502: Bad gateway"); }'));
  script(f, "composer", OPENS_PR.replace("done_", 'touch "$STUB_DIR/blip"; done_'));
};
for (const command of ["auto", "pr"]) {
  test(command + ": a 502 right after the PR is opened is waited out, and the PR gets its labels", () => {
    const f = github({ number: 1 });
    if (command === "pr") withWork(f);
    blips(f);
    const r = driver(f, command);
    assert.deepEqual([r.status, calls(f.stub).filter((c) => c.startsWith("composer")).length], [0, 1], r.stderr);
    assert.deepEqual(labelsOf(f).toSorted(), [command === "auto" ? "ready-for-human" : "needs-info", "spec:demo"].toSorted());
  });
}

test("pr waits out an overload of its composer", () => {
  const f = github({ number: 1 });
  withWork(f);
  script(f, "composer", 'if [ ! -f "$STUB_DIR/once" ]; then touch "$STUB_DIR/once"; hooks; init; transcript; echo c > c.txt; ' + OVERLOADED + "; fi; git status --porcelain > \"$STUB_DIR/dirt\"; " + OPENS_PR);
  const r = driver(f, "pr");
  assert.deepEqual([r.status, waits(f), noted(f, "dirt"), statusOf(r).pr], [0, [30], "", 7], r.stderr);
});
