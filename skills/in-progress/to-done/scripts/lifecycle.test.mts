import { test } from "node:test";
import assert from "node:assert/strict";
import { Lifecycle, PrMismatch, SETTLE_MS, type Attempt, type Comment, type Host, type Pr } from "./lifecycle.mts";
import type { RemoteBranch } from "./branches.mts";

const cfg = {
  branch: "agent/s",
  base: "dev",
  specLabel: "spec:s",
  stalled: "needs-info",
  ready: "ready-for-human",
  marker: "<!-- to-done:reviewed -->",
};

type State = {
  prs: Pr[];
  /** Not listed as open, but a write still reaches them. */
  closed: Pr[];
  comments: Comment[];
  repoLabels: Set<string>;
  local?: string;
  remote: RemoteBranch;
  baseTip: string;
  /** child -> parent */
  parents: Record<string, string>;
  remaining: number | Error;
  failing: Set<string>;
  calls: string[];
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
    repoLabels: new Set([cfg.stalled, cfg.ready, cfg.specLabel]),
    local: "c1",
    remote: { state: "present", tip: "c1" },
    baseTip: "b0",
    parents: { c1: "b0", c2: "c1", c3: "c2", x1: "b0" },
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
  const host: Host = {
    openPrs: () => {
      guard("openPrs");
      if (s.stale && s.stale.reads-- > 0) return copy(s.stale.prs);
      s.stale = undefined;
      return copy(s.prs);
    },
    comments: () => (guard("comments"), s.comments),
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
  headRefOid: "c1",
  labels: [cfg.specLabel, cfg.stalled],
  assignees: ["owner"],
  ...over,
});

const RANGE = { start: "b0", end: "c1" };

const verdict = (id: string, line: string, { mine = true, range = RANGE } = {}): Comment => ({
  id,
  body: cfg.marker + "\nCross-check: " + line + "\nReviewed: " + range.start + ".." + range.end + "\n\nbody",
  viewerDidAuthor: mine,
});

const writes = (s: State) => s.calls.filter((c) => /^(editLabels|assign|ensureLabel|push)/.test(c));

// Invariant 6: no run starts by publishing commits an earlier run left behind.

test("startup accepts a local branch level with its remote", () => {
  assert.equal(fake().lc.refusal(), undefined);
});

test("startup accepts a first launch: no local, no remote branch", () => {
  assert.equal(fake({ local: undefined, remote: { state: "absent" } }).lc.refusal(), undefined);
});

test("startup accepts an unpublished branch with nothing beyond the base", () => {
  assert.equal(fake({ local: "b0", remote: { state: "absent" } }).lc.refusal(), undefined);
});

test("startup refuses a never-published branch with commits beyond the base", () => {
  assert.match(fake({ local: "c1", remote: { state: "absent" } }).lc.refusal()!, /never published.*git push origin 'agent\/s'/s);
});

for (const [name, local, tip, pattern] of [
  ["ahead", "c2", "c1", /commits its remote lacks.*git push origin/s],
  ["behind", "c1", "c2", /behind its remote.*git fetch "\$\(git remote get-url --push origin\)" 'agent\/s:agent\/s'/s],
  ["diverged", "x1", "c1", /diverged.*git log --oneline --left-right/s],
  ["missing locally", undefined, "c1", /missing locally.*git fetch "\$\(git remote get-url --push origin\)"/s],
] as const) {
  test("startup refuses a local branch " + name + " of its remote", () => {
    const { lc, s } = fake({ local, remote: { state: "present", tip } });
    assert.match(lc.refusal()!, pattern);
    assert.deepEqual(writes(s), []);
  });
}

test("startup refuses an unreadable remote, distinct from an absent one", () => {
  const r = fake({ remote: { state: "unreadable" } }).lc.refusal()!;
  assert.match(r, /could not read.*git ls-remote "\$\(git remote get-url --push origin\)"/s);
  assert.doesNotMatch(r, /never published/);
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
  const { lc, s } = fake({ local: "c2" });
  lc.publish();
  s.local = "c3";
  lc.publish();
  assert.deepEqual(writes(s), ["push", "push"]);
  assert.equal(s.waited, 0);
});

