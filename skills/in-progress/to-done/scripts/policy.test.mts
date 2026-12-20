// The policy covers what the runtime leaves unconfined, and its static parts
// never block an action a phase prompt requires.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SKILLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SCC = path.join(SKILLS, "productivity/setup-claude-code");
const HOOK = path.join(SCC, "scripts/block-dangerous-bash.sh");

test("the host profile allows gh and git push as a whole", () => {
  const profiles = JSON.parse(readFileSync(path.join(SCC, "profiles.json"), "utf8"));
  assert.deepEqual(profiles.host.allow, ["Bash(gh:*)", "Bash(git push:*)"]);
  assert.deepEqual(profiles.guardrails, { additionalDirectories: [], deny: [], ask: [], allow: [] });
});

test("under that allow rule the hook still blocks the dangerous forms", () => {
  for (const command of [
    "git push --force origin x",
    "git push origin main",
    "gh pr merge 7 --admin",
    "gh pr review 7 --approve",
    "gh api -X POST repos/o/r/issues",
    "gh run cancel 1",
  ]) {
    const r = spawnSync(HOOK, { input: JSON.stringify({ tool_input: { command } }), encoding: "utf8" });
    assert.equal(r.status, 2, command);
  }
});

test("pr-reviewer.md asks for nothing the hook blocks", () => {
  const text = readFileSync(path.join(SKILLS, "in-progress/to-done/pr-reviewer.md"), "utf8");
  for (const blocked of ["reset --hard", "clean -f", "stash", "--no-verify"]) {
    assert.ok(!text.includes(blocked), blocked);
  }
});
