// The phase contract, end to end on the host with stub agent tools: what a
// session sees and leaves behind, and what the driver does with a violation,
// a kill, a signal, and a review. Each case runs in its own child process.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run, Output, type SandboxProvider, type BindMountSandboxHandle } from "@ai-hero/sandcastle";
import { z } from "zod";
import { boundary, hostProvider, RUNTIMES } from "./runtime.mts";
import { REGISTRY, registryOf, withArgs } from "./tools.mts";
import { ContractError } from "./failures.mts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOOP = path.join(HERE, "loop.mts");
const REPO = path.resolve(HERE, "../../../..");
const SCC = path.join(REPO, "skills/productivity/setup-claude-code");

const G = (dir: string, ...args: string[]): string =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const put = (root: string, rel: string, content = rel + "\n"): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), content);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (tag: string): boolean => spawnSync("pgrep", ["-f", tag]).status === 0;
/** Kills the processes carrying tag and waits until none is left. */
async function reap(tag: string): Promise<void> {
  spawnSync("pkill", ["-KILL", "-f", tag]);
  for (let i = 0; i < 50 && alive(tag); i++) await sleep(100);
  assert.equal(alive(tag), false, "no " + tag + " process is left");
}

// ---------------------------------------------------------------------------
// The stubs (stubs/): claude names its role from the prompt and sources
// $STUB_DIR/<role>[-retry].sh when the case wrote one; gh keeps one PR (#7)
// once $STUB_DIR/pr.json exists. Every call is recorded under $STUB_DIR.
// ---------------------------------------------------------------------------



function stubs(dir: string): string {
  const bin = path.join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  for (const tool of ["claude", "gh"]) copyFileSync(path.join(HERE, "stubs", tool), path.join(bin, tool));
  writeFileSync(path.join(bin, "codex"), "#!/bin/sh\necho codex 9.9.9\n", { mode: 0o755 });
  return bin;
}
const calls = (stub: string): string[] =>
  existsSync(path.join(stub, "calls")) ? readFileSync(path.join(stub, "calls"), "utf8").trim().split("\n") : [];

// ---------------------------------------------------------------------------
// Session cases: run() with the agent and the real hostProvider() wrapped by
// boundary(), as loop.mts's runSession builds them.
// ---------------------------------------------------------------------------

type SessionCase = { name: string; root: string };

async function sessionChild(c: SessionCase): Promise<unknown> {
  const { root } = c;
  const target = path.join(root, "target");
  const runDir = path.join(root, "run");
  const stub = path.join(root, "stub");
  const registry = registryOf(REGISTRY);
  const runtime = RUNTIMES.host;
  const secrets = { GH_TOKEN: "tok-1", CLAUDE_CODE_OAUTH_TOKEN: "cc-1" };
  const inputs = { run: runDir, secrets, launchEnv: { ...process.env }, runtime };
  const bindings = registry.bindAll(inputs);
  mkdirSync(runDir, { mode: 0o700 });
  registry.writeTools(
    { ...inputs, profile: JSON.parse(readFileSync(path.join(SCC, "profiles.json"), "utf8")).host, hookPath: path.join(SCC, "scripts/block-dangerous-bash.sh"), skills: ["/x/implement"], gitUser: { name: "T", email: "t@e" } },
    bindings,
  );
  const env = registry.agentEnv(runDir, bindings, "host");
  registry.sanitizeEnv(process.env, env);
  process.chdir(target);

  const copies: string[] = [];
  const session = async (name: string, opts: Record<string, unknown>, kill?: (pid: number, s: NodeJS.Signals) => void) => {
    const tool = registry.sessionTool();
    const agent = withArgs(tool.session!("opus", { permissionMode: "auto" }, runDir), tool.args);
    const base = hostProvider({ session: name, kill }) as SandboxProvider & { create(o: object): Promise<BindMountSandboxHandle> };
    const spied = {
      ...base,
      create: async (o: object) => {
        const h = await base.create(o);
        return { ...h, copyFileIn: (a: string, b: string) => (copies.push(a), h.copyFileIn(a, b)), copyFileOut: (a: string, b: string) => (copies.push(a), h.copyFileOut(a, b)) };
      },
    } as unknown as SandboxProvider;
    const b = boundary(agent, spied, { session: name, env, permissionMode: "auto", skills: ["/x/implement"] });
    try {
      const result = await run({
        cwd: target,
        name,
        branchStrategy: { type: "branch", branch: (opts.branch as string) ?? "agent/s.1", baseBranch: "main" },
        prompt: "emit <outcome>",
        maxIterations: 1,
        completionSignal: "<promise>COMPLETE</promise>",
        logging: { type: "file", path: path.join(runDir, name + ".log") },
        ...opts,
        agent: b.agent,
        sandbox: b.provider,
      } as never) as { iterations: { sessionId?: string; sessionFilePath?: string }[]; output?: unknown };
      if (b.violation()) throw new ContractError(b.violation()!);
      return { ok: true, result };
    } catch (e) {
      return { ok: false, violation: b.violation(), contract: e instanceof ContractError || !!b.violation(), error: String(e) };
    }
  };

  const script = (role: string, body: string) => writeFileSync(path.join(stub, role + ".sh"), body);
  const tag = "stub-" + path.basename(root).replace(/[^A-Za-z0-9]/g, "-");
  switch (c.name) {
    case "default": {
      script("session", 'hooks; init; transcript; bash -c "exec -a ' + tag + ' sleep 30" >/dev/null 2>&1 & done_');
      const before = listing(process.env.HOME!);
      const r = await session("s", {});
      return {
        r,
        homeSame: listing(process.env.HOME!) === before,
        git: readFileSync(path.join(runDir, "tools/git/config"), "utf8"),
        copies,
        projects: path.join(runDir, "tools/claude/projects"),
        left: alive(tag) || inside(path.join(target, ".sandcastle")).length > 0,
      };
    }
    case "retry": {
      script("session", 'hooks; init; transcript; done_ "<outcome>not json</outcome>"');
      script("session-retry", 'init; transcript; result "<outcome>{\\"ok\\":true}</outcome>"');
      const ok = await session("s", { output: Output.object({ tag: "outcome", schema: z.object({ ok: z.boolean() }), maxRetries: 1 }) });
      script("session-retry", "transcript");
      const noInit = await session("t", { branch: "agent/s.2", output: Output.object({ tag: "outcome", schema: z.object({ ok: z.boolean() }), maxRetries: 1 }) });
      return { ok, noInit, calls: calls(stub) };
    }
    case "default-mode": {
      script("session", 'hooks; init default; sleep 3; touch "$STUB_DIR/marker"; done_');
      const r = await session("s", {});
      await sleep(5000);
      return { r, marker: existsSync(path.join(stub, "marker")) };
    }
    case "fail-mid-session": {
      script("session", 'init; transcript; bash -c "exec -a ' + tag + ' sleep 30" & touch "$STUB_DIR/started"; sleep 30');
      void session("s", {});
      for (let i = 0; i < 300 && !existsSync(path.join(stub, "started")); i++) await sleep(100);
      console.log(JSON.stringify({ started: existsSync(path.join(stub, "started")), tag }));
      // What loop.mts's fail() does: print the reason, then exit 2.
      console.error("Refusing to start: a reason");
      process.exit(2);
    }
    case "exit-early":
      script("session", "exit 1");
      return session("s", {});
    case "acts-first":
      script("session", 'printf \'{"type":"assistant","message":{"content":[]}}\\n\'; init; done_');
      return session("s", {});
    case "idle": {
      script("session", 'init; transcript; bash -c "exec -a ' + tag + ' sleep 30" & sleep 30');
      const r = await session("s", { idleTimeoutSeconds: 1 });
      return { r, left: alive(tag) };
    }
    case "worktree": {
      const dirty = await session("dirty", { hooks: { sandbox: { onSandboxReady: [{ command: "echo '{\"x\":1}' > .claude/settings.json" }] } } });
      G(target, "branch", "agent/s.shadow", "main");
      const wt = path.join(root, "wt");
      G(target, "worktree", "add", "-q", wt, "agent/s.shadow");
      put(wt, ".claude/skills/implement/SKILL.md");
      G(wt, "add", "-A");
      G(wt, "commit", "-q", "-m", "shadow");
      G(target, "worktree", "remove", "--force", wt);
      const shadow = await session("shadow", { branch: "agent/s.shadow" });
      const ignored = await session("ignored", { branch: "agent/s.3", hooks: { sandbox: { onSandboxReady: [{ command: "mkdir -p .claude/ignored && echo x > .claude/ignored/settings.json" }] } } });
      // Left by an earlier session in the worktree sandcastle reuses for agent/s.4.
      G(target, "worktree", "add", "-q", "-b", "agent/s.4", path.join(target, ".sandcastle/worktrees/agent-s.4"), "main");
      put(path.join(target, ".sandcastle/worktrees/agent-s.4"), ".claude/ignored/skills/x/SKILL.md");
      const ignoredSkill = await session("ignored-skill", { branch: "agent/s.4" });
      G(target, "branch", "agent/s.link", "main");
      G(target, "worktree", "add", "-q", wt, "agent/s.link");
      mkdirSync(path.join(wt, ".claude/skills"), { recursive: true });
      symlinkSync("/tmp", path.join(wt, ".claude/skills/y"));
      G(wt, "add", "-A");
      G(wt, "commit", "-q", "-m", "link");
      G(target, "worktree", "remove", "--force", wt);
      const link = await session("link", { branch: "agent/s.link" });
      const clean = await session("clean", { branch: "agent/s.5", hooks: { sandbox: { onSandboxReady: [{ command: "mkdir -p node_modules/pkg/.claude .plans && echo x > node_modules/pkg/CLAUDE.md && echo x > node_modules/pkg/.claude/x.json && echo x > .plans/p.md && echo {} > .claude/settings.local.json" }] } } });
      return { dirty, shadow, ignored, ignoredSkill, link, clean, calls: calls(stub) };
    }
    case "dotenv": {
      await session("one", {});
      put(target, ".sandcastle/.env", "ROGUE=1\nGH_TOKEN=other\n");
      await session("two", { branch: "agent/s.2" });
      return { env: readFileSync(path.join(stub, "env.session"), "utf8") };
    }
    case "survivor": {
      script("session", 'init; transcript; bash -c "trap \\"\\" TERM; exec -a ' + tag + ' sleep 30" >/dev/null 2>&1 & sleep 0.3; done_');
      const warnings: string[] = [];
      const err = console.error;
      console.error = (...a: unknown[]) => void warnings.push(a.join(" "));
      const r = await session("s", {}, (pid, s) => (s === "SIGKILL" ? undefined : process.kill(pid, s)));
      console.error = err;
      spawnSync("pkill", ["-KILL", "-f", tag]);
      return { r, warnings };
    }
  }
  throw new Error("unknown case " + c.name);
}

