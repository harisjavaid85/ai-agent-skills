import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { claudeCode } from "@ai-hero/sandcastle";
import { RUNTIMES } from "./runtime.mts";
import {
  checkRemote,
  claudeSettings,
  REGISTRY,
  registryOf,
  sharedSessionStorage,
  withArgs,
  type AgentTool,
  type Profile,
  type ResolveInputs,
} from "./tools.mts";

const SCC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../productivity/setup-claude-code");
const trash: string[] = [];
after(() => trash.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = (prefix: string): string => {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  trash.push(d);
  return d;
};
const registry = registryOf(REGISTRY);
const HOST: Profile = { additionalDirectories: ["~/.claude/skills"], deny: ["Read(./.env)"], ask: ["Bash(npm publish:*)"], allow: ["Bash(gh:*)", "Bash(git push:*)"] };
const GUARD: Profile = { additionalDirectories: [], deny: [], ask: [], allow: [] };
const secrets = { GH_TOKEN: "gh-x", CLAUDE_CODE_OAUTH_TOKEN: "cc-x" };
const inputs = (over: Partial<ResolveInputs> = {}): ResolveInputs => ({
  run: tmp("to-done-tools-run-"),
  secrets,
  launchEnv: {},
  runtime: RUNTIMES.host,
  ...over,
});

/** An unsigned JWT carrying only an expiry. */
const jwt = (exp: number): string =>
  [{ alg: "none" }, { exp }].map((o) => Buffer.from(JSON.stringify(o)).toString("base64url")).join(".") + ".x";
const login = (dir: string, name = "auth.json", exp = Date.now() / 1000 + 900_000): string => {
  mkdirSync(dir, { recursive: true });
  const f = path.join(dir, name);
  writeFileSync(f, JSON.stringify({ tokens: { access_token: jwt(Math.round(exp)) } }));
  return f;
};

test("sanitizeEnv removes every owned variable and keeps the project tools'", () => {
  const env: Record<string, string | undefined> = Object.fromEntries(
    ["CLAUDECODE", "CLAUDE_X", "ANTHROPIC_BASE_URL", "GIT_DIR", "GH_HOST", "GITHUB_TOKEN", "CODEX_HOME", "OPENAI_API_KEY", "TO_DONE_MODEL", "PATH", "HOME", "DOCKER_HOST"].map((k) => [k, "v"]),
  );
  const run = "/r";
  const values = registry.agentEnv(run, registry.bindAll(inputs({ run })), "host");
  registry.sanitizeEnv(env, values);
  for (const k of ["CLAUDECODE", "CLAUDE_X", "ANTHROPIC_BASE_URL", "GIT_DIR", "GH_HOST", "GITHUB_TOKEN", "OPENAI_API_KEY", "TO_DONE_MODEL"]) {
    assert.equal(env[k], undefined, k);
  }
  for (const k of ["PATH", "HOME", "DOCKER_HOST"]) assert.equal(env[k], "v", k);
  assert.equal(env.CODEX_HOME, "/r/tools/codex");
  assert.equal(env.TO_DONE_RUNTIME, "host");
  assert.equal(env.CI, "true");
  assert.equal(env.CROSS_CHECK_REVIEWER_SANDBOX, "native");
  assert.equal(env.GH_TOKEN, "gh-x");
});

test("agentEnv names are the same in both runtimes and carry the command-line git config", () => {
  const host = registry.agentEnv("/r", registry.bindAll(inputs()), "host");
  const sandbox = registry.agentEnv("/r", registry.bindAll(inputs({ runtime: RUNTIMES.sandbox })), "sandbox");
  assert.deepEqual(Object.keys(host).sort(), Object.keys(sandbox).sort());
  assert.deepEqual(
    Object.keys(host).sort(),
    ["CI", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "CROSS_CHECK_REVIEWER_SANDBOX", "GH_CONFIG_DIR", "GH_TOKEN",
      "GIT_CONFIG_COUNT", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_KEY_0", "GIT_CONFIG_KEY_1", "GIT_CONFIG_KEY_2", "GIT_CONFIG_KEY_3",
      "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_VALUE_1", "GIT_CONFIG_VALUE_2", "GIT_CONFIG_VALUE_3", "TO_DONE_RUNTIME"],
  );
  assert.equal(host.GIT_CONFIG_COUNT, "4");
  assert.equal(host.GIT_CONFIG_KEY_3, "status.showUntrackedFiles");
  assert.equal(host.GIT_CONFIG_VALUE_3, "normal");
  assert.equal(host.GIT_CONFIG_VALUE_1, "!gh auth git-credential");
  assert.equal(sandbox.CROSS_CHECK_REVIEWER_SANDBOX, "external");
});

test("the git config file holds exactly the user, the two rewrites and the excludes file", () => {
  const i = inputs();
  registry.writeTools({ ...i, profile: HOST, hookPath: "/h.sh", skills: [], gitUser: { name: "A B", email: "a@b" } }, registry.bindAll(i));
  const file = path.join(i.run, "tools/git/config");
  assert.equal(
    execFileSync("git", ["config", "--file", file, "--list"], { encoding: "utf8" }),
    "user.name=A B\nuser.email=a@b\nurl.https://github.com/.insteadof=git@github.com:\nurl.https://github.com/.insteadof=ssh://git@github.com/\ncore.excludesfile=/dev/null\n",
  );
  assert.ok(lstatSync(path.join(i.run, "tools/gh")).isDirectory());
});

test("registryOf binds, sanitizes and declares only the tools it is given", () => {
  const two = registryOf(REGISTRY.filter((t) => t.name === "gh" || t.name === "git"));
  assert.deepEqual(two.ownedPrefixes, ["GIT_", "GH_", "GITHUB_", "TO_DONE_"]);
  assert.deepEqual(two.declaredSecrets, ["GH_TOKEN"]);
  assert.deepEqual([...two.bindAll(inputs()).keys()], ["git", "gh"]);
  const env: Record<string, string | undefined> = { CLAUDECODE: "1", GH_HOST: "x" };
  two.sanitizeEnv(env, {});
  assert.deepEqual(env, { CLAUDECODE: "1" });
  assert.throws(() => two.sessionTool(), /declares 0 session tools/);
  assert.equal(registry.sessionTool().name, "claude");
});

test("sharedSessionStorage finds a transcript by id and copies nothing", async () => {
  const dir = tmp("to-done-projects-");
  mkdirSync(path.join(dir, "-tmp-x--sandcastle-worktrees-w"));
  const file = path.join(dir, "-tmp-x--sandcastle-worktrees-w", "abc.jsonl");
  writeFileSync(file, '{"x":1}\n');
  const s = sharedSessionStorage(dir);
  const cwd = "/tmp/x/.sandcastle/worktrees/w";
  assert.equal(await s.existsOnHost(cwd, "abc"), true);
  assert.equal(s.hostSessionFilePath(cwd, "abc"), file);
  assert.equal(await s.readHostSession(cwd, "abc"), '{"x":1}\n');
  const handle = { copyFileIn: () => assert.fail("copied in"), copyFileOut: () => assert.fail("copied out") } as never;
  await s.captureToHost({ hostCwd: cwd, sandboxCwd: cwd, sessionId: "abc", handle });
  await s.resumeIntoSandbox({ hostCwd: cwd, sandboxCwd: cwd, sessionId: "abc", handle });
  await assert.rejects(s.captureToHost({ hostCwd: cwd, sandboxCwd: cwd, sessionId: "nope", handle }), {
    message: `no transcript for session nope under ${dir}`,
  });
  assert.equal(s.hostSessionFilePath(cwd, "nope"), path.join(dir, "nope.jsonl"));
});

test("withArgs appends the setting sources and leaves stdin alone", () => {
  const p = withArgs(claudeCode("opus", { permissionMode: "auto" }), ["--setting-sources", "user,project"]);
  const cmd = p.buildPrintCommand({ prompt: "hi", dangerouslySkipPermissions: true });
  assert.match(cmd.command, /--permission-mode auto .* -p - --setting-sources user,project$/);
  assert.equal(cmd.stdin, "hi");
});

test("claudeSettings: the profile's lists and the hook, no additionalDirectories", () => {
  assert.deepEqual(claudeSettings(HOST, "/run/skills/hook.sh"), {
    permissions: { deny: HOST.deny, ask: HOST.ask, allow: HOST.allow },
    hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "/run/skills/hook.sh" }] }] },
  });
  assert.deepEqual((claudeSettings(GUARD, "/h") as { permissions: object }).permissions, { deny: [], ask: [], allow: [] });
});

