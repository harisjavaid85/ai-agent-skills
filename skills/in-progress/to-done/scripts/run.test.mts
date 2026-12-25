import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Refusal } from "./failures.mts";
import {
  adoptRun,
  checkIgnored,
  createRun,
  parseEnvFile,
  rerunCommand,
  resolveSettings,
  runDirFor,
  secretsOf,
  settingsLine,
  specOf,
  takeLock,
} from "./run.mts";
import { tmp } from "./tmp-fixture.mts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const children: ChildProcess[] = [];
after(() => children.forEach((c) => c.kill("SIGKILL")));
const G = (dir: string, ...args: string[]): string =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const refusal = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof Refusal, String(e));
    return e.message;
  }
  assert.fail("expected a refusal");
};

function repo(): string {
  const r = tmp("to-done-run-repo-");
  G(r, "init", "-q", "-b", "main");
  G(r, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "seed");
  return r;
}

test("the run directory name", () => {
  assert.equal(
    runDirFor("/t", "demo", 42, new Date("2026-12-20T06:05:04.321Z")),
    "/t/.to-done/runs/demo-20261220T060504Z-42",
  );
});

test("createRun makes a 0700 directory and refuses an existing path", () => {
  const dir = path.join(tmp("to-done-runs-"), "runs", "x");
  createRun(dir);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(refusal(() => createRun(dir)), `${dir} already exists; every invocation gets its own run directory.`);
});

test("createRun refuses, naming the error, a directory it cannot make", () => {
  const runs = path.join(tmp("to-done-runs-"), "runs");
  writeFileSync(runs, "");
  const dir = path.join(runs, "x");
  assert.match(refusal(() => createRun(dir)), new RegExp(`^could not create ${dir}: EEXIST: .*'${runs}'`));
});

test("adoptRun accepts what the loop's launch makes and refuses anything else", () => {
  const runs = path.join(tmp("to-done-adopt-"), "runs");
  mkdirSync(runs);
  const make = (name: string, mode = 0o700): string => {
    const d = path.join(runs, name);
    mkdirSync(d);
    chmodSync(d, mode);
    writeFileSync(path.join(d, "console.log"), "");
    return d;
  };
  adoptRun(runs, make("good"));
  const msg = (d: string) => `run=${d} must be a fresh directory under ${runs}, mode 0700, holding only console.log; the loop's launch creates it.`;
  const tools = make("tools");
  mkdirSync(path.join(tools, "tools"));
  assert.equal(refusal(() => adoptRun(runs, tools)), msg(tools));
  const open = make("open", 0o755);
  assert.equal(refusal(() => adoptRun(runs, open)), msg(open));
  const link = path.join(runs, "link");
  symlinkSync(make("real"), link);
  assert.equal(refusal(() => adoptRun(runs, link)), msg(link));
  const outside = path.join(tmp("to-done-out-"), "x");
  mkdirSync(outside, { mode: 0o700 });
  assert.equal(refusal(() => adoptRun(runs, outside)), msg(outside));
});