test("publish stalls a ready PR before pushing", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })], local: "c2" });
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

test("beginReview stalls a ready PR and returns the verdicts that predate it", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })], comments: [verdict("v1", "approved")] });
  const before = lc.beginReview(7, "c1", "owner");
  assert.deepEqual([...before], ["v1"]);
  assert.deepEqual(s.prs[0]!.labels.sort(), [cfg.stalled, cfg.specLabel].sort());
});

const UNREADY: [string, (s: State) => void, string][] = [
  ["targets another base", (s) => (s.prs[0]!.baseRefName = "main"), "the base `dev` (it targets main)"],
  ["has a head that moved alone", (s) => (s.prs[0]!.headRefOid = "c2"), "its head at c1 (it is at c2)"],
  ["has a local branch that moved alone", (s) => (s.local = "c2"), "the local `agent/s` at c1 (it is at c2)"],
  [
    "has a head and a local branch that moved together",
    (s) => (s.local = s.prs[0]!.headRefOid = "c2"),
    "its head at c1 (it is at c2) and the local `agent/s` at c1 (it is at c2)",
  ],
  ["lacks the spec label", (s) => (s.prs[0]!.labels = s.prs[0]!.labels.filter((l) => l !== cfg.specLabel)), "the `spec:s` label"],
  ["lacks the assignee", (s) => (s.prs[0]!.assignees = []), "an assignment to @owner"],
  ["has an open ticket", (s) => (s.remaining = 1), "a drained queue (1 ticket remains)"],
  ["has an unreadable queue", (s) => (s.remaining = new Error("rate limited")), "a drained queue (could not read it)"],
];

for (const [label, change, missing] of UNREADY) {
  test("beginReview refuses a PR that " + label + ", and stalls it", () => {
    const { lc, s } = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })] });
    change(s);
    assert.equal(lc.beginReview(7, "c1", "owner"), "PR #7 is missing " + missing);
    assert.ok(s.prs[0]!.labels.includes(cfg.stalled) && !s.prs[0]!.labels.includes(cfg.ready));
  });
}

test("beginReview refuses a closed or replaced PR without writing", () => {
  for (const prs of [[], [pr({ number: 8 })]]) {
    const { lc, s } = fake({ prs });
    assert.equal(lc.beginReview(7, "c1", "owner"), "PR #7 is missing an open pull request");
    assert.deepEqual(writes(s), []);
  }
});

test("a retarget during the stall stops the review and the push", () => {
  const retarget = (f: ReturnType<typeof fake>) => (f.s.onEdit = () => (f.s.prs[0]!.baseRefName = "main"));
  const review = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })] });
  retarget(review);
  assert.equal(review.lc.beginReview(7, "c1", "owner"), "PR #7 is missing the base `dev` (it targets main)");
  const push = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })] }, 7);
  retarget(push);
  assert.throws(() => push.lc.publish(), /could not stall/);
  assert.ok(!push.s.calls.includes("push"));
});

test("beginReview stops when the stall fails", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.ready] })] });
  s.failing.add("editLabels");
  assert.throws(() => lc.beginReview(7, "c1", "owner"));
});

// Invariants 1 to 3: only handOver marks ready, and only when everything holds.

function reviewed(over: Partial<State> = {}, comments = [verdict("v2", "approved")], range = RANGE) {
  const f = fake({ prs: [pr()], comments: [verdict("v1", "approved")] });
  const before = f.lc.beginReview(7, "c1", "owner");
  assert.ok(typeof before !== "string", String(before));
  const attempt: Attempt = { before, range };
  Object.assign(f.s, over);
  f.s.comments = [...f.s.comments, ...comments];
  return { ...f, attempt };
}

test("handOver marks an approved, drained, published PR ready", () => {
  const { lc, s, attempt } = reviewed();
  assert.equal(lc.handOver(7, attempt, "owner"), undefined);
  assert.deepEqual(s.prs[0]!.labels.sort(), [cfg.ready, cfg.specLabel].sort());
});

