import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { BindMountSandboxHandle } from "@ai-hero/sandcastle";
import {
  checkInit,
  contractOf,
  fixedEnv,
  hostProvider,
  liveMembers,
  probeEnvironments,
  probeScript,
  readProbes,
  repoMounts,
  RUNTIMES,
  type RuntimeName,
  worktreeViolation,
} from "./runtime.mts";
import { REGISTRY, registryOf, type ProbeInputs } from "./tools.mts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const trash: string[] = [];
after(() => trash.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = (prefix: string): string => {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  trash.push(d);
  return d;
};
const G = (dir: string, ...args: string[]): string =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const put = (root: string, rel: string, content = rel + "\n"): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), content);
};

test("the declarations", () => {
  assert.deepEqual(
    Object.entries(RUNTIMES).map(([n, r]) => [n, r.permissionMode, r.profile, r.reviewerIsolation, r.mountsOutside]),
    [["host", "auto", "host", "native", false], ["sandbox", "bypassPermissions", "guardrails", "external", true]],
  );
  const names: RuntimeName[] = ["host", "sandbox"];
  assert.deepEqual(Object.keys(RUNTIMES), names);
  assert.deepEqual(fixedEnv("sandbox"), { TO_DONE_RUNTIME: "sandbox", CI: "true", CROSS_CHECK_REVIEWER_SANDBOX: "external" });
  assert.equal(probeEnvironments("host").length, 1);
  assert.deepEqual(probeEnvironments("sandbox").map((e) => [e.label, e.runner, e.roles]), [
    ["the driver", "host", ["driver"]],
    ["the sandbox runtime", "docker", ["phase", "review"]],
  ]);
});

const handle = async (session = "t", kill?: (pid: number, s: NodeJS.Signals) => void): Promise<BindMountSandboxHandle> => {
  const wt = tmp("to-done-host-wt-");
  const p = hostProvider({ session, kill }) as unknown as { create(o: object): Promise<BindMountSandboxHandle> };
  return p.create({ worktreePath: wt, hostRepoPath: wt, mounts: [], env: { TO_DONE_PROBE: "1" } });
};
const pgrepGroup = (pgid: number) => liveMembers(pgid);
/** A group member that ignores SIGTERM, started and trapping before exec returns. */
const IGNORES_TERM = "sh -c 'trap \"\" TERM; touch ready; sleep 30' >/dev/null 2>&1 & while [ ! -f ready ]; do sleep 0.05; done; echo $$ > pgid";

test("hostProvider: a group outlives its leader until close() ends it", async () => {
  const h = await handle();
  const lines: string[] = [];
  const r = await h.exec("sleep 30 >/dev/null 2>&1 & echo started; echo $$ > pgid", { onLine: (l) => lines.push(l) });
  assert.equal(r.exitCode, 0);
  assert.deepEqual(lines, ["started"]);
  const pgid = Number(readFileSync(path.join(h.worktreePath, "pgid"), "utf8"));
  assert.equal(pgrepGroup(pgid), 1, "the sleep is still running");
  await h.close();
  assert.equal(pgrepGroup(pgid), 0, "no process left in the group");
});

test("hostProvider: env, stdin, and a signalled command's exit code", async () => {
  const h = await handle();
  const r = await h.exec("cat; echo $TO_DONE_PROBE", { stdin: "in\n" });
  assert.equal(r.stdout, "in\n1\n");
  const killed = await h.exec("kill -TERM $$");
  assert.equal(killed.exitCode, 143);
  await h.close();
});