/** Live processes, other than this one, whose working directory is under dir. Linux only. */
function inside(dir: string): number[] {
  const pids: number[] = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    try {
      if ((readlinkSync(`/proc/${entry}/cwd`) + "/").startsWith(dir + "/")) pids.push(Number(entry));
    } catch {
      /* gone, or not ours to read */
    }
  }
  return pids;
}

function listing(dir: string): string {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      out.push(p + " " + statSync(p).mtimeMs);
      if (e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out.join("\n");
}

/** A target repo (with a bare origin), a temp HOME and the stubs, under one root whose path holds a space. */
function sessionRoot(): { root: string; env: NodeJS.ProcessEnv } {
  const root = mkdtempSync(path.join(tmpdir(), "to-done contract-"));
  const target = path.join(root, "target");
  const home = path.join(root, "home");
  mkdirSync(home);
  writeFileSync(path.join(home, ".gitconfig"), "[user]\n\tname = Home\n");
  G(root, "init", "-q", "--bare", "-b", "main", "origin.git");
  mkdirSync(target);
  G(target, "init", "-q", "-b", "main");
  G(target, "config", "user.email", "t@example.com");
  G(target, "config", "user.name", "T");
  put(target, ".gitignore", ".sandcastle/\nnode_modules/\n.plans/\n.claude/ignored/\n.claude/settings.local.json\n");
  put(target, ".claude/settings.json", JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "true" }] }] } }) + "\n");
  put(target, "CLAUDE.md");
  G(target, "add", "-A");
  G(target, "commit", "-q", "-m", "seed");
  G(target, "remote", "add", "origin", path.join(root, "origin.git"));
  G(target, "push", "-q", "origin", "main");
  const stub = path.join(root, "stub");
  const bin = stubs(stub);
  return { root, env: { ...process.env, HOME: home, STUB_DIR: stub, PATH: bin + ":" + process.env.PATH } };
}

const trash: string[] = [];
after(() => trash.forEach((d) => rmSync(d, { recursive: true, force: true })));

function runCase(name: string): any {
  const { root, env } = sessionRoot();
  trash.push(root);
  const r = spawnSync("node", [fileURLToPath(import.meta.url)], {
    env: { ...env, CONTRACT_CASE: JSON.stringify({ name, root }) },
    encoding: "utf8",
    timeout: 120_000,
  });
  const last = r.stdout.trim().split("\n").at(-1) ?? "";
  try {
    return { ...JSON.parse(last), root, status: r.status, stderr: r.stderr };
  } catch {
    throw new Error("case " + name + " printed no result:\n" + r.stdout + r.stderr);
  }
}

// ---------------------------------------------------------------------------
// Driver cases: node loop.mts in a child process against a local queue.
// ---------------------------------------------------------------------------

type Issue = { number: number; blockedBy?: number[] };

/**
 * A target with a two-ticket local queue, its origin, the stubs, and a temp HOME.
 * By default the queue is committed on main and the paths hold a space; a
 * fresh spec's queue is ignored, so the first launch seeds it onto agent/demo.
 * issues puts the queue on the stub gh instead. labels renames triage roles.
 * tag names this fixture's held processes (exec -a), so a case kills only its own.
 */
function driverFixture({ space = true, fresh = false, issues, labels = {} }: { space?: boolean; fresh?: boolean; issues?: Issue[]; labels?: Record<string, string> } = {}): { root: string; target: string; stub: string; tag: string; env: NodeJS.ProcessEnv } {
  const root = mkdtempSync(path.join(tmpdir(), space ? "to-done driver-" : "to-done-driver-"));
  trash.push(root);
  const target = path.join(root, space ? "target repo" : "target");
  const home = path.join(root, "home");
  mkdirSync(home);
  G(root, "init", "-q", "--bare", "-b", "main", "origin.git");
  mkdirSync(target);
  G(target, "init", "-q", "-b", "main");
  G(target, "config", "user.email", "t@example.com");
  G(target, "config", "user.name", "T");
  put(target, ".gitignore", ".sandcastle/\nnode_modules/\n" + (fresh ? ".scratch/\n" : ""));
  put(target, ".to-done/.gitignore", "runs/\nsecrets\n");
  put(target, ".to-done/secrets", "GH_TOKEN=tok-1\nCLAUDE_CODE_OAUTH_TOKEN=cc-1\nCODEX_API_KEY=ck-1\n");
  put(target, "docs/agents/triage-labels.md", ["| Role | Label |", "| --- | --- |", ...["ready-for-agent", "ready-for-human", "needs-info", "wontfix"].map((l) => "| `" + l + "` | `" + (labels[l] ?? l) + "` |")].join("\n") + "\n");
  if (!issues) {
    put(target, ".scratch/demo/issues/01-a.md", "# 01: A\n\nStatus: ready-for-agent\n");
    put(target, ".scratch/demo/issues/02-b.md", "# 02: B\n\nStatus: ready-for-agent\n");
  }
  G(target, "add", "-A");
  G(target, "commit", "-q", "-m", "seed");
  G(target, "remote", "add", "origin", path.join(root, "origin.git"));
  G(target, "push", "-q", "origin", "main");
  const stub = path.join(root, "stub");
  const bin = stubs(stub);
  if (issues) {
    const queue = issues.map((i) => ({ title: "T" + i.number, body: "", labels: ["spec:demo", "ready-for-agent"], state: "open", blockedBy: [], ...i }));
    writeFileSync(path.join(stub, "issues.json"), JSON.stringify(queue));
  }
  const tag = "stub-" + path.basename(root).replace(/[^A-Za-z0-9]/g, "-");
  return { root, target, stub, tag, env: { ...process.env, HOME: home, STUB_DIR: stub, PATH: bin + ":" + process.env.PATH } };
}

/** Puts a git first on PATH that records every call in <stub>/git-calls, then runs the real one. */
function recordGit(f: { stub: string }): void {
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const log = path.join(f.stub, "git-calls");
  writeFileSync(log, "");
  writeFileSync(path.join(f.stub, "bin", "git"), "#!/bin/sh\nprintf '%s\\n' \"$*\" >>" + JSON.stringify(log) + "\nexec " + JSON.stringify(real) + ' "$@"\n', { mode: 0o755 });
}

