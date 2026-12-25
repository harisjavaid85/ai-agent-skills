// moveShared and checkoutsOf against throwaway repos: rule 8, a checkout of
// the shared branch shows the branch. The races are driven through the step hook.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkoutsOf, moveShared, parseWorktrees } from "./branches.mts";
import { tmp } from "./tmp-fixture.mts";

for (const name of execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" }).split("\n")) if (name) delete process.env[name];
const SHARED = "agent/demo";
const G = (dir: string, ...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const Gin = (dir: string, input: string, ...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", input }).trim();
const put = (root: string, rel: string, content = rel + "\n"): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), content);
};
const read = (root: string, rel: string): string => readFileSync(path.join(root, rel), "utf8");
const head = (wt: string): string => G(wt, "rev-parse", "HEAD");
/** The branch a checkout is on, "" when detached. */
const on = (wt: string): string => G(wt, "branch", "--show-current");
const status = (wt: string): string => execFileSync("git", ["-C", wt, "status", "--porcelain", "-z", "--untracked-files=all"], { encoding: "utf8" }).split("\0").filter(Boolean).sort().join("|");
const tip = (r: string): string => G(r, "rev-parse", "refs/heads/" + SHARED);

type File = string | { link: string } | { exec: string };
/** A commit on top of `parent` with `files` changed, made by plumbing as the loop lands one. */
function land(r: string, parent: string, files: Record<string, File>): string {
  const index = path.join(tmp("to-done-land-"), "index");
  const env = { ...process.env, GIT_INDEX_FILE: index };
  execFileSync("git", ["-C", r, "read-tree", parent], { env });
  for (const [p, f] of Object.entries(files)) {
    const [mode, body] = typeof f === "string" ? ["100644", f] : "link" in f ? ["120000", f.link] : ["100755", f.exec];
    const blob = Gin(r, body, "hash-object", "-w", "--stdin");
    execFileSync("git", ["-C", r, "update-index", "--add", "--cacheinfo", mode + "," + blob + "," + p], { env });
  }
  const tree = execFileSync("git", ["-C", r, "write-tree"], { env, encoding: "utf8" }).trim();
  return Gin(r, "land", "commit-tree", tree, "-p", parent);
}

/** A repo r on main, its shared branch, and a linked checkout w of it. */
function fixture(): { r: string; w: string; root: string } {
  const root = tmp("to-done-checkouts-");
  const r = path.join(root, "r");
  mkdirSync(r);
  G(r, "init", "-q", "-b", "main");
  G(r, "config", "user.email", "t@example.com");
  G(r, "config", "user.name", "T");
  put(r, "a.txt", "1\n");
  put(r, "b.txt", "x\n");
  put(r, ".gitignore", "env.local\n");
  G(r, "add", "-A");
  G(r, "commit", "-q", "-m", "one");
  G(r, "branch", SHARED);
  const w = path.join(root, "w");
  G(r, "worktree", "add", "-q", w, SHARED);
  return { r, w, root };
}
/** A second checkout of the shared branch, as only --ignore-other-worktrees makes one. */
function second(f: { r: string; root: string }, name = "w2", ...opts: string[]): string {
  const w2 = path.join(f.root, name);
  G(f.r, "worktree", "add", "-q", ...opts, "--detach", w2);
  G(w2, "switch", "-q", "--ignore-other-worktrees", SHARED);
  return w2;
}
type Line = { line: string; key?: string };
/** Moves the shared branch from where it is to a landing of `files`, from `cwd`. */
function move(f: { r: string }, files: Record<string, File>, opts: { cwd?: string; at?: (step: number, worktree: string) => void } = {}) {
  const from = tip(f.r);
  const to = land(f.r, from, files);
  const lines: Line[] = [];
  process.chdir(opts.cwd ?? f.r);
  const moved = moveShared(SHARED, to, from, (line, key) => void lines.push({ line, key }), opts.at);
  return { from, to, moved, lines, said: lines.map((l) => l.line).join("\n") };
}
/** The command a report gives to go back, run as a person would. */
const goBack = (said: string): string => {
  const cmd = said.match(/^.*(git -C '.*' switch --no-overwrite-ignore --ignore-other-worktrees agent\/demo)$/m)?.[1];
  assert.ok(cmd, "a command to go back: " + said);
  const r = spawnSync("/bin/sh", ["-c", cmd], { encoding: "utf8" });
  return r.stdout + r.stderr;
};

