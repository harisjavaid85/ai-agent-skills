// The phase contract, end to end on the host with stub agent tools: what a
// session sees and leaves behind, and what the driver does with a violation, a
// kill and a signal. Each session case runs in its own child process, this file
// started again with CONTRACT_CASE.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run, Output, type SandboxProvider, type BindMountSandboxHandle } from "@ai-hero/sandcastle";
import { z } from "zod";
import { boundary, hostProvider, RUNTIMES } from "./runtime.mts";
import { REGISTRY, registryOf, withArgs } from "./tools.mts";
import { ContractError } from "./failures.mts";
import { runsDir } from "./run.mts";
import {
  alive,
  awaitStarted,
  calls,
  CLOSES,
  composed,
  driver,
  driverFixture,
  G,
  heldDriver,
  HERE,
  LOOP,
  PLANS,
  put,
  reap,
  runNode,
  script,
  sleep,
  statusOf,
  stubs,
  test,
  withWork,
} from "./contract-fixture.mts";
import { tmp } from "./tmp-fixture.mts";

const REPO = path.resolve(HERE, "../../../..");
const SCC = path.join(REPO, "skills/productivity/setup-claude-code");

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
  const root = tmp("to-done contract-");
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

async function runCase(name: string): Promise<any> {
  const { root, env } = sessionRoot();
  const r = await runNode([fileURLToPath(import.meta.url)], { env: { ...env, CONTRACT_CASE: JSON.stringify({ name, root }) }, timeout: 120_000 });
  const last = r.stdout.trim().split("\n").at(-1) ?? "";
  try {
    return { ...JSON.parse(last), root, status: r.status, stderr: r.stderr };
  } catch {
    throw new Error("case " + name + " printed no result:\n" + r.stdout + r.stderr);
  }
}

if (process.env.CONTRACT_CASE) {
  const result = await sessionChild(JSON.parse(process.env.CONTRACT_CASE));
  console.log(JSON.stringify(result));
  process.exit(0);
}

test("a default session: nothing under HOME changes, git writes go to the run, the transcript is found in place", async () => {
  const c = await runCase("default");
  assert.equal(c.r.ok, true, c.stderr);
  assert.equal(c.homeSame, true);
  assert.match(c.git, /safe/);
  assert.deepEqual(c.copies, []);
  const it = c.r.result.iterations[0];
  assert.ok(it.sessionFilePath.startsWith(c.projects), it.sessionFilePath);
  assert.match(readFileSync(it.sessionFilePath, "utf8"), /"cwd":"[^"]*\/\.sandcastle\/worktrees\//, "the session ran in a worktree under .sandcastle/worktrees/");
  assert.equal(c.left, false, "no process of the session is left");
});

test("a driver ending through fail() while a session's group lives leaves no process", async () => {
  const c = await runCase("fail-mid-session");
  assert.equal(c.started, true, c.stderr);
  assert.equal(c.status, 2);
  assert.equal(alive(c.tag), false);
});

test("a structured-output retry: both invocations are checked", async () => {
  const c = await runCase("retry");
  assert.equal(c.ok.ok, true, JSON.stringify(c.ok) + c.stderr);
  assert.deepEqual(c.calls.slice(0, 2), ["session mode=auto", "session-retry mode=auto"]);
  assert.equal(c.noInit.violation, "an agent invocation of the t session reported no init event, so its permission mode is unverified");
});

test("a session reporting another mode is stopped at once", async () => {
  const c = await runCase("default-mode");
  assert.equal(c.r.ok, false);
  assert.equal(c.r.contract, true);
  assert.equal(c.r.violation, "the s session started in permission mode default, not auto. Claude Code starts in Manual mode when auto mode is unavailable to this account or model.");
  assert.equal(c.marker, false, "the rest of the stub never ran");
});

test("no init, or an event before it, is a violation", async () => {
  assert.equal((await runCase("exit-early")).violation, "an agent invocation of the s session reported no init event, so its permission mode is unverified");
  assert.equal((await runCase("acts-first")).violation, "an agent invocation of the s session reported a assistant event before its init event, so its permission mode is unverified");
});

