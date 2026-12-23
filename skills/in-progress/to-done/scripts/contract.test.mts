// The phase contract, end to end on the host with stub agent tools: what a
// session sees and leaves behind, and what the driver does with a violation,
// a kill, a signal, and a review. Each case runs in its own child process.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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

/** A foreground run to its end. In every run, no attention line is also the reason, and each was printed. */
const driver = (f: ReturnType<typeof driverFixture>, ...args: string[]) => {
  const r = spawnSync("node", [LOOP, "demo", ...args, "skills=worktree"], { cwd: f.target, env: f.env, encoding: "utf8", timeout: 180_000 });
  if (r.status === null) return r;
  const { attention, outcome } = statusOf(r);
  for (const line of attention) {
    assert.ok(!outcome.reason.includes(line), "both attention and the reason: " + line);
    assert.ok(r.stderr.includes(line) && line === line.trimStart(), "printed, and recorded without its indent: " + line);
  }
  return r;
};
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

  /** Puts one commit of a person's on agent/demo and publishes it, so the branch has work a PR can hold. */
  const withWork = (f: ReturnType<typeof driverFixture>): string => {
    const wt = path.join(f.root, "work");
    G(f.target, "worktree", "add", "-q", wt, ...(spawnSync("git", ["-C", f.target, "rev-parse", "--verify", "-q", "agent/demo"]).status === 0 ? ["agent/demo"] : ["-b", "agent/demo", "main"]));
    put(wt, "work.txt");
    G(wt, "add", "-A");
    G(wt, "commit", "-q", "-m", "work");
    G(wt, "push", "-q", "origin", "agent/demo");
    G(f.target, "worktree", "remove", "--force", wt);
    return G(f.target, "rev-parse", "agent/demo");
  };

  test("a planner reporting another mode ends the run as a systemic fault", () => {
    const f = driverFixture();
    withWork(f);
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
    const before = withWork(f);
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
    test("a driver killed during a fresh spec's first ticket" + (space ? ", the target under a path holding a space" : "") + ": the relaunch publishes agent/demo and saves the attempt", async () => {
      const f = driverFixture({ fresh: true, space });
      await killMidTicket(f);
      G(f.root + "/origin.git", "update-ref", "-d", "refs/heads/agent/demo"); // as if killed before the seed was pushed
      const r = driver(f, "implement", "1");
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /^   published agent\/demo: 1 commit an earlier run left$/m);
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
      const { outcome } = JSON.parse(readFileSync(path.join(f.target, ".to-done/runs", readdirSync(path.join(f.target, ".to-done/runs"))[0]!, "status.json"), "utf8"));
      assert.deepEqual([outcome.reason, outcome.exitCode], ["stopped by SIGTERM", 143]);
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
    assert.match(status.outcome.reason, /a finished review attempt \(a fix was blocked\)/);
    assert.deepEqual(status.attention, ["kept the review's unfinished work as agent/demo.review-1"]);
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
      assert.deepEqual(statusOf(r).attention, [], "the copy's entry went with it");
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

  /** Refuses the pushes to refs matching `refs` with `said`, while <root>/open does not exist. */
  const refusePushes = (f: { root: string }, said: string, refs = "refs/heads/agent/demo") =>
    writeFileSync(path.join(f.root, "origin.git/hooks/update"), '#!/bin/sh\n[ -f "' + f.root + '/open" ] && exit 0\ncase "$1" in ' + refs + ") echo '" + said + "' >&2; exit 1 ;; esac\n", { mode: 0o755 });
  const allowPushes = (f: { root: string }) => writeFileSync(path.join(f.root, "open"), "");
  const github = (...issues: Issue[]): ReturnType<typeof driverFixture> => {
    const f = driverFixture({ issues });
    script(f, "planner", PLANS);
    script(f, "implementer", LANDS);
    script(f, "composer", OPENS_PR);
    script(f, "reviewer", APPROVES);
    return f;
  };
  const setIssue = (f: { stub: string }, n: number, change: object): void => {
    const file = path.join(f.stub, "issues.json");
    writeFileSync(file, JSON.stringify(JSON.parse(readFileSync(file, "utf8")).map((i: { number: number }) => (i.number === n ? { ...i, ...change } : i))));
  };
  const flag = (f: { stub: string }, name: string, content = "") => writeFileSync(path.join(f.stub, name), content);
  const unflag = (f: { stub: string }, name: string) => rmSync(path.join(f.stub, name));
  const dispatches = (r: { stderr: string }): string[] => [...r.stderr.matchAll(/^→ ticket (\d+)/gm)].map((m) => m[1]!);
  const CLOSE_403 = "ticket 1's work is published, but closing it failed: HTTP 403: Resource not accessible by personal access token; relaunch to try again, or close it by hand";

  test("GitHub: a push refused mid-run ends it as a crash that still files the partial PR; the relaunch publishes and closes, building nothing again", () => {
    const f = github({ number: 1 }, { number: 2 });
    refusePushes(f, "no pushes today");
    let r = driver(f, "auto");
    assert.equal(r.status, 2, r.stderr);
    let s = statusOf(r);
    assert.match(s.outcome.reason, /no pushes today/);
    assert.match(s.attention.join("\n"), /^Could not file the partial PR: [^]*no pushes today/);
    assert.deepEqual([issue(f, 1).state, s.tickets.closed, s.tickets.remaining], ["open", [], [1, 2]]);

    allowPushes(f);
    r = driver(f, "auto");
    s = statusOf(r);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(dispatches(r), ["2"]);
    assert.match(r.stderr, /^   published agent\/demo: 1 commit an earlier run left\n[^]*^✓ ticket 1 closed\n→ ticket 2 \(attempt 1\/3\)/m);
    assert.deepEqual([s.tickets, s.handed, s.attention, s.outcome], [{ closed: [1, 2], stuck: [], remaining: [] }, true, [], { result: "finished", exitCode: 0, reason: "" }]);
  });

  test("a crash inside the loop files the partial PR and keeps its reason and exit code 2", () => {
    const f = github({ number: 1 }, { number: 2 });
    writeFileSync(path.join(f.root, "origin.git/hooks/pre-receive"), "#!/bin/sh\n[ -f pushed-once ] && exit 0\ntouch pushed-once\necho not now >&2\nexit 1\n", { mode: 0o755 });
    const r = driver(f, "auto");
    assert.equal(r.status, 2, r.stderr);
    composed(f, /not now/);
    assert.match(statusOf(r).outcome.reason, /not now/);
    assert.deepEqual([statusOf(r).outcome.result, statusOf(r).tickets.closed, statusOf(r).tickets.remaining], ["stopped", [1], [2]]);
    assert.match(r.stderr, /^Stopped early\. PR #7 left at `needs-info`\.$/m);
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
    assert.deepEqual([statusOf(r).tickets.closed, statusOf(r).tickets.remaining], [[1], []], "the last push closed it");
    assert.match(readFileSync(path.join(f.stub, "prompt.composer"), "utf8"), /\*\*REMAINING\*\*[^\n]*: `\[\]`/);
  });

  test("GitHub: a close that fails is reported and the rest goes on; none workable counts it, and a relaunch closes it without building it", () => {
    const f = github({ number: 1 }, { number: 2 });
    flag(f, "close-fails", "1");
    let r = driver(f, "auto");
    let s = statusOf(r);
    assert.equal(r.status, 1, r.stderr);
    assert.deepEqual(dispatches(r), ["1", "2"]);
    assert.deepEqual([s.tickets, s.pr, s.handed, s.attention], [{ closed: [2], stuck: [], remaining: [1] }, 7, false, [CLOSE_403]]);
    assert.deepEqual(s.outcome, { result: "stopped", exitCode: 1, reason: "Incomplete: 1 ticket(s) remain, none workable: 1 built but not closed (1). Left for a human." });
    assert.doesNotMatch(r.stderr, /✓ ticket 1/);

    unflag(f, "close-fails");
    r = driver(f, "auto");
    s = statusOf(r);
    assert.deepEqual([r.status, dispatches(r), s.tickets.closed, s.handed, s.attention], [0, [], [1], true, []], r.stderr);
  });

  test("GitHub: a failed close is tried again before the next ticket is picked, and its entry goes once it works", () => {
    const f = github({ number: 1 }, { number: 2 });
    flag(f, "close-fails", "1");
    script(f, "implementer", LANDS.replace("n=$(git", '[ "$(git branch --show-current)" = agent/demo.1 ] || rm "$STUB_DIR/close-fails"\nn=$(git'));
    const r = driver(f, "auto");
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stderr.includes(CLOSE_403));
    assert.deepEqual([dispatches(r), statusOf(r).tickets.closed.sort(), statusOf(r).attention], [["1", "2"], [1, 2], []]);
  });

  test("GitHub: a 401 on a close stops the run", () => {
    const f = github({ number: 1 }, { number: 2 });
    const gh = path.join(f.stub, "bin/gh");
    writeFileSync(gh, readFileSync(gh, "utf8").replaceAll("HTTP 403", "HTTP 401"));
    flag(f, "close-fails");
    const r = driver(f, "auto");
    assert.equal(r.status, 1, r.stderr);
    assert.match(statusOf(r).outcome.reason, /^Incomplete: close ticket 1 hit a systemic fault: [^]*HTTP 401/);
    assert.deepEqual(dispatches(r), ["1"]);
  });

  test("GitHub: a ticket whose label cannot be removed, or whose close lost its response, is closed", () => {
    for (const name of ["label-fails", "close-lost"]) {
      const f = github({ number: 1 });
      flag(f, name);
      const r = driver(f, "implement", "1");
      assert.equal(r.status, 0, r.stderr);
      const label = "ticket 1 is closed, but its ready-for-agent label could not be removed: HTTP 403: Resource not accessible by personal access token";
      assert.deepEqual([statusOf(r).tickets.closed, issue(f, 1).state, statusOf(r).attention], [[1], "closed", name === "label-fails" ? [label] : []]);
    }
  });

  for (const [label, hold] of [
    ["the push", (f: ReturnType<typeof driverFixture>) => writeFileSync(path.join(f.root, "origin.git/hooks/pre-receive"), '#!/bin/bash\n[ -f "' + f.root + '/open" ] && exit 0\ntouch "$STUB_DIR/started"; exec -a ' + f.tag + "-held sleep 60\n", { mode: 0o755 })],
    ["the close", (f: ReturnType<typeof driverFixture>) => flag(f, "close-hangs", f.tag + "-held")],
  ] as const) {
    test("GitHub: a ticket whose run was killed before " + label + " is closed by the relaunch, not built again", async () => {
      const f = github({ number: 1 });
      hold(f);
      const child = await heldDriver(f, "auto");
      child.kill("SIGKILL");
      await new Promise((r) => child.once("exit", r));
      await reap(f.tag);
      rmSync(path.join(f.stub, "close-hangs"), { force: true });
      allowPushes(f);
      const r = driver(f, "implement", "1");
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual([dispatches(r), statusOf(r).tickets.closed, implementers(f)], [[], [1], 1]);
      assert.equal(G(f.root + "/origin.git", "show", "agent/demo:work-1.txt"), "1");
      assert.equal(G(f.target, "branch", "--list", "agent/demo.1"), "");
    });
  }

  test("GitHub: an attempt killed before its first commit is not taken for a landed one", async () => {
    const f = github({ number: 1 });
    script(f, "implementer", 'hooks; init; transcript; touch "$STUB_DIR/started"; exec -a ' + f.tag + "-held sleep 60");
    const child = await heldDriver(f, "auto");
    child.kill("SIGKILL");
    await new Promise((r) => child.once("exit", r));
    await reap(f.tag);
    script(f, "implementer", LANDS);
    const r = driver(f, "implement", "1");
    assert.deepEqual([r.status, dispatches(r)], [0, ["1"]], r.stderr);
  });

  test("GitHub: implement exits 1 when its ticket's close fails, at the launch too, and that is the reason", () => {
    const f = github({ number: 1 });
    flag(f, "close-fails");
    for (const built of [["1"], []]) {
      const r = driver(f, "implement", "1");
      assert.deepEqual([r.status, dispatches(r)], [1, built], r.stderr);
      assert.deepEqual([statusOf(r).outcome.reason, statusOf(r).attention, statusOf(r).tickets.closed], ["Incomplete: " + CLOSE_403, [], []]);
      assert.doesNotMatch(r.stderr, /✓ ticket 1/);
    }
  });

  test("GitHub: a ticket this run landed is closed when git keeps no reflogs", () => {
    const f = github({ number: 1 });
    G(f.target, "config", "core.logAllRefUpdates", "false");
    const r = driver(f, "implement", "1");
    assert.deepEqual([r.status, statusOf(r).tickets.closed], [0, [1]], r.stderr);
  });

  for (const [label, offset, built] of [["after", 3600_000, ["1"]], ["before", -3600_000, []]] as const) {
    test("GitHub: an issue reopened " + label + " its work landed is " + (built.length ? "built again" : "closed"), () => {
      const f = github({ number: 1 });
      flag(f, "close-fails");
      driver(f, "implement", "1");
      unflag(f, "close-fails");
      setIssue(f, 1, { reopened: [new Date(Date.now() + offset).toISOString()] });
      // Built again, it lands now, before the reopening the stub still lists: only the first build is what this looks at.
      script(f, "implementer", LANDS.replace('git add -A', 'git add -A; echo again >> "work-$n.txt"; git add -A'));
      const r = driver(f, "implement", "1");
      assert.deepEqual(dispatches(r), built, r.stderr);
      if (built.length === 0) assert.deepEqual([r.status, issue(f, 1).state], [0, "closed"]);
    });
  }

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

  // --- the shared branch, at launch and between tickets ---------------------------

  /** Shell: commits `file` on top of `from`, without a checkout, and leaves the commit in $c. */
  const COMMIT = (file: string, from: string) =>
    "b=$(echo x | git hash-object -w --stdin); c=$(export GIT_INDEX_FILE=$(mktemp -u); git read-tree " + from + "; git update-index --add --cacheinfo 100644,$b," + file + "; git commit-tree $(git write-tree) -p " + from + " -m " + file + "); ";
  const onOrigin = (f: { root: string }, ref: string): string => G(f.root + "/origin.git", "rev-parse", ref);
  const reflessPush = (to: string) => "git push -q origin $c:refs/heads/" + to + "; ";
  /** LANDS for every ticket; while ticket 2 is first built, `meanwhile` runs. */
  const MEANWHILE = (meanwhile: string) => '[ "$(git branch --show-current)" = agent/demo.2 ] && [ ! -f "$STUB_DIR/meanwhile" ] && { touch "$STUB_DIR/meanwhile"; ' + meanwhile + "}\n" + LANDS;

  for (const [label, meanwhile, line] of [
    ["made only on origin", COMMIT("theirs.txt", "agent/demo") + reflessPush("agent/demo"), "fetched agent/demo: 1 commit from origin"],
    ["made locally", COMMIT("theirs.txt", "agent/demo") + "git update-ref refs/heads/agent/demo $c; ", "published agent/demo: 1 commit origin lacked"],
  ] as const) {
    test("a commit " + label + " on agent/demo while a ticket is built: the attempt is saved and the ticket built again on top of it", () => {
      const f = github({ number: 1 }, { number: 2 });
      script(f, "implementer", MEANWHILE(meanwhile));
      const r = driver(f, "auto");
      const s = statusOf(r);
      assert.equal(r.status, 0, r.stderr);
      assert.ok(r.stderr.includes("   " + line + "\n   ticket 2 did not close: agent/demo moved while it was being built\n→ ticket 2 (attempt 2/3)"), r.stderr);
      assert.deepEqual([s.tickets, s.attention], [{ closed: [1, 2], stuck: [], remaining: [] }, []]);
      for (const file of ["theirs.txt", "work-1.txt", "work-2.txt"]) G(f.root + "/origin.git", "cat-file", "-e", "agent/demo:" + file);
    });
  }

  test("a standalone implement whose branch moved did not close, as for any failed attempt", () => {
    const f = github({ number: 2 });
    withWork(f);
    script(f, "implementer", MEANWHILE(COMMIT("theirs.txt", "agent/demo") + reflessPush("agent/demo")));
    const r = driver(f, "implement", "2");
    assert.equal(r.status, 2, r.stderr);
    assert.equal(statusOf(r).outcome.reason, "ticket 2 did not close: agent/demo moved while it was being built");
    assert.deepEqual(statusOf(r).tickets.stuck, [{ ticket: 2, branch: "agent/demo.wip-2-1" }], "the local copy: nothing published it");
  });

  for (const [label, meanwhile, reason] of [
    ["both sides get a commit the other lacks", COMMIT("theirs.txt", "agent/demo") + reflessPush("agent/demo") + COMMIT("ours.txt", "agent/demo") + "git update-ref refs/heads/agent/demo $c; ", /^Incomplete: agent\/demo and its remote have diverged/],
    ["origin can no longer be read", "mv \"$(git remote get-url origin)\" \"$STUB_DIR/gone.git\"; ", /^Incomplete: could not read agent\/demo on its push remote/],
  ] as const) {
    test("when " + label + " while a ticket is built, the run stops, moves neither side and saves the attempt", () => {
      const f = github({ number: 1 }, { number: 2 });
      script(f, "implementer", MEANWHILE(meanwhile + 'git rev-parse agent/demo > "$STUB_DIR/ours"; '));
      const r = driver(f, "auto");
      const s = statusOf(r);
      assert.equal(r.status, 1, r.stderr);
      assert.match(s.outcome.reason, reason);
      assert.equal(G(f.target, "rev-parse", "agent/demo"), readFileSync(path.join(f.stub, "ours"), "utf8").trim());
      if (label.startsWith("both")) assert.equal(G(f.root + "/origin.git", "log", "-1", "--format=%s", "agent/demo"), "theirs.txt");
      assert.deepEqual(s.tickets, { closed: [1], stuck: [{ ticket: 2, branch: "agent/demo.wip-2-1" }], remaining: [2] });
      assert.match(s.attention.join("\n"), /^Could not file the partial PR: /m);
    });
  }

  test("a branch deleted on origin mid-run is pushed again, since it has work", () => {
    const f = github({ number: 1 }, { number: 2 });
    script(f, "implementer", MEANWHILE("git push -q origin :refs/heads/agent/demo; "));
    const r = driver(f, "auto");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(onOrigin(f, "agent/demo"), G(f.target, "rev-parse", "agent/demo"));
  });

  test("a repository's own push settings never send agent/demo elsewhere", () => {
    const f = github({ number: 1 });
    const main = onOrigin(f, "main");
    G(f.target, "config", "remote.origin.push", "refs/heads/agent/demo:refs/heads/main");
    const r = driver(f, "implement", "1");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([onOrigin(f, "main"), onOrigin(f, "agent/demo")], [main, G(f.target, "rev-parse", "agent/demo")]);
  });

  /** Commits to agent/demo without publishing it. */
  const aheadOfOrigin = (f: ReturnType<typeof driverFixture>): void => {
    const ahead = path.join(f.root, "ahead");
    G(f.target, "worktree", "add", "-q", ahead, "agent/demo");
    G(ahead, "commit", "-q", "--allow-empty", "-m", "ahead");
    G(f.target, "worktree", "remove", "--force", ahead);
  };

  test("a ready PR that cannot be stalled blocks the push, and the launch stops", () => {
    const f = github({ number: 1 });
    const published = withWork(f);
    aheadOfOrigin(f);
    flag(f, "pr.json", JSON.stringify({ labels: ["spec:demo", "ready-for-human"] }));
    flag(f, "pr-edit-fails");
    const r = driver(f, "auto");
    assert.equal(r.status, 2, r.stderr);
    assert.match(statusOf(r).outcome.reason, /^Refusing to start: [^]*HTTP 403/);
    assert.deepEqual([onOrigin(f, "agent/demo"), calls(f.stub)], [published, []]);
  });

  test("a local queue whose branch is missing here is fetched and worked", () => {
    const f = driverFixture({ fresh: true });
    script(f, "implementer", CLOSES);
    assert.equal(driver(f, "implement", "1").status, 0);
    G(f.target, "branch", "-D", "agent/demo");
    rmSync(path.join(f.target, ".scratch"), { recursive: true });
    const r = driver(f, "implement", "2");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /^   fetched agent\/demo: 2 commits from origin$/m);
    assert.deepEqual(statusOf(r).tickets.closed, [2]);
  });

  /** agent/demo with one commit of work, and PR #7 of it merged into main: squashed, or with a merge commit. */
  const mergedPr = (f: ReturnType<typeof driverFixture>, how: "squash" | "merge"): string => {
    const head = withWork(f);
    const wt = path.join(f.root, "merge");
    G(f.target, "worktree", "add", "-q", "--detach", wt, "main");
    if (how === "squash") {
      G(wt, "merge", "-q", "--squash", head);
      G(wt, "commit", "-q", "-m", "squashed (#7)");
    } else G(wt, "merge", "-q", "--no-ff", "-m", "merged #7", head);
    G(wt, "push", "-q", "origin", "HEAD:main", head + ":refs/pull/7/head");
    G(f.target, "worktree", "remove", "--force", wt);
    flag(f, "merged.json", JSON.stringify([{ number: 7, headRefOid: head }]));
    return head;
  };
  const SQUASHED = "Refusing to start: PR #7 was merged, but not with the commits agent/demo holds (a squash or rebase merge), so a new PR would contain them again. ";

  test("a squash-merged branch is refused before anything is written, whether or not origin still has it; plan says so", () => {
    for (const kept of [true, false]) {
      const f = github({ number: 1 });
      const head = mergedPr(f, "squash");
      if (!kept) G(f.root + "/origin.git", "update-ref", "-d", "refs/heads/agent/demo");
      const refs = () => [G(f.target, "for-each-ref", "refs/heads"), G(f.root + "/origin.git", "for-each-ref")];
      const before = refs();
      const r = driver(f, "auto");
      const where = "Delete agent/demo here" + (kept ? " and on origin" : "") + ", then relaunch.";
      const s = statusOf(r);
      assert.deepEqual([s.tickets, s.attention, s.outcome], [{ closed: [], stuck: [], remaining: null }, [], { result: "refused", exitCode: 2, reason: SQUASHED + where }]);
      assert.deepEqual(refs(), before);
      assert.equal(G(f.target, "rev-parse", "agent/demo"), head);
      const { warnings } = JSON.parse(driver(f, "plan").stdout);
      assert.equal(warnings[0], "a launch would refuse: " + SQUASHED.replace("Refusing to start: ", "") + where);
    }
  });

  test("a squash-merged branch is refused though the PR's last commit never reached this clone", () => {
    const f = github({ number: 1 });
    const head = mergedPr(f, "squash");
    const origin = f.root + "/origin.git";
    const later = G(origin, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit-tree", "-p", head, "-m", "pushed by a person", head + "^{tree}");
    G(origin, "update-ref", "refs/pull/7/head", later);
    flag(f, "merged.json", JSON.stringify([{ number: 7, headRefOid: later }]));
    assert.equal(statusOf(driver(f, "auto")).outcome.reason, SQUASHED + "Delete agent/demo here and on origin, then relaunch.");
  });

  test("a squash-merged branch with a commit added since says to keep it first, naming it", () => {
    const f = github({ number: 1 });
    mergedPr(f, "squash");
    const wt = path.join(f.root, "later");
    G(f.target, "worktree", "add", "-q", wt, "agent/demo");
    G(wt, "commit", "-q", "--allow-empty", "-m", "added later");
    const [tip, short] = [G(wt, "rev-parse", "HEAD"), G(wt, "rev-parse", "--short", "HEAD")];
    G(f.target, "worktree", "remove", "--force", wt);
    assert.equal(
      statusOf(driver(f, "auto")).outcome.reason,
      SQUASHED + "First keep the 1 commit(s) added since on another branch (git branch <name> " + tip + "): " + short + " added later. Then delete agent/demo here and on origin, and relaunch.",
    );
  });

  test("a branch merged with a merge commit starts normally", () => {
    const f = github({ number: 1 });
    mergedPr(f, "merge");
    const r = driver(f, "implement", "1");
    assert.deepEqual([r.status, statusOf(r).tickets.closed], [0, [1]], r.stderr);
  });

  // --- a launch with nothing to build ----------------------------------------------

  const READY_PR = JSON.stringify({ labels: ["spec:demo", "ready-for-human"] });
  test("nothing open, and the branch has work no approved PR holds: auto composes the PR and reviews it", () => {
    const f = github({ number: 1 });
    setIssue(f, 1, { state: "closed" });
    withWork(f);
    const r = driver(f, "auto");
    assert.deepEqual([r.status, statusOf(r).handed, statusOf(r).pr], [0, true, 7], r.stderr);
    assert.equal(implementers(f), 0);
  });

  test("nothing open, and a ready PR approved at its head: auto refuses as handed over; pushed to since, it reviews again", () => {
    const f = github({ number: 1 });
    setIssue(f, 1, { state: "closed" });
    const tip = withWork(f);
    posted(f, "approved", G(f.target, "rev-parse", "main"), tip);
    flag(f, "pr.json", READY_PR);
    let r = driver(f, "auto");
    assert.equal(r.status, 2, r.stderr);
    assert.ok(statusOf(r).outcome.reason.startsWith("Refusing to start: the demo queue has no open ticket, and PR #7 is already handed over, approved at " + tip), statusOf(r).outcome.reason);
    assert.deepEqual([labelsOf(f), calls(f.stub), statusOf(r).attention], [["spec:demo", "ready-for-human"], [], []]);
    followUp(f, "follow-up");
    r = driver(f, "auto");
    assert.deepEqual([r.status, statusOf(r).handed, reviewers(f)], [0, true, 1], r.stderr);
  });

  test("nothing open, and a PR comment since the approval: auto reviews the whole PR again", () => {
    const f = github({ number: 1 });
    setIssue(f, 1, { state: "closed" });
    const tip = withWork(f);
    posted(f, "approved", G(f.target, "rev-parse", "main"), tip);
    flag(f, "pr.json", READY_PR);
    flag(f, "comments.json", JSON.stringify([...comments(f), { id: "h1", body: "use x instead", viewerDidAuthor: true }]));
    const r = driver(f, "auto");
    assert.deepEqual([r.status, statusOf(r).handed, reviewers(f)], [0, true, 1], r.stderr);
    assert.ok(readFileSync(path.join(f.stub, "prompt.reviewer"), "utf8").includes("**APPROVED_VERDICT**: `none`"), "a full review");
  });

  test("GitHub: a slug no spec or ticket carries is refused in every phase, before anything is written", () => {
    const f = github();
    withWork(f);
    aheadOfOrigin(f);
    flag(f, "pr.json", JSON.stringify({ labels: ["ready-for-human"] }));
    const refs = () => [G(f.target, "for-each-ref"), G(f.root + "/origin.git", "for-each-ref")];
    const before = refs();
    for (const phase of [["auto"], ["pr"], ["review"], ["implement", "1"], ["plan"]]) {
      const r = driver(f, ...phase);
      assert.deepEqual([r.status, statusOf(r).outcome.result, statusOf(r).outcome.reason], [2, "refused", "No open spec and no ticket carries spec:demo. Wrong slug?"], phase + r.stderr);
    }
    assert.deepEqual([calls(f.stub), labelsOf(f), refs()], [[], ["ready-for-human"], before]);
  });

  test("GitHub: a spec with no ticket goes on, judged against the spec", () => {
    const f = github({ number: 1 });
    setIssue(f, 1, { labels: ["spec:demo", "kind:spec"] });
    withWork(f);
    const r = driver(f, "auto");
    assert.deepEqual([r.status, statusOf(r).handed], [0, true], r.stderr);
    assert.ok(readFileSync(path.join(f.stub, "prompt.reviewer"), "utf8").includes("**SPEC**: `#1`"));
  });

  test("GitHub: a ticket lookup that fails refuses with the reason, and is not taken for a wrong slug", () => {
    const f = github({ number: 1 });
    setIssue(f, 1, { state: "closed" });
    withWork(f);
    flag(f, "list-fails", "state=all");
    const r = driver(f, "auto");
    assert.deepEqual([r.status, calls(f.stub)], [2, []], r.stderr);
    assert.match(statusOf(r).outcome.reason, /^Refusing to start: could not look up the demo queue's tickets: [^]*HTTP 500/);
  });

  /** A commit of a person's, adding `file`, pushed to origin's agent/demo from a detached worktree, so the local branch is behind it. */
  const pushedElsewhere = (f: ReturnType<typeof driverFixture>, file = "fix.txt"): string => {
    withWork(f);
    const wt = path.join(f.root, "elsewhere");
    G(f.target, "worktree", "add", "-q", "--detach", wt, "agent/demo");
    put(wt, file);
    G(wt, "add", "-A");
    G(wt, "commit", "-q", "-m", "fix");
    G(wt, "push", "-q", "origin", "HEAD:agent/demo");
    return G(wt, "rev-parse", "HEAD");
  };

  test("a branch behind origin is fetched, and the ticket is built on top of the pushed commit", () => {
    const f = github({ number: 1 }, { number: 2 });
    setIssue(f, 1, { state: "closed" });
    const fix = pushedElsewhere(f);
    const r = driver(f, "auto");
    assert.deepEqual([r.status, statusOf(r).handed, statusOf(r).tickets.closed], [0, true, [2]], r.stderr);
    assert.match(r.stderr, /^   fetched agent\/demo: 1 commit from origin$/m);
    assert.deepEqual([G(f.target, "log", "-1", "--format=%s", "agent/demo"), G(f.target, "rev-parse", "agent/demo^")], ["work 2", fix]);
    assert.equal(onOrigin(f, "agent/demo"), G(f.target, "rev-parse", "agent/demo"));
  });

  test("a branch behind origin with nothing open is fetched, and its PR refreshed and reviewed", () => {
    const f = github({ number: 1 });
    setIssue(f, 1, { state: "closed" });
    const fix = pushedElsewhere(f);
    flag(f, "pr.json", JSON.stringify({ labels: ["spec:demo", "needs-info"] }));
    const r = driver(f, "auto");
    assert.deepEqual([r.status, statusOf(r).handed, reviewers(f), implementers(f)], [0, true, 1, 0], r.stderr);
    assert.ok(calls(f.stub).includes("composer mode=auto"), "the PR is refreshed");
    assert.equal(G(f.target, "rev-parse", "agent/demo"), fix);
  });

  test("a local queue whose branch is behind origin is read as origin has it, its spec included", () => {
    const f = driverFixture();
    script(f, "implementer", CLOSES);
    pushedElsewhere(f, ".scratch/demo/spec.md");
    const r = driver(f, "implement", "1");
    assert.deepEqual([r.status, statusOf(r).tickets.closed], [0, [1]], r.stderr);
    assert.ok(readFileSync(path.join(f.stub, "prompt.implementer"), "utf8").includes("**SPEC**: `.scratch/demo/spec.md`"));
  });

  test("nothing open and no work on the branch: auto refuses, and pr too", () => {
    const f = github({ number: 1 });
    setIssue(f, 1, { state: "closed" });
    let r = driver(f, "auto");
    assert.deepEqual([r.status, statusOf(r).outcome.result], [2, "refused"], r.stderr);
    assert.match(statusOf(r).outcome.reason, /wrong slug, or nothing to do$/);
    r = driver(f, "pr");
    assert.match(statusOf(r).outcome.reason, /^Refusing to start: agent\/demo has no commits origin\/main lacks/);
    assert.deepEqual([calls(f.stub), G(f.target, "branch", "--list", "agent/*")], [[], ""]);
  });

  test("tickets open but none workable: auto refreshes the partial PR when the branch has work, and only stops when it has none; both exit 1", () => {
    for (const work of [true, false]) {
      const f = github({ number: 1 });
      setIssue(f, 1, { labels: ["spec:demo", "needs-info"] });
      if (work) withWork(f);
      const r = driver(f, "auto");
      const s = statusOf(r);
      assert.equal(r.status, 1, r.stderr);
      assert.deepEqual([calls(f.stub), s.outcome.result, s.pr], work ? [["composer mode=auto"], "stopped", 7] : [[], "refused", null]);
      assert.equal(s.outcome.reason, "Incomplete: 1 ticket(s) remain, none workable: 1 handed back (1). Left for a human.");
      assert.deepEqual(s.attention, ["ticket 1 was handed back; leaving it for a human"], "handed back by an earlier run");
    }
  });

  test("a run that builds nothing starts no composer session for a branch without work", () => {
    const f = github({ number: 1 });
    script(f, "implementer", "hooks; init; transcript; done_ '<outcome>{\"result\":\"bailed\",\"reason\":\"which format?\"}</outcome>'");
    const r = driver(f, "auto");
    assert.equal(r.status, 1, r.stderr);
    assert.ok(!calls(f.stub).includes("composer mode=auto"));
    assert.deepEqual(statusOf(r).attention, ["ticket 1 was handed back; leaving it for a human"]);
  });

  test("an unreadable ticket and a PR label that cannot be set do not keep a run from starting; each is reported", () => {
    const f = github({ number: 1 }, { number: 2 });
    withWork(f);
    flag(f, "issue-fails", "2");
    flag(f, "pr.json", JSON.stringify({ labels: ["needs-info"] }));
    flag(f, "pr-edit-fails");
    const r = driver(f, "implement", "1");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(statusOf(r).attention.length, 2);
    assert.equal(statusOf(r).attention[0], "PR #7 is missing the `spec:demo` label");
    assert.match(statusOf(r).attention[1], /^skipping ticket 2: blocker state unreadable: [^]*HTTP 500$/);
  });

  test("a PR label that is set later takes its entry back, and one the review refuses for moves to the reason", () => {
    let f = github({ number: 1 });
    withWork(f);
    flag(f, "pr.json", JSON.stringify({ labels: ["needs-info"] }));
    flag(f, "pr-edit-fails");
    script(f, "implementer", 'rm "$STUB_DIR/pr-edit-fails"\n' + LANDS);
    let r = driver(f, "implement", "1");
    assert.match(r.stderr, /PR #7 is missing the `spec:demo` label/);
    assert.deepEqual([r.status, statusOf(r).attention, labelsOf(f)], [0, [], ["needs-info", "spec:demo"]]);

    f = github({ number: 1 });
    setIssue(f, 1, { state: "closed" });
    withWork(f);
    flag(f, "pr.json", JSON.stringify({ labels: ["needs-info"] }));
    flag(f, "pr-edit-fails");
    r = driver(f, "review");
    assert.deepEqual([statusOf(r).outcome.reason, statusOf(r).attention], ["Not reviewing: PR #7 is missing the `spec:demo` label", []]);
  });

  test("an unpushed local base refuses only the launch that would cut agent/demo", () => {
    const f = github({ number: 1 });
    G(f.target, "commit", "-q", "--allow-empty", "-m", "mine");
    let r = driver(f, "implement", "1");
    assert.equal(statusOf(r).outcome.reason, "Refusing to start: main has commits origin/main lacks; push main first.");
    G(f.target, "branch", "agent/demo", "origin/main");
    r = driver(f, "implement", "1");
    assert.equal(r.status, 0, r.stderr);
  });

  test("a local queue beside open GitHub issues is refused in every phase, seeding and saving nothing, until it is on the branch", () => {
    const f = driverFixture({ fresh: true });
    flag(f, "issues.json", JSON.stringify([{ number: 9, title: "T", body: "", labels: ["spec:demo"], state: "open", blockedBy: [] }]));
    script(f, "implementer", CLOSES);
    G(f.target, "branch", "agent/demo.2", "main");
    const refs = G(f.target, "for-each-ref");
    const DOUBLED = ".scratch/demo/issues makes this a local run, but GitHub also has open spec:demo issues";
    const phases = [["auto"], ["implement", "1"], ["pr"], ["review"]];
    for (const phase of phases) {
      assert.equal(statusOf(driver(f, ...phase)).outcome.reason, "Refusing to start: " + DOUBLED + ". Only one queue can be worked: remove the other, or pass --force to use the local one.");
    }
    flag(f, "list-fails");
    for (const phase of phases) assert.match(statusOf(driver(f, ...phase)).outcome.reason, /^Refusing to start: [^]*GitHub could not be checked for open spec:demo issues: HTTP 500/);
    assert.equal(G(f.target, "for-each-ref"), refs);
    unflag(f, "list-fails");
    let r = driver(f, "implement", "1", "--force");
    assert.deepEqual([r.status, statusOf(r).attention], [0, ["Warning: " + DOUBLED + ". The loop works the local queue."]], r.stderr);
    flag(f, "list-fails");
    r = driver(f, "implement", "2");
    assert.equal(r.status, 0, r.stderr);
    assert.match(statusOf(r).attention.join(), /^Warning: [^]*could not be checked/);
  });

  test("a local ticket whose file name git quotes stays in the queue", () => {
    const f = driverFixture();
    G(f.target, "mv", ".scratch/demo/issues/02-b.md", ".scratch/demo/issues/02-café.md");
    G(f.target, "commit", "-q", "-m", "rename");
    G(f.target, "push", "-q", "origin", "main", "main:refs/heads/agent/demo");
    script(f, "implementer", CLOSES.replace(/^f=.*\nfor .*$/m, "f=.scratch/demo/issues/02-café.md"));
    const r = driver(f, "implement", "2");
    assert.deepEqual([r.status, statusOf(r).tickets], [0, { closed: [2], stuck: [], remaining: [1] }], r.stderr);
  });

  test("plan reads the queue at the commit a launch would work from, moves no branch, and says what a launch would do", () => {
    const f = localQueue();
    script(f, "implementer", ASKS_OR_CLOSES);
    const seat = path.join(f.root, "seat");
    G(f.target, "worktree", "add", "-q", seat, "-b", "agent/demo.2", "agent/demo");
    put(seat, "half.txt");
    const wt = path.join(f.root, "theirs");
    G(f.target, "worktree", "add", "-q", "--detach", wt, "agent/demo");
    put(wt, TICKET_1, "# 01: A\n\nStatus: closed\n");
    G(wt, "commit", "-q", "-a", "-m", "closed elsewhere");
    G(wt, "push", "-q", "origin", "HEAD:refs/heads/agent/demo");
    G(f.target, "worktree", "remove", "--force", wt);
    const plan = () => {
      const refs = G(f.target, "for-each-ref", "refs/heads");
      const r = driver(f, "plan");
      assert.equal(r.status, 0, r.stderr);
      assert.equal(G(f.target, "for-each-ref", "refs/heads"), refs, "no branch moved");
      return JSON.parse(r.stdout);
    };
    const saves = "a launch would save what an earlier run left of ticket 2, which can hand the ticket back";
    const order = "workable is in creation order: agent/demo here is not at the commit a launch would work from";
    let p = plan();
    assert.deepEqual([p.workable.map((t: Issue) => t.number), p.warnings], [[2], ["a launch would fetch agent/demo: 1 commit from origin", saves, order]]);
    G(f.target, "update-ref", "-d", "refs/heads/agent/demo");
    p = plan();
    assert.deepEqual([p.workable.map((t: Issue) => t.number), p.warnings.slice(1)], [[2], [saves, order]]);
    assert.match(p.warnings[0], /^a launch would fetch agent\/demo: /);
    assert.deepEqual(calls(f.stub), [], "no planner where it cannot rank");
  });

  test("plan names a push and a close a launch would make", () => {
    // What ticket 1 blocks may be free after the close, so plan claims no stop.
    for (const [blockedBy, workable] of [[[], [2]], [[1], []]]) {
      const f = github({ number: 1 }, { number: 2, blockedBy });
      refusePushes(f, "no pushes today");
      driver(f, "implement", "1");
      const p = JSON.parse(driver(f, "plan").stdout);
      assert.deepEqual([p.workable.map((t: Issue) => t.number), p.warnings], [workable, ["a launch would push agent/demo: 1 commit origin lacks", "a launch would close ticket 1, whose work is on agent/demo, which can free the tickets it blocks"]]);
      assert.equal(issue(f, 1).state, "open");
    }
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

  /** LANDS, but every attempt at ticket 3 leaves uncommitted changes, so it never closes. */
  const STUCK_3 = LANDS.replace("done_", '[ "$n" = 3 ] && echo left > left.txt; done_');
  /** What the composer was told of the stuck tickets. */
  const stuckWork = (f: { stub: string }): unknown => JSON.parse(readFileSync(path.join(f.stub, "prompt.composer"), "utf8").match(/^- \*\*WIP_BRANCHES\*\*.*?: `(\[.*?\])`/m)![1]!);
  /** Puts another machine's commit on agent/demo.wip-3 on origin. */
  const foreignCopy = (f: ReturnType<typeof driverFixture>): string => {
    const origin = f.root + "/origin.git";
    const other = G(origin, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit-tree", "-p", "main", "-m", "another machine", "main^{tree}");
    G(origin, "update-ref", "refs/heads/agent/demo.wip-3", other);
    return other;
  };

  test("a stuck attempt stays local when origin holds another machine's work, and status.json and the PR say where and why", () => {
    const f = github({ number: 1 }, { number: 3 });
    script(f, "implementer", STUCK_3);
    const other = foreignCopy(f);
    const r = driver(f, "auto");
    const why = "agent/demo.wip-3 on origin holds other work (" + other + ")";
    const s = statusOf(r);
    assert.deepEqual([s.tickets, s.pr, s.handed], [{ closed: [1], stuck: [{ ticket: 3, branch: "agent/demo.wip-3-3" }], remaining: [3] }, 7, false], r.stderr);
    assert.deepEqual(s.attention, ["ticket 3 failed 3 times; leaving it in the queue for a human", "kept agent/demo.wip-3-3 local: " + why]);
    assert.deepEqual([s.outcome.result, s.outcome.exitCode], ["stopped", 1]);
    assert.match(s.outcome.reason, /^Incomplete: 1 ticket\(s\) remain, none workable: 1 skipped after 3 attempts \(3\)/);
    assert.match(r.stderr, /^   kept agent\/demo\.wip-3-3 local: [^\n]*\nStopped early\. PR #7 left at `needs-info`\.$/m);
    assert.deepEqual(stuckWork(f), [{ ticket: 3, branch: "agent/demo.wip-3-3", why }]);
    assert.equal(onOrigin(f, "agent/demo.wip-3"), other);
  });

  test("a stuck attempt whose push is refused stays local, and the PR is filed all the same", () => {
    const f = github({ number: 1 }, { number: 3 });
    script(f, "implementer", STUCK_3);
    refusePushes(f, "no copies here", "refs/heads/agent/demo.wip-*");
    const s = statusOf(driver(f, "auto"));
    assert.deepEqual([s.pr, s.tickets.stuck], [7, [{ ticket: 3, branch: "agent/demo.wip-3-3" }]]);
    assert.match(s.attention[1], /^kept agent\/demo\.wip-3-3 local: could not push it to agent\/demo\.wip-3: [^]*no copies here[^]*hook declined/);
  });

  test("a push of agent/demo refused with a 401 leaves the PR out of date, and an earlier run's stuck work is still named", () => {
    const f = github({ number: 1 }, { number: 3, blockedBy: [1] });
    withWork(f);
    for (const k of [1, 2]) G(f.target, "branch", "agent/demo.wip-3-" + k, "agent/demo");
    refusePushes(f, "401 unauthorized");
    const s = statusOf(driver(f, "auto"));
    assert.deepEqual(s.tickets, { closed: [], stuck: [{ ticket: 3, branch: "agent/demo.wip-3-2" }], remaining: [1, 3] });
    assert.equal(s.attention.length, 1);
    assert.match(s.attention[0], /^Could not file the partial PR: push hit a systemic fault: [^]*401 unauthorized/);
    assert.match(s.outcome.reason, /^Incomplete: push hit a systemic fault: [^]*401 unauthorized/);
    assert.deepEqual([s.outcome.result, s.outcome.exitCode], ["stopped", 1]);
  });

  test("an attempt that cannot be saved is reported, and the session's fault stays the reason", () => {
    const f = github({ number: 1 }, { number: 3 });
    script(f, "implementer", LANDS.replace("done_", '[ "$n" = 3 ] && { echo left > left.txt; touch "$(git rev-parse --git-dir)/index.lock"; result "API Error: 401 unauthorized"; exit 1; }; done_'));
    const r = driver(f, "auto");
    const s = statusOf(r);
    assert.deepEqual(s.tickets, { closed: [1], stuck: [], remaining: [3] }, r.stderr);
    assert.equal(s.attention.length, 1, s.attention.join("\n"));
    assert.match(s.attention[0], /^could not save ticket 3: could not snapshot ticket 3's unfinished work in \S[^:]*: [^]*; left intact for recovery$/);
    assert.match(s.outcome.reason, /^Incomplete: implementer-3 hit a systemic fault: /);
  });

  test("a ticket whose work landed is not stuck, though an earlier attempt was saved and its close fails", () => {
    const f = github({ number: 1 });
    script(f, "implementer", 'if [ -f "$STUB_DIR/again" ]; then ' + LANDS + '\nelse touch "$STUB_DIR/again"; ' + LANDS.replace("done_", "echo left > left.txt; done_") + "\nfi");
    flag(f, "close-fails");
    const s = statusOf(driver(f, "auto"));
    assert.deepEqual([s.tickets, s.attention], [{ closed: [], stuck: [], remaining: [1] }, [CLOSE_403]]);
    assert.deepEqual(stuckWork(f), []);
    assert.deepEqual(saved(f.target), ["agent/demo.wip-1-1"], "its copy stays while the issue is open");
  });

  test("a local ticket whose push failed counts as closed by the push that later publishes it: the run's last, or a relaunch's", () => {
    let f = localQueue();
    script(f, "implementer", CLOSES);
    writeFileSync(path.join(f.root, "origin.git/hooks/pre-receive"), "#!/bin/sh\n[ -f pushed-once ] && exit 0\ntouch pushed-once\necho 401 unauthorized >&2\nexit 1\n", { mode: 0o755 });
    let r = driver(f, "auto");
    assert.equal(r.status, 1, r.stderr);
    assert.deepEqual([statusOf(r).tickets.closed, statusOf(r).tickets.remaining], [[1], [2]]);
    assert.match(readFileSync(path.join(f.stub, "prompt.composer"), "utf8"), /\*\*REMAINING\*\*[^\n]*: `\[\{"number":2,/);

    f = localQueue();
    script(f, "implementer", CLOSES);
    refusePushes(f, "401 unauthorized");
    r = driver(f, "implement", "1");
    assert.deepEqual([r.status, statusOf(r).tickets.closed], [1, []], r.stderr);
    allowPushes(f);
    r = driver(f, "implement", "1");
    assert.deepEqual([r.status, dispatches(r), statusOf(r).tickets.closed], [0, [], [1]], r.stderr);
  });

  test("a failed implement also tries again to set the PR's label", () => {
    const f = github({ number: 1 });
    withWork(f);
    flag(f, "pr.json", JSON.stringify({ labels: ["needs-info"] }));
    flag(f, "pr-edit-fails");
    script(f, "implementer", 'rm "$STUB_DIR/pr-edit-fails"\n' + LANDS.replace("done_", "echo left > left.txt; done_"));
    const r = driver(f, "implement", "1");
    assert.equal(r.status, 2, r.stderr);
    assert.deepEqual([statusOf(r).attention, labelsOf(f)], [[], ["needs-info", "spec:demo"]]);
  });

  test("a line of .to-done/secrets that cannot be parsed is reported by number, never by its text", () => {
    const f = github({ number: 1 });
    put(f.target, ".to-done/secrets", readFileSync(path.join(f.target, ".to-done/secrets"), "utf8") + "s3cret line\n");
    const s = statusOf(driver(f, "plan"));
    assert.deepEqual(s.attention, ["Warning: ignoring unparseable line 4 in " + path.join(f.target, ".to-done/secrets")]);
  });

  test("a success lists what is left over: a closed ticket's copy that origin's other work keeps", () => {
    const f = github({ number: 3 });
    script(f, "implementer", 'if [ -f "$STUB_DIR/again" ]; then ' + LANDS + '\nelse touch "$STUB_DIR/again"; ' + STUCK_3 + "\nfi");
    const other = foreignCopy(f);
    const r = driver(f, "auto");
    const s = statusOf(r);
    assert.deepEqual([s.tickets, s.pr, s.handed, s.outcome], [{ closed: [3], stuck: [], remaining: [] }, 7, true, { result: "finished", exitCode: 0, reason: "" }], r.stderr);
    assert.deepEqual(s.attention, ["kept agent/demo.wip-3-1: ticket 3 is closed, but agent/demo.wip-3 on origin holds other work (" + other + ")"]);
  });

  test("a run stopped early keeps its reason when no PR was opened; what is missing is attention", () => {
    const f = github({ number: 1 }, { number: 3 });
    script(f, "implementer", STUCK_3);
    script(f, "composer", "hooks; init; transcript; done_");
    const s = statusOf(driver(f, "auto"));
    assert.match(s.outcome.reason, /none workable/);
    assert.equal(s.attention.at(-1), "no open pull request for agent/demo");
    assert.equal(s.pr, null);
  });

  test("a run stopped early whose PR cannot be labelled says so, and does not claim the stalled label", () => {
    const f = github({ number: 1 }, { number: 3 });
    script(f, "implementer", STUCK_3);
    flag(f, "pr-edit-fails");
    const r = driver(f, "auto");
    assert.match(statusOf(r).outcome.reason, /none workable/);
    assert.equal(statusOf(r).attention.at(-1), "PR #7 is missing the `spec:demo` label and the `needs-info` label");
    assert.match(r.stderr, /^Stopped early\. PR #7 could not be confirmed at `needs-info`\.$/m);
  });

  test("a handed-back ticket is named when the wall-time limit ends the run", () => {
    const f = github({ number: 1 }, { number: 2 });
    const clock = path.join(f.stub, "clock.mjs");
    writeFileSync(clock, 'import { existsSync } from "node:fs"; const now = Date.now; if (process.argv[1]?.endsWith("loop.mts")) Date.now = () => now() + (existsSync(process.env.STUB_DIR + "/late") ? 7 * 3600_000 : 0);\n');
    f.env.NODE_OPTIONS = "--import=" + pathToFileURL(clock).href;
    script(f, "implementer", "hooks; init; transcript; touch \"$STUB_DIR/late\"; done_ '<outcome>{\"result\":\"bailed\",\"reason\":\"which format?\"}</outcome>'");
    const r = driver(f, "auto");
    assert.equal(r.status, 1, r.stderr);
    assert.match(statusOf(r).outcome.reason, /^Incomplete: wall-time limit of 6h reached after 1 ticket/);
    assert.deepEqual(statusOf(r).attention, ["ticket 1 was handed back; leaving it for a human"]);
  });

  test("nobody to hand the PR to is reported, and the hand-over goes on", () => {
    const f = github({ number: 1 });
    const gh = path.join(f.stub, "bin/gh");
    writeFileSync(gh, readFileSync(gh, "utf8").replace('console.log("me");', 'refuse("HTTP 500");'));
    const s = statusOf(driver(f, "auto"));
    assert.equal(s.handed, true);
    assert.match(s.attention.join("\n"), /^could not resolve who to hand the PR to: [^]*HTTP 500$/);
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
    assert.deepEqual(statusOf(r).attention, ["ticket 1 was handed back; leaving it for a human"]);
    assert.deepEqual(statusOf(r).tickets.stuck, [{ ticket: 1, branch: "agent/demo.wip-1" }]);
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
    assert.deepEqual([statusOf(r).attention, statusOf(r).tickets.stuck], [["ticket 1 was handed back; leaving it for a human"], [{ ticket: 1, branch: "agent/demo.wip-1-1" }]]);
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
