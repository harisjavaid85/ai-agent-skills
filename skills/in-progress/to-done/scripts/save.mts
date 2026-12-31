import { explain, git, message, quote, sh, shInput } from "./git.mts";
import { branchExists, commitOnto, isAncestor, moveBranch, remoteTip, remoteWips, removeWorktreeFor, reviewBranch, reviewSlot, reviewSlots, tipOf, wipBranch, wipSlot, wipSlots, worktreeFor } from "./branches.mts";
import { IncompleteError, RemoteError } from "./failures.mts";
import type { RunStatus } from "./status.mts";
import { ticketNn, ticketNumber, ticketStatus } from "./ticket-file.mts";

// ---------------------------------------------------------------------------
// Saving unfinished work. This is the only path that removes a ticket's branch
// or the review branch, or its worktree, and it saves first: a work-carrying
// attempt parks in its own local slot (never overwritten), `<shared>.wip-<N>-<k>`
// for a ticket and `<shared>.review-<k>` for any other session; at finalize each open
// ticket's highest slot is published to the unnumbered `<shared>.wip-<N>`, and
// each closed ticket's copies are deleted (lifecycle invariant 10).
// A local ticket the attempt handed back is recorded on the shared branch first.
// Callers pass the run context, so the subsystem runs against any repo a test
// points it at. A failed save throws, since the work could be lost; trouble with
// a copy already saved is reported through ctx.status.
// ---------------------------------------------------------------------------

export type Save = {
  reason: string;
  /** Set when the loop knows which dispatch of the ticket this was. */
  attempt?: number;
  tries?: number;
  /** `local` only: the resolved `.scratch/<slug>/issues/NN-*.md` path. */
  ticketFile?: string;
};

/** A session about the whole branch. */
export type BranchSession = { session: "planner" | "composer" | "review"; pr?: number };
/** One whose run was killed: nothing says which it was. */
export const INTERRUPTED = { session: undefined, pr: undefined };
/** Whose work it is: a ticket's attempt, or a session's. */
export type Owner = { ticket: number } | BranchSession | typeof INTERRUPTED;

export type SaveCtx = { shared: string; disclaimer: string; status: Pick<RunStatus, "attend" | "settle"> } & ({ tracker: "github" } | { tracker: "local"; queue: LocalQueue });

/** Where the ticket files are, this repo's needs-info label, and how the shared branch is brought level with origin and pushed. */
export type LocalQueue = { issues: string; needsInfo: string; level: () => Promise<void>; publish: () => Promise<void> };

const ANY_SESSION = "planner, composer or review";
/** The owner in a sentence; subject() adds the PR it worked on. */
export const holder = (owner: Owner): string =>
  "ticket" in owner ? `ticket ${owner.ticket}` : owner.session ? `the ${owner.session}` : `an interrupted ${ANY_SESSION} session`;
const pr = (owner: Owner, link: string): string => ("ticket" in owner || owner.pr === undefined ? "" : ` ${link} PR #${owner.pr}`);
const subject = (owner: Owner): string => holder(owner) + pr(owner, "of");

/**
 * Pure so it can be checked without git. On `local` the subject names the ticket
 * by `NN` and the body points at the file, since a bare `#NN` would link to an
 * unrelated GitHub issue.
 */
export function bailOutMessage(ctx: SaveCtx, owner: Owner, save: Save): string {
  if (!("ticket" in owner)) {
    const who = subject(owner);
    return [
      `Save unfinished ${owner.session ?? ANY_SESSION} work${pr(owner, "for")}`,
      "",
      `${who[0]!.toUpperCase()}${who.slice(1)} did not finish: ${save.reason}`,
      `The to-done loop saved ${holder(owner)}'s unfinished work here.`,
      "Do not merge this commit as-is, take what is useful after inspection.",
      "",
      ctx.disclaimer,
    ].join("\n");
  }
  const { ticket } = owner;
  const ref = ctx.tracker === "github" ? `#${ticket}` : `ticket ${ticketNn(save.ticketFile ?? "") ?? ticket}`;
  const lines = [`Save unfinished work for ${ref}`, ""];
  if (ctx.tracker === "local" && save.ticketFile) lines.push(`Ticket: ${save.ticketFile}`);
  lines.push(
    save.attempt !== undefined && save.tries !== undefined
      ? `Attempt ${save.attempt} of ${save.tries} did not close the ticket: ${save.reason}`
      : `An earlier attempt did not close the ticket: ${save.reason}`,
    "The to-done loop saved the attempt's uncommitted changes here.",
    "Do not merge this commit as-is, take what is useful after inspection.",
    "",
    ctx.disclaimer,
  );
  return lines.join("\n");
}