const codexTool = REGISTRY.find((t) => t.name === "codex") as AgentTool;
const bindCodex = (file: string, over: Partial<ResolveInputs> = {}) =>
  codexTool.bind(inputs({ secrets: { ...secrets, CODEX_AUTH_FILE: file }, ...over }));

test("codex in a sandbox: the login's directory must be its own", () => {
  const own = login(tmp("to-done-codex-own-"));
  writeFileSync(own + ".lock", "");
  writeFileSync(path.join(path.dirname(own), ".auth-x"), "");
  assert.equal(bindCodex(own, { runtime: RUNTIMES.sandbox }).problem, undefined);

  const home = tmp("to-done-home-");
  const inHome = login(path.join(home, ".codex"));
  const savedHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const p = bindCodex(inHome, { runtime: RUNTIMES.sandbox }).problem!;
    assert.match(p, /sits in .*\.codex, which is a Codex home, and a sandbox run mounts that directory read-write\. Give the login a directory of its own once, with:\n  mkdir -m 700 ~\/\.config\/codex-auth && mv -n '.*; }\n  which leaves a link at the old path$/);
    assert.equal(bindCodex(inHome).problem, undefined, "the host mounts nothing");
  } finally {
    process.env.HOME = savedHome;
  }

  const shared = login(tmp("to-done-codex-shared-"));
  writeFileSync(path.join(path.dirname(shared), "other.txt"), "");
  assert.match(bindCodex(shared, { runtime: RUNTIMES.sandbox }).problem!, /which also holds other\.txt, and/);
  const withDir = login(tmp("to-done-codex-dir-"));
  mkdirSync(path.join(path.dirname(withDir), "sub"));
  assert.match(bindCodex(withDir, { runtime: RUNTIMES.sandbox }).problem!, /which also holds sub, and/);
  assert.equal(bindCodex(withDir).problem, undefined);
});

