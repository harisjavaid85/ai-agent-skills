import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  collectSkills,
  extractSkills,
  resolveSkills,
  toDoneTree,
  toDoneTreeOf,
} from "./snapshot.mts";
import { Refusal } from "./failures.mts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../../..");
const trash: string[] = [];
after(() => trash.forEach((d) => rmSync(d, { recursive: true, force: true })));

const G = (dir: string, ...args: string[]): string =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tmp = (prefix: string): string => {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  trash.push(d);
  return d;
};
const put = (root: string, rel: string, content = rel + "\n"): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), content);
};

/** A skills repo: two promoted skills, a misc and a deprecated one, to-done, and collect-skills.sh. */
function skillsRepo(): string {
  const root = tmp("to-done-skills-");
  G(root, "init", "-q", "-b", "main");
  G(root, "config", "user.email", "t@example.com");
  G(root, "config", "user.name", "T");
  for (const rel of [
    "skills/engineering/alpha/SKILL.md",
    "skills/productivity/beta/SKILL.md",
    "skills/misc/gamma/SKILL.md",
    "skills/deprecated/delta/SKILL.md",
    "skills/engineering/alpha/node_modules/x/SKILL.md",
    "skills/in-progress/to-done/SKILL.md",
    "skills/in-progress/to-done/scripts/Dockerfile",
  ]) put(root, rel);
  put(root, ".gitignore", "*.ignored\n");
  mkdirSync(path.join(root, "scripts"));
  copyFileSync(path.join(REPO_ROOT, "scripts/collect-skills.sh"), path.join(root, "scripts/collect-skills.sh"));
  G(root, "add", "-A");
  G(root, "commit", "-q", "-m", "seed");
  return root;
}

const refusal = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof Refusal, String(e));
    return e.message;
  }
  assert.fail("expected a refusal");
};

test("a clean HEAD tree is the commit's skills subtree", () => {
  const root = skillsRepo();
  const s = resolveSkills("HEAD", root);
  assert.equal(s.tree, G(root, "rev-parse", "HEAD:skills"));
  assert.equal(s.commit, G(root, "rev-parse", "HEAD"));
  assert.match(s.label, /^HEAD at [0-9a-f]{12}, tree [0-9a-f]{12}$/);
});

test("a dirty HEAD refuses; worktree takes untracked files and leaves ignored ones out", () => {
  const root = skillsRepo();
  put(root, "skills/engineering/new/SKILL.md");
  put(root, "skills/engineering/alpha/x.ignored");
  assert.match(refusal(() => resolveSkills("HEAD", root)), /skills has uncommitted changes, which a HEAD snapshot leaves out\. Commit them, or pass skills=worktree/);
  const s = resolveSkills("worktree", root);
  assert.match(s.label, /^worktree from [0-9a-f]{12}, tree [0-9a-f]{12}$/);
  const names = G(root, "ls-tree", "-r", "--name-only", s.tree).split("\n");
  assert.ok(names.includes("engineering/new/SKILL.md"));
  assert.ok(!names.includes("engineering/alpha/x.ignored"));
  assert.equal(G(root, "status", "--porcelain", "--", "skills"), "?? skills/engineering/new/", "the real index is untouched");
});

test("a local ref resolves; an unknown one refuses with the fetch command", () => {
  const root = skillsRepo();
  G(root, "branch", "feature");
  assert.equal(resolveSkills("feature", root).tree, G(root, "rev-parse", "feature:skills"));
  assert.equal(
    refusal(() => resolveSkills("nope", root)),
    `skills=nope names no commit in ${root}. Fetch it first: git -C ${root} fetch origin nope`,
  );
});

test("extraction and collection", () => {
  const root = skillsRepo();
  const dest = tmp("to-done-run-");
  const dir = extractSkills(resolveSkills("HEAD", root).tree, root, dest);
  assert.equal(dir, path.join(dest, "skills"));
  assert.ok(existsSync(path.join(dir, "engineering/alpha/SKILL.md")));
  assert.deepEqual(
    collectSkills(dir, root).map((d) => path.relative(dir, d)),
    ["engineering/alpha", "in-progress/to-done", "productivity/beta"],
  );
  put(dir, "productivity/alpha/SKILL.md");
  assert.match(refusal(() => collectSkills(dir, root)), /^two skills are named alpha: .*engineering\/alpha and .*productivity\/alpha\.$/);
});

test("the to-done match: the running copy against the snapshot", () => {
  const root = skillsRepo();
  const head = resolveSkills("HEAD", root);
  assert.equal(toDoneTree(root), toDoneTreeOf(head.tree, root));
  put(root, "skills/in-progress/to-done/SKILL.md", "changed\n");
  assert.notEqual(toDoneTree(root), toDoneTreeOf(head.tree, root));
  assert.equal(toDoneTree(root), toDoneTreeOf(resolveSkills("worktree", root).tree, root));
});

test("a new skill makes HEAD dirty even where the repo hides untracked files", () => {
  const root = skillsRepo();
  G(root, "config", "status.showUntrackedFiles", "no");
  put(root, "skills/engineering/new/SKILL.md");
  assert.match(refusal(() => resolveSkills("HEAD", root)), /skills has uncommitted changes/);
});