/** The slot above every one the owner has, so the highest is always the latest. */
function nextSlot(shared: string, owner: Owner): string {
  const above = (taken: number[]): number => Math.max(0, ...taken) + 1;
  if (!("ticket" in owner)) return reviewSlot(shared, above(reviewSlots(shared)));
  const { ticket } = owner;
  return wipSlot(shared, ticket, above(wipSlots(shared).filter((s) => s.ticket === ticket).map((s) => s.k)));
}

/**
 * Commits a dirty worktree onto its branch. Bypasses hooks (a quarantine commit,
 * never merged) and feeds the free-text message via stdin. Being the only save,
 * a failed commit throws rather than swallowing, so the work survives;
 * saveBailOut runs it first, before any removal or drop.
 */
export function snapshotBailOut(ctx: SaveCtx, branch: string, owner: Owner, save: Save): void {
  const worktree = worktreeFor(branch);
  if (!worktree) return;
  const wt = quote(worktree);
  if (!sh(`git -C ${wt} status --porcelain`)) return; // clean: nothing to snapshot
  try {
    sh(`git -C ${wt} add -A`);
    // Quiet: a large new directory would print a line per file past the output limit.
    shInput(`git -C ${wt} commit -q --no-verify -F -`, bailOutMessage(ctx, owner, save));
  } catch (e) {
    throw new IncompleteError(
      `could not snapshot ${subject(owner)}'s unfinished work in ${worktree}: ` +
        `${message(e)}; left intact for recovery`,
    );
  }
}

type TreeEntry = { mode: string; id: string; path: string };

const treeEntries = (commit: string, pathspec: string): TreeEntry[] =>
  // -z: git quotes a name holding other than ASCII without it.
  git(`ls-tree -z --full-tree ${quote(commit)} -- ${quote(pathspec)}`)
    .split("\0")
    .flatMap((line) => {
      const m = line.match(/^(\d+) blob ([0-9a-f]+)\t(.+)$/);
      return m ? [{ mode: m[1]!, id: m[2]!, path: m[3]! }] : [];
    });

/**
 * Lifecycle invariant 9, on the local tracker: when the attempt's ticket file
 * says needs-info, commits that one file to the shared branch and publishes it.
 * Only over the version the attempt started from: a later edit there stands,
 * also one that is only on origin or arrives while this records.
 * A failure throws with the attempt still on its branch, so the next save
 * records it, even if the shared branch is reset meanwhile.
 */
async function recordHandBack(ctx: SaveCtx, branch: string, ticket: number): Promise<void> {
  if (ctx.tracker !== "local") return;
  const { issues, needsInfo, level, publish } = ctx.queue;
  const attempt = `refs/heads/${branch}`;
  const shared = `refs/heads/${ctx.shared}`;
  try {
    const start = git(`merge-base ${quote(shared)} ${quote(attempt)}`);
    const before = treeEntries(start, `${issues}/`).find((e) => ticketNumber(e.path) === ticket);
    if (!before) return;
    const after = treeEntries(attempt, before.path)[0];
    if (!after || after.id === before.id) return;
    if (ticketStatus(git(`cat-file blob ${after.id}`)) !== needsInfo) return;
    const text = [
      `[Chore] Hand back ticket ${ticketNn(before.path)}`,
      "",
      "The attempt's status and note only; its code is not on this branch.",
      "",
      ctx.disclaimer,
    ].join("\n");
    await level();
    for (;;) {
      const tip = tipOf(ctx.shared)!;
      if (treeEntries(tip, before.path)[0]?.id !== before.id) return;
      if (commitOnto(ctx.shared, tip, text, (staged) => staged(`update-index --cacheinfo ${quote(`${after.mode},${after.id},${after.path}`)}`), (line, key) => ctx.status.attend(line, key))) break;
    }
    await publish();
  } catch (e) {
    throw new IncompleteError(`could not record ticket ${ticket}'s hand-back on ${ctx.shared}: ${message(e)}; its work is left on ${branch} for recovery`);
  }
}

