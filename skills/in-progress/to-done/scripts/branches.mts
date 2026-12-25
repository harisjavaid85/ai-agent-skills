import { existsSync, lstatSync, mkdtempSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { explain, git, gitIn, message, quote, said, sh, shInput, word } from "./git.mts";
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

/** One record of `git worktree list --porcelain`. */
export type Worktree = { path: string; branch?: string; detached: boolean; bare: boolean; prunable: boolean };

const WORKTREE_KEYS = new Set(["worktree", "HEAD", "branch", "detached", "bare", "locked", "prunable"]);

/**
 * The records of a `git worktree list --porcelain` listing, by their keys. A
 * record that does not parse (a path holding a newline, which only `-z` can
 * carry) is unreadable, never no checkout.
 */
export function parseWorktrees(listing: string): { records: Worktree[]; unreadable: string[] } {
  const records: Worktree[] = [];
  const unreadable: string[] = [];
  for (const text of listing.split(/\n\n+/).filter((t) => t.trim())) {
    const record: Worktree = { path: "", detached: false, bare: false, prunable: false };
    const fields = text.split("\n");
    const ok = fields.every((field, i) => {
      const [key, value] = [field.split(" ", 1)[0]!, field.slice(field.indexOf(" ") + 1)];
      if (!WORKTREE_KEYS.has(key) || (key === "worktree") !== (i === 0)) return false;
      if (key === "worktree") record.path = value;
      if (key === "branch") record.branch = value;
      if (key === "detached") record.detached = true;
      if (key === "bare") record.bare = true;
      if (key === "prunable") record.prunable = true;
      return true;
    });
    if (ok && record.path.startsWith("/")) records.push(record);
    else unreadable.push(`the worktree record that starts ${JSON.stringify(fields[0])}`);
  }
  return { records, unreadable };
}

/**
 * The checkouts of a branch: `holders`, on it, and `rebasing`, detached by a
 * rebase of it, which git still counts as holding it. Without `-z`, which git
 * 2.32, the oldest the skill supports, lacks. A folder that is gone (prunable)
 * holds nothing; a record or rebase state that cannot be read is in `unreadable`.
 */
export function checkoutsOf(branch: string): { holders: string[]; rebasing: string[]; unreadable: string[] } {
  const ref = `refs/heads/${branch}`;
  const { records, unreadable } = parseWorktrees(git("worktree list --porcelain"));
  const holders: string[] = [];
  const rebasing: string[] = [];
  for (const wt of records) {
    if (wt.prunable || wt.bare) continue;
    if (wt.branch === ref) holders.push(wt.path);
    if (!wt.detached) continue;
    try {
      const rebased = ["rebase-merge/head-name", "rebase-apply/head-name"].some((name) => {
        const file = gitIn(wt.path, ["rev-parse", "--path-format=absolute", "--git-path", name]);
        return existsSync(file) && readFileSync(file, "utf8").trim() === ref;
      });
      if (rebased) rebasing.push(wt.path);
    } catch (e) {
      unreadable.push(`the rebase state of ${wt.path}: ${explain(e)}`);
    }
  }
  return { holders, rebasing, unreadable };
}

/** Where a move's lines about checkouts go: RunStatus.attend, through a closure. */
export type Report = (line: string, key?: string) => void;
/** A checkout taken off the branch in step 1, at the commit it showed, and what step 3 staged there. */
type Holder = { wt: string; c: string; staged: { mode: string; blob: string; path: string }[] };

const short = (id: string): string => id.slice(0, 12);
const oneLine = (s: string): string => s.split("\n").map((l) => l.trim()).filter(Boolean).join(" ");
const failed = (e: unknown): number | undefined => (e as { status?: number }).status;

/** The ref a checkout's HEAD names, undefined when it is detached. */
function symbolicHead(wt: string): string | undefined {
  try {
    return gitIn(wt, ["symbolic-ref", "-q", "HEAD"]);
  } catch (e) {
    if (failed(e) === 1) return undefined;
    throw e;
  }
}

/**
 * loop.mts rule 8: moves the shared branch as moveBranch does, and every
 * checkout of it with it, in five steps: 1 detach each checkout at the commit
 * it shows; 2 move the branch; 3 stage the untracked files the move adds that
 * the switch would only confirm; 4 switch each checkout back onto the branch;
 * 5 report each one left off it, and each rebasing one. A checkout git cannot switch without losing an edit, a staged change
 * or a file, or that changes meanwhile, keeps its files and index, is left
 * detached at the commit it shows, and is reported with the way back. After the
 * move, no checkout's error is the move's: each is caught and reported.
 * `at` runs before each step, with the checkout it acts on ("" for the move), for tests.
 */
export function moveShared(branch: string, to: string, from: string | undefined, report: Report, at: (step: 1 | 2 | 3 | 4, worktree: string) => void = () => {}): boolean {
  const ref = `refs/heads/${branch}`;
  const key = (wt: string): string => `checkout ${wt}`;
  const back = (wt: string): string => `git -C ${quote(wt)} switch --no-overwrite-ignore --ignore-other-worktrees ${word(branch)}`;
  const lagging = "it lags the branch from now on: do not commit there, make a new checkout";
  const lags = `if it holds ${branch}, ${lagging}`;

  let found: ReturnType<typeof checkoutsOf> = { holders: [], rebasing: [], unreadable: [] };
  try {
    found = checkoutsOf(branch);
  } catch (e) {
    report(`   could not list this repository's checkouts: ${explain(e)}; ${lags}`, "checkouts");
  }
  for (const record of found.unreadable) report(`   could not read ${record}; ${lags}`, key(record));

  /** Still detached at the commit step 1 left it at: a branch switched to at that commit is the user's. */
  const ours = (h: Holder): boolean => symbolicHead(h.wt) === undefined && gitIn(h.wt, ["rev-parse", "HEAD"]) === h.c;
  /** Step 3's entries, while the index still holds each as staged. */
  const stagedStill = (h: Holder): boolean => {
    if (h.staged.length === 0) return true;
    const listed = gitIn(h.wt, ["--literal-pathspecs", "ls-files", "-s", "-z", "--", ...h.staged.map((s) => s.path)], { trim: false }).split("\0").filter(Boolean);
    return h.staged.every((s) => listed.includes(`${s.mode} ${s.blob} 0\t${s.path}`));
  };
  const loopStaged = (h: Holder): string => `the files the loop staged there to follow (${h.staged.map((s) => JSON.stringify(s.path)).join(", ")})`;

  /** Step 5 for a checkout that changed while the loop moved the branch: left as it is. */
  const changed = (h: Holder): void => {
    let now: string;
    const name = symbolicHead(h.wt);
    if (name !== undefined) now = `it is on ${name.replace(/^refs\/heads\//, "")} now`;
    else {
      const shows = gitIn(h.wt, ["rev-parse", "HEAD"]);
      now = isAncestor(h.c, shows)
        ? `it has ${short(shows)}, committed there off ${branch}: bring that onto the branch, for example with git cherry-pick ${shows} after ${back(h.wt)}`
        : `it is at ${short(shows)} now`;
    }
    const staged = h.staged.length === 0 ? "" : `; ${loopStaged(h)} ${stagedStill(h) ? "are still in its index" : "have changed in its index since"}`;
    report(`   left the checkout at ${h.wt} as it is: it changed while the loop moved ${branch}, and ${now}${staged}`, key(h.wt));
  };

  /** Step 3: stages the untracked files the move adds that the switch would only confirm, so they do not block it. */
  const stage = (h: Holder, target: string): void => {
    const raw = gitIn(h.wt, ["diff-tree", "-r", "-z", "--no-renames", "--diff-filter=A", h.c, target], { trim: false }).split("\0");
    const candidates: Holder["staged"] = [];
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const [, mode, , blob] = raw[i]!.slice(1).split(" ");
      const p = raw[i + 1]!;
      let st: ReturnType<typeof lstatSync> | undefined;
      try {
        st = lstatSync(path.join(h.wt, p));
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === "ENOENT" || code === "ENOTDIR") continue;
        throw e;
      }
      const here = st.isSymbolicLink()
        ? { mode: "120000", blob: gitIn(h.wt, ["hash-object", "--stdin"], { input: readlinkSync(path.join(h.wt, p)) }) }
        : st.isFile()
          ? { mode: st.mode & 0o100 ? "100755" : "100644", blob: gitIn(h.wt, ["hash-object", "--", p]) }
          : undefined;
      if (here?.mode !== mode || here.blob !== blob) continue;
      try {
        gitIn(h.wt, ["--literal-pathspecs", "ls-files", "--error-unmatch", "--", p]);
        continue; // in the index already: the switch decides
      } catch (e) {
        if (failed(e) !== 1) throw e;
      }
      candidates.push({ mode: mode!, blob: blob!, path: p });
    }
    if (candidates.length === 0) return;
    gitIn(h.wt, ["--literal-pathspecs", "add", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"], { input: candidates.map((s) => s.path).join("\0") });
    h.staged = candidates;
  };

  /** Step 4: the switch, retried while another git holds the index. Undefined once on the branch. */
  const switchOnto = (h: Holder): { changed: true } | { refused: string } | undefined => {
    const until = Date.now() + 3000;
    for (;;) {
      if (!ours(h)) return { changed: true };
      try {
        gitIn(h.wt, ["-c", "core.hooksPath=/dev/null", "switch", "--quiet", "--no-guess", "--no-overwrite-ignore", "--ignore-other-worktrees", branch]);
        return undefined;
      } catch (e) {
        if (!/index\.lock/.test(said(e)) || Date.now() >= until) return { refused: oneLine(explain(e)) };
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
      }
    }
  };

  /** Steps 3 to 5 for one checkout, from its commit to `target`. Every error is this checkout's. */
  const follow = (h: Holder, target: string): void => {
    let why: string;
    try {
      if (!ours(h)) return changed(h);
      at(3, h.wt);
      stage(h, target);
      at(4, h.wt);
      const result = switchOnto(h);
      if (result === undefined) return;
      if ("changed" in result) return changed(h);
      why = result.refused;
    } catch (e) {
      why = oneLine(explain(e));
    }
    let undo = "";
    if (h.staged.length > 0) {
      try {
        if (!ours(h) || !stagedStill(h)) undo = `; ${loopStaged(h)} changed since and stay in its index as they are`;
        else gitIn(h.wt, ["--literal-pathspecs", "rm", "--cached", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"], { input: h.staged.map((s) => s.path).join("\0") });
      } catch (e) {
        undo = `; ${loopStaged(h)} could not be unstaged: ${oneLine(explain(e))}`;
      }
    }
    const kept = undo ? "" : ", its files and index as they were,";
    report(`   left the checkout at ${h.wt} detached at ${short(h.c)}${kept} when ${branch} moved to ${short(target)}: ${why.replace(/\.+$/, "")}${undo}. Once that is settled, go back with: ${back(h.wt)}`, key(h.wt));
  };

  // Step 1: each holder off the branch at the commit it shows, while it still shows the branch.
  const detached: Holder[] = [];
  for (const wt of found.holders) {
    let c: string | undefined;
    try {
      at(1, wt);
      if (symbolicHead(wt) !== ref) continue;
      c = gitIn(wt, ["rev-parse", "--verify", "HEAD"]);
      gitIn(wt, ["update-ref", "--no-deref", "HEAD", c, c]);
      detached.push({ wt, c, staged: [] });
    } catch (e) {
      // A commit made meanwhile is the user's, and the move refuses for it; any other failure leaves this one behind.
      try {
        if (symbolicHead(wt) === ref && (c === undefined || gitIn(wt, ["rev-parse", "HEAD"]) === c)) report(`   could not take the checkout at ${wt} off ${branch} to move it with the branch: ${oneLine(explain(e))}; ${lagging}`, key(wt));
      } catch {
        report(`   could not read the checkout at ${wt}: ${oneLine(explain(e))}; ${lags}`, key(wt));
      }
    }
  }

  // Step 2, and when it does not move the branch, each holder back as the branch now is.
  const putBack = (): void => {
    for (const h of detached) {
      try {
        if (!ours(h)) changed(h);
        else {
          const now = tipOf(branch);
          if (now === h.c) gitIn(h.wt, ["symbolic-ref", "HEAD", ref]);
          else if (now === undefined) report(`   left the checkout at ${h.wt} detached at ${short(h.c)}: ${branch} was deleted while the loop moved it`, key(h.wt));
          else follow(h, now);
        }
      } catch (e) {
        report(`   left the checkout at ${h.wt} detached at ${short(h.c)}: ${oneLine(explain(e))}. Go back with: ${back(h.wt)}`, key(h.wt));
      }
    }
  };
  let moved: boolean;
  try {
    at(2, "");
    moved = moveBranch(branch, to, from);
  } catch (e) {
    putBack();
    throw e;
  }
  if (!moved) {
    putBack();
    return false;
  }
  for (const h of detached) follow(h, to);
  // Step 5 for a rebase of the branch: it cannot follow.
  for (const wt of found.rebasing) {
    report(`   a rebase of ${branch} is in progress at ${wt}, and the loop moved the branch to ${short(to)} meanwhile: git rebase --abort would move ${branch} back past the loop's work, and git rebase --continue cannot update it, leaving the rebased commits detached there; bring them onto ${branch} by hand`, key(wt));
  }
  return true;
}

/**
 * Commits onto the shared branch at `tip` by plumbing, with a private index
 * that starts as the tip's tree, then moves it and its checkouts (moveShared).
 * `stage` runs git commands against that index. False when the branch has left `tip`.
 */
export function commitOnto(branch: string, tip: string, commitMessage: string, stage: (staged: (args: string) => string) => void, report: Report): boolean {
  const dir = mkdtempSync(path.join(tmpdir(), "to-done-index-"));
  const staged = (args: string): string => sh(`GIT_INDEX_FILE=${quote(path.join(dir, "index"))} git ${args}`);
  try {
    staged(`read-tree ${tip}`);
    stage(staged);
    const commit = shInput(`git commit-tree ${staged("write-tree")} -p ${tip} -F -`, commitMessage);
    return moveShared(branch, commit, tip, report);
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
