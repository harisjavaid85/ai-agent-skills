import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { git, gitIn, message, quote, said, sh, shInput, word } from "./git.mts";
import { IncompleteError } from "./failures.mts";

// The names a spec owns, and the branch, ref, and worktree queries shared by
// the loop's branch lifecycle and the save subsystem. The shared branch is
// passed in, not read from module scope, so these run against any repo a test
// points them at.

/** A spec slug: lowercase letters, digits and single hyphens. No slug holds `.`, which starts every name derived from one. */
export const isSlug = (s: string): boolean => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s);

/** Every name the loop gives a spec's branches: shared, ticket, recovery slot and published recovery branch, review and review slot. */
export const specBranchPattern = (slug: string): RegExp =>
  new RegExp(`^agent/${slug}(\\.(\\d+|wip-\\d+(-\\d+)?|review(-\\d+)?))?$`);

/**
 * A spec's names continue its slug with `.`, which no slug holds, so no spec's
 * names reach into another's. `.<N>` is the ticket branch, recut locally and
 * never pushed; `.wip-<N>-<k>` and `.wip-<N>` are the local slots and the one
 * remote branch a bail-out saves, `.review` and `.review-<k>` the branch and
 * slots of the sessions about the whole branch. They stay disjoint because `<N>` is digits.
 */
export const ticketBranch = (shared: string, ticket: number): string => `${shared}.${ticket}`;
export const wipBranch = (shared: string, ticket: number): string => `${shared}.wip-${ticket}`;
export const wipSlot = (shared: string, ticket: number, k: number): string => `${wipBranch(shared, ticket)}-${k}`;
export const reviewBranch = (shared: string): string => `${shared}.review`;
export const reviewSlot = (shared: string, k: number): string => `${reviewBranch(shared)}-${k}`;

/** The local recovery slots of a spec, parsed. */
export function wipSlots(shared: string): { branch: string; ticket: number; k: number }[] {
  const prefix = `${shared}.wip-`;
  return localBranches(`${prefix}*`).flatMap((branch) => {
    const m = branch.slice(prefix.length).match(/^(\d+)-(\d+)$/);
    return m ? [{ branch, ticket: Number(m[1]), k: Number(m[2]) }] : [];
  });
}

/** The tickets that have a local ticket branch, in order. */
export function ticketBranches(shared: string): number[] {
  const prefix = `${shared}.`;
  return localBranches(`${prefix}*`)
    .map((b) => b.slice(prefix.length))
    .filter((n) => /^\d+$/.test(n))
    .map(Number)
    .sort((a, b) => a - b);
}

/** The numbers of a spec's local review slots. */
export function reviewSlots(shared: string): number[] {
  const prefix = `${reviewBranch(shared)}-`;
  return localBranches(`${prefix}*`)
    .map((b) => b.slice(prefix.length))
    .filter((k) => /^\d+$/.test(k))
    .map(Number);
}

/**
 * Tags named like one of the spec's branches: git reads a short name as the
 * tag before the branch, and sandcastle checks a branch out by its short
 * name. Returns the refusal items.
 */
