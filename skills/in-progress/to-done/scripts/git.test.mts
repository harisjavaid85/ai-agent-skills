import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { commitOf, gitIn, quote, sh } from "./git.mts";

test("quote passes any branch name to the shell as one word", () => {
  for (const name of ["dev", "@team/dev", "release/1.0=rc1", "it's", "dev;rm -rf x", "dev$(id)", "a`b`", "-dev"]) {
    assert.equal(sh(`printf %s ${quote(name)}`), name);
  }
});

/** A repository holding `n` root commits with distinct messages, made in one fast-import. */
function repoOfCommits(n: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), "commit-of-"));
  gitIn(dir, ["init", "-q"]);
  let stream = "";
  for (let i = 0; i < n; i++) stream += "commit refs/heads/c" + i + "\ncommitter a <a@b> 0 +0000\ndata " + String(i).length + "\n" + i + "\n\n";
  execFileSync("git", ["-C", dir, "fast-import", "--quiet"], { input: stream });
  return dir;
}

test("commitOf names one commit by its full or unique abbreviated id", () => {
  const dir = repoOfCommits(1);
  const full = gitIn(dir, ["rev-parse", "c0"]);
  assert.equal(commitOf(dir, full), full);
  assert.equal(commitOf(dir, full.slice(0, 7)), full);
});

test("commitOf refuses a name whose meaning depends on where or when it is read, and ids naming no single commit", () => {
  const dir = repoOfCommits(1500);
  const ids = gitIn(dir, ["for-each-ref", "--format=%(objectname)"]).split("\n");
  const byPrefix = new Map<string, number>();
  for (const id of ids) byPrefix.set(id.slice(0, 4), (byPrefix.get(id.slice(0, 4)) ?? 0) + 1);
  const shared = [...byPrefix].find(([, count]) => count > 1)?.[0];
  assert.ok(shared, "1500 commits share some 4-character prefix");
  gitIn(dir, ["branch", "beef", "c0"]);
  for (const [label, id] of [
    ["HEAD", "HEAD"],
    ["a branch name", "c0"],
    ["a branch name made of hex digits", "beef"],
    ["an ambiguous prefix", shared],
    ["a prefix shorter than git allows", ids[0].slice(0, 3)],
    ["an id naming no object", "1".repeat(ids[0].length)],
    ["a full id with a digit more", ids[0] + "0"],
    ["a tree id", gitIn(dir, ["rev-parse", "c0^{tree}"])],
  ] as const) {
    assert.equal(commitOf(dir, id), undefined, label);
  }
});
