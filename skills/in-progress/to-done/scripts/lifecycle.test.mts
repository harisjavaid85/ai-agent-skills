import { test } from "node:test";
import assert from "node:assert/strict";
import { RemoteError } from "./failures.mts";
import { Diverged, Lifecycle, PrMismatch, SETTLE_MS, type Comment, type Host, type Pr } from "./lifecycle.mts";
import type { RemoteBranch } from "./branches.mts";

const cfg = {
  branch: "agent/s",
  base: "dev",
  specLabel: "spec:s",
  stalled: "needs-info",
  ready: "ready-for-human",
  marker: "<!-- to-done:reviewed -->",
};

/** Full ids, as a verdict must name them. */
const [b0, c1, c2, c3, x1] = ["b0", "c1", "c2", "c3", "x1"].map((id) => id.replace("x", "e").padEnd(40, "0")) as [string, string, string, string, string];
/** Without a createdAt, a comment was posted a second after the one before it. */
type Posted = Omit<Comment, "createdAt"> & { createdAt?: string };
const second = (i: number): string => "2026-01-01T00:00:" + String(i).padStart(2, "0") + "Z";

type State = {
  prs: Pr[];
  /** Not listed as open, but a write still reaches them. */
  closed: Pr[];
  comments: Posted[];
  /** When the latest review began (Host.reviewBegan). */
  began: string;
  /** The review work left over. */
  left: string[];
  repoLabels: Set<string>;
  local?: string;
  remote: RemoteBranch;
  baseTip: string;
  /** child -> parent */
  parents: Record<string, string>;
  remaining: number | Error;
  failing: Set<string>;
  calls: string[];
  merged: { number: number; headRefOid: string }[];
  /** Runs inside moveLocal, before the move: a commit made meanwhile. */
  onMove?: () => void;
  /** Runs inside editLabels, after the write: another actor changing the PR. */
  onEdit?: () => void;
  /** How many reads after each write still show the PRs as they were before it. */
  lag: number;
  /** The stale view those reads return, and how many remain. */
  stale?: { prs: Pr[]; reads: number };
  waited: number;
};

function fake(over: Partial<State> = {}, launchPr?: number, onPr?: (pr: number) => void) {
  const s: State = {
    prs: [],
    closed: [],
    comments: [],
    began: "",
    left: [],
    repoLabels: new Set([cfg.stalled, cfg.ready, cfg.specLabel]),
    local: c1,
    remote: { state: "present", tip: c1 },
    baseTip: b0,
    parents: { [c1]: b0, [c2]: c1, [c3]: c2, [x1]: b0 },
    merged: [],
    remaining: 0,
    failing: new Set(),
    calls: [],
    lag: 0,
    waited: 0,
    ...over,
  };
  const copy = (prs: Pr[]) => prs.map((p) => ({ ...p, labels: [...p.labels], assignees: [...p.assignees] }));
  /** Before a write to a PR: later reads lag it by s.lag. */
  const lagging = () => {
    if (s.lag > 0 && !s.stale) s.stale = { prs: copy(s.prs), reads: s.lag };
  };
  const guard = (op: string) => {
    s.calls.push(op);
    if (s.failing.has(op.split(" ")[0])) throw new Error(op + " failed");
  };
  const find = (n: number) => [...s.prs, ...s.closed].find((p) => p.number === n)!;
  const line = (tip: string): string[] => {
    const out: string[] = [];
    for (let c: string | undefined = tip; c; c = s.parents[c]) out.push(c);
    return out;
  };
  const host: Host = {
    openPrs: () => {
      guard("openPrs");
      if (s.stale && s.stale.reads-- > 0) return copy(s.stale.prs);
      s.stale = undefined;
      return copy(s.prs);
    },
    comments: () => (guard("comments"), s.comments.map((c, i) => ({ createdAt: second(i), ...c }))),
    reviewBegan: () => s.began,
    setReviewBegan: (at) => {
      s.began = at;
    },
    unfinishedReviews: () => s.left,
    ensureLabel: (name) => {
      guard("ensureLabel " + name);
      s.repoLabels.add(name);
    },
    editLabels: (n, add, remove) => {
      guard("editLabels " + n + " +" + add.join(",") + " -" + remove.join(","));
      for (const l of add) if (!s.repoLabels.has(l)) throw new Error("label " + l + " not found");
      lagging();
      const p = find(n);
      p.labels = [...p.labels.filter((l) => !remove.includes(l)), ...add.filter((l) => !p.labels.includes(l))];
      s.onEdit?.();
    },
    assign: (n, login) => {
      guard("assign " + n + " " + login);
      lagging();
      find(n).assignees.push(login);
    },
    localTip: () => s.local,
    remoteBranch: () => (guard("remoteBranch"), s.remote),
    baseTip: () => s.baseTip,
    isAncestor: (a, b) => {
      for (let c: string | undefined = b; c; c = s.parents[c]) if (c === a) return true;
      return false;
    },
    ahead: (to, from) => line(to).filter((c) => !from || !line(from).includes(c)).length,
    moveLocal: (to, from) => {
      s.onMove?.();
      if (s.local !== from) return false;
      s.local = to;
      return true;
    },
    mergedPrs: () => (guard("mergedPrs"), s.merged),
    mergeBases: (merged, tip) => line(tip).filter((c) => line(merged.headRefOid).includes(c)).slice(0, 1),
    added: (tip, merged) => line(tip).filter((c) => !line(merged.headRefOid).includes(c) && !line(s.baseTip).includes(c)),
    push: () => {
      guard("push");
      lagging();
      for (const p of s.prs) p.headRefOid = s.local!;
      s.remote = { state: "present", tip: s.local! };
    },
    wait: (ms) => {
      s.waited += ms;
    },
    remaining: () => {
      guard("remaining");
      if (s.remaining instanceof Error) throw s.remaining;
      return s.remaining;
    },
  };
  return { s, lc: new Lifecycle(host, cfg, launchPr, onPr) };
}

