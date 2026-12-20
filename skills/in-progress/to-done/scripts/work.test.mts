// A spec owns its names, and no removal loses work.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { branchExists, worktreeFor } from "./branches.mts";
import { IncompleteError } from "./failures.mts";
import { clearTicket, saveBailOut, type SaveCtx } from "./save.mts";
import { REGISTRY } from "./tools.mts";

// The run's command-line git config, as every git call of a run sees it.
Object.assign(process.env, REGISTRY.find((t) => t.name === "git")!.config("/nonexistent-run"));

const cwd0 = process.cwd();
const trash: string[] = [];
after(() => {
  process.chdir(cwd0);
  trash.forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const tmp = (prefix: string): string => {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  trash.push(d);
  return d;
};
const G = (dir: string, ...args: string[]): string =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 }).trim();
const ctx = (shared: string): SaveCtx => ({ tracker: "github", shared, disclaimer: "_d_" });

/** A repo with a bare origin and the shared branches of each slug, in a directory whose path holds a space. */
function repo(...slugs: string[]): string {
  const r = path.join(tmp("to-done work-"), "target repo");
  mkdirSync(r);
  G(r, "init", "-q", "-b", "main");
  G(r, "config", "user.email", "t@example.com");
  G(r, "config", "user.name", "T");
  writeFileSync(path.join(r, "seed.txt"), "seed\n");
  G(r, "add", "-A");
  G(r, "commit", "-q", "-m", "seed");
  for (const s of slugs) G(r, "branch", `agent/${s}`);
  process.chdir(r);
  return r;
}
const worktree = (r: string, branch: string, base: string): string => {
  const wt = path.join(tmp("to-done wt-"), "w");
  G(r, "worktree", "add", "-q", wt, "-b", branch, base);
  return wt;
};
const commit = (wt: string, file: string): string => {
  writeFileSync(path.join(wt, file), file + "\n");
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", file);
  return G(wt, "rev-parse", "HEAD");
};

test("clearing spec api's ticket 2 touches nothing of spec api-2", () => {
  const r = repo("api", "api-2");
  const apiWt = worktree(r, "agent/api.2", "agent/api");
  const otherWt = worktree(r, "agent/api-2.2", "agent/api-2");
  writeFileSync(path.join(apiWt, "a.txt"), "a\n");
  writeFileSync(path.join(otherWt, "b.txt"), "b\n");
  const sharedWt = path.join(tmp("to-done shared-"), "w");
  G(r, "worktree", "add", "-q", sharedWt, "agent/api-2");
  mkdirSync(path.join(sharedWt, ".scratch/api-2/issues"), { recursive: true });
  commit(sharedWt, ".scratch/api-2/issues/01-x.md");
  const queueTip = G(r, "rev-parse", "agent/api-2");

  clearTicket(ctx("agent/api"), "agent/api.2", 2);

  assert.equal(existsSync(apiWt), false);
  assert.equal(G(r, "show", "agent/api.wip-2-1:a.txt"), "a");
  assert.equal(existsSync(path.join(otherWt, "b.txt")), true);
  assert.equal(worktreeFor("agent/api-2.2"), otherWt);
  assert.equal(worktreeFor("agent/api-2"), sharedWt);
  assert.equal(G(r, "rev-parse", "agent/api-2"), queueTip);
});

test("worktreeFor throws when the listing fails", () => {
  process.chdir(tmp("to-done-norepo-"));
  assert.throws(() => worktreeFor("agent/x.1"));
});

test("clearTicket parks an unsaved commit and uncommitted changes together", () => {
  const r = repo("s");
  const wt = worktree(r, "agent/s.3", "agent/s");
  const c = commit(wt, "done.txt");
  writeFileSync(path.join(wt, "half.txt"), "half\n");
  clearTicket(ctx("agent/s"), "agent/s.3", 3);
  assert.equal(existsSync(wt), false);
  assert.equal(G(r, "rev-parse", "agent/s.wip-3-1~1"), c);
  assert.equal(G(r, "show", "agent/s.wip-3-1:half.txt"), "half");
  assert.match(G(r, "log", "-1", "--format=%B", "agent/s.wip-3-1"), /An earlier attempt did not close the ticket: an earlier attempt stopped before saving its work/);
  assert.equal(branchExists("agent/s.3"), false);
});