test("checkIgnored: the repo's own rules pass, global ones and partial ones do not", () => {
  const r = repo();
  const run = runDirFor(r, "demo", 1, new Date(0));
  mkdirSync(path.join(r, ".to-done"));
  writeFileSync(path.join(r, ".to-done/.gitignore"), "runs/\nsecrets\n");
  writeFileSync(path.join(r, ".gitignore"), ".sandcastle/\n");
  assert.deepEqual(checkIgnored(r, run, secretsOf(r)), []);

  const xdg = tmp("to-done-xdg-");
  mkdirSync(path.join(xdg, "git"));
  writeFileSync(path.join(xdg, "git/ignore"), "runs/\n");
  writeFileSync(path.join(r, ".to-done/.gitignore"), "secrets\n");
  const saved = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = xdg;
  try {
    assert.deepEqual(checkIgnored(r, run, secretsOf(r)), [
      ".to-done/runs/demo-19700101T000000Z-1/ is not gitignored by this repo; .to-done/.gitignore needs runs/ and secrets, and the root .gitignore needs .sandcastle/ (or .sandcastle/.gitignore needs worktrees/)",
    ]);
  } finally {
    if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = saved;
  }

  const globalIgnore = path.join(tmp("to-done-gi-"), "ignore");
  writeFileSync(globalIgnore, "runs/\n");
  G(r, "config", "core.excludesFile", globalIgnore);
  assert.equal(checkIgnored(r, run, secretsOf(r)).length, 1, "a repo-local core.excludesFile is not the repo's rule either");
  G(r, "config", "--unset", "core.excludesFile");

  writeFileSync(path.join(r, ".to-done/.gitignore"), "secrets\nruns/*/console.log\n");
  assert.equal(checkIgnored(r, run, secretsOf(r)).length, 1, "a rule for console.log alone leaves the directory unignored");

  writeFileSync(path.join(r, ".to-done/.gitignore"), "runs/\nsecrets\n");
  mkdirSync(path.join(r, ".to-done/runs/old"), { recursive: true });
  writeFileSync(path.join(r, ".to-done/runs/old/x"), "x\n");
  G(r, "add", "-f", ".to-done/runs/old/x");
  assert.deepEqual(checkIgnored(r, run, secretsOf(r)), [".to-done/runs is tracked; untrack it: git rm -r --cached .to-done/runs"]);
});