const pr = (over: Partial<Pr> = {}): Pr => ({
  number: 7,
  baseRefName: "dev",
  headRefOid: c1,
  labels: [cfg.specLabel, cfg.stalled],
  assignees: ["owner"],
  ...over,
});

const RANGE = { start: b0, end: c1 };
/** What stands between a verdict's marker and its lines. */
const HEADING = "\n## Cross-check report\n\n";

const verdict = (id: string, line: string, { mine = true, range = RANGE, header = "" } = {}): Posted => ({
  id,
  body: cfg.marker + HEADING + "Status: " + line + "\nReviewed: " + range.start + ".." + range.end + header + "\n\n## Branch review\n\nbody",
  viewerDidAuthor: mine,
});

/** The lines a verdict copies from the cross-check's report, below its range. */
const REPORT_HEADER = "\nArtifact: PR #7\nRounds: 2\nRequester: claude / opus / effort high\nReviewer: codex / gpt / effort high\nVerification: npm test passed";

const writes = (s: State) => s.calls.filter((c) => /^(editLabels|assign|ensureLabel|push)/.test(c));

// The branch is brought level with origin: one row of the table per test.

const ORIGIN = (tip: string): RemoteBranch => ({ state: "present", tip });

test("level: a branch level with origin is left alone, so a ready PR keeps its label", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })] });
  assert.equal(lc.level().step, "none");
  assert.deepEqual(writes(s), []);
  assert.ok(s.prs[0]!.labels.includes(cfg.ready));
});

test("level: commits only the local branch has are pushed, a ready PR stalled first", () => {
  const { lc, s } = fake({ local: c3, remote: ORIGIN(c1), prs: [pr({ labels: [cfg.specLabel, cfg.ready] })] });
  const did = lc.level();
  assert.deepEqual([did.step, did.commits], ["push", 2]);
  assert.deepEqual(s.remote, ORIGIN(c3));
  assert.ok(writes(s).indexOf("editLabels 7 +needs-info -ready-for-human") < writes(s).indexOf("push"));
});

for (const local of [c1, undefined]) {
  test("level: commits only origin has are fetched to " + (local ? "the local branch" : "a branch missing locally"), () => {
    const { lc, s } = fake({ local, remote: ORIGIN(c3) });
    const did = lc.level();
    assert.deepEqual([did.step, did.commits], ["fetch", local ? 2 : 3]);
    assert.equal(s.local, c3);
    assert.deepEqual(writes(s), []);
  });
}

test("level: a branch origin lacks is pushed when it has work, and only then", () => {
  const work = fake({ local: c1, remote: { state: "absent" } });
  assert.deepEqual([work.lc.level().step, work.s.remote], ["push", ORIGIN(c1)]);
  for (const local of [b0, undefined]) {
    const none = fake({ local, remote: { state: "absent" } });
    assert.equal(none.lc.level().step, "none");
    assert.deepEqual(writes(none.s), []);
  }
});

test("level: a branch whose two sides each have commits the other lacks stops, and nothing is written", () => {
  const { lc, s } = fake({ local: x1, remote: ORIGIN(c1) });
  assert.throws(() => lc.level(), (e: unknown) => e instanceof Diverged && /each has commits the other lacks.*git log --oneline --left-right/s.test(e.message));
  assert.deepEqual([writes(s), s.local, s.remote], [[], x1, ORIGIN(c1)]);
});

test("level: an unreadable origin stops, told apart from an absent branch and without git's own text", () => {
  const { lc, s } = fake({ remote: { state: "unreadable", why: "fatal: https://x/ returned error: 503" } });
  assert.throws(() => lc.level(), (e: unknown) => e instanceof RemoteError && /could not read agent\/s.*git ls-remote "\$\(git remote get-url --push origin\)"/s.test(e.message) && !e.message.includes("503") && e.detail.includes("503"));
  assert.deepEqual(writes(s), []);
});

test("level: a commit made locally between the read and the move is kept, and judged again", () => {
  const { lc, s } = fake({ local: c1, remote: ORIGIN(c2) });
  s.onMove = () => {
    s.onMove = undefined;
    s.parents.y1 = c1;
    s.local = "y1";
  };
  assert.throws(() => lc.level(), Diverged);
  assert.equal(s.local, "y1");
});

test("level: a ready PR that cannot be stalled blocks the push", () => {
  const { lc, s } = fake({ local: c2, prs: [pr({ labels: [cfg.specLabel, cfg.ready] })] });
  s.failing.add("editLabels");
  assert.throws(() => lc.level());
  assert.ok(!s.calls.includes("push"));
});

test("standing says what level would do, and writes nothing", () => {
  const { lc, s } = fake({ local: c1, remote: ORIGIN(c3) });
  const standing = lc.standing();
  assert.deepEqual([standing.step, standing.tip, standing.commits], ["fetch", c3, 2]);
  assert.deepEqual([s.local, writes(s)], [c1, []]);
});

// A branch whose PR was squash-merged: a new PR would hold the merged work again.

const squashed = (over: Partial<State>) => {
  const { lc, s } = fake({ merged: [{ number: 7, headRefOid: c2 }], ...over });
  const refusal = lc.squashMerged(lc.standing());
  assert.deepEqual(writes(s), []);
  return refusal;
};
const AGAIN = "PR #7 was merged, but not with the commits agent/s holds (a squash or rebase merge), so a new PR would contain them again. ";

test("a squash-merged branch is refused, naming the PR and where to delete it", () => {
  assert.equal(squashed({ local: c2, remote: ORIGIN(c2) }), AGAIN + "Delete agent/s here and on origin, then relaunch.");
  assert.equal(squashed({ local: c2, remote: { state: "absent" } }), AGAIN + "Delete agent/s here, then relaunch.");
  assert.equal(squashed({ local: undefined, remote: ORIGIN(c2) }), AGAIN + "Delete agent/s on origin, then relaunch.");
});

