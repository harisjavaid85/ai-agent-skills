import { git, message, quote, sh, shInput } from "./git.mts";
import { branchExists, removeWorktreeFor, reviewSlot, reviewSlots, wipBranch, wipSlot, wipSlots, worktreeFor } from "./branches.mts";
import { IncompleteError } from "./failures.mts";

// ---------------------------------------------------------------------------
// Saving unfinished work. This is the only path that removes a ticket's or a
// review's branch or worktree, and it saves first: a work-carrying attempt
// parks in its own local slot (never overwritten), `<shared>.wip-<N>-<k>` for
// a ticket and `<shared>.review-<k>` for a review; at finalize each open
// ticket's highest slot is published once to the unnumbered `<shared>.wip-<N>`.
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

export type SaveCtx = {
  tracker: "github" | "local";
  shared: string;
  disclaimer: string;
};

const subject = (owner: Owner): string => ("ticket" in owner ? `ticket ${owner.ticket}` : `the review of PR #${owner.review}`);

function ticketNn(ticketFile: string | undefined, ticket: number): string {
  return ticketFile?.match(/(\d+)[^/]*\.md$/)?.[1] ?? String(ticket);
}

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
  const ref = ctx.tracker === "github" ? `#${ticket}` : `ticket ${ticketNn(save.ticketFile, ticket)}`;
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

/**
 * Snapshots the worktree, then parks a work-carrying branch in its own free
 * slot and drops an empty one. The snapshot runs first, so its throw on a
 * failed commit escapes before the worktree is removed or a branch dropped.
 * Returns the slot it parked in, or undefined when there was nothing to keep.
 */
export function saveBailOut(ctx: SaveCtx, branch: string, owner: Owner, save: Save): string | undefined {
  snapshotBailOut(ctx, branch, owner, save);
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
export function clearTicket(ctx: SaveCtx, branch: string, ticket: number): void {
  const slot = saveBailOut(ctx, branch, { ticket }, { reason: "an earlier attempt stopped before saving its work" });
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
export function clearReview(ctx: SaveCtx, branch: string, pr: number, reason = "an earlier review stopped before saving its work"): void {
  const slot = saveBailOut(ctx, branch, { review: pr }, { reason });
  if (slot) console.error(`   kept the review's unfinished work as ${slot}`);
}

export type StuckBranch = {
  ticket: number;
  /** The ticket's highest local slot. */
  slot: string;
  /** The unnumbered remote name it is published to. */
  remote: string;
};

/** Each open ticket's highest slot; the loop never merges or deletes a slot. */
export function stuckTickets(
  shared: string,
  isClosed: (ticket: number) => boolean,
): StuckBranch[] {
  const byTicket = new Map<number, { k: number; slot: string }[]>();
  for (const { branch, ticket, k } of wipSlots(shared)) {
    if (!byTicket.has(ticket)) byTicket.set(ticket, []);
    byTicket.get(ticket)!.push({ k, slot: branch });
  }

  const stuck: StuckBranch[] = [];
  for (const [ticket, slots] of [...byTicket].sort((a, b) => a[0] - b[0])) {
    if (isClosed(ticket)) continue;
    const highest = [...slots].sort((a, b) => a.k - b.k).at(-1)!.slot;
    stuck.push({ ticket, slot: highest, remote: wipBranch(shared, ticket) });
  }
  return stuck;
}

/**
 * Force-pushes each stuck ticket's highest slot to the unnumbered
 * `<shared>.wip-<ticket>` (safe: the numbered slots stay local). Returns the
 * remote names for the PR. A failed push throws, so the PR never lists fewer
 * stuck tickets than there are; rerunning is safe.
 */
export function publishStuckBranches(
  shared: string,
  isClosed: (ticket: number) => boolean,
): string[] {
  const stuck = stuckTickets(shared, isClosed);
  for (const { slot, remote } of stuck) {
    git(`push --force origin refs/heads/${slot}:refs/heads/${remote}`);
  }
  return stuck.map((s) => s.remote);
}