export function namespaceTags(target: string, slug: string): string[] {
  const owned = specBranchPattern(slug);
  return gitIn(target, ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/tags/agent/"])
    .split("\n")
    .filter((tag) => owned.test(tag))
    .map((tag) => `tag ${tag} has the name of a branch of spec ${slug}, which git and sandcastle would read in its place; rename it, or delete it: git tag -d ${word(tag)}`);
}

/** A yes-or-no question to git: exit 1 is its "no"; any other failure throws, so it never passes for one. */
function ask(question: string): boolean {
  try {
    git(question);
    return true;
  } catch (e) {
    if ((e as { status?: number }).status === 1) return false;
    throw e;
  }
}

export const refExists = (ref: string): boolean => ask(`show-ref --verify --quiet ${quote(ref)}`);

/** Whether `a` is an ancestor of `b`, each a full ref or a commit id. No when either is absent; throws when git cannot read a commit it needs. */
export function isAncestor(a: string, b: string): boolean {
  try {
    return ask(`merge-base --is-ancestor ${quote(a)} ${quote(b)}`);
  } catch (e) {
    // Git exits 128 for an absent side as for an unreadable one. Both are asked: an absent one does not excuse the other.
    const exists = [a, b].map((rev) => (!rev.startsWith("refs/") || refExists(rev)) && ask(`rev-parse --verify --quiet ${quote(`${rev}^{commit}`)}`));
    if (exists.includes(false)) return false;
    throw e;
  }
}

export function branchExists(branch: string): boolean {
  return refExists(`refs/heads/${branch}`);
}

/** The worktree holding a branch, compared by name exactly. A failed listing throws: it is not "no worktree". */
export function worktreeFor(branch: string): string | undefined {
  const listing = git("worktree list --porcelain");
  for (const record of listing.split(/\n\s*\n/)) {
    const fields = record.split("\n");
    if (fields.includes(`branch refs/heads/${branch}`)) {
      return fields.find((f) => f.startsWith("worktree "))?.slice("worktree ".length);
    }
  }
  return undefined;
}

/** Removes a branch's worktree; throws when it stays registered, so its branch is never dropped from under it. */
export function removeWorktreeFor(branch: string): void {
  const worktree = worktreeFor(branch);
  if (worktree) {
    try {
      git(`worktree remove --force ${quote(worktree)}`);
    } catch (e) {
      throw new IncompleteError(`could not remove the worktree at ${worktree}: ${message(e)}; its branch ${branch} is left as it is`);
    }
  }
  try {
    git("worktree prune");
  } catch {
    /* pruning is opportunistic */
  }
}

/** The commit a branch is at, undefined when it does not exist. */
export const tipOf = (branch: string): string | undefined => (branchExists(branch) ? git(`rev-parse ${quote(`refs/heads/${branch}`)}`) : undefined);

/**
 * Moves a branch from the commit the caller decided on (undefined: it does not
 * exist) to another, or deletes it (`to` undefined). False, with nothing done,
 * when it is no longer there: a commit made in between is never lost.
 */
export function moveBranch(branch: string, to: string | undefined, from: string | undefined): boolean {
  const ref = quote(`refs/heads/${branch}`);
  try {
    git(to === undefined ? `update-ref -d ${ref} ${from}` : `update-ref ${ref} ${to} "${from ?? ""}"`);
    return true;
  } catch (e) {
    if (tipOf(branch) !== from) return false;
    throw e;
  }
}

/**
 * Commits onto a branch at `tip` by plumbing, not a checkout, so no working
 * tree or index moves. `stage` runs git commands against a private index that
 * starts as the tip's tree. False when the branch has left `tip` (moveBranch).
 */
export function commitOnto(branch: string, tip: string, commitMessage: string, stage: (staged: (args: string) => string) => void): boolean {
  const dir = mkdtempSync(path.join(tmpdir(), "to-done-index-"));
  const staged = (args: string): string => sh(`GIT_INDEX_FILE=${quote(path.join(dir, "index"))} git ${args}`);
  try {
    staged(`read-tree ${tip}`);
    stage(staged);
    const commit = shInput(`git commit-tree ${staged("write-tree")} -p ${tip} -F -`, commitMessage);
    return moveBranch(branch, commit, tip);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Shell text, not the URL: a push URL can carry a credential, and commands end up in logs.
export const PUSH_URL = '"$(git remote get-url --push origin)"';
export type RemoteBranch = { state: "absent" } | { state: "unreadable"; why: string } | { state: "present"; tip: string };

/** A branch as origin's push URL has it. ls-remote exits 2 only when the ref is absent; any other failure is unreadable. */
export function remoteTip(branch: string): RemoteBranch {
  let out: string;
  try {
    out = git(`ls-remote --exit-code ${PUSH_URL} ${quote(`refs/heads/${branch}`)}`);
  } catch (e) {
    return (e as { status?: number }).status === 2 ? { state: "absent" } : { state: "unreadable", why: said(e) };
  }
  const tip = out.match(/^([0-9a-f]{40,64})\s/)?.[1];
  return tip ? { state: "present", tip } : { state: "unreadable", why: out };
}

/** The tickets that have a published recovery branch at origin's push URL, in order, and the commit each is at. */
export function remoteWips(shared: string): Map<number, string> {
  const prefix = `refs/heads/${shared}.wip-`;
  const wips = git(`ls-remote ${PUSH_URL} ${quote(`${prefix}*`)}`)
    .split("\n")
    .map((line) => line.split("\t") as [string, string?])
    .filter(([, ref]) => ref?.startsWith(prefix) && /^\d+$/.test(ref.slice(prefix.length)))
    .map(([tip, ref]) => [Number(ref!.slice(prefix.length)), tip] as const);
  return new Map(wips.sort((a, b) => a[0] - b[0]));
}

/** Local branches matching a glob, by short name. */
export function localBranches(glob: string): string[] {
  return git(`for-each-ref --format='%(refname:lstrip=2)' ${quote(`refs/heads/${glob}`)}`).split("\n").filter(Boolean);
}