test("a squash-merged branch with later commits is told to keep them first, on whichever tip is newer", () => {
  const keep = AGAIN + "First keep the 1 commit(s) added since on another branch (git branch <name> " + c3 + "): " + c3 + ". Then delete agent/s here and on origin, and relaunch.";
  assert.equal(squashed({ local: c3, remote: ORIGIN(c2) }), keep);
  assert.equal(squashed({ local: c2, remote: ORIGIN(c3) }), keep);
});

test("a squash-merged branch is refused though the PR's last commit is not on it", () => {
  assert.equal(squashed({ local: c1, remote: ORIGIN(c1) }), AGAIN + "Delete agent/s here and on origin, then relaunch.");
});

test("a branch merged with a merge commit, recut from the base, or missing is not refused", () => {
  assert.equal(squashed({ local: c2, remote: ORIGIN(c2), baseTip: c2 }), undefined);
  assert.equal(squashed({ local: x1, remote: ORIGIN(x1) }), undefined);
  assert.equal(squashed({ local: undefined, remote: { state: "absent" } }), undefined);
});

// Invariant 7: the loop owns every PR metadata write.

test("adopting a new PR applies spec label, stalled label and assignee, creating missing labels", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [], assignees: [] })], repoLabels: new Set() });
  assert.equal(lc.adopt("owner"), undefined);
  assert.deepEqual(s.prs[0]!.labels.sort(), [cfg.stalled, cfg.specLabel].sort());
  assert.deepEqual(s.prs[0]!.assignees, ["owner"]);
  assert.equal(lc.pr, 7);
});

test("every PR the run comes to work on is reported once: found at launch, adopted, or tracked", () => {
  const known: number[] = [];
  fake({ prs: [pr()] }, 7, (n) => known.push(n)).lc.publish();
  fake({ prs: [pr()] }, undefined, (n) => known.push(n)).lc.adopt("owner");
  fake({ prs: [pr()] }, undefined, (n) => known.push(n)).lc.track();
  assert.deepEqual(known, [7, 7, 7]);
});

test("adopting with no resolvable assignee skips the assignment", () => {
  const { lc, s } = fake({ prs: [pr({ assignees: [] })] });
  assert.equal(lc.adopt(""), undefined);
  assert.ok(!s.calls.some((c) => c.startsWith("assign")));
});

test("adopting reports a write that failed, as missing parts", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [], assignees: [] })] });
  s.failing.add("assign");
  assert.equal(lc.adopt("owner"), "PR #7 is missing an assignment to @owner");
});

test("adopting reports no PR, a wrong base, and a head that is not the tip", () => {
  assert.match(fake().lc.adopt("owner")!, /no open pull request for agent\/s/);
  assert.match(fake({ prs: [pr({ baseRefName: "main" })] }).lc.adopt("owner")!, /targets main, not dev/);
  assert.match(fake({ prs: [pr({ headRefOid: "c0" })] }).lc.adopt("owner")!, /missing the branch tip/);
});

test("repair completes an incomplete ready PR and stalls it", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.ready], assignees: [] })] });
  assert.equal(lc.repair("owner"), undefined);
  assert.deepEqual(s.prs[0]!.labels.sort(), [cfg.stalled, cfg.specLabel].sort());
  assert.deepEqual(s.prs[0]!.assignees, ["owner"]);
  assert.equal(lc.pr, 7);
});

test("repair reports a failed stall even when the assignment succeeds", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready], assignees: [] })] });
  s.failing.add("editLabels");
  assert.equal(lc.repair("owner"), "PR #7 is missing the `needs-info` label and removal of the `ready-for-human` label");
  assert.deepEqual(s.prs[0]!.assignees, ["owner"]);
});

test("a PR seen by an earlier composer attempt cannot be swapped", () => {
  const { lc, s } = fake({ prs: [pr()] });
  lc.track();
  s.prs = [pr({ number: 8 })];
  assert.match(lc.adopt("owner")!, /PR #7 is no longer .* \(found #8\)/);
  assert.throws(() => lc.publish(), /PR #7 is no longer/);
});

test("track tells a PR mismatch from a failed lookup", () => {
  const { lc, s } = fake({ prs: [pr({ baseRefName: "main" })] });
  assert.throws(() => lc.track(), PrMismatch);
  s.failing.add("openPrs");
  assert.throws(() => lc.track(), (e: unknown) => e instanceof Error && !(e instanceof PrMismatch));
  s.failing.clear();
  s.prs = [pr()];
  assert.equal(lc.track()?.number, 7);
});

test("repair leaves a complete ready PR ready", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })] });
  assert.equal(lc.repair("owner"), undefined);
  assert.deepEqual(writes(s), []);
});

test("the PR found at launch cannot vanish or be swapped", () => {
  assert.throws(() => fake({}, 7).lc.repair("owner"), /PR #7 is no longer/);
  assert.throws(() => fake({}, 7).lc.publish(), /PR #7 is no longer/);
  const swapped = fake({ prs: [pr({ number: 8 })] }, 7);
  assert.match(swapped.lc.adopt("owner")!, /PR #7 is no longer .* \(found #8\)/);
  assert.equal(swapped.lc.pr, 7);
});

test("repair resolves both lifecycle labels to stalled", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready, cfg.stalled] })] });
  lc.repair("owner");
  assert.deepEqual(s.prs[0]!.labels.sort(), [cfg.stalled, cfg.specLabel].sort());
});

test("repair writes nothing when the PR is complete or absent", () => {
  for (const f of [fake({ prs: [pr()] }), fake()]) {
    assert.equal(f.lc.repair("owner"), undefined);
    assert.deepEqual(writes(f.s), []);
  }
});

// Invariant 5: every push goes through publish.

