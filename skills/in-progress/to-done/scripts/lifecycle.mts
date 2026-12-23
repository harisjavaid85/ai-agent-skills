// The PR lifecycle: the one place to-done finds its PR, publishes, stalls,
// labels, and hands over. Each write has one function; GitHub and git come in
// through Host, so every rule is tested against a fake (lifecycle.test.mts).
//
// Invariants (the reasons behind each function):
// 1. Only handOver marks a PR ready.
// 2. Ready needs the PR to pass the check (4), the review attempt finished, and
//    a new approved verdict from it that names exactly the attempt's range.
// 3. A verdict speaks for the commits it names, and no others. It is a comment
//    by the loop's own user whose first line is the marker, whose second,
//    `Cross-check: <outcome>`, is its outcome, and whose third,
//    `Reviewed: <start>..<end>`, is git's range in full ids.
// 4. The loop checks the PR's state every time it relies on it, with one check
//    (#lacks), against the one commit it is working on: the review's start
//    before every reviewer attempt, retries included, and the end of the
//    attempt's range before the ready label is set and in the read that
//    confirms it. An attempt stalls an open PR before the check. A failure
//    leaves it stalled, and once the ready label is set, so does anything else
//    that keeps the PR from being confirmed.
// 5. Every push of the shared branch goes through publish, which checks the
//    expected PR, stalls it if ready, then pushes. No session works on the
//    shared branch, so none can move or publish it.
// 6. The loop stops only when work could be lost, when going on would build on
//    something wrong, or when it cannot go on: something every next step needs
//    is missing or broken, a run limit is reached, or nothing is left to do.
//    Anything else is reported, and the run goes on. So a branch only one side
//    has moved is brought level (level), one both sides moved stops the run,
//    and so does one whose squash-merged work a new PR would hold again.
//    A fault of a service the run uses is never a ticket's failure, and like
//    anything else it stops the run only when the run cannot go on. So a launch
//    that cannot read what it needs does not start. After the launch, a step it
//    needs waits out a fault that may pass and then starts again from its
//    facts; one that lasts, or that waiting cannot cure (a bad token, no
//    credit), stops the run there. In any other step a fault that may pass is
//    reported and the run goes on; one that waiting cannot cure stops the run
//    there, or at the latest at the next step it needs, which meets it too. A
//    stop gives the service's own reason.
// 7. The loop owns every PR label and the assignee.
// 8. Every read of the PR shows the loop's own writes to it (the pushed tip,
//    labels, assignee), and the read after the composer shows the PR it opened:
//    GitHub lags a write by seconds, so a read waits up to SETTLE_MS for them
//    before any check judges what it sees. Another PR, or one on another base,
//    is judged at once. The queue's reads wait the same way for a ticket the
//    loop closed (loop.mts).
// 9. A ticket's status never claims more than has happened; it may lag, open
//    though the work is there. Closed means the work is on the published
//    branch: on GitHub the loop closes a ticket only after the push, and tries
//    again, at the next launch too, while its own branch still says it landed
//    (loop.mts). A hand-back is recorded there before the attempt's code is put
//    aside (save.mts), and what an earlier run left before the queue is read.
// 10. A saved copy lives as long as the work it holds is open, and the loop
//    deletes or overwrites only copies it saved (save.mts). A ticket's remote
//    copy is written, or deleted, only while it is absent or at one of the
//    local ones; it goes first, once the ticket is closed and the shared branch
//    is published. A review's copies go when the PR is handed over. What a
//    planner or composer session left is kept the same way.
// 11. A PR is approved up to a commit only when approved ranges join up from
//    today's fork point to it (approval). A review since the last approval
//    starts there; without such a commit only a full review can start. A full
//    review that does not approve ends the approval, a partial one leaves it.
//    The approval is current while that commit is the PR's head and no PR
//    comment other than a verdict was posted after it: only then is there
//    nothing to review (#current).
// 12. status.json claims nothing untrue and leaves out nothing a person must
//    act on. Each fact has one home: outcome.reason says why the run ended or
//    kept the PR, attention what else needs a person, and tickets.stuck where
//    unfinished work is.
// 13. No session works on the shared branch, and every try has its branch cut
//    new at the tip it starts from: a ticket's own for the implementer, and the
//    review branch for the sessions about the whole branch, which never run at
//    the same time. What a try left on its branch is saved before that branch
//    is cut again; an empty one is dropped.

