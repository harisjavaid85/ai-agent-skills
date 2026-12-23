import { git, message, quote, sh, shInput } from "./git.mts";
import { branchExists, commitOnto, remoteTip, remoteWips, removeWorktreeFor, reviewSlot, reviewSlots, wipBranch, wipSlot, wipSlots, worktreeFor } from "./branches.mts";
import { IncompleteError } from "./failures.mts";
import { ticketNn, ticketNumber, ticketStatus } from "./ticket-file.mts";

// ---------------------------------------------------------------------------
// Saving unfinished work. This is the only path that removes a ticket's or a
// review's branch or worktree, and it saves first: a work-carrying attempt
// parks in its own local slot (never overwritten), `<shared>.wip-<N>-<k>` for
// a ticket and `<shared>.review-<k>` for a review; at finalize each open
// ticket's highest slot is published once to the unnumbered `<shared>.wip-<N>`,
// and each closed ticket's copies are deleted (lifecycle invariant 10).
// A local ticket the attempt handed back is recorded on the shared branch first.
// Callers pass the run context, so the subsystem runs against any repo a test
// points it at.
// ---------------------------------------------------------------------------

export type Save = {
  reason: string;
  /** Set when the loop knows which dispatch of the ticket this was. */
  attempt?: number;
  tries?: number;
  /** `local` only: the resolved `.scratch/<slug>/issues/NN-*.md` path. */
  ticketFile?: string;
};

/** Whose work it is: a ticket's attempt, or a review of a PR. */
export type Owner = { ticket: number } | { review: number };

export type SaveCtx = { shared: string; disclaimer: string } & ({ tracker: "github" } | { tracker: "local"; queue: LocalQueue });

/** Where the ticket files are, this repo's needs-info label, and the push of the shared branch. */
export type LocalQueue = { issues: string; needsInfo: string; publish: () => Promise<void> };

const subject = (owner: Owner): string => ("ticket" in owner ? `ticket ${owner.ticket}` : `the review of PR #${owner.review}`);

/**
 * Pure so it can be checked without git. On `local` the subject names the ticket
 * by `NN` and the body points at the file, since a bare `#NN` would link to an
 * unrelated GitHub issue.
 */