test("codex: the link follows the bound login, and revalidate re-reads it", () => {
  const file = login(tmp("to-done-codex-link-"));
  const i = inputs({ secrets: { ...secrets, CODEX_AUTH_FILE: file } });
  const bindings = registry.bindAll(i);
  const codex = bindings.get("codex")!;
  assert.match(codex.label, /\(10d left\)$/);
  registry.writeTools({ ...i, profile: HOST, hookPath: "/h", skills: [], gitUser: { name: "a", email: "b" } }, bindings);
  assert.equal(readlinkSync(path.join(i.run, "tools/codex/auth.json")), file);
  assert.equal(codex.revalidate(), undefined);
  login(path.dirname(file), "auth.json", Date.now() / 1000 - 3600);
  assert.match(codex.revalidate()!, /expired 1h ago/);
  unlinkSync(file);
  assert.equal(codex.revalidate(), `${file} does not exist; run \`codex login\``);

  const broken = inputs({ secrets: { ...secrets, CODEX_AUTH_FILE: "/nonexistent/auth.json" } });
  const none = registry.bindAll(broken);
  assert.equal(none.get("codex")!.label, "none");
  registry.writeTools({ ...broken, profile: HOST, hookPath: "/h", skills: [], gitUser: { name: "a", email: "b" } }, none);
  assert.equal(existsSync(path.join(broken.run, "tools/codex/auth.json")), false);
});