/**
 * Snapshots the worktree, records a hand-back, then parks a work-carrying
 * branch in its own new slot and drops an empty one. In that order, so
 * whatever fails leaves the attempt where the next save finds it.
 * Returns the slot it parked in, or undefined when there was nothing to keep.
 */
export async function saveBailOut(ctx: SaveCtx, branch: string, owner: Owner, save: Save): Promise<string | undefined> {
  snapshotBailOut(ctx, branch, owner, save);
  if ("ticket" in owner && branchExists(branch)) await recordHandBack(ctx, branch, owner.ticket);
  // Before the drop-or-park: worktreeFor resolves by branch name, so one still
  // attached here would follow the ref to the slot.
  removeWorktreeFor(branch);
  const tip = tipOf(branch);
  if (!tip) return undefined;
  const drop = (): void => {
    if (!moveBranch(branch, undefined, tip)) throw new Error("it has moved");
  };

  // No commits beyond the shared tip means an empty attempt; dropping it keeps
  // it from burying an earlier attempt's slot.
  if (Number(git(`rev-list --count ${quote(`refs/heads/${ctx.shared}`)}..${tip}`)) === 0) {
    drop();
    return undefined;
  }

  let slot = "a new copy";
  try {
    slot = nextSlot(ctx.shared, owner);
    // Only as a new branch, so a slot is never lost.
    if (!moveBranch(slot, tip, undefined)) throw new Error("it already exists");
  } catch (e) {
    // Thrown, not logged: a later dispatch's recut would drop the branch.
    throw new IncompleteError(
      `could not save ${subject(owner)} as ${slot}: ${message(e)}; ` +
        `its work is left on ${branch} for recovery`,
    );
  }
  try {
    drop();
  } catch (e) {
    // Thrown: sandcastle would reuse the branch for the next attempt.
    throw new IncompleteError(`saved ${subject(owner)} as ${slot}, but could not drop ${branch}: ${message(e)}`);
  }
  return slot;
}

/** The attention entry of one saved copy, and of a ticket's copies as a whole. */
const copyKey = (slot: string): string => `copy ${slot}`;
const copiesKey = (ticket: number): string => `copies of ticket ${ticket}`;

/** Saves whatever an earlier attempt left on a ticket's branch, so it can be cut again. */
export async function clearTicket(ctx: SaveCtx, branch: string, ticket: number): Promise<void> {
  const slot = await saveBailOut(ctx, branch, { ticket }, { reason: "an earlier attempt stopped before saving its work" });
  if (slot) console.error(`   kept ticket ${ticket}'s earlier attempt as ${slot}`);
}

/** Saves what a session left on the review branch, so it can be cut again, and reports the copy until it is deleted. By default what a killed run left. */
export async function clearReview(ctx: SaveCtx, branch: string, owner: BranchSession | typeof INTERRUPTED = INTERRUPTED, reason = "its run stopped before saving its work"): Promise<string | undefined> {
  const slot = await saveBailOut(ctx, branch, owner, { reason });
  if (slot) ctx.status.attend(`   kept ${holder(owner)}'s unfinished work as ${slot}`, copyKey(slot));
  return slot;
}

/** Where a ticket's latest attempt is: the branch on origin once it is published, else the local copy, null when none was saved. `why`: what kept publishStuckBranches from publishing it. */
export type StuckBranch = { ticket: number; branch: string | null; why?: string };

/** Every ticket with local slots, in order, each ticket's slots lowest first. */
function savedAttempts(shared: string): { ticket: number; slots: string[] }[] {
  const byTicket = new Map<number, string[]>();
  for (const { branch, ticket } of wipSlots(shared).sort((a, b) => a.ticket - b.ticket || a.k - b.k)) {
    byTicket.set(ticket, [...(byTicket.get(ticket) ?? []), branch]);
  }
  return [...byTicket].map(([ticket, slots]) => ({ ticket, slots }));
}