/** Spawns a foreground driver and waits for <stub>/started. */
async function heldDriver(f: ReturnType<typeof driverFixture>, ...args: string[]): Promise<ChildProcess> {
  const child = spawn("node", [LOOP, "demo", ...args, "skills=worktree"], { cwd: f.target, env: f.env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr!.on("data", (d) => void (stderr += d));
  for (let i = 0; i < 300 && !existsSync(path.join(f.stub, "started")) && child.exitCode === null; i++) await sleep(100);
  assert.ok(existsSync(path.join(f.stub, "started")), "the held command started:\n" + stderr);
  return child;
}

const driver = (f: ReturnType<typeof driverFixture>, ...args: string[]) =>
  spawnSync("node", [LOOP, "demo", ...args, "skills=worktree"], { cwd: f.target, env: f.env, encoding: "utf8", timeout: 180_000 });
/** The run's status.json, from the directory its first console line names. */
const statusOf = (r: { stderr: string }) =>
  JSON.parse(readFileSync(path.join(r.stderr.match(/^Run: (.*) \(pid \d+\)$/m)![1]!, "status.json"), "utf8"));
const script = (f: { stub: string }, role: string, body: string) => writeFileSync(path.join(f.stub, role + ".sh"), body);

/** An implementer that closes its ticket on the ticket branch. */
const CLOSES = String.raw`hooks; init; transcript
f=$(ls .scratch/demo/issues/ | head -n 1)
for f in .scratch/demo/issues/*.md; do grep -q "ready-for-agent" "$f" && break; done
sed -i 's/Status: ready-for-agent/Status: closed/' "$f"
git add -A && git commit -q -m "close $f"
done_ '<outcome>{"result":"closed","reason":""}</outcome>'
`;

// ---------------------------------------------------------------------------

if (process.env.CONTRACT_CASE) {
  const result = await sessionChild(JSON.parse(process.env.CONTRACT_CASE));
  console.log(JSON.stringify(result));
  process.exit(0);
} else {
  test("a default session: nothing under HOME changes, git writes go to the run, the transcript is found in place", () => {
    const c = runCase("default");
    assert.equal(c.r.ok, true, c.stderr);
    assert.equal(c.homeSame, true);
    assert.match(c.git, /safe/);
    assert.deepEqual(c.copies, []);
    const it = c.r.result.iterations[0];
    assert.ok(it.sessionFilePath.startsWith(c.projects), it.sessionFilePath);
    assert.match(readFileSync(it.sessionFilePath, "utf8"), /"cwd":"[^"]*\/\.sandcastle\/worktrees\//, "the session ran in a worktree under .sandcastle/worktrees/");
    assert.equal(c.left, false, "no process of the session is left");
  });

  test("a driver ending through fail() while a session's group lives leaves no process", () => {
    const c = runCase("fail-mid-session");
    assert.equal(c.started, true, c.stderr);
    assert.equal(c.status, 2);
    assert.equal(alive(c.tag), false);
  });

  test("a structured-output retry: both invocations are checked", () => {
    const c = runCase("retry");
    assert.equal(c.ok.ok, true, JSON.stringify(c.ok) + c.stderr);
    assert.deepEqual(c.calls.slice(0, 2), ["session mode=auto", "session-retry mode=auto"]);
    assert.equal(c.noInit.violation, "an agent invocation of the t session reported no init event, so its permission mode is unverified");
  });

  test("a session reporting another mode is stopped at once", () => {
    const c = runCase("default-mode");
    assert.equal(c.r.ok, false);
    assert.equal(c.r.contract, true);
    assert.equal(c.r.violation, "the s session started in permission mode default, not auto. Claude Code starts in Manual mode when auto mode is unavailable to this account or model.");
    assert.equal(c.marker, false, "the rest of the stub never ran");
  });

  test("no init, or an event before it, is a violation", () => {
    assert.equal(runCase("exit-early").violation, "an agent invocation of the s session reported no init event, so its permission mode is unverified");
    assert.equal(runCase("acts-first").violation, "an agent invocation of the s session reported a assistant event before its init event, so its permission mode is unverified");
  });

  test("an idle session's background process ends with it", () => {
    const c = runCase("idle");
    assert.equal(c.r.ok, false);
    assert.equal(c.left, false);
  });

  test("the worktree check: uncommitted, ignored, shadowing or escaping Claude config; dependencies never count", () => {
    const c = runCase("worktree");
    assert.equal(c.dirty.violation, "the dirty worktree has uncommitted Claude configuration: .claude/settings.json");
    assert.equal(c.shadow.violation, "the target repo's .claude/skills/implement shadows the run's skill implement; rename one of them");
    assert.equal(c.ignored.violation, "the ignored worktree has uncommitted Claude configuration: .claude/ignored/settings.json");
    assert.equal(c.ignoredSkill.violation, "the ignored-skill worktree has uncommitted Claude configuration: .claude/ignored/skills/x/SKILL.md");
    assert.equal(c.link.violation, "the link worktree's .claude/skills/y links outside it");
    assert.equal(c.clean.ok, true, JSON.stringify(c.clean));
    assert.deepEqual(c.calls, ["session mode=auto"], "claude started only for the clean worktree");
  });

  test(".sandcastle/.env never reaches a session", () => {
    const c = runCase("dotenv");
    assert.doesNotMatch(c.env, /^ROGUE=/m);
    assert.match(c.env, /^GH_TOKEN=tok-1$/m);
  });

  test("a process that survives SIGKILL is reported, and run() settles", () => {
    const c = runCase("survivor");
    assert.equal(c.r.ok, true, JSON.stringify(c.r) + c.stderr);
    assert.ok(c.warnings.some((w: string) => /^Warning: process group \d+ of the s session survived SIGKILL/.test(w)), c.warnings.join("\n"));
  });

  /** Planned [1, 2]: ticket 1 goes first. */
  const PLANS = 'hooks; init; transcript; done_ "<plan>{\\"order\\":[1,2]}</plan>"';
  const composed = (f: { stub: string }, reason: RegExp): void => {
    assert.ok(calls(f.stub).includes("composer mode=auto"), "the partial PR is filed through the composer");
    const prompt = readFileSync(path.join(f.stub, "prompt.composer"), "utf8");
    assert.match(prompt, /`partial`/);
    assert.match(prompt, reason);
  };

  test("a planner reporting another mode ends the run as a systemic fault", () => {
    const f = driverFixture();
    script(f, "planner", 'git rev-parse HEAD > "$STUB_DIR/before"; hooks; init default; sleep 2; echo p > p.txt; git add -A; git commit -q -m planner; done_');
    const r = driver(f, "auto");
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /Incomplete: planner hit a systemic fault: the planner session started in permission mode default, not auto\./);
    assert.ok(!calls(f.stub).some((c) => c.startsWith("implementer")), "no implementer session");
    const before = readFileSync(path.join(f.stub, "before"), "utf8").trim();
    assert.equal(G(f.root + "/origin.git", "rev-parse", "agent/demo"), before, "agent/demo is pushed only as it was before the planner");
    composed(f, /planner hit a systemic fault/);
  });

  test("a standalone phase stopped by a systemic fault records its reason in status.json", () => {
    const f = driverFixture();
    script(f, "planner", "hooks; init default; sleep 2; done_");
    G(f.target, "push", "-q", "origin", "main:refs/heads/agent/demo");
    G(f.target, "fetch", "-q", "origin", "agent/demo:agent/demo");
    const r = driver(f, "plan");
    assert.equal(r.status, 1, r.stderr);
    const status = statusOf(r);
    assert.equal(status.outcome.result, "stopped");
    assert.match(status.outcome.reason, /^Incomplete: planner hit a systemic fault: the planner session started in permission mode default/);
  });

  test("an implementer reporting another mode: its work is saved, nothing lands, exit 1", () => {
    const f = driverFixture();
    script(f, "planner", PLANS);
    script(f, "implementer", "echo half > half.txt; git add -A; git commit -q -m half; echo dirty > dirty.txt; hooks; init default; sleep 2; echo late > late.txt; git add -A; git commit -q -m late; done_");
    G(f.target, "push", "-q", "origin", "main:refs/heads/agent/demo");
    G(f.target, "fetch", "-q", "origin", "agent/demo:agent/demo");
    const before = G(f.root + "/origin.git", "rev-parse", "agent/demo");
    const r = driver(f, "auto");
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /Incomplete: implementer-1 hit a systemic fault: the implementer-1 session started in permission mode default/);
    assert.equal(calls(f.stub).filter((c) => c.startsWith("implementer")).length, 1, "no implementer session after it");
    assert.equal(G(f.root + "/origin.git", "rev-parse", "agent/demo"), before, "agent/demo is pushed only as it was before the session");
    assert.equal(G(f.target, "rev-parse", "agent/demo"), before, "nothing landed");
    assert.equal(G(f.target, "show", "agent/demo.wip-1-1:dirty.txt"), "dirty", "the in-flight ticket's work is in its slot");
    assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.wip-1-1~1"), "half");
    assert.equal(spawnSync("git", ["-C", f.target, "cat-file", "-e", "agent/demo.wip-1-1:late.txt"]).status, 128, "the session was stopped at its init");
    composed(f, /implementer-1 hit a systemic fault/);
  });

  test("a tag named like a ticket branch refuses the start before anything is cut", () => {
    const f = driverFixture();
    G(f.target, "tag", "agent/demo.1", "main");
    const r = driver(f, "implement", "1");
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /Refusing to start: tag agent\/demo\.1 has the name of a branch of spec demo, which git and sandcastle would read in its place; rename it, or delete it: git tag -d agent\/demo\.1/);
    assert.equal(calls(f.stub).length, 0, "no session started");
  });

  test("a tag that exists only on the remote is never fetched into the spec's names", () => {
    const f = driverFixture();
    // A commit the target has not fetched yet, tagged on the remote: what tag auto-following would bring along.
    const origin = f.root + "/origin.git";
    const next = G(origin, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit-tree", "-p", "main", "-m", "remote only", G(origin, "rev-parse", "main^{tree}"));
    G(origin, "update-ref", "refs/heads/main", next);
    G(origin, "tag", "agent/demo.1", next);
    script(f, "implementer", CLOSES);
    const r = driver(f, "implement", "1");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(G(f.target, "tag", "-l", "agent/demo.1"), "", "the remote tag stayed remote");
    assert.match(G(f.target, "log", "-1", "--format=%s", "agent/demo"), /^close /);
  });

  test("the standalone implement exits 2 on a violation, its work saved, and the next implement starts afresh", () => {
    const f = driverFixture();
    script(f, "implementer", "echo half > half.txt; git add -A; git commit -q -m half; echo dirty > dirty.txt; hooks; init default; sleep 2; done_");
    let r = driver(f, "implement", "1");
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /the implementer-1 session started in permission mode default/);
    assert.equal(G(f.target, "show", "agent/demo.wip-1-1:dirty.txt"), "dirty");
    assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.wip-1-1~1"), "half");
    script(f, "implementer", CLOSES);
    r = driver(f, "implement", "1");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(G(f.target, "ls-tree", "--name-only", "agent/demo", "half.txt"), "", "nothing of it landed");
  });

  /** Commits a.txt, leaves b.txt uncommitted, and holds the session. */
  const HELD_TICKET = (tag: string) =>
    'hooks; init; transcript; echo a > a.txt; git add -A; git commit -q -m a; echo b > b.txt; touch "$STUB_DIR/started"; exec -a ' + tag + "-held sleep 60";
  const killMidTicket = async (f: ReturnType<typeof driverFixture>): Promise<void> => {
    script(f, "planner", PLANS);
    script(f, "implementer", HELD_TICKET(f.tag));
    const child = await heldDriver(f, "auto");
    child.kill("SIGKILL");
    await new Promise((r) => child.once("exit", r));
    await reap(f.tag);
    script(f, "implementer", CLOSES);
  };
  const savedAttempt = (f: { target: string }, r: { stderr: string }): void => {
    assert.match(r.stderr, /kept ticket 1's earlier attempt as agent\/demo\.wip-1-1/);
    assert.equal(G(f.target, "show", "agent/demo.wip-1-1:b.txt"), "b");
    assert.equal(G(f.target, "show", "agent/demo.wip-1-1~1:a.txt"), "a");
  };

  test("a driver killed mid-ticket: the relaunch saves the attempt before recutting", async () => {
    const f = driverFixture();
    G(f.target, "push", "-q", "origin", "main:refs/heads/agent/demo");
    G(f.target, "fetch", "-q", "origin", "agent/demo:agent/demo");
    await killMidTicket(f);
    assert.equal(G(f.target, "rev-parse", "agent/demo"), G(f.root + "/origin.git", "rev-parse", "agent/demo"), "agent/demo is level with origin");
    savedAttempt(f, driver(f, "implement", "1"));
  });

  for (const space of [false, true]) {
    test("a driver killed during a fresh spec's first ticket" + (space ? ", the target under a path holding a space" : "") + ": the relaunch refuses until agent/demo is pushed, then saves the attempt", async () => {
      const f = driverFixture({ fresh: true, space });
      await killMidTicket(f);
      let r = driver(f, "implement", "1");
      assert.equal(r.status, 2, r.stderr);
      assert.match(r.stderr, /Refusing to start: agent\/demo has commits that were never published\. Push it \(git push origin 'agent\/demo'\) or delete it \(git branch -D 'agent\/demo'\) first\./);
      assert.equal(G(f.target, "rev-parse", "agent/demo.1~1"), G(f.target, "rev-parse", "agent/demo"), "the refusal left the attempt in place");
      G(f.target, "push", "-q", "origin", "agent/demo");
      r = driver(f, "implement", "1");
      assert.equal(r.status, 0, r.stderr);
      savedAttempt(f, r);
    });
  }

  /** Holds a group: one process that ends on SIGTERM, one that ignores it for 2 s. */
  const HELD_GROUP = (tag: string) =>
    "bash -c 'exec -a " + tag + "-a sleep 30' & bash -c 'trap \"\" TERM; sleep 2; exec -a " + tag + "-b sleep 0.1' & touch \"$STUB_DIR/started\"; wait";
  for (const [label, held] of [
    ["a TO_DONE_SETUP command", "setup"],
    ["a session", "session"],
  ] as const) {
    test("SIGTERM during " + label + " ends a host driver only after its group is gone, and nothing runs after it", async () => {
      const f = driverFixture();
      const tag = f.tag + "-" + held;
      script(f, "planner", PLANS);
      script(f, "implementer", held === "session" ? "hooks; init; transcript; " + HELD_GROUP(tag) : "hooks; init; done_");
      if (held === "setup") f.env.TO_DONE_SETUP = HELD_GROUP(tag);
      recordGit(f);
      const child = await heldDriver(f, "auto");
      await sleep(300);
      const before = ["gh-calls", "git-calls", "calls"].map((n) => readFileSync(path.join(f.stub, n), "utf8"));
      const t = Date.now();
      child.kill("SIGTERM");
      const code = await new Promise((r) => child.once("exit", (c) => r(c)));
      assert.equal(code, 143);
      assert.ok(Date.now() - t >= 1500, "it waited for the process that ignores SIGTERM");
      assert.equal(alive(tag + "-a") || alive(tag + "-b"), false, "no process of the group is left");
      const after = ["gh-calls", "git-calls", "calls"].map((n) => readFileSync(path.join(f.stub, n), "utf8"));
      assert.equal(after[0], before[0], "no gh call after the signal");
      assert.equal(after[1], before[1], "no git call after the signal");
      assert.equal(after[2], before[2], "no session after the signal");
      assert.ok(before[1].length > 0, "the git wrapper recorded the run's calls");
    });
  }

  // --- the review ------------------------------------------------------------

  /** A drained queue on a published agent/demo, an open stalled PR #7, and a reviewer script. */
  function reviewFixture(reviewer: string | ((tag: string) => string), opts?: Parameters<typeof driverFixture>[0]) {
    const f = driverFixture(opts);
    const wt = path.join(f.root, "seed");
    G(f.target, "worktree", "add", "-q", wt, "-b", "agent/demo", "main");
    for (const t of ["01-a", "02-b"]) put(wt, ".scratch/demo/issues/" + t + ".md", "# x\n\nStatus: closed\n");
    G(wt, "add", "-A");
    G(wt, "commit", "-q", "-m", "queue");
    G(f.target, "worktree", "remove", "--force", wt);
    G(f.target, "push", "-q", "origin", "agent/demo");
    writeFileSync(path.join(f.stub, "pr.json"), JSON.stringify({ labels: ["spec:demo", "needs-info"] }));
    script(f, "reviewer", typeof reviewer === "string" ? reviewer : reviewer(f.tag));
    return { ...f, start: G(f.target, "rev-parse", "agent/demo") };
  }
  /** A verdict for the commits after the fork point, up to `kept` when the script set it, or else HEAD. */
  const VERDICT = 'RANGE=$(git merge-base origin/main HEAD)..$(git rev-parse "${kept:-HEAD}") ' + String.raw`node -e 'const fs=require("fs");const f=process.env.STUB_DIR+"/comments.json";const c=fs.existsSync(f)?JSON.parse(fs.readFileSync(f)):[];c.push({id:"v"+c.length,body:"<!-- to-done:reviewed -->\nCross-check: approved\nReviewed: "+process.env.RANGE,viewerDidAuthor:true});fs.writeFileSync(f,JSON.stringify(c))'`;
  const fix = (n: number) => "echo " + n + " > fix" + n + ".txt; git add -A; git commit -q -m fix" + n + "; ";
  const outcome = (kept: string) => 'done_ "<outcome>{\\"kept\\":\\"' + kept + '\\"}</outcome>"';

  test("a review lands up to its last whole fix and saves the rest; the PR stays stalled", () => {
    const f = reviewFixture("hooks; init; transcript; " + fix(1) + fix(2) + "kept=$(git rev-parse HEAD); echo 3 > fix3.txt; " + VERDICT + "; " + outcome("$kept"));
    const r = driver(f, "review");
    assert.equal(r.status, 2, r.stderr);
    const status = statusOf(r);
    assert.equal(status.outcome.result, "stopped");
    assert.match(status.outcome.reason, /PR #7 is missing a finished review attempt/);
    assert.equal(status.handed, false);
    const origin = f.root + "/origin.git";
    assert.equal(G(origin, "log", "-1", "--format=%s", "agent/demo"), "fix2");
    assert.equal(G(f.target, "show", "agent/demo.review-1:fix3.txt"), "3");
    assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.review-1"), "Save unfinished review work for PR #7", "a snapshot commit");
    assert.match(r.stderr, /review kept [0-9a-f]{7,} on agent\/demo\n/);
    assert.match(r.stderr, /kept the review's unfinished work as agent\/demo\.review-1/);
    assert.match(r.stderr, /a finished review attempt \(a fix was blocked; its work is saved as agent\/demo\.review-1\)/);
    const labels = JSON.parse(readFileSync(path.join(f.stub, "pr.json"), "utf8")).labels;
    assert.ok(labels.includes("needs-info") && !labels.includes("ready-for-human"), "the PR stays stalled: " + labels);
  });

  test("a partial commit beyond kept and dirty files: both saved, agent/<slug> at kept", () => {
    const f = reviewFixture("hooks; init; transcript; " + fix(1) + "kept=$(git rev-parse HEAD); " + fix(2) + "echo d > dirty.txt; " + VERDICT + "; " + outcome("$kept"));
    driver(f, "review");
    assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo"), "fix1");
    assert.equal(G(f.target, "show", "agent/demo.review-1:dirty.txt"), "d");
    assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.review-1~1"), "fix2");
  });

  for (const [label, kept] of [
    ["HEAD", "HEAD"],
    ["a branch name", "agent/x"],
    ["an id naming no object", "1111111111111111111111111111111111111111"],
    ["a tree id", "$(git rev-parse HEAD^{tree})"],
    ["a commit outside the review", "$(git rev-parse main)"],
  ] as const) {
    test("kept given as " + label + " counts as the review's start: nothing lands", () => {
      const f = reviewFixture("hooks; init; transcript; " + fix(1) + VERDICT + "; " + outcome(kept));
      const r = driver(f, "review");
      assert.equal(G(f.target, "rev-parse", "agent/demo"), f.start, r.stderr);
      assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.review-1"), "fix1");
      assert.match(r.stderr, /it reported no valid outcome/);
      assert.doesNotMatch(r.stderr, /review kept/);
    });
  }

  test("no outcome, and a correction that fails again: nothing lands", () => {
    const f = reviewFixture("hooks; init; transcript; " + fix(1) + VERDICT + "; done_");
    script(f, "reviewer-retry", "init; transcript; done_ nothing");
    const r = driver(f, "review");
    assert.equal(G(f.target, "rev-parse", "agent/demo"), f.start, r.stderr);
    assert.match(r.stderr, /it reported no valid outcome/);
  });

  test("kept given as a short id lands that commit", () => {
    const f = reviewFixture("hooks; init; transcript; " + fix(1) + "kept=$(git rev-parse --short HEAD); " + fix(2) + VERDICT + "; " + outcome("$kept"));
    const r = driver(f, "review");
    assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo"), "fix1", r.stderr);
    assert.doesNotMatch(r.stderr, /it reported no valid outcome/);
    assert.ok(r.stderr.includes("review kept " + G(f.target, "rev-parse", "--short", "agent/demo") + " on agent/demo"), r.stderr);
  });

  test("an outcome the retry corrects, with no completion signal, lands and hands over", () => {
    const f = reviewFixture("hooks; init; transcript; " + fix(1) + VERDICT + "; git rev-parse HEAD > \"$STUB_DIR/kept\"; done_");
    script(f, "reviewer-retry", 'init; transcript; result "<outcome>{\\"kept\\":\\"$(cat "$STUB_DIR/kept")\\"}</outcome>"');
    const r = driver(f, "review");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo"), "fix1");
    assert.match(r.stderr, /Handed PR #7 to @me\./);
    const status = statusOf(r);
    assert.deepEqual([status.outcome.result, status.handed, status.pr, status.phase], ["finished", true, 7, "pr-reviewer"]);
  });

  test("a verdict posted before the review's last fix keeps the PR stalled, naming the range it should carry", () => {
    const f = reviewFixture("hooks; init; transcript; " + VERDICT + "; " + fix(1) + outcome("$(git rev-parse HEAD)"));
    const r = driver(f, "review");
    assert.equal(r.status, 2, r.stderr);
    const [start, end] = [G(f.target, "rev-parse", "main"), G(f.root + "/origin.git", "rev-parse", "agent/demo")];
    assert.equal(G(f.target, "log", "-1", "--format=%s", end), "fix1");
    assert.equal(
      statusOf(r).outcome.reason,
      "PR #7 is missing a `Reviewed: " + start + ".." + end + "` line under the verdict's `Cross-check:` line, so it stays a stalled PR",
    );
  });

  test("a clean review with no fixes lands nothing and hands over", () => {
    const f = reviewFixture("hooks; init; transcript; " + VERDICT + "; " + outcome("$(git rev-parse HEAD)"));
    const r = driver(f, "review");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(G(f.target, "rev-parse", "agent/demo"), f.start);
    assert.match(r.stderr, /Handed PR #7 to @me\./);
  });

  /** Posts a verdict on the PR before the run: `outcome` for the commits after `start` up to `end`. */
  function posted(f: { stub: string }, outcome: string, start: string, end: string): string {
    const id = "v" + comments(f).length;
    const body = "<!-- to-done:reviewed -->\nCross-check: " + outcome + "\nReviewed: " + start + ".." + end;
    writeFileSync(path.join(f.stub, "comments.json"), JSON.stringify([...comments(f), { id, body, viewerDidAuthor: true }]));
    return id;
  }
  /** Commits `name` to agent/demo and publishes it. */
  function followUp(f: { root: string; target: string }, name: string): string {
    const wt = path.join(f.root, name);
    G(f.target, "worktree", "add", "-q", wt, "agent/demo");
    put(wt, name);
    G(wt, "add", "-A");
    G(wt, "commit", "-q", "-m", name);
    G(f.target, "worktree", "remove", "--force", wt);
    G(f.target, "push", "-q", "origin", "agent/demo");
    return G(f.target, "rev-parse", "agent/demo");
  }
  const comments = (f: { stub: string }): { id: string; body: string }[] => {
    const file = path.join(f.stub, "comments.json");
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  };
  const labelsOf = (f: { stub: string }): string[] => JSON.parse(readFileSync(path.join(f.stub, "pr.json"), "utf8")).labels;
  const RERUN = (since: string) => new RegExp("node \\S*loop\\.mts demo review " + since + "skills=worktree");
  /** VERDICT, for the commits after `start`. */
  const verdictFrom = (start: string) => VERDICT.replace("$(git merge-base origin/main HEAD)", start);

  test("since=approved reviews from the approved commit, its own fixes included, and hands over", () => {
    const f = reviewFixture("");
    const fork = G(f.target, "rev-parse", "main");
    const id = posted(f, "approved", fork, f.start);
    followUp(f, "follow-up");
    script(f, "reviewer", "hooks; init; transcript; " + fix(1) + verdictFrom(f.start) + "; " + outcome("$(git rev-parse HEAD)"));
    const r = driver(f, "review", "since=approved");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /Handed PR #7 to @me\./);
    const prompt = readFileSync(path.join(f.stub, "prompt.reviewer"), "utf8");
    assert.ok(prompt.includes("**FIXED_POINT**: `" + f.start + "`"), "the range starts at the approved commit");
    assert.ok(prompt.includes("**FORK_POINT**: `" + fork + "`"));
    assert.ok(prompt.includes("**APPROVED_VERDICT**: `" + id + "`"));
    assert.match(r.stderr, RERUN("since=approved "));
  });

  test("since=approved with every comment declined and nothing committed hands over on the empty range", () => {
    const f = reviewFixture("");
    posted(f, "approved", G(f.target, "rev-parse", "main"), f.start);
    writeFileSync(path.join(f.stub, "comments.json"), JSON.stringify([...comments(f), { id: "h1", body: "rename it", viewerDidAuthor: false }]));
    script(f, "reviewer", "hooks; init; transcript; " + verdictFrom(f.start) + "; " + outcome("$(git rev-parse HEAD)"));
    const r = driver(f, "review", "since=approved");
    assert.equal(r.status, 0, r.stderr);
    assert.ok(comments(f).at(-1)!.body.endsWith("Reviewed: " + f.start + ".." + f.start));
    assert.ok(labelsOf(f).includes("ready-for-human"));
  });

  test("a partial review that does not approve names the partial rerun, which starts at the same commit again", () => {
    const f = reviewFixture("");
    const id = posted(f, "approved", G(f.target, "rev-parse", "main"), f.start);
    followUp(f, "follow-up");
    script(f, "reviewer", "hooks; init; transcript; " + verdictFrom(f.start).replace("approved", "not approved (budget spent)") + "; " + outcome("$(git rev-parse HEAD)"));
    for (let run = 0; run < 2; run++) {
      const r = driver(f, "review", "since=approved");
      assert.equal(r.status, 2, r.stderr);
      assert.match(statusOf(r).outcome.reason, /not approved \(budget spent\)/);
      assert.match(r.stderr, RERUN("since=approved "));
      const prompt = readFileSync(path.join(f.stub, "prompt.reviewer"), "utf8");
      assert.ok(prompt.includes("**FIXED_POINT**: `" + f.start + "`") && prompt.includes("**APPROVED_VERDICT**: `" + id + "`"));
    }
  });

  test("since=approved with no approved commit, or nothing new, starts no reviewer, posts nothing, leaves the PR as it was and names the full review", () => {
    const f = reviewFixture("");
    writeFileSync(path.join(f.stub, "pr.json"), JSON.stringify({ labels: ["spec:demo", "ready-for-human"] }));
    let r = driver(f, "review", "since=approved");
    assert.equal(r.status, 2, r.stderr);
    assert.match(statusOf(r).outcome.reason, /^Not reviewing: PR #7 has no approved commit to review from\. Run a full review: /);
    assert.match(statusOf(r).outcome.reason, RERUN(""));
    posted(f, "approved", G(f.target, "rev-parse", "main"), f.start);
    r = driver(f, "review", "since=approved");
    assert.equal(r.status, 2, r.stderr);
    assert.ok(statusOf(r).outcome.reason.startsWith("Not reviewing: nothing new since the approval at " + f.start + ". Run a full review: "), statusOf(r).outcome.reason);
    assert.match(statusOf(r).outcome.reason, RERUN(""));
    assert.equal(reviewers(f), 0);
    assert.equal(comments(f).length, 1);
    assert.deepEqual(labelsOf(f), ["spec:demo", "ready-for-human"]);
  });

  test("since=approved is refused once the base is merged in", () => {
    const f = reviewFixture("");
    posted(f, "approved", G(f.target, "rev-parse", "main"), f.start);
    const wt = path.join(f.root, "merge");
    G(f.target, "worktree", "add", "-q", "--detach", wt, "main");
    put(wt, "base-change");
    G(wt, "add", "-A");
    G(wt, "commit", "-q", "-m", "base moves");
    G(wt, "push", "-q", "origin", "HEAD:main");
    const moved = G(wt, "rev-parse", "HEAD");
    G(wt, "checkout", "-q", "agent/demo");
    G(wt, "merge", "-q", "--no-edit", moved);
    G(wt, "push", "-q", "origin", "agent/demo");
    G(f.target, "worktree", "remove", "--force", wt);
    const r = driver(f, "review", "since=approved");
    assert.equal(r.status, 2, r.stderr);
    assert.match(statusOf(r).outcome.reason, /^Not reviewing: PR #7 has no approved commit to review from\. /);
    assert.equal(reviewers(f), 0);
  });

  test("a partial review that fails after posting its approval is not started again from the commit that approval passed", () => {
    const f = reviewFixture("");
    posted(f, "approved", G(f.target, "rev-parse", "main"), f.start);
    const tip = followUp(f, "follow-up");
    script(f, "reviewer", "hooks; init; transcript; " + verdictFrom(f.start) + '; result "API Error: 529 overloaded"; exit 1');
    const r = driver(f, "review", "since=approved");
    assert.equal(r.status, 2, r.stderr);
    assert.ok(statusOf(r).outcome.reason.startsWith("Not reviewing: nothing new since the approval at " + tip + ". "), statusOf(r).outcome.reason);
    assert.equal(reviewers(f), 1);
    assert.ok(labelsOf(f).includes("needs-info"));
  });

  test("a plain review stays full after an approval", () => {
    const f = reviewFixture("");
    const fork = G(f.target, "rev-parse", "main");
    posted(f, "approved", fork, f.start);
    followUp(f, "follow-up");
    script(f, "reviewer", "hooks; init; transcript; " + VERDICT + "; " + outcome("$(git rev-parse HEAD)"));
    const r = driver(f, "review");
    assert.equal(r.status, 0, r.stderr);
    const prompt = readFileSync(path.join(f.stub, "prompt.reviewer"), "utf8");
    assert.ok(prompt.includes("**FIXED_POINT**: `" + fork + "`") && prompt.includes("**APPROVED_VERDICT**: `none`"));
    assert.doesNotMatch(r.stderr, /since=approved/);
  });

  /** How many reviewer sessions the run started. */
  const reviewers = (f: { stub: string }): number =>
    existsSync(path.join(f.stub, "calls")) ? readFileSync(path.join(f.stub, "calls"), "utf8").split("\n").filter((l) => l.startsWith("reviewer ")).length : 0;
  /** Commits to agent/demo, then moves it and, since the stub gh reads it, the PR's head. */
  const MOVE = (body: string) => 'wt="$STUB_DIR/move"; git worktree add -q --detach "$wt" agent/demo; (cd "$wt"; ' + body + '; git add -A; git commit -q -m moved; git update-ref refs/heads/agent/demo HEAD); git worktree remove --force "$wt"; ';

  test("a PR whose queue is not drained is not reviewed, with --force too, and names what is missing", () => {
    for (const force of [[], ["--force"]]) {
      const f = reviewFixture("hooks; init; transcript; " + VERDICT + "; " + outcome("$(git rev-parse HEAD)"));
      const wt = path.join(f.root, "reopen");
      G(f.target, "worktree", "add", "-q", wt, "agent/demo");
      put(wt, ".scratch/demo/issues/02-b.md", "# 02: B\n\nStatus: ready-for-agent\n");
      G(wt, "commit", "-q", "-a", "-m", "reopen");
      G(f.target, "worktree", "remove", "--force", wt);
      G(f.target, "push", "-q", "origin", "agent/demo");
      const r = driver(f, "review", ...force);
      assert.equal(r.status, 2, r.stderr);
      assert.equal(statusOf(r).outcome.reason, "Not reviewing: PR #7 is missing a drained queue (1 ticket remains)");
      assert.equal(reviewers(f), 0);
    }
  });

  for (const [label, body, missing] of [
    ["the queue changed", "sed -i 's/Status: closed/Status: ready-for-agent/' .scratch/demo/issues/02-b.md", /a drained queue \(1 ticket remains\)$/],
    ["the branch and the PR's head moved together", "echo x > x.txt", /its head at [0-9a-f]{40} \(it is at [0-9a-f]{40}\) and the local `agent\/demo` at [0-9a-f]{40} \(it is at [0-9a-f]{40}\)$/],
  ] as const) {
    test("no second reviewer session starts when " + label + " after a first attempt failed", () => {
      const f = reviewFixture("hooks; init; transcript; " + MOVE(body) + 'result "API Error: 529 overloaded"; exit 1');
      const r = driver(f, "review");
      assert.equal(r.status, 2, r.stderr);
      assert.match(r.stderr, /pr-reviewer: transient failure, retrying in 30s/);
      assert.match(statusOf(r).outcome.reason, /^Not reviewing: PR #7 is missing /);
      assert.match(statusOf(r).outcome.reason, missing);
      assert.equal(reviewers(f), 1);
      const labels = JSON.parse(readFileSync(path.join(f.stub, "pr.json"), "utf8")).labels;
      assert.ok(labels.includes("needs-info") && !labels.includes("ready-for-human"), "the PR stays stalled: " + labels);
    });
  }

  test("a branch that moves during a finished review: nothing lands, its fixes are saved, and the PR stays stalled, saying so", () => {
    const f = reviewFixture("hooks; init; transcript; " + MOVE("echo x > x.txt") + fix(1) + VERDICT + "; " + outcome("$(git rev-parse HEAD)"));
    const r = driver(f, "review");
    assert.equal(r.status, 2, r.stderr);
    const moved = G(f.target, "rev-parse", "agent/demo");
    const kept = G(f.target, "rev-parse", "agent/demo.review-1");
    assert.equal(G(f.target, "log", "-1", "--format=%s", moved), "moved");
    assert.equal(G(f.target, "log", "-1", "--format=%s", kept), "fix1");
    assert.equal(
      statusOf(r).outcome.reason,
      "PR #7 is missing its head at " + kept + " (it is at " + moved + ") and the local `agent/demo` at " + kept + " (it is at " + moved + ")" +
        " and a finished review attempt (agent/demo moved during the review), so it stays a stalled PR",
    );
    const labels = JSON.parse(readFileSync(path.join(f.stub, "pr.json"), "utf8")).labels;
    assert.ok(labels.includes("needs-info") && !labels.includes("ready-for-human"), "the PR stays stalled: " + labels);
  });

  test("a reviewer reporting another mode: nothing lands, the branch is saved, the run exits as a systemic fault", () => {
    const f = reviewFixture(fix(1) + "hooks; init default; sleep 2; " + fix(2) + "done_");
    const r = driver(f, "review");
    assert.equal(r.status, 1, r.stderr);
    assert.equal(G(f.target, "rev-parse", "agent/demo"), f.start);
    assert.equal(G(f.root + "/origin.git", "rev-parse", "agent/demo"), f.start);
    assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.review-1"), "fix1", "the branch is saved");
    assert.match(r.stderr, /kept the review's unfinished work as agent\/demo\.review-1/);
  });

  for (const space of [false, true]) {
    test("a driver killed mid-review" + (space ? ", the target under a path holding a space" : "") + ": the next review saves the leftover branch first, and the prompt reopens an unlanded fix", async () => {
      const f = reviewFixture((tag) => "hooks; init; transcript; " + fix(1) + "touch \"$STUB_DIR/started\"; exec -a " + tag + "-review sleep 60", { space });
      assert.equal(f.target.includes(" "), space);
      const child = await heldDriver(f, "review");
      child.kill("SIGKILL");
      await new Promise((r) => child.once("exit", r));
      await reap(f.tag);
      script(f, "reviewer", "hooks; init; transcript; " + VERDICT + "; " + outcome("$(git rev-parse HEAD)"));
      const r = driver(f, "review");
      assert.match(r.stderr, /kept the review's unfinished work as agent\/demo\.review-1/);
      assert.match(r.stderr, /Handed PR #7 to @me\./);
      const saved = r.stderr.match(/deleted agent\/demo\.review-1 \(was ([0-9a-f]{40})\)/)?.[1];
      assert.ok(saved, "the hand-over deletes the copy and names its sha: " + r.stderr);
      assert.equal(G(f.target, "log", "-1", "--format=%s", saved), "fix1");
      assert.equal(G(f.target, "branch", "--list", "agent/demo.review*"), "");
      assert.equal(G(f.root + "/origin.git", "rev-parse", "agent/demo"), f.start);
      assert.match(readFileSync(path.join(f.stub, "prompt.reviewer"), "utf8"), /leaves the comment open/);
    });
  }

  // --- a ticket's status on GitHub ---------------------------------------------

  /** Commits work-<n>.txt, posts the close note, and reports the ticket done. */
  const LANDS = String.raw`hooks; init; transcript
n=$(git branch --show-current | sed 's/.*\.//')
echo "$n" > "work-$n.txt"; git add -A; git commit -q -m "work $n"
gh issue comment "$n" --body "Landed $(git rev-parse HEAD)"
done_ '<outcome>{"result":"closed","reason":""}</outcome>'
`;
  const OPENS_PR = 'hooks; init; transcript; [ -f "$STUB_DIR/pr.json" ] || echo "{\\"labels\\":[]}" > "$STUB_DIR/pr.json"; done_';
  const APPROVES = "hooks; init; transcript; " + VERDICT + "; " + outcome("$(git rev-parse HEAD)");
  const issue = (f: { stub: string }, n: number): { state: string; labels: string[] } =>
    JSON.parse(readFileSync(path.join(f.stub, "issues.json"), "utf8")).find((i: { number: number }) => i.number === n);
  const implementers = (f: { stub: string }): number => calls(f.stub).filter((c) => c.startsWith("implementer ")).length;
  const RECOVERY = /see "A published ticket that is still open" in the to-done skill/;

  test("GitHub: each ticket is closed once its work is published, never redispatched while GitHub lags, and the drained queue is handed over", () => {
    const f = driverFixture({ issues: [{ number: 1 }, { number: 2, blockedBy: [1] }] });
    script(f, "implementer", LANDS);
    script(f, "composer", OPENS_PR);
    script(f, "reviewer", APPROVES);
    writeFileSync(path.join(f.stub, "lag"), "1");
    writeFileSync(path.join(f.stub, "blocked-lag"), "1");
    const r = driver(f, "auto");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(implementers(f), 2);
    const closes = readFileSync(path.join(f.stub, "closes"), "utf8").trim().split("\n").map((l) => l.split(" "));
    assert.deepEqual(closes.map(([n]) => n), ["1", "2"]);
    for (const [n, published] of closes) assert.equal(G(f.target, "show", published + ":work-" + n + ".txt"), n, "published before the close");
    for (const n of [1, 2]) assert.deepEqual([issue(f, n).state, issue(f, n).labels], ["closed", ["spec:demo"]]);
    assert.deepEqual([statusOf(r).tickets.closed, statusOf(r).handed], [[1, 2], true]);
  });

  test("GitHub: an attempt that fails the loop's checks leaves its issue open and ready", () => {
    const f = driverFixture({ issues: [{ number: 1 }] });
    script(f, "implementer", LANDS.replace("done_", "echo left > left.txt; done_"));
    const r = driver(f, "implement", "1");
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /ticket 1 did not close: left uncommitted changes/);
    assert.deepEqual([issue(f, 1).state, issue(f, 1).labels], ["open", ["spec:demo", "ready-for-agent"]]);
  });

  test("GitHub: a failed push leaves the issue open, and the refused relaunch names the recovery", () => {
    const f = driverFixture({ issues: [{ number: 1 }] });
    script(f, "implementer", LANDS);
    writeFileSync(path.join(f.root, "origin.git/hooks/pre-receive"), "#!/bin/sh\necho no pushes today >&2\nexit 1\n", { mode: 0o755 });
    let r = driver(f, "implement", "1");
    assert.equal(r.status, 2, r.stderr);
    assert.match(statusOf(r).outcome.reason, /no pushes today/);
    assert.deepEqual([issue(f, 1).state, issue(f, 1).labels], ["open", ["spec:demo", "ready-for-agent"]]);
    r = driver(f, "implement", "1");
    assert.equal(r.status, 2, r.stderr);
    assert.match(statusOf(r).outcome.reason, RECOVERY);
  });

  test("GitHub: a landed ticket whose push failed is closed by the push that later publishes it", () => {
    const f = driverFixture({ issues: [{ number: 1 }] });
    script(f, "implementer", LANDS);
    script(f, "composer", OPENS_PR);
    writeFileSync(path.join(f.root, "origin.git/hooks/pre-receive"), "#!/bin/sh\n[ -f pushed-once ] && exit 0\ntouch pushed-once\necho 401 unauthorized >&2\nexit 1\n", { mode: 0o755 });
    const r = driver(f, "auto");
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /push hit a systemic fault/);
    assert.equal(G(f.root + "/origin.git", "show", "agent/demo:work-1.txt"), "1");
    assert.deepEqual([issue(f, 1).state, issue(f, 1).labels], ["closed", ["spec:demo"]]);
  });

  test("GitHub: a close that fails stops the run, and once it is closed by hand, pr then review hand the PR over", () => {
    const f = driverFixture({ issues: [{ number: 1 }] });
    script(f, "implementer", LANDS);
    script(f, "composer", OPENS_PR);
    script(f, "reviewer", APPROVES);
    writeFileSync(path.join(f.stub, "close-fails"), "");
    let r = driver(f, "auto");
    assert.equal(r.status, 1, r.stderr);
    assert.ok(calls(f.stub).includes("composer mode=auto"), "the partial PR is still filed");
    const { reason } = statusOf(r).outcome;
    assert.match(reason, /ticket 1's work is published on agent\/demo, but closing the ticket failed/);
    assert.match(reason, /HTTP 403/);
    assert.match(reason, RECOVERY);
    assert.equal(G(f.root + "/origin.git", "show", "agent/demo:work-1.txt"), "1");
    assert.equal(issue(f, 1).state, "open");

    writeFileSync(path.join(f.stub, "issues.json"), JSON.stringify([{ ...issue(f, 1), state: "closed", labels: ["spec:demo"] }]));
    r = driver(f, "pr");
    assert.equal(r.status, 0, r.stderr);
    r = driver(f, "review");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(statusOf(r).handed, true);
  });

  test("GitHub: a ticket this run closed is not dispatched again when the list never stops showing it open", () => {
    const f = driverFixture({ issues: [{ number: 1 }] });
    script(f, "implementer", LANDS);
    script(f, "composer", OPENS_PR);
    writeFileSync(path.join(f.stub, "lag"), "1000");
    const r = driver(f, "auto");
    assert.equal(r.status, 1, r.stderr);
    assert.equal(implementers(f), 1);
    assert.match(r.stderr, /skipping ticket 1: this run closed it, but GitHub still lists it as open/);
  });

  // --- saved copies --------------------------------------------------------------

  const saved = (dir: string): string[] => G(dir, "for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/agent/demo.wip-*").split("\n").filter(Boolean);

  test("a stuck ticket's copies stay while it is open, and are deleted on both sides once a relaunch closes it", () => {
    const f = driverFixture({ issues: [{ number: 3 }] });
    script(f, "implementer", LANDS.replace("done_", "echo left > left.txt; done_"));
    script(f, "composer", OPENS_PR);
    script(f, "reviewer", APPROVES);
    const origin = f.root + "/origin.git";
    let r = driver(f, "auto");
    assert.equal(r.status, 1, r.stderr);
    assert.deepEqual(saved(f.target), [1, 2, 3].map((k) => "agent/demo.wip-3-" + k));
    assert.equal(G(origin, "rev-parse", "agent/demo.wip-3"), G(f.target, "rev-parse", "agent/demo.wip-3-3"));
    assert.deepEqual(statusOf(r).tickets.stuck, [{ ticket: 3, branch: "agent/demo.wip-3" }]);

    script(f, "implementer", 'if [ -f "$STUB_DIR/again" ]; then ' + LANDS + '\nelse touch "$STUB_DIR/again"; ' + LANDS.replace("done_", "echo left > left.txt; done_") + "\nfi");
    r = driver(f, "auto");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([saved(f.target), saved(origin)], [[], []], r.stderr);
    for (const name of ["wip-3 on origin", "wip-3-1", "wip-3-2", "wip-3-3", "wip-3-4"]) {
      assert.match(r.stderr, new RegExp("deleted agent/demo\\." + name + " \\(was [0-9a-f]{40}\\)"));
    }
    assert.deepEqual(statusOf(r).tickets.stuck, []);
  });

  test("a local ticket closed only on an unpublished agent/demo keeps its copies", () => {
    const f = localQueue();
    G(f.target, "branch", "agent/demo.wip-1-1", "agent/demo");
    script(f, "implementer", CLOSES);
    writeFileSync(path.join(f.root, "origin.git/hooks/update"), '#!/bin/sh\n[ "$1" = refs/heads/agent/demo ] || exit 0\necho 401 unauthorized >&2\nexit 1\n', { mode: 0o755 });
    const r = driver(f, "auto");
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /push hit a systemic fault/);
    assert.match(G(f.target, "show", "agent/demo:" + TICKET_1), /^Status: closed$/m);
    assert.deepEqual(saved(f.target), ["agent/demo.wip-1-1"], r.stderr);
  });

  // --- a hand-back on the local tracker ------------------------------------------

  /** Asks a question on ticket 1, leaving half-done code beside it; then ends as told. */
  const ASKS = (end: string) => String.raw`hooks; init; transcript
f=.scratch/demo/issues/01-a.md
echo half > half.txt; git add half.txt; git commit -q -m half
sed -i 's/^Status: .*/Status: waiting/' "$f"; printf '\n## Comments\n\nWhich date format?\n' >> "$f"
` + end;
  const BAILS = "done_ '<outcome>{\"result\":\"bailed\",\"reason\":\"which date format?\"}</outcome>'";
  /** ASKS for ticket 1, CLOSES for any other. */
  const ASKS_OR_CLOSES = 'case "$(git branch --show-current)" in *.1) ' + ASKS(BAILS) + "\n;; *) " + CLOSES + "\n;; esac";
  const TICKET_1 = ".scratch/demo/issues/01-a.md";
  /** A local queue whose needs-info label is "waiting", on a published agent/demo. */
  const localQueue = (): ReturnType<typeof driverFixture> & { before: string } => {
    const f = driverFixture({ labels: { "needs-info": "waiting" } });
    script(f, "planner", PLANS);
    script(f, "composer", OPENS_PR);
    G(f.target, "push", "-q", "origin", "main:refs/heads/agent/demo");
    G(f.target, "fetch", "-q", "origin", "agent/demo:agent/demo");
    return { ...f, before: G(f.target, "rev-parse", "agent/demo") };
  };
  /** Ticket 1's hand-back is one published commit that touches only its file. */
  const recorded = (f: ReturnType<typeof localQueue>): void => {
    const origin = f.root + "/origin.git";
    const commits = G(origin, "rev-list", "--reverse", f.before + "..agent/demo", "--", TICKET_1).split("\n");
    assert.equal(commits.length, 1);
    assert.equal(G(origin, "diff-tree", "--no-commit-id", "--name-only", "-r", commits[0]!), TICKET_1);
    assert.match(G(origin, "show", "agent/demo:" + TICKET_1), /^Status: waiting$[^]*Which date format\?/m);
    assert.equal(G(origin, "ls-tree", "--name-only", "agent/demo", "half.txt"), "", "its code is not on the shared branch");
    assert.equal(G(f.target, "show", "agent/demo.wip-1-1:half.txt"), "half");
  };
  const dispatched = (r: { stderr: string }): string[] => [...r.stderr.matchAll(/^→ ticket (\d+)/gm)].map((m) => m[1]!);

  test("local, auto: a handed-back ticket is recorded, the rest is worked, and only an answer dispatches it again", () => {
    const f = localQueue();
    script(f, "implementer", ASKS_OR_CLOSES);
    let r = driver(f, "auto");
    assert.equal(r.status, 1, r.stderr);
    recorded(f);
    assert.deepEqual(dispatched(r), ["1", "2"]);
    assert.match(readFileSync(path.join(f.stub, "prompt.implementer"), "utf8"), /`waiting`/, "the implementer is given the repo's own label");

    r = driver(f, "auto", "--force");
    assert.deepEqual([r.status, dispatched(r)], [1, []], r.stderr);
    assert.doesNotMatch(r.stderr, /disagree/, "the loop's own changes to the tickets are no local edit");

    const copy = readFileSync(path.join(f.target, TICKET_1), "utf8");
    put(f.target, TICKET_1, copy + "\nUse ISO dates.\n");
    r = driver(f, "plan");
    assert.match(r.stderr, /Warning: your working tree and agent\/demo disagree on 01-a\.md\. /);
    put(f.target, TICKET_1, copy);

    const wt = path.join(f.root, "answer");
    G(f.target, "worktree", "add", "-q", wt, "agent/demo");
    put(wt, TICKET_1, readFileSync(path.join(wt, TICKET_1), "utf8").replace("Status: waiting", "Status: ready-for-agent") + "\nISO.\n");
    G(wt, "commit", "-q", "-a", "-m", "answer");
    G(wt, "push", "-q", "origin", "agent/demo");
    G(f.target, "worktree", "remove", wt);
    script(f, "implementer", CLOSES);
    r = driver(f, "implement", "1");
    assert.equal(r.status, 0, r.stderr);
  });

  test("local, implement: a handed-back ticket is recorded", () => {
    const f = localQueue();
    script(f, "implementer", ASKS(BAILS));
    const r = driver(f, "implement", "1");
    assert.equal(r.status, 2, r.stderr);
    recorded(f);
  });

  for (const [command, status] of [[["auto"], 1], [["implement", "1"], 2]] as const) {
    test("local, " + command[0] + " stopped by a systemic fault after the hand-back: it is recorded", () => {
      const f = localQueue();
      script(f, "implementer", ASKS('result "API Error: 401 unauthorized"; exit 1'));
      const r = driver(f, ...command);
      assert.equal(r.status, status, r.stderr);
      assert.match(statusOf(r).outcome.reason, /401 unauthorized/);
      recorded(f);
    });
  }

  for (const command of [["auto"], ["implement", "1"]]) {
    test("local, a driver killed after the hand-back: the relaunched " + command[0] + " records it before reading the queue", async () => {
      const f = localQueue();
      script(f, "implementer", ASKS('touch "$STUB_DIR/started"; exec -a ' + f.tag + "-held sleep 60"));
      const child = await heldDriver(f, "auto");
      child.kill("SIGKILL");
      await new Promise((r) => child.once("exit", r));
      await reap(f.tag);
      script(f, "implementer", ASKS_OR_CLOSES);
      const r = driver(f, ...command);
      recorded(f);
      assert.deepEqual(dispatched(r), command[0] === "auto" ? ["2"] : [], r.stderr);
      if (command[0] === "implement") assert.match(statusOf(r).outcome.reason, /ticket 1 is not workable: it is not agent-ready/);
    });
  }
}
