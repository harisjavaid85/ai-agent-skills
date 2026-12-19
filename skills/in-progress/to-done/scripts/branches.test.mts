import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { refExists } from "./branches.mts";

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
