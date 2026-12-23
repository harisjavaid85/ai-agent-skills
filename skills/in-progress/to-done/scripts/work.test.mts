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
const status = { attend: () => {}, settle: () => {} };
const ctx = (shared: string): SaveCtx => ({ tracker: "github", shared, disclaimer: "_d_", status });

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

test("clearing spec api's ticket 2 touches nothing of spec api-2", async () => {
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

  await clearTicket(ctx("agent/api"), "agent/api.2", 2);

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

test("clearTicket parks an unsaved commit and uncommitted changes together", async () => {
  const r = repo("s");
  const wt = worktree(r, "agent/s.3", "agent/s");
  const c = commit(wt, "done.txt");
  writeFileSync(path.join(wt, "half.txt"), "half\n");
  await clearTicket(ctx("agent/s"), "agent/s.3", 3);
  assert.equal(existsSync(wt), false);
  assert.equal(G(r, "rev-parse", "agent/s.wip-3-1~1"), c);
  assert.equal(G(r, "show", "agent/s.wip-3-1:half.txt"), "half");
  assert.match(G(r, "log", "-1", "--format=%B", "agent/s.wip-3-1"), /An earlier attempt did not close the ticket: an earlier attempt stopped before saving its work/);
  assert.equal(branchExists("agent/s.3"), false);
});

test("a new file counts as work even where the repo hides untracked files", async () => {
  const r = repo("s");
  G(r, "config", "status.showUntrackedFiles", "no");
  const wt = worktree(r, "agent/s.1", "agent/s");
  writeFileSync(path.join(wt, "new.txt"), "new\n");
  await clearTicket(ctx("agent/s"), "agent/s.1", 1);
  assert.equal(G(r, "show", "agent/s.wip-1-1:new.txt"), "new");
});

test("a large new directory is one status line and is parked whole", async () => {
  const r = repo("s");
  const wt = worktree(r, "agent/s.1", "agent/s");
  const big = path.join(wt, "gen");
  mkdirSync(big);
  for (let i = 0; i < 40_000; i++) writeFileSync(path.join(big, `f${i}`), "");
  assert.equal(G(wt, "status", "--porcelain"), "?? gen/");
  await clearTicket(ctx("agent/s"), "agent/s.1", 1);
  assert.equal(G(r, "ls-tree", "-r", "--name-only", "agent/s.wip-1-1", "gen").split("\n").length, 40_000);
});

test("an attempt with nothing beyond the shared tip is dropped", async () => {
  const r = repo("s");
  worktree(r, "agent/s.1", "agent/s");
  await clearTicket(ctx("agent/s"), "agent/s.1", 1);
  assert.equal(branchExists("agent/s.1"), false);
  assert.equal(branchExists("agent/s.wip-1-1"), false);
});

test("a locked slot throws and leaves the snapshot on the ticket branch", async () => {
  const r = repo("s");
  const wt = worktree(r, "agent/s.1", "agent/s");
  writeFileSync(path.join(wt, "x.txt"), "x\n");
  writeFileSync(path.join(G(r, "rev-parse", "--git-common-dir") === ".git" ? path.join(r, ".git") : G(r, "rev-parse", "--git-common-dir"), "refs/heads/agent/s.wip-1-1.lock"), "");
  await assert.rejects(() => clearTicket(ctx("agent/s"), "agent/s.1", 1), IncompleteError);
  assert.equal(G(r, "show", "agent/s.1:x.txt"), "x");
});

test("a branch that cannot be dropped after parking throws", async () => {
  const r = repo("s");
  const wt = worktree(r, "agent/s.1", "agent/s");
  commit(wt, "x.txt");
  G(r, "worktree", "remove", "--force", wt);
  writeFileSync(path.join(r, ".git/refs/heads/agent/s.1.lock"), "");
  await assert.rejects(() => clearTicket(ctx("agent/s"), "agent/s.1", 1), (e: unknown) => e instanceof IncompleteError && /could not drop agent\/s\.1/.test(e.message));
  assert.equal(branchExists("agent/s.wip-1-1"), true);
});

test("a review owner parks in the first free review slot", async () => {
  const r = repo("s");
  G(r, "branch", "agent/s.review-1", "agent/s");
  const wt = worktree(r, "agent/s.review", "agent/s");
  writeFileSync(path.join(wt, "fix.txt"), "fix\n");
  assert.equal(await saveBailOut(ctx("agent/s"), "agent/s.review", { session: "review", pr: 7 }, { reason: "a fix was blocked" }), "agent/s.review-2");
  assert.equal(G(r, "log", "-1", "--format=%s", "agent/s.review-2"), "Save unfinished review work for PR #7");
  assert.match(G(r, "log", "-1", "--format=%B", "agent/s.review-2"), /The review of PR #7 did not finish: a fix was blocked/);
});

test("a tag named like the branch never stands in for it", async () => {
  const r = repo("s");
  const wt = worktree(r, "agent/s.review", "agent/s");
  commit(wt, "fix.txt");
  G(r, "tag", "agent/s.review", "agent/s");
  assert.equal(await saveBailOut(ctx("agent/s"), "agent/s.review", { session: "review", pr: 7 }, { reason: "x" }), "agent/s.review-1");
  assert.equal(G(r, "show", "agent/s.review-1:fix.txt"), "fix.txt");
});

test("a worktree that cannot be removed stops the save and keeps its branch", async () => {
  const r = repo("s");
  const wt = worktree(r, "agent/s.1", "agent/s");
  commit(wt, "x.txt");
  G(r, "worktree", "lock", wt);
  await assert.rejects(() => clearTicket(ctx("agent/s"), "agent/s.1", 1), (e: unknown) => e instanceof IncompleteError && /could not remove the worktree/.test(e.message));
  assert.equal(branchExists("agent/s.1"), true);
  assert.equal(worktreeFor("agent/s.1"), wt);
  G(r, "worktree", "unlock", wt);
});

// --- a hand-back is recorded on the shared branch (lifecycle invariant 9) ------

const TICKET = ".scratch/s/issues/02-b.md";
const READY = "# 02: B\n\nStatus: ready-for-agent\n";
const HANDED_BACK = "# 02: B\n\n**Status:** `waiting on us`\n\n## Comments\n\nWhich date format?\n";
const put = (dir: string, content: string): void => {
  mkdirSync(path.dirname(path.join(dir, TICKET)), { recursive: true });
  writeFileSync(path.join(dir, TICKET), content);
};
/** Spec s's local queue on its shared branch, ticket 2's attempt in a worktree, and what publishing pushes. */
function handBack(publish?: () => void, level?: (r: string) => void) {
  const r = repo();
  G(r, "checkout", "-q", "-b", "agent/s");
  put(r, READY);
  G(r, "add", "-A");
  G(r, "commit", "-q", "-m", "queue");
  G(r, "checkout", "-q", "main");
  const start = G(r, "rev-parse", "agent/s");
  const published: string[] = [];
  const local: SaveCtx = {
    tracker: "local",
    shared: "agent/s",
    disclaimer: "_d_",
    status,
    queue: {
      issues: ".scratch/s/issues",
      needsInfo: "waiting on us",
      level: async () => level?.(r),
      publish: async () => {
        publish?.();
        published.push(G(r, "rev-parse", "agent/s"));
      },
    },
  };
  const wt = worktree(r, "agent/s.2", "agent/s");
  return { r, start, published, local, wt };
}
const shared = (r: string, file = TICKET): string => G(r, "show", "agent/s:" + file);
/** Changes the shared branch's ticket file, as a person would in a worktree of it. */
const editShared = (r: string, content: string): string => {
  const wt = path.join(tmp("to-done edit-"), "w");
  G(r, "worktree", "add", "-q", wt, "agent/s");
  put(wt, content);
  G(wt, "commit", "-q", "-a", "-m", "edit");
  G(r, "worktree", "remove", wt);
  return G(r, "rev-parse", "agent/s");
};

test("a saved attempt whose ticket file says needs-info puts only that file on the shared branch, and publishes it", async () => {
  const { r, start, published, local, wt } = handBack();
  commit(wt, "half.txt");
  put(wt, HANDED_BACK);
  await clearTicket(local, "agent/s.2", 2);
  assert.equal(G(r, "rev-parse", "agent/s~1"), start, "one commit");
  assert.equal(G(r, "diff", "--name-only", start, "agent/s"), TICKET);
  assert.equal(shared(r), HANDED_BACK.trim());
  assert.deepEqual(published, [G(r, "rev-parse", "agent/s")]);
  assert.equal(G(r, "show", "agent/s.wip-2-1:half.txt"), "half.txt", "the code is in the saved copy");
  assert.equal(G(r, "status", "--porcelain"), "", "the launch tree is untouched");
});

test("an attempt that did not hand its ticket back leaves the shared branch alone", async () => {
  for (const status of ["ready-for-agent", "closed", "needs-info"]) {
    const { r, start, published, local, wt } = handBack();
    put(wt, READY.replace("ready-for-agent", status) + "\nnote\n");
    await clearTicket(local, "agent/s.2", 2);
    assert.equal(G(r, "rev-parse", "agent/s"), start, status);
    assert.deepEqual(published, []);
    assert.equal(branchExists("agent/s.wip-2-1"), true);
  }
});

test("a ticket edited on the shared branch since the attempt started keeps that edit", async () => {
  const { r, published, local, wt } = handBack();
  put(wt, HANDED_BACK);
  const edited = editShared(r, READY + "\nUse ISO dates.\n");
  await clearTicket(local, "agent/s.2", 2);
  assert.equal(G(r, "rev-parse", "agent/s"), edited);
  assert.deepEqual(published, []);
  assert.equal(branchExists("agent/s.wip-2-1"), true);
});

/** Puts a git first on PATH that runs `before` once, ahead of the first commit-tree. */
function beforeCommit(before: string): void {
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const bin = tmp("to-done-bin-");
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\n[ "$1" = commit-tree ] && mkdir "${bin}/once" 2>/dev/null && ${real} ${before}\nexec ${real} "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${process.env.PATH}`;
}

test("an answer written into the ticket file while its hand-back is being recorded is kept", async (t) => {
  const { r, start, published, local, wt } = handBack();
  put(wt, HANDED_BACK);
  const answered = editShared(r, READY + "\nUse ISO dates.\n");
  G(r, "update-ref", "refs/heads/agent/s", start);
  const PATH = process.env.PATH;
  t.after(() => (process.env.PATH = PATH));
  beforeCommit(`update-ref refs/heads/agent/s ${answered}`);
  await clearTicket(local, "agent/s.2", 2);
  assert.equal(G(r, "rev-parse", "agent/s"), answered);
  assert.deepEqual(published, []);
  assert.equal(branchExists("agent/s.wip-2-1"), true);
});

test("an answer that reached only origin is brought in before a hand-back is recorded over it", async () => {
  let answered = "";
  const { r, start, local, wt } = handBack(undefined, (dir) => G(dir, "update-ref", "refs/heads/agent/s", answered));
  put(wt, HANDED_BACK);
  answered = editShared(r, READY + "\nUse ISO dates.\n");
  G(r, "update-ref", "refs/heads/agent/s", start);
  await clearTicket(local, "agent/s.2", 2);
  assert.equal(G(r, "rev-parse", "agent/s"), answered);
});

test("a hand-back in a ticket file whose name git quotes is recorded", async () => {
  const { r, local, wt } = handBack();
  const seat = path.join(tmp("to-done cafe-"), "w");
  G(r, "worktree", "add", "-q", seat, "agent/s");
  const name = ".scratch/s/issues/03-café.md";
  writeFileSync(path.join(seat, name), READY);
  G(seat, "add", "-A");
  G(seat, "commit", "-q", "-m", "café");
  G(r, "worktree", "remove", seat);
  G(r, "worktree", "remove", "--force", wt);
  const attempt = worktree(r, "agent/s.3", "agent/s");
  writeFileSync(path.join(attempt, name), HANDED_BACK);
  await clearTicket(local, "agent/s.3", 3);
  assert.equal(shared(r, name), HANDED_BACK.trim());
});

test("other tickets landing meanwhile do not keep a hand-back from being recorded", async () => {
  const { r, local, wt } = handBack();
  put(wt, HANDED_BACK);
  const other = path.join(tmp("to-done other-"), "w");
  G(r, "worktree", "add", "-q", other, "agent/s");
  commit(other, "landed.txt");
  G(r, "worktree", "remove", other);
  await clearTicket(local, "agent/s.2", 2);
  assert.equal(shared(r), HANDED_BACK.trim());
  assert.equal(shared(r, "landed.txt"), "landed.txt");
});

test("a hand-back that cannot be published keeps the attempt, so the next save records it, also after a reset", async () => {
  let down = true;
  const { r, start, published, local, wt } = handBack(() => {
    if (down) throw new Error("no route to origin");
  });
  put(wt, HANDED_BACK);
  await assert.rejects(
    () => clearTicket(local, "agent/s.2", 2),
    (e: unknown) => e instanceof IncompleteError && /could not record ticket 2's hand-back on agent\/s: no route to origin; its work is left on agent\/s\.2 for recovery/.test(e.message),
  );
  assert.equal(branchExists("agent/s.2"), true);
  G(r, "update-ref", "refs/heads/agent/s", start);
  down = false;
  await clearTicket(local, "agent/s.2", 2);
  assert.equal(shared(r), HANDED_BACK.trim());
  assert.equal(published.length, 1);
  assert.equal(branchExists("agent/s.wip-2-1"), true);
});

test("a hand-back is recorded though the attempt's worktree cannot be removed", async () => {
  const { r, local, wt } = handBack();
  put(wt, HANDED_BACK);
  G(r, "worktree", "lock", wt);
  await assert.rejects(() => clearTicket(local, "agent/s.2", 2), /could not remove the worktree/);
  assert.equal(shared(r), HANDED_BACK.trim());
  G(r, "worktree", "unlock", wt);
});