import { compareToOrigin, prBaseFailure, targetsBase } from "./base.mts";
import { isAncestor, moveBranch, PUSH_URL, remoteTip, tipOf, type RemoteBranch } from "./branches.mts";
import { RemoteError } from "./failures.mts";
import { git, quote, said, sh } from "./git.mts";

export type Pr = { number: number; baseRefName: string; headRefOid: string; labels: string[]; assignees: string[] };
/** viewerDidAuthor: posted by the GitHub user the loop runs as. */
export type Comment = { id: string; body: string; viewerDidAuthor: boolean };
/**
 * One reviewer attempt: the verdicts that predate it, the commits it reviewed
 * (after start, up to end, the commit it kept; full ids), and why it did not
 * finish, when it did not.
 */
export type Attempt = { before: Set<string>; range: { start: string; end: string }; unfinished?: string };

/** The commit a PR is approved up to, and the id of the verdict that set it. */
export type Approval = { commit: string; verdict: string };

export type Merged = { number: number; headRefOid: string };

/**
 * How the branch and origin stand, and the step that brings them level: from
 * the commit `tip` a launch then works from, undefined without a branch.
 * `commits`: how many the step moves.
 */
export type Standing = { local?: string; origin?: string; tip?: string } & (
  | { step: "none" | "push" | "fetch"; commits: number }
  | { step: "stop"; commits: 0; why: string }
);

export interface Host {
  /** Open PRs whose head is the branch in the loop's repository. */
  openPrs(): Pr[];
  comments(pr: number): Comment[];
  /** Creates the label in the repository when it lacks it. */
  ensureLabel(name: string): void;
  editLabels(pr: number, add: string[], remove: string[]): void;
  assign(pr: number, login: string): void;
  localTip(): string | undefined;
  /** The branch at origin's push URL, fetched so ancestry can be checked. */
  remoteBranch(): RemoteBranch;
  baseTip(): string;
  isAncestor(a: string, b: string): boolean;
  /** How many commits `to` has that `from` lacks. */
  ahead(to: string, from: string): number;
  /** Moves the local branch, only while it is still at `from` (undefined: still missing). False when it is not. */
  moveLocal(to: string, from: string | undefined): boolean;
  /** The branch's PRs that were merged into the base. */
  mergedPrs(): Merged[];
  /** The best common ancestors of a merged PR's head and `tip`. */
  mergeBases(pr: Merged, tip: string): string[];
  /** What `tip` holds beyond a merged PR's head and the base, one line per commit. */
  added(tip: string, pr: Merged): string[];
  push(): void;
  /** Blocks for ms. */
  wait(ms: number): void;
  /** Open tickets left in the queue; throws when the queue cannot be read. */
  remaining(): number;
}

export type Config = {
  branch: string;
  base: string;
  specLabel: string;
  stalled: string;
  ready: string;
  marker: string;
};

/** The PR is not the one this run works on: a human's call, never retried. Other errors are lookups that may be. */
export class PrMismatch extends Error {}

/** The branch and origin each have commits the other lacks: a human's call. */
export class Diverged extends Error {}

const missingLine = (number: number, parts: string[]) => "PR #" + number + " is missing " + parts.join(" and ");
const stays = (number: number, parts: string[]) => missingLine(number, parts) + ", so it stays a stalled PR";
const labelPart = (name: string) => "the `" + name + "` label";
export const SETTLE_MS = 30_000;
export const SETTLE_STEP_MS = 2_000;