test("checkIgnored: a repo that tracks its own .sandcastle/ config passes when the worktrees are ignored", () => {
  const r = repo();
  const run = runDirFor(r, "demo", 1, new Date(0));
  mkdirSync(path.join(r, ".to-done"));
  writeFileSync(path.join(r, ".to-done/.gitignore"), "runs/\nsecrets\n");
  mkdirSync(path.join(r, ".sandcastle"));
  writeFileSync(path.join(r, ".sandcastle/.gitignore"), "worktrees/\n");
  writeFileSync(path.join(r, ".sandcastle/main.mts"), "\n");
  G(r, "add", "-A");
  G(r, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", "own sandcastle config");
  assert.deepEqual(checkIgnored(r, run, secretsOf(r)), []);
});

test("rerunCommand carries keyword and environment values, not config ones, and quotes", () => {
  const loop = "/s/loop.mts";
  const kw = resolveSettings({ runtime: "sandbox" }, {}, {});
  assert.equal(rerunCommand(loop, "demo", "review", kw), "node /s/loop.mts demo review runtime=sandbox");
  const env = resolveSettings({}, { TO_DONE_RUNTIME: "sandbox" }, {});
  assert.equal(rerunCommand(loop, "demo", "review", env), "node /s/loop.mts demo review runtime=sandbox");
  const conf = resolveSettings({}, {}, { TO_DONE_RUNTIME: "sandbox" });
  assert.equal(rerunCommand(loop, "demo", "review", conf), "node /s/loop.mts demo review");
  assert.equal(rerunCommand(loop, "demo", "plan", conf, "my base"), "node /s/loop.mts demo plan 'base=my base'");
  assert.equal(rerunCommand(loop, "demo", "review", kw, "dev", "approved"), "node /s/loop.mts demo review since=approved base=dev runtime=sandbox");
});

test("settings follow keyword, environment, config, default", () => {
  const s = resolveSettings(
    { skills: "worktree" },
    { TO_DONE_SKILLS: "HEAD", TO_DONE_MODEL: "opus", PATH: "/bin" },
    { TO_DONE_MODEL: "sonnet", TO_DONE_SETUP: "pnpm i" },
  );
  assert.deepEqual(s.get("TO_DONE_SKILLS"), { value: "worktree", level: "keyword" });
  assert.deepEqual(s.get("TO_DONE_MODEL"), { value: "opus", level: "environment" });
  assert.deepEqual(s.get("TO_DONE_SETUP"), { value: "pnpm i", level: ".to-done/config" });
  assert.deepEqual(s.get("TO_DONE_RUNTIME"), { value: "host", level: "default" });
  assert.equal(s.has("PATH"), false);
  assert.equal(
    settingsLine(s),
    "Settings: TO_DONE_MODEL=opus (environment)  TO_DONE_SETUP=pnpm i (.to-done/config)  TO_DONE_SKILLS=worktree (keyword)",
  );
  assert.equal(settingsLine(resolveSettings({}, {}, {})), "Settings: defaults");
});

test("an unparseable line is named by number, never quoted", () => {
  const f = path.join(tmp("to-done-env-"), "secrets");
  writeFileSync(f, "GH_TOKEN=x\nnot a line SENTINEL-abc\n");
  const warnings: string[] = [];
  assert.deepEqual(parseEnvFile(f, (w) => warnings.push(w)), { GH_TOKEN: "x" });
  assert.deepEqual(warnings, [`Warning: ignoring unparseable line 2 in ${f}`]);
});

// --- the lock, in child processes -------------------------------------------

const CHILD = `
import { takeLock, specOf } from ${JSON.stringify(path.join(HERE, "run.mts"))};
const [target, slug, mode] = process.argv.slice(2);
try {
  await takeLock(specOf(target, slug), { pid: process.pid, run: "/runs/" + slug + "-" + process.pid });
  console.log("held");
  if (mode === "hold") setInterval(() => {}, 1000);
} catch (e) {
  console.log("refused: " + e.message);
}
`;
const childFile = path.join(tmp("to-done-lock-"), "child.mts");
writeFileSync(childFile, CHILD);

function start(target: string, slug: string, mode = "hold"): Promise<{ child: ChildProcess; line: string }> {
  const child = spawn("node", [childFile, target, slug, mode], { stdio: ["ignore", "pipe", "inherit"] });
  children.push(child);
  return new Promise((resolve) => {
    let out = "";
    child.stdout!.on("data", (d) => {
      out += d;
      if (out.includes("\n")) resolve({ child, line: out.split("\n")[0]! });
    });
  });
}
const exited = (c: ChildProcess) => new Promise((r) => (c.exitCode !== null ? r(null) : c.once("exit", r)));

test("takeLock: one holder per spec of a repository, released when the holder dies", async () => {
  const r = repo();
  const [a, b] = await Promise.all([start(r, "demo"), start(r, "demo")]);
  const held = [a, b].filter((x) => x.line === "held");
  const refused = [a, b].filter((x) => x.line.startsWith("refused"));
  assert.equal(held.length, 1);
  assert.equal(refused.length, 1);
  const holder = held[0]!.child;
  assert.equal(
    refused[0]!.line,
    `refused: another to-done run of demo is running in this repository: pid ${holder.pid}, run /runs/demo-${holder.pid}. Wait for it, or stop it: kill ${holder.pid}`,
  );
  holder.kill("SIGKILL");
  await exited(holder);
  assert.equal((await start(r, "demo")).line, "held", "a third takes it at once");
});

test("takeLock: linked worktrees share a spec's lock; another spec takes its own", async () => {
  const r = repo();
  const wt = path.join(tmp("to-done-lwt-"), "w");
  G(r, "worktree", "add", "-q", wt, "-b", "other");
  assert.equal((await start(r, "demo")).line, "held");
  assert.match((await start(wt, "demo")).line, /^refused: another to-done run of demo/);
  assert.equal((await start(r, "demo-2")).line, "held");
});

test("takeLock: a holder that finishes exits on its own, and the next launch takes the lock", async () => {
  const r = repo();
  const { child, line } = await start(r, "demo", "finish");
  assert.equal(line, "held");
  await exited(child);
  assert.equal((await start(r, "demo")).line, "held");
});

test("takeLock: a holder that answers nothing gives the no-pid refusal", async () => {
  const r = repo();
  const spec = specOf(r, "demo");
  const name = `\0to-done:${createHash("sha256").update(`${spec.commonDir}\0demo`).digest("hex")}`;
  const mute = net.createServer(() => {});
  await new Promise<void>((res) => mute.listen(name, res));
  try {
    await assert.rejects(takeLock(spec, { pid: 1, run: "x" }), {
      message: "another to-done run of demo is running in this repository; its pid could not be read.",
    });
  } finally {
    mute.close();
  }
});