test("a clean checkout follows the move: on the branch, at its tip, the new files present", () => {
  const f = fixture();
  const m = move(f, { "c.txt": "new\n" });
  assert.deepEqual([m.moved, tip(f.r), on(f.w), head(f.w), read(f.w, "c.txt"), status(f.w), m.lines], [true, m.to, SHARED, m.to, "new\n", "", []]);
});

test("an edit that conflicts leaves the checkout detached where it was, files and index unchanged, and reports the way back", () => {
  const f = fixture();
  put(f.w, "a.txt", "mine\n");
  const index = G(f.w, "ls-files", "-s");
  const m = move(f, { "a.txt": "2\n" });
  assert.deepEqual([m.moved, tip(f.r), on(f.w), head(f.w), read(f.w, "a.txt"), G(f.w, "ls-files", "-s")], [true, m.to, "", m.from, "mine\n", index]);
  assert.equal(m.lines.length, 1, m.said);
  assert.equal(m.lines[0]!.key, "checkout " + f.w);
  assert.match(m.said, /a\.txt/);
  put(f.w, "a.txt", "1\n");
  goBack(m.said);
  assert.deepEqual([on(f.w), head(f.w), read(f.w, "a.txt")], [SHARED, m.to, "2\n"]);
});

test("an edit in a file the move does not touch is kept as the checkout follows", () => {
  const f = fixture();
  put(f.w, "b.txt", "mine\n");
  const m = move(f, { "c.txt": "new\n" });
  assert.deepEqual([on(f.w), head(f.w), read(f.w, "b.txt"), status(f.w), m.lines], [SHARED, m.to, "mine\n", " M b.txt", []]);
});

test("a deletion staged of a tracked path is kept: only paths the move adds are staged", () => {
  const f = fixture();
  G(f.w, "rm", "-q", "--cached", "b.txt");
  const m = move(f, { "a.txt": "2\n" });
  assert.deepEqual([on(f.w), head(f.w), status(f.w), m.lines], [SHARED, m.to, "?? b.txt|D  b.txt", []]);
});

test("untracked files identical to the ones the move adds do not block it, whatever their names hold", () => {
  const f = fixture();
  const names = ["s/01-a.md", "*", "a:b", "-x", "new\nline", ":(glob)g"];
  for (const n of names) put(f.w, n, "same\n");
  const m = move(f, Object.fromEntries(names.map((n) => [n, "same\n"])));
  assert.deepEqual([on(f.w), head(f.w), status(f.w), m.lines], [SHARED, m.to, "", []]);
});

test("a refused switch unstages what step 3 staged, literally, and leaves the rest as it was", () => {
  const f = fixture();
  const names = ["*", "a:b", "-x", "new\nline"];
  for (const n of names) put(f.w, n, "same\n");
  put(f.w, "a.txt", "mine\n");
  const before = [status(f.w), G(f.w, "ls-files", "-s")];
  const m = move(f, { ...Object.fromEntries(names.map((n) => [n, "same\n"])), "a.txt": "2\n" });
  assert.deepEqual([on(f.w), head(f.w), status(f.w), G(f.w, "ls-files", "-s")], ["", m.from, ...before]);
  assert.match(m.said, /its files and index as they were/);
});

for (const [name, make, file] of [
  ["a different untracked file", (w: string) => put(w, "c.txt", "mine\n"), "c.txt"],
  ["a same-content file with another mode", (w: string) => (put(w, "c.txt", "new\n"), chmodSync(path.join(w, "c.txt"), 0o755)), "c.txt"],
  ["a symlink where a file arrives", (w: string) => symlinkSync("new\n", path.join(w, "c.txt")), "c.txt"],
  ["an ignored file where a tracked one arrives", (w: string) => put(w, "env.local", "secret\n"), "env.local"],
] as const) {
  test(name + " is kept, and the checkout is left detached", () => {
    const f = fixture();
    make(f.w);
    const kept = lstatSync(path.join(f.w, file));
    const before = [status(f.w), G(f.w, "ls-files", "-s")];
    const m = move(f, { [file]: "new\n" });
    const now = lstatSync(path.join(f.w, file));
    assert.deepEqual([on(f.w), head(f.w), status(f.w), G(f.w, "ls-files", "-s"), now.mode, now.isSymbolicLink()], ["", m.from, ...before, kept.mode, kept.isSymbolicLink()]);
    assert.equal(m.lines.length, 1, m.said);
    if (file === "env.local") {
      assert.match(goBack(m.said), /env\.local/, "the way back refuses too");
      assert.deepEqual([read(f.w, "env.local"), on(f.w)], ["secret\n", ""], "and keeps the ignored file");
    }
  });
}