/** Where the latest attempt of each ticket that is not `done` is now. Writes nothing. */
export function stuckTickets(shared: string, done: (ticket: number) => boolean): StuckBranch[] {
  const open = savedAttempts(shared).filter(({ ticket }) => !done(ticket));
  if (open.length === 0) return [];
  let published = new Map<number, string>();
  try {
    published = remoteWips(shared);
  } catch {
    /* the local copies hold the attempts all the same */
  }
  return open.map(({ ticket, slots }) => {
    const latest = slots.at(-1)!;
    return { ticket, branch: published.get(ticket) === savedSha(latest) ? wipBranch(shared, ticket) : latest };
  });
}

/** The sha a slot was saved at: its reflog's oldest entry, or its tip when it has no reflog. */
function savedSha(slot: string): string {
  const ref = quote(`refs/heads/${slot}`);
  return git(`log -g --format=%H ${ref} --`).split("\n").at(-1) || git(`rev-parse ${ref}`);
}

const CHANGED = "it has changed since the loop saved it";
/** What makes a copy a person's by now: they changed it since it was `saved`, or have it checked out. Undefined while it is as the loop saved it. */
function takenOver(slot: string, saved = savedSha(slot)): string | undefined {
  if (tipOf(slot) !== saved) return CHANGED;
  const worktree = worktreeFor(slot);
  return worktree && `could not delete it: it is checked out at ${worktree}`;
}

/** Deletes local copies, naming each one's sha so it can be restored. One a person took over stays. */
function dropCopies(ctx: SaveCtx, slots: string[]): void {
  for (const slot of slots) {
    const keep = (why: string): void => ctx.status.attend(`   kept ${slot}: ${why}`, copyKey(slot));
    try {
      const saved = savedSha(slot);
      const taken = takenOver(slot, saved);
      if (taken) keep(taken);
      else if (!moveBranch(slot, undefined, saved)) keep(CHANGED);
      else {
        console.error(`   deleted ${slot} (was ${saved})`);
        ctx.status.settle(copyKey(slot));
      }
    } catch (e) {
      keep(`could not delete it: ${message(e)}`);
    }
  }
}

/**
 * Lifecycle invariant 10, for a closed ticket: deletes its remote copy, only
 * while that is one of `slots` as saved, then the slots. While the remote copy is not
 * known to be gone, they all stay, and a later run tries again.
 */
function dropTicketCopies(ctx: SaveCtx, ticket: number, slots: string[]): void {
  const branch = wipBranch(ctx.shared, ticket);
  const keep = (why: string): void => ctx.status.attend(`   kept ${slots.join(", ")}: ticket ${ticket} is closed, but ${why}`, copiesKey(ticket));
  const remote = remoteTip(branch);
  if (remote.state === "unreadable") return keep(`could not read ${branch} on origin`);
  if (remote.state === "present") {
    if (!slots.some((slot) => savedSha(slot) === remote.tip)) {
      return keep(`${branch} on origin holds other work (${remote.tip})`);
    }
    try {
      git(`push ${quote(`--force-with-lease=refs/heads/${branch}:${remote.tip}`)} origin ${quote(`:refs/heads/${branch}`)}`);
    } catch (e) {
      return keep(`could not delete ${branch} on origin: ${message(e)}`);
    }
    console.error(`   deleted ${branch} on origin (was ${remote.tip})`);
  }
  dropCopies(ctx, slots);
}

/** Names each closed ticket's remote copy that stays because this machine saved none of its attempts. */
function nameForeignCopies(ctx: SaveCtx, saved: Set<number>, isClosed: (ticket: number) => boolean): void {
  let wips: number[] = [];
  try {
    wips = [...remoteWips(ctx.shared).keys()];
  } catch (e) {
    ctx.status.attend(`   could not list ${ctx.shared}.wip-* on origin: ${message(e)}`, "recovery branches");
  }
  for (const ticket of wips) {
    if (saved.has(ticket)) continue;
    try {
      if (!isClosed(ticket)) continue;
    } catch {
      continue; // anyone can push such a name: one that is no readable ticket must not stop the run
    }
    ctx.status.attend(`   kept ${wipBranch(ctx.shared, ticket)} on origin: ticket ${ticket} is closed, but this machine saved none of its attempts`, copiesKey(ticket));
  }
}