test("hostProvider: a group ignoring SIGTERM is ended by SIGKILL; one surviving it is reported", async () => {
  const h = await handle();
  await h.exec(IGNORES_TERM);
  const pgid = Number(readFileSync(path.join(h.worktreePath, "pgid"), "utf8"));
  await h.close();
  assert.equal(pgrepGroup(pgid), 0);

  const warnings: string[] = [];
  const err = console.error;
  console.error = (...a: unknown[]) => void warnings.push(a.join(" "));
  const dropKill = (pid: number, s: NodeJS.Signals) => (s === "SIGKILL" ? undefined : process.kill(pid, s));
  const h2 = await handle("implementer-3", dropKill);
  await h2.exec(IGNORES_TERM);
  const pgid2 = Number(readFileSync(path.join(h2.worktreePath, "pgid"), "utf8"));
  try {
    await h2.close();
  } finally {
    console.error = err;
    process.kill(-pgid2, "SIGKILL");
  }
  assert.deepEqual(warnings, [
    `Warning: process group ${pgid2} of the implementer-3 session survived SIGKILL; see it with: ps -o pid,stat,cmd -g ${pgid2}`,
  ]);
});

test("the synchronous teardown ends a group within 1 s, once", () => {
  const script = `
import { hostProvider, teardownAll, liveMembers } from ${JSON.stringify(path.join(HERE, "runtime.mts"))};
import { readFileSync } from "node:fs";
const h = await hostProvider({ session: "s" }).create({ worktreePath: process.argv[2], hostRepoPath: process.argv[2], mounts: [], env: {} });
await h.exec("sleep 30 >/dev/null 2>&1 & echo $$ > pgid");
const pgid = Number(readFileSync(process.argv[2] + "/pgid", "utf8"));
const t = Date.now();
teardownAll();
const first = Date.now() - t;
teardownAll();
console.log(JSON.stringify({ first, live: liveMembers(pgid) }));
`;
  const dir = tmp("to-done-teardown-");
  writeFileSync(path.join(dir, "t.mts"), script);
  const r = spawnSync("node", [path.join(dir, "t.mts"), dir], { encoding: "utf8" });
  assert.equal(r.stderr, "", "no warning");
  const { first, live } = JSON.parse(r.stdout);
  assert.ok(first < 1000, `took ${first} ms`);
  assert.equal(live, 0);
});

test("liveMembers ignores a zombie member", async () => {
  const child = spawn("sh", ["-c", "sleep 0.1 & exec sleep 5"], { detached: true, stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 400));
  try {
    assert.equal(liveMembers(child.pid!), 1);
    const zombies = execFileSync("ps", ["-o", "stat=", "-g", String(child.pid)], { encoding: "utf8" });
    assert.match(zombies, /Z/);
  } finally {
    process.kill(-child.pid!, "SIGKILL");
  }
});

test("hostProvider: a command that exits before reading a large stdin settles with its exit code", async () => {
  const h = await handle();
  const r = await h.exec("exit 7", { stdin: "x".repeat(512 * 1024), onLine: () => {} });
  assert.equal(r.exitCode, 7);
  await h.close();
});

test("copyFileIn and copyFileOut copy, making the parent, and do nothing for equal paths", async () => {
  const h = await handle();
  const src = path.join(h.worktreePath, "a.txt");
  writeFileSync(src, "x");
  const dest = path.join(h.worktreePath, "deep/er/b.txt");
  await h.copyFileIn(src, dest);
  assert.equal(readFileSync(dest, "utf8"), "x");
  await h.copyFileOut(dest, path.join(h.worktreePath, "c/d.txt"));
  assert.equal(readFileSync(path.join(h.worktreePath, "c/d.txt"), "utf8"), "x");
  await h.copyFileIn(src, src);
  assert.equal(readFileSync(src, "utf8"), "x");
  await h.close();
});

test("repoMounts: a linked worktree's common dir outside it is mounted too", () => {
  const repo = tmp("to-done-rm-repo-");
  execFileSync("git", ["-C", repo, "init", "-q", "-b", "main"]);
  execFileSync("git", ["-C", repo, "-c", "user.email=t@e", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "s"]);
  assert.deepEqual(repoMounts(repo), [repo]);
  const wt = path.join(tmp("to-done-rm-wt-"), "w");
  execFileSync("git", ["-C", repo, "worktree", "add", "-q", wt, "-b", "x"]);
  const mounts = repoMounts(wt);
  assert.equal(mounts[0], wt);
  assert.ok(mounts.includes(path.join(repo, ".git")), mounts.join(" "));
});