test("publish pushes without a PR while none exists, every time, and never waits for one", () => {
  const { lc, s } = fake({ local: c2 });
  lc.publish();
  s.local = c3;
  lc.publish();
  assert.deepEqual(writes(s), ["push", "push"]);
  assert.equal(s.waited, 0);
});

test("publish stalls a ready PR before pushing", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })], local: c2 });
  lc.repair("owner");
  s.calls.length = 0;
  lc.publish();
  const w = writes(s);
  assert.equal(w.at(-1), "push");
  assert.ok(w.indexOf("editLabels 7 +needs-info -ready-for-human") < w.indexOf("push"));
  assert.deepEqual(s.prs[0]!.labels.sort(), [cfg.stalled, cfg.specLabel].sort());
});

test("publish refuses once the expected PR is gone, pushing nothing", () => {
  const { lc, s } = fake({ prs: [pr()] });
  lc.repair("owner");
  s.prs = [];
  assert.throws(() => lc.publish(), /PR #7 is no longer agent\/s's open PR/);
  assert.ok(!s.calls.includes("push"));
});

test("publish refuses a retargeted PR, pushing nothing", () => {
  const { lc, s } = fake({ prs: [pr()] });
  lc.repair("owner");
  s.prs[0]!.baseRefName = "main";
  assert.throws(() => lc.publish(), /targets main, not dev/);
  assert.ok(!s.calls.includes("push"));
});

test("publish adopts a PR that appeared mid-run and checks its base", () => {
  const { lc, s } = fake();
  lc.publish();
  s.prs = [pr({ baseRefName: "main" })];
  assert.throws(() => lc.publish(), /targets main/);
  assert.equal(s.calls.filter((c) => c === "push").length, 1);
});

test("a failed stall stops publish before the push", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.ready] })] });
  s.failing.add("editLabels");
  assert.throws(() => lc.publish());
  assert.ok(!s.calls.includes("push"));
});

// Invariant 4: every reviewer attempt starts on a stalled PR that passes the check.

test("beginReview stalls a ready PR and records the time of its last comment", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })], comments: [verdict("v1", "approved"), human("h1")] });
  assert.equal(lc.beginReview(7, c1, "owner"), undefined);
  assert.equal(s.began, second(1));
  assert.deepEqual(s.prs[0]!.labels.sort(), [cfg.stalled, cfg.specLabel].sort());
});

const UNREADY: [string, (s: State) => void, string][] = [
  ["targets another base", (s) => (s.prs[0]!.baseRefName = "main"), "the base `dev` (it targets main)"],
  ["has a head that moved alone", (s) => (s.prs[0]!.headRefOid = c2), `its head at ${c1} (it is at ${c2})`],
  ["has a local branch that moved alone", (s) => (s.local = c2), "the local `agent/s` at " + c1 + " (it is at " + c2 + ")"],
  [
    "has a head and a local branch that moved together",
    (s) => (s.local = s.prs[0]!.headRefOid = c2),
    "its head at " + c1 + " (it is at " + c2 + ") and the local `agent/s` at " + c1 + " (it is at " + c2 + ")",
  ],
  ["lacks the spec label", (s) => (s.prs[0]!.labels = s.prs[0]!.labels.filter((l) => l !== cfg.specLabel)), "the `spec:s` label"],
  ["lacks the assignee", (s) => (s.prs[0]!.assignees = []), "an assignment to @owner"],
  ["has an open ticket", (s) => (s.remaining = 1), "a drained queue (1 ticket remains)"],
];
const unreadable = (s: State): void => void (s.remaining = new Error("rate limited"));

for (const [label, change, missing] of UNREADY) {
  test("beginReview refuses a PR that " + label + ", and stalls it", () => {
    const { lc, s } = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })] });
    change(s);
    assert.equal(lc.beginReview(7, c1, "owner"), "PR #7 is missing " + missing);
    assert.ok(s.prs[0]!.labels.includes(cfg.stalled) && !s.prs[0]!.labels.includes(cfg.ready));
  });
}

test("beginReview throws when the queue cannot be read, with the PR stalled and no review begun", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })], comments: [human("h1")] });
  unreadable(s);
  assert.throws(() => lc.beginReview(7, c1, "owner"), /^Error: rate limited$/);
  assert.ok(s.prs[0]!.labels.includes(cfg.stalled) && !s.prs[0]!.labels.includes(cfg.ready));
  assert.equal(s.began, "");
});

test("beginReview refuses a closed or replaced PR without writing", () => {
  for (const prs of [[], [pr({ number: 8 })]]) {
    const { lc, s } = fake({ prs });
    assert.equal(lc.beginReview(7, c1, "owner"), "PR #7 is missing an open pull request");
    assert.deepEqual(writes(s), []);
  }
});

test("a retarget during the stall stops the review and the push", () => {
  const retarget = (f: ReturnType<typeof fake>) => (f.s.onEdit = () => (f.s.prs[0]!.baseRefName = "main"));
  const review = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })] });
  retarget(review);
  assert.equal(review.lc.beginReview(7, c1, "owner"), "PR #7 is missing the base `dev` (it targets main)");
  const push = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })] }, 7);
  retarget(push);
  assert.throws(() => push.lc.publish(), /could not stall/);
  assert.ok(!push.s.calls.includes("push"));
});

test("beginReview stops when the stall fails", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.ready] })] });
  s.failing.add("editLabels");
  assert.throws(() => lc.beginReview(7, c1, "owner"));
});

// Invariants 1 to 3: only handOver marks ready, and only when everything holds.

function reviewed(over: Partial<State> = {}, comments = [verdict("v2", "approved")], range = RANGE) {
  const f = fake({ prs: [pr()], comments: [verdict("v1", "approved")] });
  assert.equal(f.lc.beginReview(7, c1, "owner"), undefined);
  Object.assign(f.s, over);
  f.s.comments = [...f.s.comments, ...comments];
  return { ...f, at: [range.start, range.end] as const };
}

