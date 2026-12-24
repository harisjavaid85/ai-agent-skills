// Where a test file's temporary files go: one folder, removed when its process
// ends. As TMPDIR it also holds what its scripts and child processes make.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = mkdtempSync(path.join(tmpdir(), "to-done-test-"));
process.env.TMPDIR = root;
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

export const tmp = (prefix: string): string => mkdtempSync(path.join(root, prefix));