test("a new file counts as work even where the repo hides untracked files", () => {
  const r = repo("s");
  G(r, "config", "status.showUntrackedFiles", "no");
  const wt = worktree(r, "agent/s.1", "agent/s");
  writeFileSync(path.join(wt, "new.txt"), "new\n");
  clearTicket(ctx("agent/s"), "agent/s.1", 1);
  assert.equal(G(r, "show", "agent/s.wip-1-1:new.txt"), "new");
});

test("a large new directory is one status line and is parked whole", () => {
  const r = repo("s");
  const wt = worktree(r, "agent/s.1", "agent/s");
  const big = path.join(wt, "gen");
  mkdirSync(big);
  for (let i = 0; i < 40_000; i++) writeFileSync(path.join(big, `f${i}`), "");
  assert.equal(G(wt, "status", "--porcelain"), "?? gen/");
  clearTicket(ctx("agent/s"), "agent/s.1", 1);
  assert.equal(G(r, "ls-tree", "-r", "--name-only", "agent/s.wip-1-1", "gen").split("\n").length, 40_000);
});

test("an attempt with nothing beyond the shared tip is dropped", () => {
  const r = repo("s");
  worktree(r, "agent/s.1", "agent/s");
  clearTicket(ctx("agent/s"), "agent/s.1", 1);
  assert.equal(branchExists("agent/s.1"), false);
  assert.equal(branchExists("agent/s.wip-1-1"), false);
});

test("a locked slot throws and leaves the snapshot on the ticket branch", () => {
  const r = repo("s");
  const wt = worktree(r, "agent/s.1", "agent/s");
  writeFileSync(path.join(wt, "x.txt"), "x\n");
  writeFileSync(path.join(G(r, "rev-parse", "--git-common-dir") === ".git" ? path.join(r, ".git") : G(r, "rev-parse", "--git-common-dir"), "refs/heads/agent/s.wip-1-1.lock"), "");
  assert.throws(() => clearTicket(ctx("agent/s"), "agent/s.1", 1), IncompleteError);
  assert.equal(G(r, "show", "agent/s.1:x.txt"), "x");
});

test("a branch that cannot be dropped after parking throws", () => {
  const r = repo("s");
  const wt = worktree(r, "agent/s.1", "agent/s");
  commit(wt, "x.txt");
  G(r, "worktree", "remove", "--force", wt);
  writeFileSync(path.join(r, ".git/refs/heads/agent/s.1.lock"), "");
  assert.throws(() => clearTicket(ctx("agent/s"), "agent/s.1", 1), (e: unknown) => e instanceof IncompleteError && /could not drop agent\/s\.1/.test(e.message));
  assert.equal(branchExists("agent/s.wip-1-1"), true);
});

test("a review owner parks in the first free review slot", () => {
  const r = repo("s");
  G(r, "branch", "agent/s.review-1", "agent/s");
  const wt = worktree(r, "agent/s.review", "agent/s");
  writeFileSync(path.join(wt, "fix.txt"), "fix\n");
  assert.equal(saveBailOut(ctx("agent/s"), "agent/s.review", { review: 7 }, { reason: "a fix was blocked" }), "agent/s.review-2");
  assert.equal(G(r, "log", "-1", "--format=%s", "agent/s.review-2"), "Save unfinished review work for PR #7");
  assert.match(G(r, "log", "-1", "--format=%B", "agent/s.review-2"), /The review of PR #7 did not finish: a fix was blocked/);
});

test("a tag named like the branch never stands in for it", () => {
  const r = repo("s");
  const wt = worktree(r, "agent/s.review", "agent/s");
  commit(wt, "fix.txt");
  G(r, "tag", "agent/s.review", "agent/s");
  assert.equal(saveBailOut(ctx("agent/s"), "agent/s.review", { review: 7 }, { reason: "x" }), "agent/s.review-1");
  assert.equal(G(r, "show", "agent/s.review-1:fix.txt"), "fix.txt");
});

test("a worktree that cannot be removed stops the save and keeps its branch", () => {
  const r = repo("s");
  const wt = worktree(r, "agent/s.1", "agent/s");
  commit(wt, "x.txt");
  G(r, "worktree", "lock", wt);
  assert.throws(() => clearTicket(ctx("agent/s"), "agent/s.1", 1), (e: unknown) => e instanceof IncompleteError && /could not remove the worktree/.test(e.message));
  assert.equal(branchExists("agent/s.1"), true);
  assert.equal(worktreeFor("agent/s.1"), wt);
  G(r, "worktree", "unlock", wt);
});