test("handOver marks an approved, drained, published PR ready", () => {
  const { lc, s, at } = reviewed();
  assert.equal(lc.handOver(7, ...at, "owner"), undefined);
  assert.deepEqual(s.prs[0]!.labels.sort(), [cfg.ready, cfg.specLabel].sort());
});

test("handOver marks a PR ready on a verdict that carries the cross-check's other header lines", () => {
  const { lc, s, at } = reviewed({}, [verdict("v2", "approved", { header: REPORT_HEADER })]);
  assert.equal(lc.handOver(7, ...at, "owner"), undefined);
  assert.ok(s.prs[0]!.labels.includes(cfg.ready));
});

const stalledFor = (r: ReturnType<typeof reviewed>, pattern: RegExp) => {
  const out = r.lc.handOver(7, ...r.at, "owner")!;
  assert.match(out, /^PR #7 is missing .*, so it stays a stalled PR$/);
  assert.match(out, pattern);
  assert.ok(!r.s.prs[0] || !r.s.prs[0].labels.includes(cfg.ready));
};

test("handOver keeps a not-approved review stalled", () => {
  stalledFor(reviewed({}, [verdict("v2", "not approved (budget spent)")]), /an independent cross-check: not approved \(budget spent\)/);
});

test("handOver keeps an unavailable review stalled", () => {
  stalledFor(reviewed({}, [verdict("v2", "unavailable (no login)")]), /an independent cross-check: unavailable/);
});

test("handOver ignores a verdict from before this attempt", () => {
  stalledFor(reviewed({}, []), /a verdict comment/);
});

test("handOver ignores a copied approval posted by someone else", () => {
  stalledFor(reviewed({}, [verdict("v2", "unavailable (x)"), verdict("v3", "approved", { mine: false })]), /unavailable/);
});

test("handOver ignores a comment quoting the marker mid-text", () => {
  const quoted = { id: "v2", body: "see\n" + cfg.marker + HEADING + "Status: approved", viewerDidAuthor: true };
  stalledFor(reviewed({}, [quoted]), /a verdict comment/);
});

test("handOver ignores an indented marker", () => {
  stalledFor(reviewed({}, [{ id: "v2", body: "  " + cfg.marker + HEADING + "Status: approved", viewerDidAuthor: true }]), /a verdict comment/);
});

test("handOver takes a marker with more on its line for no marker", () => {
  stalledFor(reviewed({}, [{ id: "v2", body: cfg.marker + " note" + HEADING + "Status: approved", viewerDidAuthor: true }]), /a verdict comment/);
});

for (const [label, body] of [
  ["has no heading", "\nStatus: approved"],
  ["has something else before the heading", "\nnote" + HEADING + "Status: approved"],
  ["has another heading", "\n## Branch review\n\nStatus: approved"],
  ["has no Status line", HEADING + "no line"],
  ["has an empty Status line", HEADING + "Status:"],
  ["has its Status line only below the next heading", HEADING + "Artifact: PR #7\n\n## Branch review\n\nStatus: approved"],
  ["has the old line", "\nCross-check: approved\nReviewed: " + RANGE.start + ".." + RANGE.end],
] as const) {
  test("handOver keeps the PR stalled when the verdict " + label, () => {
    stalledFor(reviewed({}, [{ id: "v2", body: cfg.marker + body, viewerDidAuthor: true }]), /a .Status:. line in the verdict's .## Cross-check report./);
  });
}

test("handOver finds the verdict's lines by name, whatever blank lines and other lines stand between", () => {
  const range = "Reviewed: " + RANGE.start + ".." + RANGE.end;
  for (const body of ["\n## Cross-check report\nStatus: approved\n" + range, "\n\n## Cross-check report\n\n\nArtifact: PR #7\n\nStatus: approved  \n\n" + range]) {
    const { lc, at } = reviewed({}, [{ id: "v2", body: cfg.marker + body, viewerDidAuthor: true }]);
    assert.equal(lc.handOver(7, ...at, "owner"), undefined, body);
  }
});

test("handOver keeps a PR with review work left over stalled", () => {
  stalledFor(reviewed({ left: ["agent/s.review", "agent/s.review-1"] }), /missing a review that settles the unfinished work in agent\/s\.review, agent\/s\.review-1,/);
});

const START = "0".repeat(39) + "a";
const END = "0".repeat(39) + "b";
const OTHER = "0".repeat(39) + "c";

for (const [label, line] of [
  ["is missing", ""],
  ["is shortened", "Reviewed: " + START.slice(0, 7) + ".." + END.slice(0, 7)],
  ["has another start", "Reviewed: " + OTHER + ".." + END],
  ["has another end", "Reviewed: " + START + ".." + OTHER],
  ["stands only below the next heading", "\n## Branch review\n\nReviewed: " + START + ".." + END],
] as const) {
  test("handOver keeps the PR stalled when the Reviewed line " + label, () => {
    const comment = { id: "v2", body: cfg.marker + HEADING + "Status: approved\n" + line + "\n\nbody", viewerDidAuthor: true };
    const r = reviewed({ prs: [pr({ headRefOid: END })], local: END }, [comment], { start: START, end: END });
    stalledFor(r, new RegExp("an approval of " + START + "\\.\\." + END + " \\(the last verdict names " + (line.startsWith("Reviewed") ? "`" + line + "`" : "no range") + "\\)"));
  });
}

for (const [label, change, missing] of UNREADY) {
  test("handOver never marks a PR ready that " + label, () => {
    const { lc, s, at } = reviewed();
    change(s);
    s.calls.length = 0;
    assert.equal(lc.handOver(7, ...at, "owner"), "PR #7 is missing " + missing + ", so it stays a stalled PR");
    assert.ok(!s.calls.some((c) => c.includes("+" + cfg.ready)), s.calls.join("\n"));
    assert.ok(s.prs[0]!.labels.includes(cfg.stalled));
  });

  test("handOver stalls the PR again when, while it is marked ready, it " + label, () => {
    const { lc, s, at } = reviewed();
    s.onEdit = () => change(s);
    assert.equal(lc.handOver(7, ...at, "owner"), "PR #7 is missing " + missing + ", so it stays a stalled PR");
    assert.ok(s.calls.some((c) => c.includes("+" + cfg.ready)), "it was marked ready first");
    assert.ok(s.prs[0]!.labels.includes(cfg.stalled) && !s.prs[0]!.labels.includes(cfg.ready));
  });
}

for (const [label, change, reported] of [
  ["closes", (s, p) => ((s.prs = []), (s.closed = [p])), /^PR #7 is missing an open pull request, so it stays a stalled PR$/],
  ["gains the stalled label back", (_, p) => p.labels.push(cfg.stalled), /^PR #7 is missing removal of the .needs-info. label, so it stays a stalled PR$/],
  ["is joined by a second open PR", (s, p) => (s.prs = [p, pr({ number: 8 })]), /more than one open PR/],
  ["cannot be read back", (s) => s.failing.add("openPrs"), /openPrs failed/],
] as [string, (s: State, p: Pr) => void, RegExp][]) {
  test("handOver takes the ready label off again when the PR, while it is marked ready, " + label, () => {
    const { lc, s, at } = reviewed();
    const p = s.prs[0]!;
    s.onEdit = () => {
      s.onEdit = undefined;
      change(s, p);
    };
    let out: string | undefined;
    try {
      out = lc.handOver(7, ...at, "owner");
    } catch (e) {
      out = (e as Error).message;
    }
    assert.match(out!, reported);
    assert.ok(p.labels.includes(cfg.stalled) && !p.labels.includes(cfg.ready), p.labels.join());
  });
}

test("handOver throws when the queue cannot be read, before or while the PR is marked ready, and leaves it stalled", () => {
  for (const during of [false, true]) {
    const { lc, s, at } = reviewed();
    if (during) s.onEdit = () => unreadable(s);
    else unreadable(s);
    s.calls.length = 0;
    assert.throws(() => lc.handOver(7, ...at, "owner"), /^Error: rate limited$/);
    assert.equal(s.calls.some((c) => c.includes("+" + cfg.ready)), during);
    assert.ok(s.prs[0]!.labels.includes(cfg.stalled) && !s.prs[0]!.labels.includes(cfg.ready));
  }
});

test("handOver counts the tickets a queue still holds", () => {
  stalledFor(reviewed({ remaining: 2 }), /a drained queue \(2 tickets remain\)/);
});

test("handOver of a closed PR reports it and writes nothing", () => {
  const { lc, s, at } = reviewed();
  s.prs = [];
  s.calls.length = 0;
  assert.equal(lc.handOver(7, ...at, "owner"), "PR #7 is missing an open pull request, so it stays a stalled PR");
  assert.deepEqual(writes(s), []);
});

// Invariant 11: a review since the last approval starts at the approved commit.

const FORK = "0".repeat(37) + "aaa";
const A = "1".repeat(37) + "aaa";
const B = "2".repeat(37) + "bbb";
const C = "3".repeat(37) + "ccc";
const D = "4".repeat(37) + "ddd";
const range = (start: string, end: string) => ({ range: { start, end } });
const human = (id: string): Posted => ({ id, body: "please rename it", viewerDidAuthor: false });

/** The approval for a branch FORK, A, B, C, D (or parents) at tip, after these comments. */
const approvalOf = (comments: Posted[], { tip = D, fork = FORK, parents = { [A]: FORK, [B]: A, [C]: B, [D]: C } as Record<string, string> } = {}) =>
  fake({ prs: [pr()], comments, parents }).lc.approval(7, fork, tip);
const NONE = "PR #7 has no approved commit to review from";
const full = verdict("v1", "approved", range(FORK, A));
const partial = verdict("v2", "approved", range(A, B));

for (const [label, comments, expected] of [
  ["a full review approves", [full], { commit: A, verdict: "v1" }],
  ["a full review does not approve", [verdict("v1", "not approved (budget spent)", range(FORK, A))], NONE],
  ["a later full review does not approve", [full, partial, verdict("v3", "not approved (x)", range(FORK, C))], NONE],
  ["a later full review approves", [full, partial, verdict("v3", "approved", range(FORK, C))], { commit: C, verdict: "v3" }],
  ["a partial review approves", [full, partial], { commit: B, verdict: "v2" }],
  ["a partial review of an empty range approves", [full, partial, verdict("v3", "approved", range(B, B))], { commit: B, verdict: "v3" }],
  ["a partial review does not approve", [full, partial, verdict("v3", "not approved (x)", range(B, C))], { commit: B, verdict: "v2" }],
  ["a partial review starts elsewhere than the approved commit", [full, verdict("v2", "approved", range(B, C))], { commit: A, verdict: "v1" }],
  ["a partial review has no approval before it", [partial], NONE],
  ["a partial review follows a full one that did not approve", [verdict("v1", "not approved (x)", range(FORK, A)), partial], NONE],
  ["a full review is unavailable", [full, verdict("v2", "unavailable (no login)", range(FORK, B))], { commit: A, verdict: "v1" }],
  ["a partial review is unavailable", [full, verdict("v2", "unavailable (no login)", range(A, B))], { commit: A, verdict: "v1" }],
  ["a verdict carries the cross-check's other header lines, after one without them", [full, verdict("v2", "approved", { header: REPORT_HEADER, ...range(A, B) })], { commit: B, verdict: "v2" }],
  ["there is no verdict", [human("h1")], NONE],
  ["the verdict has no Reviewed line", [{ id: "v1", body: cfg.marker + HEADING + "Status: approved\n\nbody", viewerDidAuthor: true }], NONE],
  ["the verdict's range is shortened", [verdict("v1", "approved", range(FORK.slice(0, 7), A.slice(0, 7)))], NONE],
  ["a later verdict has no Status line", [full, { ...verdict("v2", "x"), body: cfg.marker + HEADING + "Reviewed: " + FORK + ".." + B }], NONE],
  ["a later verdict has no Reviewed line", [full, partial, { id: "v3", body: cfg.marker + HEADING + "Status: not approved (x)", viewerDidAuthor: true }], NONE],
  ["a full review approves after a verdict that cannot be read", [full, { id: "v2", body: cfg.marker, viewerDidAuthor: true }, verdict("v3", "approved", range(FORK, B))], { commit: B, verdict: "v3" }],
  ["a partial review approves after a verdict that cannot be read", [full, { id: "v2", body: cfg.marker, viewerDidAuthor: true }, partial], NONE],
  ["an unavailable verdict has no Reviewed line", [full, { id: "v2", body: cfg.marker + HEADING + "Status: unavailable (no login)", viewerDidAuthor: true }], { commit: A, verdict: "v1" }],
  ["someone else posted the verdict", [verdict("v1", "approved", { mine: false, ...range(FORK, A) })], NONE],
] as [string, Posted[], unknown][]) {
  test("the approved commit when " + label, () => {
    assert.deepEqual(approvalOf(comments), expected);
  });
}

test("the approved commit is gone once the fork point moves: the base merged in, or the PR retargeted", () => {
  assert.equal(approvalOf([full, partial], { fork: "5".repeat(40) }), NONE);
});

test("the approved commit is gone once rewritten history leaves it off the branch", () => {
  assert.equal(approvalOf([full, partial], { parents: { [A]: FORK, [B]: A, [D]: A } }), NONE);
});

test("nothing to review: no commit after the approved commit, and no PR comment after its verdict", () => {
  const nothing = "nothing new since the approval at " + B;
  assert.equal(approvalOf([human("h1"), full, partial], { tip: B }), nothing);
  assert.equal(approvalOf([full, partial, verdict("v3", "unavailable (x)", range(B, B))], { tip: B }), nothing, "a verdict is no PR comment");
  assert.deepEqual(approvalOf([full, partial, human("h1")], { tip: B }), { commit: B, verdict: "v2" });
  assert.deepEqual(approvalOf([full, partial], { tip: C }), { commit: B, verdict: "v2" });
});

for (const [label, over, handed] of [
  ["ready and approved at its head", {}, 7],
  ["ready and approved, with a PR comment since", { comments: [full, human("h1")] }, undefined],
  ["ready and approved, with a verdict since that does not approve", { comments: [full, verdict("v2", "unavailable (x)", range(A, A))] }, undefined],
  ["ready and approved before the latest review began", { began: second(0) }, undefined],
  ["ready and approved, with a PR comment before the approval", { comments: [human("h1"), full] }, 7],
  ["pushed to since its approval", { local: B, prs: [pr({ headRefOid: B, labels: [cfg.specLabel, cfg.ready] })] }, undefined],
  ["approved but stalled", { prs: [pr({ headRefOid: A })] }, undefined],
  ["ready but never approved", { comments: [] }, undefined],
  ["not there", { prs: [] }, undefined],
] as [string, Partial<State>, number | undefined][]) {
  test("a PR that is " + label + (handed ? " is" : " is not") + " handed over", () => {
    const { lc, s } = fake({ local: A, prs: [pr({ headRefOid: A, labels: [cfg.specLabel, cfg.ready] })], comments: [full], parents: { [A]: FORK, [B]: A }, ...over });
    assert.equal(lc.handedOver(FORK, s.local!), handed);
    assert.deepEqual(writes(s), []);
  });
}

// Invariants 2, 10 and 11: what a run, or the relaunch after one that stopped, makes of a stalled PR.

const UNAVAILABLE = verdict("v9", "unavailable (no login)", range(FORK, A));
for (const [situation, over, missing] of [
  ["the review approved it and left nothing", {}, undefined],
  ["the review ended unavailable", { comments: [UNAVAILABLE] }, "an independent cross-check: unavailable (no login)"],
  ["the review did not approve", { comments: [verdict("v1", "not approved (x)", range(FORK, A))] }, "an independent cross-check: not approved (x)"],
  ["the verdict is malformed", { comments: [{ id: "v1", body: cfg.marker + "\nno line", viewerDidAuthor: true }] }, "a `Status:` line in the verdict's `## Cross-check report`"],
  ["the review left unfinished work", { left: ["agent/s.review-1"] }, "a review that settles the unfinished work in agent/s.review-1"],
  ["a commit came since the approval", { local: B, prs: [pr({ headRefOid: B })] }, "an approval of " + FORK + ".." + B + " (the last verdict names `Reviewed: " + FORK + ".." + A + "`)"],
  ["a comment came since the approval", { comments: [full, human("h1")] }, "a review of the PR comment h1, posted at " + second(1) + " after the approval"],
  ["another verdict came since the approval", { comments: [full, UNAVAILABLE] }, "an independent cross-check: unavailable (no login)"],
  ["the approved fixes did not land here", { local: FORK, prs: [pr({ headRefOid: FORK })] }, "an approval of " + FORK + ".." + FORK + " (the last verdict names `Reviewed: " + FORK + ".." + A + "`)"],
  ["the latest review posted no verdict", { began: second(0) }, "a verdict comment"],
  ["the verdict has the very time the review began", { comments: [human("h1"), { ...full, createdAt: second(0) }], began: second(0) }, "a verdict comment"],
  ["the approval was joined by a partial one", { comments: [full, human("h1"), partial], local: B, prs: [pr({ headRefOid: B })] }, undefined],
] as [string, Partial<State>, string | undefined][]) {
  test("a stalled PR is " + (missing ? "not " : "") + "handed over when " + situation, () => {
    const { lc, s } = fake({ local: A, prs: [pr({ headRefOid: A })], comments: [full], parents: { [A]: FORK, [B]: A }, ...over });
    assert.equal(lc.awaitsHandOver(7, FORK, s.local!), missing === undefined);
    assert.deepEqual(writes(s), []);
    assert.equal(lc.handOver(7, FORK, s.local!, "owner"), missing && "PR #7 is missing " + missing + ", so it stays a stalled PR");
    assert.equal(s.prs[0]!.labels.includes(cfg.ready), missing === undefined);
  });
}

test("a PR already handed over does not wait for it", () => {
  const { lc } = fake({ local: A, prs: [pr({ headRefOid: A, labels: [cfg.specLabel, cfg.ready] })], comments: [full], parents: { [A]: FORK } });
  assert.equal(lc.awaitsHandOver(7, FORK, A), false);
});

test("an approval is current only once its commit is the PR's head; until then the PR waits for the push", () => {
  const { lc, s } = fake({ local: A, prs: [pr({ headRefOid: FORK })], comments: [full], parents: { [A]: FORK } });
  assert.deepEqual([lc.current(7, FORK, A), lc.awaitsHandOver(7, FORK, A)], [false, true]);
  s.prs = [pr({ headRefOid: A })];
  assert.equal(lc.current(7, FORK, A), true);
});

test("an approval from before the latest review stays past once the comment between them is deleted", () => {
  const { lc, s } = fake({ local: A, prs: [pr({ headRefOid: A })], comments: [full, human("h1")], parents: { [A]: FORK } });
  assert.equal(lc.beginReview(7, A, "owner"), undefined);
  s.comments = [full];
  assert.equal(lc.awaitsHandOver(7, FORK, A), false);
  assert.match(lc.handOver(7, FORK, A, "owner")!, /missing a verdict comment,/);
});

test("a comment that arrives between two tries of a hand-over keeps the PR stalled", () => {
  const { lc, s, at } = reviewed();
  s.onEdit = () => {
    s.onEdit = undefined;
    s.comments.push(human("h1"));
    throw new Error("HTTP 502");
  };
  assert.throws(() => lc.handOver(7, ...at, "owner"), /HTTP 502/);
  assert.match(lc.handOver(7, ...at, "owner")!, /a review of the PR comment h1,/);
  assert.deepEqual(s.prs[0]!.labels.sort(), [cfg.stalled, cfg.specLabel].sort());
});

test("the stalled label counts as confirmed only when the PR is read back with it and without ready", () => {
  assert.equal(fake({ prs: [pr()] }).lc.stalled(7), true);
  assert.equal(fake({ prs: [pr({ labels: [cfg.stalled, cfg.ready] })] }).lc.stalled(7), false);
  assert.equal(fake({ prs: [pr({ labels: [] })] }).lc.stalled(7), false);
  const { lc, s } = fake({ prs: [pr()] });
  s.failing.add("openPrs");
  assert.equal(lc.stalled(7), false);
});

test("finding the approved commit writes nothing", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })], comments: [full], parents: { [A]: FORK } });
  lc.approval(7, FORK, A);
  assert.deepEqual(writes(s), []);
});