export const blockFor = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** What the loop last wrote, until a read shows it: to one PR, or (number undefined) to the branch before any PR was known. */
type Written = { number?: number; head?: string; labels: Map<string, boolean>; assignees: Set<string> };
const shows = (pr: Pr, w: Written): boolean =>
  (w.head === undefined || pr.headRefOid === w.head) &&
  [...w.labels].every(([label, on]) => pr.labels.includes(label) === on) &&
  [...w.assignees].every((a) => pr.assignees.includes(a));

export class Lifecycle {
  #pr: number | undefined;
  #written: Written | undefined;
  private readonly host: Host;
  private readonly cfg: Config;
  readonly #onPr: (pr: number) => void;

  /**
   * pr: the PR found at launch, so a run never loses or swaps the one it started
   * with. onPr: told every PR the run comes to work on, that one included.
   */
  constructor(host: Host, cfg: Config, pr?: number, onPr: (pr: number) => void = () => {}) {
    this.host = host;
    this.cfg = cfg;
    this.#onPr = onPr;
    if (pr !== undefined) this.#know(pr);
  }

  #know(pr: number): void {
    if (this.#pr === pr) return;
    this.#pr = pr;
    this.#onPr(pr);
  }

  /** The PR this run works on, once one is known. */
  get pr(): number | undefined {
    return this.#pr;
  }

  /**
   * Invariant 8: the branch's one open PR, once it shows the loop's writes or
   * SETTLE_MS has passed; more than one throws. `opened`: a PR was just opened,
   * so an absent one is waited for too.
   */
  find(opened = false): Pr | undefined {
    for (let waited = 0; ; waited += SETTLE_STEP_MS) {
      const prs = this.host.openPrs();
      if (prs.length > 1) {
        const list = prs.map((p) => "#" + p.number + " to " + p.baseRefName).join(", ");
        throw new Error(this.cfg.branch + " has more than one open PR (" + list + "); close all but one.");
      }
      const pr = prs[0];
      const w = this.#written;
      const settled = waited >= SETTLE_MS;
      if (!pr) {
        if (!opened || settled) return undefined;
      } else if (!w || (w.number !== undefined && pr.number !== w.number) || pr.baseRefName !== this.cfg.base) {
        return pr;
      } else if (shows(pr, w) || settled) {
        this.#written = undefined;
        return pr;
      }
      this.host.wait(SETTLE_STEP_MS);
    }
  }

  /** Invariant 8: notes a write the next read waits for, once. */
  #wrote(number: number | undefined, write: { head?: string; labels?: Record<string, boolean>; assignee?: string }): void {
    if (!this.#written || this.#written.number !== number) this.#written = { number, labels: new Map(), assignees: new Set() };
    const w = this.#written;
    if (write.head !== undefined) w.head = write.head;
    for (const [label, on] of Object.entries(write.labels ?? {})) w.labels.set(label, on);
    if (write.assignee) w.assignees.add(write.assignee);
  }