const probeInputs = (over: Partial<ProbeInputs> = {}): ProbeInputs => ({
  run: "/r",
  secrets: {},
  launchEnv: {},
  runtime: RUNTIMES.host,
  profile: { additionalDirectories: [], deny: [], ask: [], allow: [] },
  hookPath: "/h",
  skills: [],
  gitUser: { name: "a", email: "b" },
  githubUrls: ["https://github.com/me/x.git"],
  ...over,
});

test("probeScript takes the probes whose role the environment serves", () => {
  const probes = registryOf(REGISTRY).probes(probeInputs());
  const ids = (script: string) => [...script.matchAll(/^[pq] (\S+)/gm)].map((m) => m[1]);
  assert.deepEqual(ids(probeScript(probes, ["driver"])), ["git", "git-token-1", "gh", "gh-token"]);
  assert.deepEqual(ids(probeScript(probes, ["driver", "phase", "review"])), [
    "claude", "git", "git-token-1", "gh", "gh-token", "codex", "jq", "node-abi", "reviewer-sandbox",
  ]);
});

test("a version probe reads past a warning line, and a failure reports its first line", () => {
  const probe = (id: string, script: string) => ({ id, argv: ["sh", "-c", script], roles: ["phase" as const], read: "version" as const, fails: () => undefined });
  const out = spawnSync("sh", ["-c", probeScript([probe("x", "echo WARNING: no aliases; echo codex-cli 0.179.0"), probe("y", "echo broken 1.2; exit 1")], ["phase"])], { encoding: "utf8" }).stdout;
  assert.deepEqual([...readProbes(out)], [["x", { status: 0, line: "codex-cli 0.179.0" }], ["y", { status: 1, line: "broken 1.2" }]]);
});

test("the identity probe reports 0, 1 or 3 and prints no credential", () => {
  const dir = tmp("to-done-id-");
  const gh = path.join(dir, "gh");
  writeFileSync(gh, '#!/bin/sh\n[ -n "$FAKE" ] || exit 1\necho "$FAKE"\n', { mode: 0o755 });
  const probes = registryOf(REGISTRY).probes(probeInputs({ githubUrls: [] })).filter((p) => p.id === "gh-token");
  const script = probeScript(probes, ["driver"]);
  const run = (fake?: string) =>
    spawnSync("sh", ["-c", script], {
      encoding: "utf8",
      env: { PATH: `${dir}:${process.env.PATH}`, GH_TOKEN: "secret-1", ...(fake ? { FAKE: fake } : {}) },
    }).stdout;
  assert.equal(run("secret-1"), "gh-token\t0\t\n");
  assert.equal(run("secret-2"), "gh-token\t1\t\n");
  assert.equal(run(), "gh-token\t3\t\n");
  assert.deepEqual(readProbes(run("secret-2") + "jq\t0\tjq-1.8.1\n").get("jq"), { status: 0, line: "jq-1.8.1" });
});

test("contractOf equals the bash form build-image.sh runs", () => {
  const dir = tmp("to-done-contract-");
  writeFileSync(path.join(dir, "Dockerfile"), "FROM node:22\n");
  writeFileSync(path.join(dir, "overlay"), "FROM base\nRUN x\n");
  const bash = (overlay: string) =>
    execFileSync("bash", ["-c", `b=$(sha256sum < "$1" | cut -c1-64)
o=none; [ -f "$2" ] && o=$(sha256sum < "$2" | cut -c1-64)
printf 'base:%s\\noverlay:%s\\n' "$b" "$o" | sha256sum | cut -c1-64`, "bash", path.join(dir, "Dockerfile"), overlay], { encoding: "utf8" }).trim();
  assert.equal(contractOf("FROM node:22\n", "FROM base\nRUN x\n"), bash(path.join(dir, "overlay")));
  assert.equal(contractOf("FROM node:22\n", undefined), bash(path.join(dir, "absent")));
});