test("handOver marks a PR ready on an approval of an empty range", () => {
  const empty = { start: A, end: A };
  const { lc, s } = fake({ prs: [pr({ headRefOid: A })], local: A, comments: [full, verdict("v2", "approved", { range: empty })] });
  assert.equal(lc.handOver(7, FORK, A, "owner"), undefined);
  assert.ok(s.prs[0]!.labels.includes(cfg.ready));
});

// Invariant 8: every read of the PR shows the loop's own writes.

test("a push GitHub shows late still hands over, after waiting for it", () => {
  const range = { start: b0, end: c2 };
  const { lc, s, at } = reviewed({ lag: 3 }, [verdict("v2", "approved", { range })], range);
  s.local = c2;
  lc.publish();
  assert.equal(lc.handOver(7, ...at, "owner"), undefined);
  assert.ok(s.waited > 0 && s.waited < SETTLE_MS, String(s.waited));
});

test("a push GitHub never shows keeps the PR stalled once SETTLE_MS has passed", () => {
  const range = { start: b0, end: c2 };
  const r = reviewed({ lag: 1000 }, [verdict("v2", "approved", { range })], range);
  const { lc, s } = r;
  s.local = c2;
  lc.publish();
  stalledFor(r, new RegExp("its head at " + c2));
  assert.ok(s.waited >= SETTLE_MS, String(s.waited));
});