  #editLabels(number: number, add: string[], remove: string[]): void {
    this.host.editLabels(number, add, remove);
    this.#wrote(number, { labels: Object.fromEntries([...remove.map((l) => [l, false]), ...add.map((l) => [l, true])]) });
  }

  #assign(number: number, login: string): void {
    this.host.assign(number, login);
    this.#wrote(number, { assignee: login });
  }

  /** Invariant 6: how the branch and origin stand. Writes nothing; throws when origin cannot be read. */
  standing(): Standing {
    const { branch } = this.cfg;
    const remote = this.host.remoteBranch();
    const local = this.host.localTip();
    if (remote.state === "unreadable") {
      throw new RemoteError("could not read " + branch + " on its push remote. Check access with git ls-remote " + PUSH_URL + " " + quote("refs/heads/" + branch) + ", then retry.", remote.why);
    }
    if (remote.state === "absent") {
      const work = local && !this.host.isAncestor(local, this.host.baseTip());
      return { local, tip: local, step: work ? "push" : "none", commits: work ? this.host.ahead(local, this.host.baseTip()) : 0 };
    }
    const origin = remote.tip;
    switch (
      compareToOrigin({
        local,
        origin,
        localInOrigin: !!local && this.host.isAncestor(local, origin),
        originInLocal: !!local && this.host.isAncestor(origin, local),
      })
    ) {
      case "missing":
      case "behind":
        return { local, origin, tip: origin, step: "fetch", commits: this.host.ahead(origin, local ?? this.host.baseTip()) };
      case "ahead":
        return { local, origin, tip: local, step: "push", commits: this.host.ahead(local!, origin) };
      case "diverged":
        return {
          local, origin, tip: local, step: "stop", commits: 0,
          why: branch + " and its remote have diverged: each has commits the other lacks. Compare them with git fetch " + PUSH_URL + " " + quote("refs/heads/" + branch) + " && git log --oneline --left-right " + quote(branch + "...FETCH_HEAD") + ", bring them level, then relaunch.",
        };
      default:
        return { local, origin, tip: local, step: "none", commits: 0 };
    }
  }

  /** Invariant 6: brings the branch level with origin, and returns the step that took. Throws, with nothing written, when neither side holds the other's commits. */
  level(): Standing {
    for (;;) {
      const standing = this.standing();
      if (standing.step === "stop") throw new Diverged(standing.why);
      if (standing.step === "push") this.publish();
      // A branch that moved since it was read is judged again.
      if (standing.step === "fetch" && !this.host.moveLocal(standing.origin!, standing.local)) continue;
      return standing;
    }
  }

  /** Invariant 6: why a new PR would hold work a merged one already landed, or undefined. Writes nothing. */
  squashMerged({ local, origin, tip, step }: Standing): string | undefined {
    if (!tip) return undefined;
    const { branch } = this.cfg;
    const tips = step === "stop" ? [local!, origin!] : [tip];
    for (const pr of this.host.mergedPrs()) {
      const again = tips.filter((t) => this.host.mergeBases(pr, t).some((c) => !this.host.isAncestor(c, this.host.baseTip())));
      if (again.length === 0) continue;
      const copies = branch + (local && origin ? " here and on origin" : local ? " here" : " on origin");
      const keep = again.flatMap((t) => {
        const added = this.host.added(t, pr);
        return added.length === 0 ? [] : ["First keep the " + added.length + " commit(s) added since on another branch (git branch <name> " + t + "): " + added.join(", ") + ". "];
      });
      return (
        "PR #" + pr.number + " was merged, but not with the commits " + branch + " holds (a squash or rebase merge), so a new PR would contain them again. " +
        (keep.length > 0 ? keep.join("") + "Then delete " + copies + ", and relaunch." : "Delete " + copies + ", then relaunch.")
      );
    }
    return undefined;
  }

  /** Invariant 7, at startup: completes a PR's metadata. Returns what is still missing. */
  repair(assignee: string): string | undefined {
    const pr = this.find();
    if (this.#pr !== undefined && pr?.number !== this.#pr) {
      throw new Error("PR #" + this.#pr + " is no longer " + this.cfg.branch + "'s open PR.");
    }
    if (!pr) return undefined;
    this.#know(pr.number);
    const missing = this.#metadata(pr, assignee);
    return missing.length > 0 ? missingLine(pr.number, missing) : undefined;
  }

  /** Invariant 7, after the composer: takes the PR it opened and gives it its metadata. */
  adopt(assignee: string): string | undefined {
    const pr = this.find(true);
    if (!pr) return "no open pull request for " + this.cfg.branch;
    if (this.#pr !== undefined && pr.number !== this.#pr) {
      return "PR #" + this.#pr + " is no longer " + this.cfg.branch + "'s open PR (found #" + pr.number + ")";
    }
    const wrongBase = prBaseFailure(pr, this.cfg.base);
    if (wrongBase) return wrongBase;
    this.#know(pr.number);
    const missing = this.#metadata(pr, assignee);
    if (pr.headRefOid !== this.host.localTip()) missing.unshift("the branch tip");
    return missing.length > 0 ? missingLine(pr.number, missing) : undefined;
  }

  /**
   * The PR as it stands: once known, the same open PR on the base; before that,
   * whichever one appeared, which then becomes known. Throws on a mismatch.
   */
  track(): Pr | undefined {
    if (this.#pr !== undefined) return this.#require(this.#pr);
    const pr = this.find();
    if (pr) {
      const wrongBase = prBaseFailure(pr, this.cfg.base);
      if (wrongBase) throw new PrMismatch(wrongBase);
      this.#know(pr.number);
    }
    return pr;
  }

  /** Whether a read of the PR confirms it at the stalled label. */
  stalled(number: number): boolean {
    try {
      const pr = this.find();
      return pr?.number === number && pr.labels.includes(this.cfg.stalled) && !pr.labels.includes(this.cfg.ready);
    } catch {
      return false;
    }
  }

  /** The open PR when it is ready and its approval is current at `tip`, its head: nothing is left for a run to hand over. Writes nothing. */
  handedOver(forkPoint: string, tip: string): number | undefined {
    const pr = this.find();
    if (!pr || pr.headRefOid !== tip || !pr.labels.includes(this.cfg.ready) || pr.labels.includes(this.cfg.stalled)) return undefined;
    const comments = this.host.comments(pr.number);
    const approved = this.#approved(comments, forkPoint);
    return approved && this.#current(approved, comments, tip) ? pr.number : undefined;
  }

  /** Invariant 5: the one push of the branch. */
  publish(): void {
    const pr = this.track();
    if (pr?.labels.includes(this.cfg.ready)) this.#stall(pr.number);
    this.host.push();
    const tip = this.host.localTip();
    if (tip) this.#wrote(pr?.number, { head: tip });
  }

  /**
   * Invariant 4, before each reviewer attempt: stalls the PR, then checks it at
   * `start`, the commit the review starts from. Returns the verdicts that
   * predate the attempt, or what the PR is missing, which means no attempt.
   */
  beginReview(number: number, start: string, assignee: string): Set<string> | string {
    let pr = this.find();
    if (pr?.number === number) {
      this.#know(number);
      if (pr.labels.includes(this.cfg.ready) || !pr.labels.includes(this.cfg.stalled)) pr = this.#stall(number, false);
    }
    const missing = this.#lacks(pr, number, start, assignee);
    if (missing.length > 0) return missingLine(number, missing);
    return this.#verdictIds(this.host.comments(number));
  }

  /** Invariant 4: what `pr`, as just read, lacks of everything ready needs apart from the verdict, at `commit`. */
  #lacks(pr: Pr | undefined, number: number, commit: string, assignee: string): string[] {
    if (pr?.number !== number) return ["an open pull request"];
    const { base, branch, specLabel } = this.cfg;
    const missing: string[] = [];
    if (pr.baseRefName !== base) missing.push(targetsBase(pr, base));
    if (pr.headRefOid !== commit) missing.push("its head at " + commit + " (it is at " + pr.headRefOid + ")");
    const tip = this.host.localTip();
    if (tip !== commit) missing.push("the local `" + branch + "` at " + commit + (tip ? " (it is at " + tip + ")" : " (it does not exist)"));
    if (!pr.labels.includes(specLabel)) missing.push(labelPart(specLabel));
    if (assignee && !pr.assignees.includes(assignee)) missing.push("an assignment to @" + assignee);
    try {
      const remaining = this.host.remaining();
      if (remaining > 0) missing.push("a drained queue (" + remaining + (remaining === 1 ? " ticket remains)" : " tickets remain)"));
    } catch {
      missing.push("a drained queue (could not read it)");
    }
    return missing;
  }

  /**
   * Invariants 1 to 4, after the review's fixes are published: marks the PR
   * ready, or keeps it stalled. Returns what it lacks, or undefined.
   */
  handOver(number: number, attempt: Attempt, assignee: string): string | undefined {
    const { start, end } = attempt.range;
    const pr = this.find();
    const missing = this.#lacks(pr, number, end, assignee);
    if (pr?.number !== number) return stays(number, missing);
    if (attempt.unfinished) missing.push("a finished review attempt (" + attempt.unfinished + ")");

    const comments = this.host.comments(number);
    const fresh = this.#verdictIds(comments);
    const verdict = comments.findLast((c) => fresh.has(c.id) && !attempt.before.has(c.id));
    if (!verdict) missing.push("a verdict comment");
    else {
      const { outcome, reviewed } = verdictLines(verdict.body);
      if (!outcome) missing.push("a `Cross-check:` line under the verdict's marker");
      else if (outcome !== "approved") missing.push("an independent cross-check: " + outcome);
      const expected = "Reviewed: " + start + ".." + end;
      if (reviewed !== expected) missing.push("a `" + expected + "` line under the verdict's `Cross-check:` line");
    }

    if (missing.length > 0) {
      this.#stall(number, false);
      return stays(number, missing);
    }
    const { ready, stalled } = this.cfg;
    this.host.ensureLabel(ready);
    let after: Pr | undefined;
    let unmet: string[];
    try {
      this.#editLabels(number, [ready], [stalled]);
      after = this.find();
      unmet = this.#lacks(after, number, end, assignee);
      if (after?.number === number) {
        if (!after.labels.includes(ready)) unmet.push(labelPart(ready));
        if (after.labels.includes(stalled)) unmet.push("removal of " + labelPart(stalled));
      }
    } catch (e) {
      this.#editLabels(number, [stalled], [ready]);
      throw e;
    }
    if (unmet.length === 0) return undefined;
    // A PR that is no longer open cannot be read back, so its stall goes unconfirmed.
    if (after?.number === number) this.#stall(number, false);
    else this.#editLabels(number, [stalled], [ready]);
    return stays(number, unmet);
  }

  /** The same open PR, on the base; throws otherwise. */
  #require(number: number): Pr {
    const pr = this.find();
    if (pr?.number !== number) throw new PrMismatch("PR #" + number + " is no longer " + this.cfg.branch + "'s open PR.");
    const wrongBase = prBaseFailure(pr, this.cfg.base);
    if (wrongBase) throw new PrMismatch(wrongBase);
    return pr;
  }

  /** Moves the PR to stalled and returns the read that confirms it, on the base unless the caller already reports a retarget; throws when it cannot. */
  #stall(number: number, checkBase = true): Pr {
    const { stalled, ready } = this.cfg;
    this.host.ensureLabel(stalled);
    this.#editLabels(number, [stalled], [ready]);
    const pr = this.find();
    if (pr?.number !== number || pr.labels.includes(ready) || !pr.labels.includes(stalled) || (checkBase && prBaseFailure(pr, this.cfg.base))) {
      throw new Error("could not stall PR #" + number);
    }
    return pr;
  }

  /** Spec label, assignee, exactly one of stalled or ready; any repair sets stalled. Returns what is still missing. */
  #metadata(pr: Pr, assignee: string): string[] {
    const { specLabel, stalled, ready } = this.cfg;
    const add: string[] = [];
    const remove: string[] = [];
    const assign = !!assignee && !pr.assignees.includes(assignee);
    const isReady = pr.labels.includes(ready);
    const isStalled = pr.labels.includes(stalled);
    if (!pr.labels.includes(specLabel)) add.push(specLabel);
    // Only a complete PR keeps ready: creation and recovery set stalled.
    const repairing = add.length > 0 || assign || isReady === isStalled;
    if (repairing) {
      if (!isStalled) add.push(stalled);
      if (isReady) remove.push(ready);
    }
    try {
      for (const name of add) this.host.ensureLabel(name);
      if (add.length > 0 || remove.length > 0) this.#editLabels(pr.number, add, remove);
    } catch {
      // Reported below, from what the PR then carries.
    }
    try {
      if (assign) this.#assign(pr.number, assignee);
    } catch {
      // Reported below.
    }
    const after = add.length > 0 || remove.length > 0 || assign ? this.find() : pr;
    if (after?.number !== pr.number) return ["an open pull request"];
    const missing: string[] = [];
    if (!after.labels.includes(specLabel)) missing.push(labelPart(specLabel));
    const r = after.labels.includes(ready);
    const s = after.labels.includes(stalled);
    if (repairing || r === s) {
      if (!s) missing.push(labelPart(stalled));
      if (r) missing.push("removal of " + labelPart(ready));
    }
    if (assignee && !after.assignees.includes(assignee)) missing.push("an assignment to @" + assignee);
    return missing;
  }

  /**
   * Invariant 11: the approval a review of `tip` can start from, or why there
   * is none to start. Read from the verdicts in order. Writes nothing.
   */
  approval(number: number, forkPoint: string, tip: string): Approval | string {
    const comments = this.host.comments(number);
    const approved = this.#approved(comments, forkPoint);
    if (!approved || !this.host.isAncestor(approved.commit, tip)) return "PR #" + number + " has no approved commit to review from";
    if (this.#current(approved, comments, tip)) return "nothing new since the approval at " + tip;
    return approved;
  }

  /** Invariant 11: whether the approval is current at `tip`. */
  #current(approved: Approval, comments: Comment[], tip: string): boolean {
    const verdicts = this.#verdictIds(comments);
    const since = comments.slice(comments.findIndex((c) => c.id === approved.verdict) + 1);
    return approved.commit === tip && since.every((c) => verdicts.has(c.id));
  }

  /** Where approved verdicts lead, joined end to start from the fork point. */
  #approved(comments: Comment[], forkPoint: string): Approval | undefined {
    const verdicts = this.#verdictIds(comments);
    let approved: Approval | undefined;
    for (const { id, body } of comments.filter((c) => verdicts.has(c.id))) {
      const { outcome, reviewed } = verdictLines(body);
      const [, start, end] = reviewed?.match(/^Reviewed: ([0-9a-f]{40})\.\.([0-9a-f]{40})$/) ?? [];
      if (!outcome || !start || !end || outcome.startsWith("unavailable")) continue;
      const approves = outcome === "approved";
      if (start === forkPoint) approved = approves ? { commit: end, verdict: id } : undefined;
      else if (start === approved?.commit && approves) approved = { commit: end, verdict: id };
    }
    return approved;
  }

  #verdictIds(comments: Comment[]): Set<string> {
    return new Set(comments.filter((c) => c.viewerDidAuthor && lines(c.body)[0] === this.cfg.marker).map((c) => c.id));
  }
}