test("an incoming addition already staged with other content stays staged, and the checkout is left", () => {
  const f = fixture();
  put(f.w, "c.txt", "mine\n");
  G(f.w, "add", "c.txt");
  const index = G(f.w, "ls-files", "-s");
  const m = move(f, { "c.txt": "new\n" });
  assert.deepEqual([on(f.w), head(f.w), G(f.w, "ls-files", "-s"), read(f.w, "c.txt"), m.lines.length], ["", m.from, index, "mine\n", 1]);
});

test("a merge in progress leaves the checkout detached, and the merge resumable", () => {
  const f = fixture();
  G(f.r, "branch", "other", "main");
  const o = path.join(f.root, "o");
  G(f.r, "worktree", "add", "-q", o, "other");
  put(o, "b.txt", "theirs\n");
  G(o, "commit", "-q", "-am", "theirs");
  put(f.w, "b.txt", "ours\n");
  G(f.w, "commit", "-q", "-am", "ours");
  assert.throws(() => G(f.w, "merge", "-q", "other"));
  const m = move(f, { "c.txt": "new\n" });
  assert.deepEqual([m.moved, on(f.w), head(f.w), m.lines.length], [true, "", m.from, 1], m.said);
  assert.ok(G(f.w, "rev-parse", "-q", "--verify", "MERGE_HEAD"));
  put(f.w, "b.txt", "both\n");
  G(f.w, "add", "b.txt");
  G(f.w, "commit", "-q", "--no-edit");
  assert.equal(G(f.w, "rev-parse", "HEAD^1"), m.from, "the merge finishes, detached");
});

test("a rebase of the branch in progress is reported, and the branch moves", () => {
  const f = fixture();
  G(f.r, "switch", "-q", "main");
  put(f.r, "b.txt", "main\n");
  G(f.r, "commit", "-q", "-am", "m");
  put(f.w, "b.txt", "mine\n");
  G(f.w, "commit", "-q", "-am", "mine");
  assert.throws(() => G(f.w, "rebase", "-q", "main"));
  const m = move(f, { "a.txt": "2\n" }, { cwd: f.w });
  assert.deepEqual([m.moved, tip(f.r), m.lines.length], [true, m.to, 1], m.said);
  assert.match(m.said, /rebase --abort/);
  assert.equal(m.lines[0]!.key, "checkout " + f.w);
});

test("a commit made in the checkout before the move wins: the move refuses, and the checkout stays on the branch", () => {
  const f = fixture();
  const from = tip(f.r);
  const to = land(f.r, from, { "c.txt": "new\n" });
  put(f.w, "d.txt", "mine\n");
  G(f.w, "add", "d.txt");
  G(f.w, "commit", "-q", "-m", "mine");
  const lines: string[] = [];
  process.chdir(f.r);
  assert.equal(moveShared(SHARED, to, from, (l) => void lines.push(l)), false);
  assert.deepEqual([on(f.w), head(f.w), tip(f.r), status(f.w), lines], [SHARED, tip(f.r), head(f.w), "", []]);
  assert.notEqual(tip(f.r), from);
});

test("two holders both follow", () => {
  const f = fixture();
  const w2 = second(f);
  const m = move(f, { "a.txt": "2\n" });
  assert.deepEqual([on(f.w), on(w2), head(f.w), head(w2), status(f.w), status(w2), m.lines], [SHARED, SHARED, m.to, m.to, "", "", []]);
});

test("of two holders, one conflicting: one follows, the other is left, and its printed command brings it back", () => {
  const f = fixture();
  const w2 = second(f);
  put(w2, "a.txt", "mine\n");
  const m = move(f, { "a.txt": "2\n" });
  assert.deepEqual([on(f.w), on(w2), head(w2), m.lines.length], [SHARED, "", m.from, 1], m.said);
  G(w2, "checkout", "--", "a.txt");
  goBack(m.said);
  assert.deepEqual([on(w2), head(w2), read(w2, "a.txt")], [SHARED, m.to, "2\n"]);
});

