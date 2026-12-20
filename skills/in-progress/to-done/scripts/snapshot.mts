// The run's skills tree: one fixed copy of the skills, resolved and
// extracted at startup, read by the loop's prompts, the policy, and every
// Claude phase session.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Refusal } from "./failures.mts";
import { gitIn } from "./git.mts";

const run = (cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; input?: Buffer } = {}): string =>
  execFileSync(cmd, args, { ...opts, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 1 << 30 }).trim();


/** The skills repo holding `dir`. */
export const skillsRootOf = (dir: string): string => gitIn(dir, ["rev-parse", "--show-toplevel"]);

/** The tree of `pathspec` as it stands in the working tree, untracked files included and ignored ones excluded. */
function worktreeTree(skillsRoot: string, pathspec: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "to-done-index-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(dir, "index") };
    gitIn(skillsRoot, ["add", "-A", "--", pathspec], { env });
    return gitIn(skillsRoot, ["write-tree"], { env });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export type Skills = { tree: string; commit: string; label: string };

/** `source`: `worktree`, or a ref of the local skills repo. */
export function resolveSkills(source: string, skillsRoot: string): Skills {
  const short = (id: string) => id.slice(0, 12);
  if (source === "worktree") {
    const commit = gitIn(skillsRoot, ["rev-parse", "HEAD"]);
    const tree = gitIn(skillsRoot, ["rev-parse", `${worktreeTree(skillsRoot, "skills")}:skills`]);
    return { tree, commit, label: `worktree from ${short(commit)}, tree ${short(tree)}` };
  }
  let commit: string;
  try {
    commit = gitIn(skillsRoot, ["rev-parse", "--verify", "--quiet", `${source}^{commit}`]);
  } catch {
    throw new Refusal(
      `skills=${source} names no commit in ${skillsRoot}. Fetch it first: git -C ${skillsRoot} fetch origin ${source}`,
    );
  }
  // Untracked files shown whatever the repo's status.showUntrackedFiles says: a new skill is a change.
  if (source === "HEAD" && gitIn(skillsRoot, ["status", "--porcelain", "--untracked-files=normal", "--", "skills"])) {
    throw new Refusal(
      `${skillsRoot}/skills has uncommitted changes, which a HEAD snapshot leaves out. Commit them, or pass skills=worktree to run them as they are.`,
    );
  }
  const tree = gitIn(skillsRoot, ["rev-parse", `${commit}:skills`]);
  return { tree, commit, label: `${source} at ${short(commit)}, tree ${short(tree)}` };
}

/** Extracts the `skills` tree into `<destDir>/skills`, which must not exist yet. Returns that directory. */
export function extractSkills(tree: string, skillsRoot: string, destDir: string): string {
  const dir = path.join(destDir, "skills");
  mkdirSync(dir);
  const archive = execFileSync("git", ["-C", skillsRoot, "archive", tree], { maxBuffer: 1 << 30 });
  run("tar", ["-x", "-C", dir], { input: archive });
  return dir;
}

/** The snapshot's collected skill directories (scripts/collect-skills.sh); two with one name refuse. */
export function collectSkills(skillsDir: string, skillsRoot: string): string[] {
  const dirs = run(path.join(skillsRoot, "scripts/collect-skills.sh"), [skillsDir]).split("\0").filter(Boolean);
  const seen = new Map<string, string>();
  for (const dir of dirs) {
    const name = path.basename(dir);
    const other = seen.get(name);
    if (other) throw new Refusal(`two skills are named ${name}: ${other} and ${dir}.`);
    seen.set(name, dir);
  }
  return dirs;
}

/** The `in-progress/to-done` subtree of the running copy, as it stands on disk. */
export function toDoneTree(skillsRoot: string): string {
  const pathspec = "skills/in-progress/to-done";
  return gitIn(skillsRoot, ["rev-parse", `${worktreeTree(skillsRoot, pathspec)}:${pathspec}`]);
}

/** The `in-progress/to-done` subtree of a snapshot's `skills` tree. */
export const toDoneTreeOf = (tree: string, skillsRoot: string): string =>
  gitIn(skillsRoot, ["rev-parse", `${tree}:in-progress/to-done`]);

/** The base Dockerfile as the snapshot holds it. */
export const baseDockerfileOf = (tree: string, skillsRoot: string): string =>
  gitIn(skillsRoot, ["cat-file", "blob", `${tree}:in-progress/to-done/scripts/Dockerfile`], { trim: false });
