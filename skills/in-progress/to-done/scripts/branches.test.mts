import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isAncestor, isSlug, namespaceTags, refExists, reviewBranch, reviewSlot, specBranchPattern, ticketBranch, wipBranch, wipSlot } from "./branches.mts";

const cwd0 = process.cwd();
const repo = mkdtempSync(path.join(tmpdir(), "to-done-branches-"));
after(() => {
  process.chdir(cwd0);
  rmSync(repo, { recursive: true, force: true });
});

test("refExists: an absent ref is false, a present one true, an unreadable one throws", () => {
  const G = (cmd: string) => execSync("git -C " + repo + " " + cmd, { stdio: "ignore" });
  G("init -q -b main");
  G("-c user.email=t@example.com -c user.name=T commit -q --allow-empty -m seed");
  writeFileSync(path.join(repo, ".git/refs/heads/broken"), "1".repeat(40) + "\n");
  process.chdir(repo);
  assert.equal(refExists("refs/heads/none"), false);
  assert.equal(refExists("refs/heads/main"), true);
  assert.throws(() => refExists("refs/heads/broken"));
});

test("isAncestor: no when git says no or a side is no commit here; throws when git cannot read a commit it needs", () => {
  const r = path.join(repo, "ancestry");
  mkdirSync(r);
  const G = (...args: string[]) => execFileSync("git", ["-C", r, ...args], { encoding: "utf8" }).trim();
  G("init", "-q", "-b", "main");
  const commit = (name: string): string => {
    G("-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", name);
    return G("rev-parse", "HEAD");
  };
  const [first, second, lost, after] = [commit("first"), commit("second"), commit("lost"), commit("after")];
  G("branch", "lost", lost);
  G("reset", "-q", "--hard", second);
  G("branch", "old", first);
  const object = path.join(r, ".git/objects", lost.slice(0, 2), lost.slice(2));
  rmSync(object);
  writeFileSync(object, "junk");
  writeFileSync(path.join(r, ".git/refs/heads/broken"), "1".repeat(40) + "\n");
  process.chdir(r);
  const [main, old, none] = ["refs/heads/main", "refs/heads/old", "refs/heads/none"];
  const absent = "1".repeat(40);
  const tree = G("rev-parse", "HEAD^{tree}");

  for (const [a, b] of [[first, second], [second, second], [old, main], [first, main]]) assert.equal(isAncestor(a!, b!), true, a + " " + b);
  assert.equal(isAncestor(second, first), false);
  assert.equal(isAncestor(main, old), false);
  for (const gone of [absent, none, tree]) {
    assert.equal(isAncestor(gone, second), false, gone);
    assert.equal(isAncestor(second, gone), false, gone);
  }
  for (const unreadable of [lost, "refs/heads/lost", "refs/heads/broken"]) {
    // Beside an absent side too: what cannot be read is never a no.
    for (const other of [second, main, absent, none]) {
      assert.throws(() => isAncestor(unreadable, other), unreadable + " " + other);
      assert.throws(() => isAncestor(other, unreadable), other + " " + unreadable);
    }
  }
  assert.throws(() => isAncestor(first, after), "the unreadable commit is between two readable ones");
});

test("the slug grammar", () => {
  for (const ok of ["api", "api-2", "a1-b2-c3"]) assert.ok(isSlug(ok), ok);
  for (const bad of ["API", "api.2", "api_2", "a--b", "-a", "a-", ""]) assert.ok(!isSlug(bad), bad);
});

test("specBranchPattern names exactly the branches the loop makes", () => {
  const p = specBranchPattern("demo");
  for (const ok of ["agent/demo", "agent/demo.3", "agent/demo.wip-3", "agent/demo.wip-3-2", "agent/demo.review", "agent/demo.review-1"]) assert.ok(p.test(ok), ok);
  for (const no of ["agent/demo.v1", "agent/demo-2", "agent/demo.review-x", "agent/demo.wip-", "agent/demox"]) assert.ok(!p.test(no), no);
});

test("every name the builders give is one specBranchPattern owns", () => {
  const p = specBranchPattern("demo");
  const shared = "agent/demo";
  for (const name of [shared, ticketBranch(shared, 3), wipBranch(shared, 3), wipSlot(shared, 3, 2), reviewBranch(shared), reviewSlot(shared, 1)]) {
    assert.ok(p.test(name), name);
  }
});

test("namespaceTags: a tag named like a spec's branch is refused; other tags are not", () => {
  const r = path.join(repo, "tags");
  mkdirSync(r);
  const G = (...args: string[]) => execFileSync("git", ["-C", r, ...args], { stdio: "ignore" });
  G("init", "-q", "-b", "main");
  G("-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "seed");
  G("tag", "agent/demo.1");
  G("tag", "agent/demo");
  G("tag", "agent/demo-2.1");
  G("tag", "agent/demo.v1");
  G("tag", "agent/demo.review-x");
  G("tag", "agent/demo.wip-1-2-3");
  G("tag", "v1");
  assert.deepEqual(namespaceTags(r, "demo"), [
    "tag agent/demo has the name of a branch of spec demo, which git and sandcastle would read in its place; rename it, or delete it: git tag -d agent/demo",
    "tag agent/demo.1 has the name of a branch of spec demo, which git and sandcastle would read in its place; rename it, or delete it: git tag -d agent/demo.1",
  ]);
});