test("holders are found from the main checkout, from a linked one, and through relative worktree links", () => {
  for (const from of ["main", "linked"] as const) {
    const f = fixture();
    G(f.w, "switch", "-q", "--detach");
    G(f.r, "switch", "-q", SHARED);
    const rel = second(f, "rel", "--relative-paths");
    assert.match(read(path.join(f.r, ".git/worktrees/rel"), "gitdir"), /^\.\./, "a relative link");
    const m = move(f, { "a.txt": "2\n" }, { cwd: from === "main" ? f.r : f.w });
    assert.deepEqual([on(f.r), on(rel), head(f.r), head(rel), m.lines], [SHARED, SHARED, m.to, m.to, []], from);
  }
});

test("a checkout whose folder is gone is skipped", () => {
  const f = fixture();
  rmSync(f.w, { recursive: true, force: true });
  const m = move(f, { "a.txt": "2\n" });
  assert.deepEqual([m.moved, tip(f.r), m.lines], [true, m.to, []]);
});

test("a held index.lock is retried, then the checkout is left", () => {
  const f = fixture();
  const lock = path.join(G(f.w, "rev-parse", "--absolute-git-dir"), "index.lock");
  writeFileSync(lock, "");
  const started = Date.now();
  const m = move(f, { "a.txt": "2\n" });
  assert.ok(Date.now() - started >= 2500, "it waited");
  assert.deepEqual([m.moved, on(f.w), head(f.w), m.lines.length], [true, "", m.from, 1]);
  assert.match(m.said, /index\.lock/);
  rmSync(lock);
});

test("a lock released while the switch retries lets the checkout follow", () => {
  const f = fixture();
  const lock = path.join(G(f.w, "rev-parse", "--absolute-git-dir"), "index.lock");
  writeFileSync(lock, "");
  spawn(process.execPath, ["-e", "setTimeout(() => require('fs').rmSync(" + JSON.stringify(lock) + "), 600)"], { stdio: "ignore" }).unref();
  const m = move(f, { "a.txt": "2\n" });
  assert.deepEqual([on(f.w), head(f.w), m.lines], [SHARED, m.to, []]);
});

/** Runs `fn` once, at `step` in `wt`. */
const once = (step: number, wt: string, fn: () => void) => {
  let done = false;
  return (s: number, at: string) => {
    if (!done && s === step && at === wt) {
      done = true;
      fn();
    }
  };
};

test("a commit made while detached, before the switch, is left in place with its index, and reported", () => {
  for (const commitsStaged of [false, true]) {
    const f = fixture();
    put(f.w, "c.txt", "new\n");
    let made = "";
    let madeIndex = "";
    const m = move(f, { "c.txt": "new\n", "a.txt": "2\n" }, {
      at: once(4, f.w, () => {
        if (commitsStaged) G(f.w, "commit", "-q", "-m", "mine");
        else put(f.w, "d.txt", "mine\n"), G(f.w, "add", "d.txt"), G(f.w, "commit", "-q", "-m", "mine", "--only", "d.txt");
        made = head(f.w);
        madeIndex = G(f.w, "ls-files", "-s");
      }),
    });
    const index = G(f.w, "ls-files", "-s");
    assert.deepEqual([m.moved, tip(f.r), on(f.w), head(f.w), G(f.w, "rev-parse", "HEAD^"), m.lines.length], [true, m.to, "", made, m.from, 1], m.said);
    assert.equal(index, madeIndex, "the index stays as the user's commit left it");
    assert.ok(index.includes("\tc.txt"), "step 3's addition stays in the index: " + index);
    assert.equal(G(f.w, "show", "--name-only", "--format=", "HEAD").split("\n").includes("c.txt"), commitsStaged);
    assert.match(m.said, new RegExp("cherry-pick " + made));
  }
});

test("a switch to another branch at the same commit while detached is left there, and reported", () => {
  const f = fixture();
  const m = move(f, { "a.txt": "2\n" }, { at: once(3, f.w, () => G(f.w, "switch", "-q", "-c", "mine")) });
  assert.deepEqual([m.moved, on(f.w), head(f.w), m.lines.length], [true, "mine", m.from, 1], m.said);
  assert.match(m.said, /is on mine now/);
});