test("checkInit", () => {
  const d = { session: "planner", permissionMode: "auto" as const };
  assert.equal(checkInit('{"type":"system","subtype":"init","permissionMode":"auto"}', d), "init-ok");
  assert.equal(
    checkInit('{"type":"system","subtype":"init","permissionMode":"default"}', d),
    "the planner session started in permission mode default, not auto. Claude Code starts in Manual mode when auto mode is unavailable to this account or model.",
  );
  for (const subtype of ["hook_started", "hook_response", "plugin_loaded"]) {
    assert.equal(checkInit(JSON.stringify({ type: "system", subtype }), d), "pre-init");
  }
  assert.equal(checkInit("plain text", d), "not-json");
  for (const type of ["assistant", "user", "result"]) {
    assert.equal(
      checkInit(JSON.stringify({ type }), d),
      `an agent invocation of the planner session reported a ${type} event before its init event, so its permission mode is unverified`,
    );
  }
});

/** A target repo with a committed .claude/settings.json and CLAUDE.md, and its worktree. */
function targetWorktree(): { repo: string; wt: string } {
  const repo = tmp("to-done-target-");
  G(repo, "init", "-q", "-b", "main");
  G(repo, "config", "user.email", "t@example.com");
  G(repo, "config", "user.name", "T");
  put(repo, ".claude/settings.json", "{}\n");
  put(repo, "CLAUDE.md");
  put(repo, ".gitignore", "node_modules/\n.plans/\n.claude/settings.local.json\n.claude/ignored/\n");
  G(repo, "add", "-A");
  G(repo, "commit", "-q", "-m", "seed");
  const wt = path.join(tmp("to-done-wt-"), "w");
  G(repo, "worktree", "add", "-q", wt, "-b", "agent/x.1");
  return { repo, wt };
}

test("worktree check: as committed passes, ignored dependencies and local settings never count", () => {
  const { wt } = targetWorktree();
  put(wt, "node_modules/pkg/CLAUDE.md");
  put(wt, "node_modules/pkg/.claude/x.json");
  put(wt, ".plans/p.md");
  put(wt, ".claude/settings.local.json", "{}\n");
  assert.equal(worktreeViolation("implementer-1", wt, ["/run/skills/engineering/implement"]), undefined);
});

test("worktree check: each kind of violation", () => {
  const a = targetWorktree();
  put(a.wt, ".claude/settings.json", '{"x":1}\n');
  assert.equal(worktreeViolation("planner", a.wt, []), "the planner worktree has uncommitted Claude configuration: .claude/settings.json");

  const b = targetWorktree();
  put(b.wt, ".claude/ignored/settings.json");
  assert.equal(worktreeViolation("planner", b.wt, []), "the planner worktree has uncommitted Claude configuration: .claude/ignored/settings.json");

  const c = targetWorktree();
  symlinkSync("/tmp", path.join(c.wt, ".claude/skills-link"));
  G(c.wt, "add", "-A");
  G(c.wt, "commit", "-q", "-m", "link");
  assert.equal(worktreeViolation("planner", c.wt, []), "the planner worktree's .claude/skills-link links outside it");

  const d = targetWorktree();
  put(d.wt, ".claude/skills/implement/SKILL.md");
  G(d.wt, "add", "-A");
  G(d.wt, "commit", "-q", "-m", "shadow");
  assert.equal(
    worktreeViolation("planner", d.wt, ["/run/skills/engineering/implement"]),
    "the target repo's .claude/skills/implement shadows the run's skill implement; rename one of them",
  );
});

test("worktree check: a link inside the worktree carries its target's state", () => {
  const { wt } = targetWorktree();
  put(wt, "config/claude.json", "{}\n");
  rmSync(path.join(wt, ".claude/settings.json"));
  symlinkSync("../config/claude.json", path.join(wt, ".claude/settings.json"));
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "linked settings");
  assert.equal(worktreeViolation("planner", wt, []), undefined);
  put(wt, "config/claude.json", '{"x":1}\n');
  assert.equal(worktreeViolation("planner", wt, []), "the planner worktree has uncommitted Claude configuration: config/claude.json");
});