test("an idle session's background process ends with it", async () => {
  const c = await runCase("idle");
  assert.equal(c.r.ok, false);
  assert.equal(c.left, false);
});

test("the worktree check: uncommitted, ignored, shadowing or escaping Claude config; dependencies never count", async () => {
  const c = await runCase("worktree");
  assert.equal(c.dirty.violation, "the dirty worktree has uncommitted Claude configuration: .claude/settings.json");
  assert.equal(c.shadow.violation, "the target repo's .claude/skills/implement shadows the run's skill implement; rename one of them");
  assert.equal(c.ignored.violation, "the ignored worktree has uncommitted Claude configuration: .claude/ignored/settings.json");
  assert.equal(c.ignoredSkill.violation, "the ignored-skill worktree has uncommitted Claude configuration: .claude/ignored/skills/x/SKILL.md");
  assert.equal(c.link.violation, "the link worktree's .claude/skills/y links outside it");
  assert.equal(c.clean.ok, true, JSON.stringify(c.clean));
  assert.deepEqual(c.calls, ["session mode=auto"], "claude started only for the clean worktree");
});

test(".sandcastle/.env never reaches a session", async () => {
  const c = await runCase("dotenv");
  assert.doesNotMatch(c.env, /^ROGUE=/m);
  assert.match(c.env, /^GH_TOKEN=tok-1$/m);
});

test("a process that survives SIGKILL is reported, and run() settles", async () => {
  const c = await runCase("survivor");
  assert.equal(c.r.ok, true, JSON.stringify(c.r) + c.stderr);
  assert.ok(c.warnings.some((w: string) => /^Warning: process group \d+ of the s session survived SIGKILL/.test(w)), c.warnings.join("\n"));
});

test("a planner reporting another mode ends the run as a systemic fault", async () => {
  const f = driverFixture();
  withWork(f);
  script(f, "planner", 'git rev-parse HEAD > "$STUB_DIR/before"; hooks; init default; sleep 2; echo p > p.txt; git add -A; git commit -q -m planner; done_');
  const r = await driver(f, "auto");
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /Incomplete: planner hit a systemic fault: the planner session started in permission mode default, not auto\./);
  assert.ok(!calls(f.stub).some((c) => c.startsWith("implementer")), "no implementer session");
  const before = readFileSync(path.join(f.stub, "before"), "utf8").trim();
  assert.equal(G(f.root + "/origin.git", "rev-parse", "agent/demo"), before, "agent/demo is pushed only as it was before the planner");
  composed(f, /planner hit a systemic fault/);
});

test("a standalone phase stopped by a systemic fault records its reason in status.json", async () => {
  const f = driverFixture();
  script(f, "planner", "hooks; init default; sleep 2; done_");
  G(f.target, "push", "-q", "origin", "main:refs/heads/agent/demo");
  G(f.target, "fetch", "-q", "origin", "agent/demo:agent/demo");
  const r = await driver(f, "plan");
  assert.equal(r.status, 1, r.stderr);
  const status = statusOf(r);
  assert.equal(status.outcome.result, "stopped");
  assert.match(status.outcome.reason, /^Incomplete: planner hit a systemic fault: the planner session started in permission mode default/);
});

test("a driver started without run= names its run directory: the process run.pid records carries run=<dir>", async () => {
  const f = driverFixture();
  script(f, "planner", 'hooks; init; transcript; touch "$STUB_DIR/started"; exec -a ' + f.tag + "-held sleep 60");
  G(f.target, "push", "-q", "origin", "main:refs/heads/agent/demo");
  G(f.target, "fetch", "-q", "origin", "agent/demo:agent/demo");
  const child = spawn("node", [LOOP, "demo", "plan", "skills=worktree"], { cwd: f.target, env: f.env, stdio: "ignore" });
  await awaitStarted(f, child);
  const runs = runsDir(f.target);
  const dirs = readdirSync(runs);
  assert.equal(dirs.length, 1);
  const pid = readFileSync(path.join(runs, dirs[0]!, "run.pid"), "utf8").trim();
  const named = readFileSync("/proc/" + pid + "/cmdline", "utf8").split("\0").find((a) => a.startsWith("run="));
  assert.ok(named, "the loop's argv names a run directory");
  assert.equal(realpathSync(named.slice(4)), realpathSync(path.join(runs, dirs[0]!)));
  child.kill("SIGTERM");
  assert.equal(await new Promise((r) => child.once("exit", (c) => r(c))), 143, "the signal reaches the loop and its code comes back");
  await reap(f.tag);
});