test("a commit made while detached, and a move that then refuses, leave the commit in place, reported", () => {
  const f = fixture();
  let made = "";
  const m = move(f, { "a.txt": "2\n" }, {
    at: once(2, "", () => {
      put(f.w, "d.txt", "mine\n");
      G(f.w, "add", "d.txt");
      G(f.w, "commit", "-q", "-m", "mine");
      made = head(f.w);
      G(f.r, "update-ref", "refs/heads/" + SHARED, land(f.r, tip(f.r), { "e.txt": "e\n" }));
    }),
  });
  assert.deepEqual([m.moved, on(f.w), head(f.w), m.lines.length], [false, "", made, 1], m.said);
  assert.match(m.said, new RegExp("cherry-pick " + made));
});

test("a branch advanced by another holder after this one left it makes this one follow that tip", () => {
  const f = fixture();
  const w2 = second(f);
  const m = move(f, { "a.txt": "2\n" }, {
    at: once(1, w2, () => {
      put(w2, "d.txt", "theirs\n");
      G(w2, "add", "d.txt");
      G(w2, "commit", "-q", "-m", "theirs");
    }),
  });
  const theirs = tip(f.r);
  assert.deepEqual([m.moved, on(f.w), on(w2), head(f.w), head(w2), read(f.w, "d.txt"), status(f.w), status(w2), m.lines], [false, SHARED, SHARED, theirs, theirs, "theirs\n", "", "", []]);
});

test("a branch deleted while it moves leaves the checkout detached, reported", () => {
  const f = fixture();
  const m = move(f, { "a.txt": "2\n" }, { at: once(2, "", () => G(f.r, "update-ref", "-d", "refs/heads/" + SHARED)) });
  assert.deepEqual([m.moved, on(f.w), head(f.w), m.lines.length], [false, "", m.from, 1], m.said);
  assert.match(m.said, /deleted/);
});

for (const step of [3, 4] as const) {
  test("a failure after the move, in step " + step + ", is the checkout's: the move stands, and the checkout is reported", () => {
    const f = fixture();
    const m = move(f, { "a.txt": "2\n" }, {
      at: once(step, f.w, () => {
        throw new Error("injected");
      }),
    });
    assert.deepEqual([m.moved, tip(f.r), on(f.w), m.lines.length], [true, m.to, "", 1], m.said);
    assert.match(m.said, /injected/);
  });
}

test("a record that does not parse is reported, never taken for no checkout", () => {
  const f = fixture();
  const odd = path.join(f.root, "new\nline");
  G(f.r, "worktree", "add", "-q", "--detach", odd);
  const m = move(f, { "a.txt": "2\n" });
  assert.deepEqual([m.moved, on(f.w), head(f.w)], [true, SHARED, m.to]);
  assert.equal(m.lines.length, 1, m.said);
  assert.match(m.said, /could not read the worktree record that starts "worktree .*new"; if it holds agent\/demo, it lags/);
});

test("worktree records as git 2.32 prints them: the main checkout, a linked one, a detached and a prunable one", () => {
  const listing = [
    "worktree /repo\nHEAD " + "1".repeat(40) + "\nbranch refs/heads/main",
    "worktree /repo/w\nHEAD " + "2".repeat(40) + "\nbranch refs/heads/agent/demo\nlocked",
    "worktree /repo/d\nHEAD " + "3".repeat(40) + "\ndetached",
    "worktree /gone\nHEAD " + "4".repeat(40) + "\nbranch refs/heads/agent/demo\nprunable gitdir file points to non-existent location",
    "worktree /x\nHEAD " + "5".repeat(40) + "\nbranch refs/heads/a\nb",
    'worktree "/q\\nr"\nHEAD ' + "6".repeat(40) + "\ndetached",
  ].join("\n\n") + "\n";
  const { records, unreadable } = parseWorktrees(listing);
  assert.deepEqual(records.map((r) => [r.path, r.branch ?? "", r.detached, r.prunable]), [
    ["/repo", "refs/heads/main", false, false],
    ["/repo/w", "refs/heads/agent/demo", false, false],
    ["/repo/d", "", true, false],
    ["/gone", "refs/heads/agent/demo", false, true],
  ]);
  assert.deepEqual(unreadable, ['the worktree record that starts "worktree /x"', 'the worktree record that starts "worktree \\"/q\\\\nr\\""']);
});

test("checkoutsOf names every holder and every rebase of the branch", () => {
  const f = fixture();
  const w2 = second(f);
  process.chdir(f.r);
  assert.deepEqual(checkoutsOf(SHARED), { holders: [f.w, w2], rebasing: [], unreadable: [] });
});