test("a stall GitHub shows late still stalls", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })], lag: 2 });
  lc.beginReview(7, c1, "owner");
  assert.ok(s.prs[0]!.labels.includes(cfg.stalled) && s.waited > 0);
});

test("a PR GitHub lists late after the composer opens it is adopted, at the pushed tip", () => {
  const { lc, s } = fake({ local: c2 });
  lc.publish();
  s.prs = [pr({ headRefOid: c2, labels: [], assignees: [] })];
  s.stale = { prs: [], reads: 3 };
  assert.equal(lc.adopt("owner"), undefined);
  assert.ok(s.waited > 0 && s.waited < SETTLE_MS, String(s.waited));
  assert.equal(lc.pr, 7);
});

test("adopting a PR that never shows reports none once SETTLE_MS has passed", () => {
  const { lc, s } = fake();
  lc.publish();
  assert.match(lc.adopt("owner")!, /no open pull request/);
  assert.ok(s.waited >= SETTLE_MS, String(s.waited));
});

test("adopting a PR on another base refuses at once, without waiting for the pushed tip", () => {
  const { lc, s } = fake({ local: c2 });
  lc.publish();
  s.prs = [pr({ baseRefName: "main", headRefOid: c1 })];
  assert.match(lc.adopt("owner")!, /targets main, not dev/);
  assert.equal(s.waited, 0);
});

test("reads wait only for the loop's own writes", () => {
  const { lc, s } = fake({ prs: [pr()], lag: 5 });
  lc.find();
  assert.equal(s.waited, 0);
});