const stalledFor = (r: ReturnType<typeof reviewed>, pattern: RegExp) => {
  const out = r.lc.handOver(7, r.attempt, "owner")!;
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
  const quoted = { id: "v2", body: "see\n" + cfg.marker + "\nCross-check: approved", viewerDidAuthor: true };
  stalledFor(reviewed({}, [quoted]), /a verdict comment/);
});

test("handOver ignores an indented marker", () => {
  stalledFor(reviewed({}, [{ id: "v2", body: "  " + cfg.marker + "\nCross-check: approved", viewerDidAuthor: true }]), /a verdict comment/);
});

test("handOver reads the outcome only from the line under the marker", () => {
  stalledFor(reviewed({}, [{ id: "v2", body: cfg.marker + " note\nCross-check: approved", viewerDidAuthor: true }]), /a verdict comment/);
  stalledFor(reviewed({}, [{ id: "v2", body: cfg.marker + "\nnote\nCross-check: approved", viewerDidAuthor: true }]), /a .Cross-check:. line/);
});

test("handOver keeps an unfinished review attempt stalled", () => {
  const { lc, s, attempt } = reviewed();
  assert.match(lc.handOver(7, { ...attempt, unfinished: "it left uncommitted changes" }, "owner")!, /a finished review attempt \(it left uncommitted changes\)/);
  assert.ok(s.prs[0]!.labels.includes(cfg.stalled));
});

test("handOver needs a Cross-check line", () => {
  stalledFor(reviewed({}, [{ id: "v2", body: cfg.marker + "\nno line", viewerDidAuthor: true }]), /a .Cross-check:. line/);
});

const START = "0".repeat(39) + "a";
const END = "0".repeat(39) + "b";
const OTHER = "0".repeat(39) + "c";

for (const [label, line] of [
  ["is missing", ""],
  ["is shortened", "Reviewed: " + START.slice(0, 7) + ".." + END.slice(0, 7)],
  ["has another start", "Reviewed: " + OTHER + ".." + END],
  ["has another end", "Reviewed: " + START + ".." + OTHER],
  ["is not directly under the Cross-check line", "\nReviewed: " + START + ".." + END],
] as const) {
  test("handOver keeps the PR stalled when the Reviewed line " + label, () => {
    const comment = { id: "v2", body: cfg.marker + "\nCross-check: approved\n" + line + "\n\nbody", viewerDidAuthor: true };
    const r = reviewed({ prs: [pr({ headRefOid: END })], local: END }, [comment], { start: START, end: END });
    stalledFor(r, new RegExp("a .Reviewed: " + START + "\\.\\." + END + ". line"));
  });
}

for (const [label, change, missing] of UNREADY) {
  test("handOver never marks a PR ready that " + label, () => {
    const { lc, s, attempt } = reviewed();
    change(s);
    s.calls.length = 0;
    assert.equal(lc.handOver(7, attempt, "owner"), "PR #7 is missing " + missing + ", so it stays a stalled PR");
    assert.ok(!s.calls.some((c) => c.includes("+" + cfg.ready)), s.calls.join("\n"));
    assert.ok(s.prs[0]!.labels.includes(cfg.stalled));
  });

  test("handOver stalls the PR again when, while it is marked ready, it " + label, () => {
    const { lc, s, attempt } = reviewed();
    s.onEdit = () => change(s);
    assert.equal(lc.handOver(7, attempt, "owner"), "PR #7 is missing " + missing + ", so it stays a stalled PR");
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
    const { lc, s, attempt } = reviewed();
    const p = s.prs[0]!;
    s.onEdit = () => {
      s.onEdit = undefined;
      change(s, p);
    };
    let out: string | undefined;
    try {
      out = lc.handOver(7, attempt, "owner");
    } catch (e) {
      out = (e as Error).message;
    }
    assert.match(out!, reported);
    assert.ok(p.labels.includes(cfg.stalled) && !p.labels.includes(cfg.ready), p.labels.join());
  });
}

test("handOver counts the tickets a queue still holds", () => {
  stalledFor(reviewed({ remaining: 2 }), /a drained queue \(2 tickets remain\)/);
});