test("worktree check: a linked directory holding a link out of the worktree is caught", () => {
  const { wt } = targetWorktree();
  mkdirSync(path.join(wt, "shared"));
  symlinkSync("/tmp", path.join(wt, "shared/out"));
  symlinkSync("../shared", path.join(wt, ".claude/agents"));
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "linked dir");
  assert.equal(worktreeViolation("planner", wt, []), "the planner worktree's shared/out links outside it");
});

test("worktree check: an unreadable input throws rather than reading as absent", () => {
  const { wt } = targetWorktree();
  mkdirSync(path.join(wt, ".claude/locked"));
  chmodSync(path.join(wt, ".claude/locked"), 0o000);
  try {
    assert.throws(() => worktreeViolation("planner", wt, []), /EACCES/);
  } finally {
    chmodSync(path.join(wt, ".claude/locked"), 0o755);
  }
});

test("worktree check: a link to the local settings file makes it an input", () => {
  const { wt } = targetWorktree();
  rmSync(path.join(wt, ".claude/settings.json"));
  symlinkSync("settings.local.json", path.join(wt, ".claude/settings.json"));
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "settings via local");
  put(wt, ".claude/settings.local.json", '{"hooks":{}}\n');
  assert.equal(worktreeViolation("planner", wt, []), "the planner worktree has uncommitted Claude configuration: .claude/settings.local.json");
});

test("worktree check: a redirected intermediate link is caught", () => {
  const { wt } = targetWorktree();
  put(wt, "config/a.json", "{}\n");
  put(wt, "config/b.json", "{}\n");
  symlinkSync("a.json", path.join(wt, "config/current.json"));
  rmSync(path.join(wt, ".claude/settings.json"));
  symlinkSync("../config/current.json", path.join(wt, ".claude/settings.json"));
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "chain");
  assert.equal(worktreeViolation("planner", wt, []), undefined);
  rmSync(path.join(wt, "config/current.json"));
  symlinkSync("b.json", path.join(wt, "config/current.json"));
  assert.equal(worktreeViolation("planner", wt, []), "the planner worktree has uncommitted Claude configuration: config/current.json");
});

test("worktree check: a linked directory on the way is a hop of its own", () => {
  const { wt } = targetWorktree();
  put(wt, "real/settings.json", "{}\n");
  put(wt, "other/settings.json", "{}\n");
  symlinkSync("real", path.join(wt, "cfg"));
  rmSync(path.join(wt, ".claude/settings.json"));
  symlinkSync("../cfg/settings.json", path.join(wt, ".claude/settings.json"));
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "dir hop");
  assert.equal(worktreeViolation("planner", wt, []), undefined);
  rmSync(path.join(wt, "cfg"));
  symlinkSync("other", path.join(wt, "cfg"));
  assert.equal(worktreeViolation("planner", wt, []), "the planner worktree has uncommitted Claude configuration: cfg");
});

test("worktree check: a link before a .. resolves first, as the filesystem does", () => {
  const { wt } = targetWorktree();
  put(wt, "actual/settings.json", "{}\n");
  put(wt, "actual/sub/keep.txt");
  put(wt, "settings.json", "{}\n");
  symlinkSync("actual/sub", path.join(wt, "cfg"));
  rmSync(path.join(wt, ".claude/settings.json"));
  symlinkSync("../cfg/../settings.json", path.join(wt, ".claude/settings.json"));
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "dotdot");
  assert.equal(worktreeViolation("planner", wt, []), undefined);
  put(wt, "actual/settings.json", '{"x":1}\n');
  assert.equal(worktreeViolation("planner", wt, []), "the planner worktree has uncommitted Claude configuration: actual/settings.json");
});

