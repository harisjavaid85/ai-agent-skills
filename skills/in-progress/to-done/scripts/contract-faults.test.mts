// A service's fault, end to end with stub agent tools: what counts as one, and
// how it ends a run, in any phase.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  APPROVES,
  calls,
  dispatches,
  driver,
  flag,
  github,
  issue,
  NTH,
  OVERLOADED,
  reviewers,
  script,
  statusOf,
  unflag,
  waits,
  withWork,
} from "./contract-fixture.mts";

const LIMIT = "You've hit your 5-hour limit · resets 3:15am";
/** What an agent says, as Claude Code streams it. */
const SAYS = (text: string): string => "printf '%s\\n' '" + JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } }) + "'; ";
/** Puts JavaScript in front of what the stub gh does with a call, `a`. */
const ghFirst = (f: { stub: string }, code: string): void => {
  const gh = path.join(f.stub, "bin/gh");
  writeFileSync(gh, readFileSync(gh, "utf8").replace('if (a === "--version")', () => code + '\nif (a === "--version")'));
};

test("a usage limit stops the run with the provider's words and blames no ticket; the relaunch builds them all", () => {
  const f = github({ number: 1 }, { number: 2 });
  withWork(f);
  flag(f, "limited");
  for (const role of ["planner", "implementer", "composer"]) {
    const does = readFileSync(path.join(f.stub, role + ".sh"), "utf8");
    script(f, role, 'if [ -f "$STUB_DIR/limited" ]; then hooks; init; transcript; result "' + LIMIT + '" 429; exit 1; fi\n' + does);
  }
  let r = driver(f, "auto");
  let s = statusOf(r);
  assert.deepEqual([r.status, dispatches(r)], [1, ["1", "1", "1", "1"]], r.stderr);
  assert.deepEqual(s.outcome, { result: "stopped", exitCode: 1, reason: "Incomplete: " + LIMIT });
  assert.deepEqual([s.tickets, s.attention], [{ closed: [], stuck: [], remaining: [1, 2] }, ["Could not file the partial PR: " + LIMIT]]);
  assert.doesNotMatch(r.stderr, /did not close/);
  assert.match(r.stderr, /planner fell back to creation order: You've hit your 5-hour limit/);
  assert.deepEqual(waits(f), [30, 60, 120, 30, 60, 120], "the implementer's, then the composer's");

  unflag(f, "limited");
  r = driver(f, "auto");
  s = statusOf(r);
  assert.deepEqual([r.status, s.tickets.closed, s.handed, s.attention], [0, [1, 2], true, []], r.stderr);
});

for (const said of ["The callback test expects an unauthorized response.", "The docs list API Error: 529 overloaded as retryable."]) {
  test("an agent that writes \"" + said + "\" and then crashes costs its ticket one try", () => {
    const f = github({ number: 1 }, { number: 2 });
    script(f, "implementer", NTH({ 1: SAYS(said) + "exit 1" }));
    const r = driver(f, "auto");
    assert.deepEqual([r.status, waits(f), statusOf(r).tickets.closed], [0, [], [1, 2]], r.stderr);
    assert.deepEqual([...r.stderr.matchAll(/^→ ticket (\d) \(attempt (\d)\/3\)/gm)].map((m) => m[1] + ":" + m[2]), ["1:1", "1:2", "2:1"]);
  });
}

test("implement: a try that crashes after an overload in the same log is the ticket's own failure", () => {
  const f = github({ number: 1 });
  script(f, "implementer", NTH({ 1: OVERLOADED, 2: "exit 1" }));
  const r = driver(f, "implement", "1");
  assert.deepEqual([r.status, waits(f)], [2, [30]], r.stderr);
  assert.match(statusOf(r).outcome.reason, /^ticket 1 did not close: /);
});

test("a connection lost while TO_DONE_SETUP runs, before any agent did, is waited out and costs no try", () => {
  const f = github({ number: 1 });
  f.env.TO_DONE_SETUP = '[ -f "$STUB_DIR/up" ] || { touch "$STUB_DIR/up"; echo "npm error code ECONNRESET" >&2; exit 1; }';
  const r = driver(f, "auto");
  assert.deepEqual([r.status, waits(f), dispatches(r), statusOf(r).tickets.closed], [0, [30], ["1", "1"], [1]], r.stderr);
  assert.doesNotMatch(r.stderr, /did not close|attempt 2/);
});

test("one HTTP 500 on a queue read is waited out", () => {
  const f = github({ number: 1 }, { number: 2 });
  ghFirst(f, 'if (a.startsWith("api --paginate") && has("blip")) { fs.rmSync(dir + "/blip"); refuse("gh: Internal Server Error (HTTP 500)"); }');
  script(f, "implementer", NTH({ 1: 'touch "$STUB_DIR/blip"' }));
  const r = driver(f, "auto");
  assert.deepEqual([r.status, dispatches(r), statusOf(r).tickets.closed, waits(f)], [0, ["1", "2"], [1, 2], [30]], r.stderr);
});

test("a token that goes bad while a closed ticket's label is removed is reported, and the next queue read stops the run", () => {
  const f = github({ number: 1 }, { number: 2 });
  ghFirst(f, 'if (a.startsWith("issue edit")) fs.writeFileSync(dir + "/revoked", "");\nif (has("revoked")) refuse("HTTP 401: Bad credentials");');
  const r = driver(f, "auto");
  const s = statusOf(r);
  assert.deepEqual([r.status, dispatches(r), s.tickets.closed], [1, ["1"], [1]], r.stderr);
  assert.match(s.attention[0], /^ticket 1 is closed, but its ready-for-agent label could not be removed: [^]*HTTP 401/);
  assert.match(s.outcome.reason, /^Incomplete: frontier hit a systemic fault: [^]*HTTP 401: Bad credentials$/);
});

test("a 500 while a closed ticket's label is removed is reported once it lasts, and the run goes on", () => {
  const f = github({ number: 1 }, { number: 2 });
  ghFirst(f, 'if (a.startsWith("issue edit 1 ")) refuse("HTTP 500");');
  const r = driver(f, "auto");
  const s = statusOf(r);
  assert.deepEqual([r.status, dispatches(r), s.handed, waits(f)], [0, ["1", "2"], true, [30, 60, 120]], r.stderr);
  assert.deepEqual([s.attention, issue(f, 1).state], [["ticket 1 is closed, but its ready-for-agent label could not be removed: HTTP 500"], "closed"]);
});

test("pr: a composer whose overload lasts stops the phase early, exit 1", () => {
  const f = github({ number: 1 });
  withWork(f);
  script(f, "composer", "hooks; init; transcript; " + OVERLOADED);
  const r = driver(f, "pr");
  assert.deepEqual([r.status, statusOf(r).outcome.reason, waits(f)], [1, "Incomplete: API Error: 529 overloaded", [30, 60, 120]], r.stderr);
});

/** A drained queue with work to review. */
const reviewable = (): ReturnType<typeof github> => {
  const f = github({ number: 1 });
  withWork(f);
  assert.equal(driver(f, "pr").status, 0);
  const file = path.join(f.stub, "issues.json");
  writeFileSync(file, JSON.stringify(JSON.parse(readFileSync(file, "utf8")).map((i: object) => ({ ...i, state: "closed" }))));
  return f;
};
for (const [label, corrected, sessions, waited] of [
  ["that an overload kept from giving its outcome is tried again", 'result "API Error: 529 overloaded"', 2, [30]],
  ["whose correction after an overload gives no outcome either has ended", "done_ nothing", 1, []],
] as const) {
  test("a review " + label, () => {
    const f = reviewable();
    script(f, "reviewer", 'if [ ! -f "$STUB_DIR/once" ]; then touch "$STUB_DIR/once"; hooks; init; transcript; result "API Error: 529 overloaded"; exit 0; fi; ' + APPROVES);
    script(f, "reviewer-retry", "init; transcript; " + corrected);
    const r = driver(f, "review");
    assert.deepEqual([r.status, reviewers(f), waits(f)], [sessions === 2 ? 0 : 2, sessions, waited], r.stderr);
    if (sessions === 1) assert.match(r.stderr, /it reported no valid outcome/);
  });
}

for (const [role, ...args] of [["implementer", "implement", "1"], ["composer", "pr"], ["reviewer", "review"]] as const) {
  test("an idle " + role + " is stopped after 20 minutes, and not tried again as after a fault", () => {
    const f = role === "reviewer" ? reviewable() : github({ number: 1 });
    if (role === "composer") withWork(f);
    // The 20 minutes pass in 3 seconds.
    const clock = path.join(f.stub, "idle.mjs");
    writeFileSync(clock, "const real = globalThis.setTimeout;\nif (process.argv[1]?.endsWith('loop.mts')) globalThis.setTimeout = Object.defineProperties((fn, ms, ...args) => real(fn, ms === 1_200_000 ? 3_000 : ms, ...args), Object.getOwnPropertyDescriptors(real));\n");
    f.env.NODE_OPTIONS += " --import=" + pathToFileURL(clock).href;
    script(f, role, "hooks; init; transcript; sleep 20");
    const r = driver(f, ...args);
    assert.deepEqual([r.status, waits(f), calls(f.stub).filter((c) => c.startsWith(role + " ")).length], [2, [], 1], r.stderr);
    assert.match(statusOf(r).outcome.reason, /Agent idle for 1200 seconds/);
  });
}