test("handOver of a closed PR reports it and writes nothing", () => {
  const { lc, s, attempt } = reviewed();
  s.prs = [];
  s.calls.length = 0;
  assert.equal(lc.handOver(7, attempt, "owner"), "PR #7 is missing an open pull request, so it stays a stalled PR");
  assert.deepEqual(writes(s), []);
});

// Invariant 11: a review since the last approval starts at the approved commit.

const FORK = "0".repeat(37) + "aaa";
const A = "1".repeat(37) + "aaa";
const B = "2".repeat(37) + "bbb";
const C = "3".repeat(37) + "ccc";
const D = "4".repeat(37) + "ddd";
const range = (start: string, end: string) => ({ range: { start, end } });
const human = (id: string): Comment => ({ id, body: "please rename it", viewerDidAuthor: false });

/** The approval for a branch FORK, A, B, C, D (or parents) at tip, after these comments. */
const approvalOf = (comments: Comment[], { tip = D, fork = FORK, parents = { [A]: FORK, [B]: A, [C]: B, [D]: C } as Record<string, string> } = {}) =>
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
  ["there is no verdict", [human("h1")], NONE],
  ["the verdict has no Reviewed line", [{ id: "v1", body: cfg.marker + "\nCross-check: approved\n\nbody", viewerDidAuthor: true }], NONE],
  ["the verdict's range is shortened", [verdict("v1", "approved", range(FORK.slice(0, 7), A.slice(0, 7)))], NONE],
  ["someone else posted the verdict", [verdict("v1", "approved", { mine: false, ...range(FORK, A) })], NONE],
] as [string, Comment[], unknown][]) {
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

test("finding the approved commit writes nothing", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })], comments: [full], parents: { [A]: FORK } });
  lc.approval(7, FORK, A);
  assert.deepEqual(writes(s), []);
});

test("handOver marks a PR ready on an approval of an empty range", () => {
  const empty = { start: A, end: A };
  const before = new Set(["v1"]);
  const { lc, s } = fake({ prs: [pr({ headRefOid: A })], local: A, comments: [full, verdict("v2", "approved", { range: empty })] });
  assert.equal(lc.handOver(7, { before, range: empty }, "owner"), undefined);
  assert.ok(s.prs[0]!.labels.includes(cfg.ready));
});

// Invariant 8: every read of the PR shows the loop's own writes.

test("a push GitHub shows late still hands over, after waiting for it", () => {
  const range = { start: "b0", end: "c2" };
  const { lc, s, attempt } = reviewed({ lag: 3 }, [verdict("v2", "approved", { range })], range);
  s.local = "c2";
  lc.publish();
  assert.equal(lc.handOver(7, attempt, "owner"), undefined);
  assert.ok(s.waited > 0 && s.waited < SETTLE_MS, String(s.waited));
});

test("a push GitHub never shows keeps the PR stalled once SETTLE_MS has passed", () => {
  const range = { start: "b0", end: "c2" };
  const r = reviewed({ lag: 1000 }, [verdict("v2", "approved", { range })], range);
  const { lc, s } = r;
  s.local = "c2";
  lc.publish();
  stalledFor(r, /its head at c2/);
  assert.ok(s.waited >= SETTLE_MS, String(s.waited));
});

test("a stall GitHub shows late still stalls", () => {
  const { lc, s } = fake({ prs: [pr({ labels: [cfg.specLabel, cfg.ready] })], lag: 2 });
  lc.beginReview(7, "c1", "owner");
  assert.ok(s.prs[0]!.labels.includes(cfg.stalled) && s.waited > 0);
});

test("a PR GitHub lists late after the composer opens it is adopted, at the pushed tip", () => {
  const { lc, s } = fake({ local: "c2" });
  lc.publish();
  s.prs = [pr({ headRefOid: "c2", labels: [], assignees: [] })];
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
  const { lc, s } = fake({ local: "c2" });
  lc.publish();
  s.prs = [pr({ baseRefName: "main", headRefOid: "c1" })];
  assert.match(lc.adopt("owner")!, /targets main, not dev/);
  assert.equal(s.waited, 0);
});

test("reads wait only for the loop's own writes", () => {
  const { lc, s } = fake({ prs: [pr()], lag: 5 });
  lc.find();
  assert.equal(s.waited, 0);
});