const lines = (body: string): string[] => body.split("\n").map((l) => l.trimEnd());

/** A verdict's outcome, and the line where its range stands, unchecked (invariant 3). */
function verdictLines(body: string): { outcome?: string; reviewed?: string } {
  const [, second, reviewed] = lines(body);
  return { outcome: second?.match(/^Cross-check:\s*(.+)$/)?.[1]?.trim(), reviewed };
}

/** The real Host: gh and git on this machine. `repo` is the loop's one repository (owner/name, lowercased), resolved once at startup. */
export function shellHost(cfg: Config, remaining: () => number, repo: string): Host {
  const branchRef = quote("refs/heads/" + cfg.branch);
  type Listed = {
    number: number;
    baseRefName: string;
    headRefOid: string;
    headRepository: { name: string } | null;
    headRepositoryOwner: { login: string } | null;
    labels: { name: string }[];
    assignees: { login: string }[];
  };
  const ours = (p: Pick<Listed, "headRepository" | "headRepositoryOwner">): boolean =>
    (p.headRepositoryOwner?.login + "/" + p.headRepository?.name).toLowerCase() === repo;
  return {
    openPrs() {
      const listed = JSON.parse(
        sh(
          "gh pr list --head " + quote(cfg.branch) + " --state open" +
            " --json number,baseRefName,headRefOid,headRepository,headRepositoryOwner,labels,assignees --limit 100",
        ) || "[]",
      ) as Listed[];
      return listed
        .filter(ours)
        .map((p) => ({
          number: p.number,
          baseRefName: p.baseRefName,
          headRefOid: p.headRefOid,
          labels: p.labels.map((l) => l.name),
          assignees: p.assignees.map((a) => a.login),
        }));
    },
    comments: (pr) =>
      (JSON.parse(sh("gh pr view " + pr + " --json comments --jq .comments") || "[]") as Comment[]).map(
        ({ id, body, viewerDidAuthor }) => ({ id, body, viewerDidAuthor }),
      ),
    ensureLabel(name) {
      const names = sh("gh label list --search " + quote(name) + " --limit 100 --json name --jq '.[].name'").split("\n");
      if (!names.includes(name)) sh("gh label create " + quote(name));
    },
    editLabels(pr, add, remove) {
      const args = [...add.map((l) => "--add-label " + quote(l)), ...remove.map((l) => "--remove-label " + quote(l))];
      sh("gh pr edit " + pr + " " + args.join(" "));
    },
    assign: (pr, login) => void sh("gh pr edit " + pr + " --add-assignee " + quote(login)),
    localTip: () => tipOf(cfg.branch),
    remoteBranch() {
      const remote = remoteTip(cfg.branch);
      if (remote.state !== "present") return remote;
      try {
        git("fetch --quiet --no-tags " + PUSH_URL + " " + branchRef);
      } catch (e) {
        return { state: "unreadable", why: said(e) };
      }
      return remote;
    },
    baseTip: () => git("rev-parse " + quote("refs/remotes/origin/" + cfg.base)),
    isAncestor,
    ahead: (to, from) => Number(git("rev-list --count " + quote(from) + ".." + quote(to))),
    moveLocal: (to, from) => moveBranch(cfg.branch, to, from),
    mergedPrs() {
      const listed = JSON.parse(
        sh(
          "gh pr list --head " + quote(cfg.branch) + " --base " + quote(cfg.base) + " --state merged" +
            " --json number,headRefOid,headRepository,headRepositoryOwner --limit 100",
        ) || "[]",
      ) as Listed[];
      return listed.filter(ours).map(({ number, headRefOid }) => ({ number, headRefOid }));
    },
    mergeBases(pr, tip) {
      try {
        git("cat-file -e " + quote(pr.headRefOid + "^{commit}"));
      } catch {
        git("fetch --quiet --no-tags origin " + quote("refs/pull/" + pr.number + "/head"));
      }
      try {
        return git("merge-base --all " + quote(pr.headRefOid) + " " + quote(tip)).split("\n");
      } catch (e) {
        if ((e as { status?: number }).status === 1) return [];
        throw e;
      }
    },
    added: (tip, pr) => git("log --format='%h %s' " + quote(tip) + " --not " + quote(pr.headRefOid) + " " + quote("refs/remotes/origin/" + cfg.base)).split("\n").filter(Boolean),
    // Both refs in full: a repository's own push settings can send a short name elsewhere.
    push: () => void git("push origin " + quote("refs/heads/" + cfg.branch + ":refs/heads/" + cfg.branch)),
    wait: blockFor,
    remaining,
  };
}