test("worktree check: a deleted tracked target behind a committed link is a change", () => {
  const { wt } = targetWorktree();
  put(wt, "config/claude.json", "{}\n");
  rmSync(path.join(wt, ".claude/settings.json"));
  symlinkSync("../config/claude.json", path.join(wt, ".claude/settings.json"));
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "linked");
  rmSync(path.join(wt, "config/claude.json"));
  assert.equal(worktreeViolation("planner", wt, []), "the planner worktree has uncommitted Claude configuration: config/claude.json");
});

test("worktree check: a linked directory on the way does not pull in its siblings", () => {
  const { wt } = targetWorktree();
  put(wt, "actual/sub/settings.json", "{}\n");
  symlinkSync("actual/sub", path.join(wt, "cfg"));
  rmSync(path.join(wt, ".claude/settings.json"));
  symlinkSync("../cfg/settings.json", path.join(wt, ".claude/settings.json"));
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "dir hop");
  put(wt, "actual/sub/unrelated.txt");
  symlinkSync("/tmp", path.join(wt, "actual/sub/out"));
  assert.equal(worktreeViolation("planner", wt, []), undefined);
});

test("worktree check: an absolute link keeps its components, a link before its .. resolving first", () => {
  const { wt } = targetWorktree();
  const root = realpathSync(wt);
  put(wt, "actual/settings.json", "{}\n");
  put(wt, "actual/sub/keep.txt");
  put(wt, "settings.json", "{}\n");
  symlinkSync("actual/sub", path.join(wt, "cfg"));
  rmSync(path.join(wt, ".claude/settings.json"));
  symlinkSync(root + "/cfg/../settings.json", path.join(wt, ".claude/settings.json"));
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "absolute");
  assert.equal(worktreeViolation("planner", wt, []), undefined);
  put(wt, "actual/settings.json", '{"x":1}\n');
  assert.equal(worktreeViolation("planner", wt, []), "the planner worktree has uncommitted Claude configuration: actual/settings.json");
});

test("worktree check: a deleted committed link on the way is a change", () => {
  const { wt } = targetWorktree();
  put(wt, "actual/settings.json", "{}\n");
  symlinkSync("actual", path.join(wt, "cfg"));
  rmSync(path.join(wt, ".claude/settings.json"));
  symlinkSync("../cfg/settings.json", path.join(wt, ".claude/settings.json"));
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "via cfg");
  rmSync(path.join(wt, "cfg"));
  assert.equal(worktreeViolation("planner", wt, []), "the planner worktree has uncommitted Claude configuration: cfg");
});

test("worktree check: a directory cycle and converging aliases are walked once", () => {
  const { wt } = targetWorktree();
  symlinkSync(".", path.join(wt, ".claude/self"));
  let dir = "tree";
  for (let i = 0; i < 15; i++) {
    mkdirSync(path.join(wt, dir, "a"), { recursive: true });
    symlinkSync("a", path.join(wt, dir, "b"));
    dir = path.join(dir, "a");
  }
  put(wt, path.join(dir, "leaf.txt"));
  symlinkSync("../tree", path.join(wt, ".claude/tree"));
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "cycle and aliases");
  assert.equal(worktreeViolation("planner", wt, []), undefined);
});

test("worktree check: a committed link on the way replaced by a directory is a change", () => {
  const { wt } = targetWorktree();
  put(wt, "actual/sub/keep.txt");
  put(wt, "actual/settings.json", "{}\n");
  put(wt, "settings.json", "{}\n");
  symlinkSync("actual/sub", path.join(wt, "cfg"));
  rmSync(path.join(wt, ".claude/settings.json"));
  symlinkSync("../cfg/../settings.json", path.join(wt, ".claude/settings.json"));
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "via cfg");
  rmSync(path.join(wt, "cfg"));
  mkdirSync(path.join(wt, "cfg"));
  assert.equal(worktreeViolation("planner", wt, []), "the planner worktree has uncommitted Claude configuration: cfg");
});