const reviewCopies = (shared: string): string[] => reviewSlots(shared).sort((a, b) => a - b).map((k) => reviewSlot(shared, k));

/** Lifecycle invariant 10, once a review settled them: deletes what was saved of the sessions about the whole branch. */
export function dropReviewCopies(ctx: SaveCtx): void {
  dropCopies(ctx, reviewCopies(ctx.shared));
}

/** Whether a session's branch holds work a save would keep: commits `tip` lacks, or uncommitted changes. */
export function holdsWork(branch: string, tip: string): boolean {
  if (!isAncestor(`refs/heads/${branch}`, tip)) return true;
  const worktree = worktreeFor(branch);
  return worktree !== undefined && git(`-C ${quote(worktree)} status --porcelain`) !== "";
}

/**
 * Lifecycle invariant 10: the work of the sessions about the whole branch that
 * no review settled yet, by branch, while the shared one is at `tip`. A copy a
 * person took over is theirs to settle.
 */
export function unfinishedReviews(shared: string, tip: string): string[] {
  const branch = reviewBranch(shared);
  return [...(branchExists(branch) && holdsWork(branch, tip) ? [branch] : []), ...reviewCopies(shared).filter((slot) => !takenOver(slot))];
}

type Retry = <T>(label: string, fn: () => T) => Promise<T>;

/**
 * Lifecycle invariant 10, for an open ticket: publishes its latest attempt, as
 * the loop saved it, to the unnumbered `<shared>.wip-<ticket>`, leased on what
 * was read there. Whatever keeps it from that, the attempt is safe in its slot.
 */
async function publishCopy(ctx: SaveCtx, ticket: number, slots: string[], retry: Retry): Promise<StuckBranch> {
  const latest = slots.at(-1)!;
  const branch = wipBranch(ctx.shared, ticket);
  let why: string | undefined;
  try {
    const sha = savedSha(latest);
    why = await retry(`push ${branch}`, () => {
      const remote = remoteTip(branch);
      if (remote.state === "unreadable") throw new RemoteError(`could not read ${branch} on origin`, remote.why);
      const held = remote.state === "present" ? remote.tip : "";
      if (held === sha) return undefined;
      if (held && !slots.some((slot) => savedSha(slot) === held)) return `${branch} on origin holds other work (${held})`;
      git(`push ${quote(`--force-with-lease=refs/heads/${branch}:${held}`)} origin ${quote(`${sha}:refs/heads/${branch}`)}`);
      return undefined;
    });
  } catch (e) {
    why = e instanceof RemoteError ? e.message : `could not push it to ${branch}: ${explain(e)}`;
  }
  if (!why) return { ticket, branch };
  ctx.status.attend(`   kept ${latest} local: ${why}`, copiesKey(ticket));
  return { ticket, branch: latest, why };
}

/**
 * Publishes each open ticket's latest attempt and deletes the copies of every
 * closed ticket. Returns where each open ticket's attempt is. The copies of a
 * ticket `landed` but not closed yet stay: its work is on the shared branch.
 * Trouble with a copy never stops the run: it stays where it is, and is reported.
 */
export async function publishStuckBranches(
  ctx: SaveCtx,
  isClosed: (ticket: number) => boolean,
  landed: (ticket: number) => boolean,
  retry: Retry,
): Promise<StuckBranch[]> {
  const saved = savedAttempts(ctx.shared);
  const stuck: StuckBranch[] = [];
  for (const { ticket, slots } of saved) {
    if (landed(ticket)) continue;
    let closed: boolean;
    try {
      closed = await retry(`read ticket ${ticket}`, () => isClosed(ticket));
    } catch (e) {
      const why = `could not read whether ticket ${ticket} is closed: ${explain(e)}`;
      ctx.status.attend(`   kept ${slots.join(", ")}: ${why}`, copiesKey(ticket));
      stuck.push({ ...stuckTickets(ctx.shared, (t) => t !== ticket)[0]!, why });
      continue;
    }
    if (closed) dropTicketCopies(ctx, ticket, slots);
    else stuck.push(await publishCopy(ctx, ticket, slots, retry));
  }
  nameForeignCopies(ctx, new Set(saved.map((s) => s.ticket)), isClosed);
  return stuck;
}