test("an implementer reporting another mode: its work is saved, nothing lands, exit 1", async () => {
  const f = driverFixture();
  script(f, "planner", PLANS);
  script(f, "implementer", "echo half > half.txt; git add -A; git commit -q -m half; echo dirty > dirty.txt; hooks; init default; sleep 2; echo late > late.txt; git add -A; git commit -q -m late; done_");
  const before = withWork(f);
  const r = await driver(f, "auto");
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

test("a tag named like a ticket branch refuses the start before anything is cut", async () => {
  const f = driverFixture();
  G(f.target, "tag", "agent/demo.1", "main");
  const r = await driver(f, "implement", "1");
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /Refusing to start: tag agent\/demo\.1 has the name of a branch of spec demo, which git and sandcastle would read in its place; rename it, or delete it: git tag -d agent\/demo\.1/);
  assert.equal(calls(f.stub).length, 0, "no session started");
});

test("a tag that exists only on the remote is never fetched into the spec's names", async () => {
  const f = driverFixture();
  // A commit the target has not fetched yet, tagged on the remote: what tag auto-following would bring along.
  const origin = f.root + "/origin.git";
  const next = G(origin, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit-tree", "-p", "main", "-m", "remote only", G(origin, "rev-parse", "main^{tree}"));
  G(origin, "update-ref", "refs/heads/main", next);
  G(origin, "tag", "agent/demo.1", next);
  script(f, "implementer", CLOSES);
  const r = await driver(f, "implement", "1");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(G(f.target, "tag", "-l", "agent/demo.1"), "", "the remote tag stayed remote");
  assert.match(G(f.target, "log", "-1", "--format=%s", "agent/demo"), /^close /);
});

test("the standalone implement exits 2 on a violation, its work saved, and the next implement starts afresh", async () => {
  const f = driverFixture();
  script(f, "implementer", "echo half > half.txt; git add -A; git commit -q -m half; echo dirty > dirty.txt; hooks; init default; sleep 2; done_");
  let r = await driver(f, "implement", "1");
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /the implementer-1 session started in permission mode default/);
  assert.equal(G(f.target, "show", "agent/demo.wip-1-1:dirty.txt"), "dirty");
  assert.equal(G(f.target, "log", "-1", "--format=%s", "agent/demo.wip-1-1~1"), "half");
  script(f, "implementer", CLOSES);
  r = await driver(f, "implement", "1");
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
  savedAttempt(f, await driver(f, "implement", "1"));
});

for (const space of [false, true]) {
  test("a driver killed during a fresh spec's first ticket" + (space ? ", the target under a path holding a space" : "") + ": the relaunch publishes agent/demo and saves the attempt", async () => {
    const f = driverFixture({ fresh: true, space });
    await killMidTicket(f);
    G(f.root + "/origin.git", "update-ref", "-d", "refs/heads/agent/demo"); // as if killed before the seed was pushed
    const r = await driver(f, "implement", "1");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /^   published agent\/demo: 1 commit an earlier run left$/m);
    savedAttempt(f, r);
  });
}

/** Puts a git first on PATH that records every call in <stub>/git-calls, then runs the real one. */
function recordGit(f: { stub: string }): void {
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const log = path.join(f.stub, "git-calls");
  writeFileSync(log, "");
  writeFileSync(path.join(f.stub, "bin", "git"), "#!/bin/sh\nprintf '%s\\n' \"$*\" >>" + JSON.stringify(log) + "\nexec " + JSON.stringify(real) + ' "$@"\n', { mode: 0o755 });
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