test("a credential in a non-JSON login file reaches no problem text; a key wins as metered", () => {
  const dir = tmp("to-done-codex-bad-");
  const file = path.join(dir, "auth.json");
  writeFileSync(file, "SENTINEL-secret-value");
  const b = bindCodex(file);
  assert.equal(b.problem, `${file} is not valid JSON`);
  assert.doesNotMatch(b.problem!, /SENTINEL/);
  const key = codexTool.bind(inputs({ secrets: { ...secrets, CODEX_API_KEY: "k" } }));
  assert.deepEqual([key.label, key.env], ["CODEX_API_KEY (metered)", { CODEX_API_KEY: "k" }]);
});

test("claude and gh bindings: the first set secret only, metered marked, missing refused", () => {
  const both = registry.bindAll(inputs({ secrets: { GH_TOKEN: "g", CLAUDE_CODE_OAUTH_TOKEN: "c", ANTHROPIC_API_KEY: "a" } }));
  assert.deepEqual(both.get("claude")!.env, { CLAUDE_CODE_OAUTH_TOKEN: "c" });
  const api = registry.bindAll(inputs({ secrets: { GH_TOKEN: "g", ANTHROPIC_API_KEY: "a" } }));
  assert.equal(api.get("claude")!.label, "ANTHROPIC_API_KEY (metered)");
  const none = registry.bindAll(inputs({ secrets: {} }));
  assert.equal(none.get("gh")!.problem, ".to-done/secrets sets no GH_TOKEN");
  assert.equal(none.get("claude")!.problem, ".to-done/secrets sets no CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY");
});

test("the claude config: settings, one link per collected skill, a projects directory", () => {
  const i = inputs();
  const skills = ["/run/skills/engineering/implement", "/run/skills/productivity/commit"];
  registry.writeTools({ ...i, profile: HOST, hookPath: "/h.sh", skills, gitUser: { name: "a", email: "b" } }, registry.bindAll(i));
  const dir = path.join(i.run, "tools/claude");
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, "settings.json"), "utf8")), claudeSettings(HOST, "/h.sh"));
  assert.equal(readlinkSync(path.join(dir, "skills/implement")), skills[0]);
  assert.equal(readlinkSync(path.join(dir, "skills/commit")), skills[1]);
  assert.ok(lstatSync(path.join(dir, "projects")).isDirectory());
});

test("the hook command runs from a checkout path holding a space", () => {
  const dir = path.join(tmp("to-done-hook-"), "skills repo");
  mkdirSync(dir);
  const hook = path.join(dir, "block-dangerous-bash.sh");
  copyFileSync(path.join(SCC, "scripts/block-dangerous-bash.sh"), hook);
  const command = ((claudeSettings(HOST, hook) as { hooks: { PreToolUse: { hooks: { command: string }[] }[] } }).hooks.PreToolUse[0]!.hooks[0]!.command);
  const r = spawnSync("sh", ["-c", command], { input: JSON.stringify({ tool_input: { command: "git push --force origin x" } }), encoding: "utf8" });
  assert.equal(r.status, 2, r.stderr);
});

test("the remote check refuses user info in any URL form and never prints it", () => {
  for (const url of [
    "ssh://user:SENTINEL@github.com/o/r.git",
    "user:SENTINEL@example.com:o/r.git",
    "https://SENTINEL@example.com/o/r.git",
    "SENTINEL@github.com:o/r.git",
    "https://u:SENT@INEL@example.com/o/r.git",
    "ssh://SENTINEL@gitlab.example.com/o/r.git",
  ]) {
    const repo = tmp("to-done-remote-");
    execFileSync("git", ["-C", repo, "init", "-q"]);
    execFileSync("git", ["-C", repo, "remote", "add", "origin", url]);
    const { refusal } = checkRemote(repo);
    assert.match(refusal ?? "", /^origin's fetch URL carries credentials \(.*\*\*\*@.*\)\. A run reaches GitHub with GH_TOKEN only; remove them: git remote set-url origin /, url);
    assert.doesNotMatch(refusal!, /SENT|INEL/, url);
  }
});