export function bailOutMessage(ctx: SaveCtx, owner: Owner, save: Save): string {
  if ("review" in owner) {
    return [
      `Save unfinished review work for PR #${owner.review}`,
      "",
      `The review of PR #${owner.review} did not finish: ${save.reason}`,
      "The to-done loop saved the review's unfinished work here.",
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

const firstFree = (taken: Set<number>): number => {
  let k = 1;
  while (taken.has(k)) k++;
  return k;
};

/** The first free `<shared>.wip-<ticket>-<k>` slot, k from 1. */
export function nextWipSlot(shared: string, ticket: number): string {
  const taken = new Set(wipSlots(shared).filter((s) => s.ticket === ticket).map((s) => s.k));
  return wipSlot(shared, ticket, firstFree(taken));
}

/** The first free `<shared>.review-<k>` slot, k from 1. */
export function nextReviewSlot(shared: string): string {
  return reviewSlot(shared, firstFree(new Set(reviewSlots(shared))));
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
  git(`ls-tree --full-tree ${quote(commit)} -- ${quote(pathspec)}`)
    .split("\n")
    .flatMap((line) => {
      const m = line.match(/^(\d+) blob ([0-9a-f]+)\t(.+)$/);
      return m ? [{ mode: m[1]!, id: m[2]!, path: m[3]! }] : [];
    });

/**
 * Lifecycle invariant 9, on the local tracker: when the attempt's ticket file
 * says needs-info, commits that one file to the shared branch and publishes it.
 * Only over the version the attempt started from: a later edit there stands.
 * A failure throws with the attempt still on its branch, so the next save
 * records it, even if the shared branch is reset meanwhile.
 */
async function recordHandBack(ctx: SaveCtx, branch: string, ticket: number): Promise<void> {
  if (ctx.tracker !== "local") return;
  const { issues, needsInfo, publish } = ctx.queue;
  const attempt = `refs/heads/${branch}`;
  const shared = `refs/heads/${ctx.shared}`;
  try {
    const start = git(`merge-base ${quote(shared)} ${quote(attempt)}`);
    const before = treeEntries(start, `${issues}/`).find((e) => ticketNumber(e.path) === ticket);
    if (!before) return;
    const after = treeEntries(attempt, before.path)[0];
    if (!after || after.id === before.id || treeEntries(shared, before.path)[0]?.id !== before.id) return;
    if (ticketStatus(git(`cat-file blob ${after.id}`)) !== needsInfo) return;
    const text = [
      `[Chore] Hand back ticket ${ticketNn(before.path)}`,
      "",
      "The attempt's status and note only; its code is not on this branch.",
      "",
      ctx.disclaimer,
    ].join("\n");
    commitOnto(ctx.shared, text, (staged) => staged(`update-index --cacheinfo ${quote(`${after.mode},${after.id},${after.path}`)}`));
    await publish();
  } catch (e) {
    throw new IncompleteError(`could not record ticket ${ticket}'s hand-back on ${ctx.shared}: ${message(e)}; its work is left on ${branch} for recovery`);
  }
}

/**
 * Snapshots the worktree, records a hand-back, then parks a work-carrying
 * branch in its own free slot and drops an empty one. In that order, so
 * whatever fails leaves the attempt where the next save finds it.
 * Returns the slot it parked in, or undefined when there was nothing to keep.
 */
export async function saveBailOut(ctx: SaveCtx, branch: string, owner: Owner, save: Save): Promise<string | undefined> {
  snapshotBailOut(ctx, branch, owner, save);
  if ("ticket" in owner && branchExists(branch)) await recordHandBack(ctx, branch, owner.ticket);
  // Before the drop-or-park: worktreeFor resolves by branch name, so one still
  // attached here would follow the ref to the slot.
  removeWorktreeFor(branch);
  if (!branchExists(branch)) return undefined;

  // No commits beyond the shared tip means an empty attempt; dropping it keeps
  // it from burying an earlier attempt's slot.
  // Full ref names: a same-named tag must never stand in for a branch.
  if (Number(git(`rev-list --count ${quote(`refs/heads/${ctx.shared}`)}..${quote(`refs/heads/${branch}`)}`)) === 0) {
    git(`update-ref -d refs/heads/${branch}`);
    return undefined;
  }

  const slot = "ticket" in owner ? nextWipSlot(ctx.shared, owner.ticket) : nextReviewSlot(ctx.shared);
  try {
    // Empty old-value: update-ref refuses to overwrite, so a slot is never lost.
    git(`update-ref refs/heads/${slot} ${git(`rev-parse ${quote(`refs/heads/${branch}`)}`)} ""`);
  } catch (e) {
    // Thrown, not logged: a later dispatch's recut would drop the branch.
    throw new IncompleteError(
      `could not save ${subject(owner)} as ${slot}: ${message(e)}; ` +
        `its work is left on ${branch} for recovery`,
    );
  }
  try {
    git(`update-ref -d refs/heads/${branch}`);
  } catch (e) {
    // Thrown: sandcastle would reuse the branch for the next attempt.
    throw new IncompleteError(`saved ${subject(owner)} as ${slot}, but could not drop ${branch}: ${message(e)}`);
  }
  return slot;
}

/** Saves whatever an earlier attempt left on a ticket's branch, then drops the branch's stray remote-tracking ref. */
export async function clearTicket(ctx: SaveCtx, branch: string, ticket: number): Promise<void> {
  const slot = await saveBailOut(ctx, branch, { ticket }, { reason: "an earlier attempt stopped before saving its work" });
  if (slot) console.error(`   kept ticket ${ticket}'s earlier attempt as ${slot}`);
  // `git worktree add` resolves through refs/remotes/origin/<branch> when the
  // local head is gone, recutting the ticket from whatever was published.
  const remote = `refs/remotes/origin/${branch}`;
  try {
    git(`show-ref --verify --quiet ${remote}`);
    git(`update-ref -d ${remote}`);
  } catch {
    /* no stray ref */
  }
}

/** Saves whatever an earlier review left on the review branch. */
export async function clearReview(ctx: SaveCtx, branch: string, pr: number, reason = "an earlier review stopped before saving its work"): Promise<void> {
  const slot = await saveBailOut(ctx, branch, { review: pr }, { reason });
  if (slot) console.error(`   kept the review's unfinished work as ${slot}`);
}

export type StuckBranch = {
  ticket: number;
  /** The ticket's highest local slot. */
  slot: string;
  /** The unnumbered remote name it is published to. */
  remote: string;
};

/** Every ticket with local slots, in order, each ticket's slots lowest first. */
function savedAttempts(shared: string): { ticket: number; slots: string[] }[] {
  const byTicket = new Map<number, string[]>();
  for (const { branch, ticket } of wipSlots(shared).sort((a, b) => a.ticket - b.ticket || a.k - b.k)) {
    byTicket.set(ticket, [...(byTicket.get(ticket) ?? []), branch]);
  }
  return [...byTicket].map(([ticket, slots]) => ({ ticket, slots }));
}

/** Each open ticket's highest slot; the loop never merges a slot. */
export function stuckTickets(
  shared: string,
  isClosed: (ticket: number) => boolean,
): StuckBranch[] {
  return savedAttempts(shared)
    .filter(({ ticket }) => !isClosed(ticket))
    .map(({ ticket, slots }) => ({ ticket, slot: slots.at(-1)!, remote: wipBranch(shared, ticket) }));
}

/** The sha a slot was saved at: its reflog's oldest entry, or its tip when it has no reflog. */
function savedSha(slot: string): string {
  const ref = quote(`refs/heads/${slot}`);
  return git(`log -g --format=%H ${ref} --`).split("\n").at(-1) || git(`rev-parse ${ref}`);
}

/** Deletes local copies, naming each one's sha so it can be restored. One that changed since it was saved stays; git refuses one that is checked out. */
function dropCopies(slots: string[]): void {
  for (const slot of slots) {
    try {
      const tip = git(`rev-parse ${quote(`refs/heads/${slot}`)}`);
      if (tip !== savedSha(slot)) {
        console.error(`   kept ${slot}: it has changed since the loop saved it`);
        continue;
      }
      git(`branch -D ${quote(slot)}`);
      console.error(`   deleted ${slot} (was ${tip})`);
    } catch (e) {
      console.error(`   kept ${slot}: could not delete it: ${message(e)}`);
    }
  }
}

/**
 * Lifecycle invariant 10, for a closed ticket: deletes its remote copy, only
 * while that is one of `slots` as saved, then the slots. While the remote copy is not
 * known to be gone, they all stay, and a later run tries again.
 */
function dropTicketCopies(shared: string, ticket: number, slots: string[]): void {
  const branch = wipBranch(shared, ticket);
  const keep = (why: string): void => console.error(`   kept ${slots.join(", ")}: ticket ${ticket} is closed, but ${why}`);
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
  dropCopies(slots);
}

/** Names each closed ticket's remote copy that stays because this machine saved none of its attempts. */
function nameForeignCopies(shared: string, saved: Set<number>, isClosed: (ticket: number) => boolean): void {
  for (const ticket of remoteWips(shared)) {
    if (saved.has(ticket)) continue;
    try {
      if (!isClosed(ticket)) continue;
    } catch {
      continue; // anyone can push such a name: one that is no readable ticket must not stop the run
    }
    console.error(`   kept ${wipBranch(shared, ticket)} on origin: ticket ${ticket} is closed, but this machine saved none of its attempts`);
  }
}

/** Lifecycle invariant 10, at hand-over: deletes what the spec's reviews saved. */
export function dropReviewCopies(shared: string): void {
  dropCopies(reviewSlots(shared).sort((a, b) => a - b).map((k) => reviewSlot(shared, k)));
}

/**
 * Force-pushes each stuck ticket's highest slot to the unnumbered
 * `<shared>.wip-<ticket>` (safe: the numbered slots stay local), then deletes
 * the copies of every closed ticket. Returns what it published. A failed push
 * throws, so the PR never lists fewer stuck tickets than there are; rerunning
 * is safe.
 */
export function publishStuckBranches(
  shared: string,
  isClosed: (ticket: number) => boolean,
): StuckBranch[] {
  const saved = savedAttempts(shared);
  const closed = saved.filter(({ ticket }) => isClosed(ticket));
  const stuck = stuckTickets(shared, (ticket) => closed.some((c) => c.ticket === ticket));
  for (const { slot, remote } of stuck) {
    git(`push --force origin refs/heads/${slot}:refs/heads/${remote}`);
  }
  for (const { ticket, slots } of closed) dropTicketCopies(shared, ticket, slots);
  nameForeignCopies(shared, new Set(saved.map((s) => s.ticket)), isClosed);
  return stuck;
}
