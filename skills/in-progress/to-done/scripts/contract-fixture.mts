// What the contract tests share: a target repo with the stub agent tools, a
// driver run against it, and the scripts and reads more than one of them uses.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runDirFor } from "./run.mts";
import { tmp } from "./tmp-fixture.mts";

const cases: [name: string, fn: () => Promise<void>][] = [];
/** A test that runs beside its file's others: each has a target and stubs of its own, and nearly all its time is a child's. */
export const test = (name: string, fn: () => unknown): void => void cases.push([name, async () => void (await fn())]);
setImmediate(() => cases.length > 0 && describe(path.basename(process.argv[1]!), { concurrency: Math.min(8, availableParallelism()) }, () => cases.forEach((c) => it(...c))));

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const LOOP = path.join(HERE, "loop.mts");

export const G = (dir: string, ...args: string[]): string =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
export const put = (root: string, rel: string, content = rel + "\n"): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), content);
};
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const alive = (tag: string): boolean => spawnSync("pgrep", ["-f", tag]).status === 0;
/** Kills the processes carrying tag and waits until none is left. */
export async function reap(tag: string): Promise<void> {
  spawnSync("pkill", ["-KILL", "-f", tag]);
  for (let i = 0; i < 50 && alive(tag); i++) await sleep(100);
  assert.equal(alive(tag), false, "no " + tag + " process is left");
}

// ---------------------------------------------------------------------------
// The stubs (stubs/): claude names its role from the prompt and sources
// $STUB_DIR/<role>[-retry].sh when the case wrote one; gh keeps one PR (#7)
// once $STUB_DIR/pr.json exists. Every call is recorded under $STUB_DIR.
// ---------------------------------------------------------------------------

export function stubs(dir: string): string {
  const bin = path.join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  for (const tool of ["claude", "gh"]) copyFileSync(path.join(HERE, "stubs", tool), path.join(bin, tool));
  writeFileSync(path.join(bin, "codex"), "#!/bin/sh\necho codex 9.9.9\n", { mode: 0o755 });
  return bin;
}
/** What a script of a role, or a stub, wrote to $STUB_DIR/<name>, trimmed. */
export const noted = (f: { stub: string }, name: string): string => readFileSync(path.join(f.stub, name), "utf8").trim();
/** The waits between retries the runs asked for, in seconds. */
export const waits = (f: { stub: string }): number[] => (existsSync(path.join(f.stub, "retry-waits")) ? noted(f, "retry-waits").split("\n").map((ms) => Number(ms) / 1000) : []);
export const calls = (stub: string): string[] =>
  existsSync(path.join(stub, "calls")) ? readFileSync(path.join(stub, "calls"), "utf8").trim().split("\n") : [];

// ---------------------------------------------------------------------------
// Driver cases: node loop.mts in a child process against a local queue.
// ---------------------------------------------------------------------------

export type Issue = { number: number; blockedBy?: number[]; body?: string };

/**
 * A target with a two-ticket local queue, its origin, the stubs, and a temp HOME.
 * By default the queue is committed on main and the paths hold a space; a
 * fresh spec's queue is ignored, so the first launch seeds it onto agent/demo.
 * issues puts the queue on the stub gh instead. labels renames triage roles.
 * tag names this fixture's held processes (exec -a), so a case kills only its own.
 * The waits between retries are cut short, each recorded in <stub>/retry-waits.
 */
export function driverFixture({ space = true, fresh = false, issues, labels = {} }: { space?: boolean; fresh?: boolean; issues?: Issue[]; labels?: Record<string, string> } = {}): { root: string; target: string; stub: string; tag: string; env: NodeJS.ProcessEnv } {
  const root = tmp(space ? "to-done driver-" : "to-done-driver-");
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
  return { root, target, stub, tag, env: { ...process.env, HOME: home, STUB_DIR: stub, PATH: bin + ":" + process.env.PATH, NODE_OPTIONS: "--import=" + pathToFileURL(path.join(HERE, "stubs/retry-waits.mjs")).href } };
}

/** Waits until the held command touches <stub>/started, or the driver exits. */
export async function awaitStarted(f: { stub: string }, child: ChildProcess): Promise<void> {
  for (let i = 0; i < 300 && !existsSync(path.join(f.stub, "started")) && child.exitCode === null; i++) await sleep(100);
}

/** Spawns a driver with run=, as the loop's launch spawns its loop, so the child is the loop, and waits for <stub>/started. */
export async function heldDriver(f: ReturnType<typeof driverFixture>, ...args: string[]): Promise<ChildProcess> {
  const run = runDirFor(f.target, "demo", process.pid, new Date());
  mkdirSync(run, { recursive: true, mode: 0o700 });
  const child = spawn("node", [LOOP, "demo", ...args, "skills=worktree", "run=" + run], { cwd: f.target, env: f.env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr!.on("data", (d) => void (stderr += d));
  await awaitStarted(f, child);
  assert.ok(existsSync(path.join(f.stub, "started")), "the held command started:\n" + stderr);
  return child;
}

/** Runs node to its end, or for `timeout` ms; status is null when a signal ended it. */
export const runNode = async (args: string[], options: { cwd?: string; env: NodeJS.ProcessEnv; timeout: number }) => {
  const child = spawn("node", args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
  const r = { status: null as number | null, stdout: "", stderr: "" };
  for (const out of ["stdout", "stderr"] as const) child[out].setEncoding("utf8").on("data", (d: string) => void (r[out] += d));
  [r.status] = await once(child, "close");
  return r;
};

/** A foreground run to its end. In every run, no attention line is also the reason, and each was printed. */
export const driver = async (f: ReturnType<typeof driverFixture>, ...args: string[]) => {
  const r = await runNode([LOOP, "demo", ...args, "skills=worktree"], { cwd: f.target, env: f.env, timeout: 180_000 });
  if (r.status === null) return r;
  const { attention, outcome } = statusOf(r);
  for (const line of attention) {
    assert.ok(!outcome.reason.includes(line), "both attention and the reason: " + line);
    assert.ok(r.stderr.includes(line) && line === line.trimStart(), "printed, and recorded without its indent: " + line);
  }
  return r;
};
/** The run's status.json, from the directory its first console line names. */
export const statusOf = (r: { stderr: string }) =>
  JSON.parse(readFileSync(path.join(r.stderr.match(/^Run: (.*) \(pid \d+\)$/m)![1]!, "status.json"), "utf8"));
export const script = (f: { stub: string }, role: string, body: string) => writeFileSync(path.join(f.stub, role + ".sh"), body);

/** An implementer that closes its ticket on the ticket branch. */
export const CLOSES = String.raw`hooks; init; transcript
f=$(ls .scratch/demo/issues/ | head -n 1)
for f in .scratch/demo/issues/*.md; do grep -q "ready-for-agent" "$f" && break; done
sed -i 's/Status: ready-for-agent/Status: closed/' "$f"
git add -A && git commit -q -m "close $f"
done_ '<outcome>{"result":"closed","reason":""}</outcome>'
`;

// ---------------------------------------------------------------------------
// Agent scripts, and reads and changes of a fixture.
// ---------------------------------------------------------------------------

/** Planned [1, 2]: ticket 1 goes first. */
export const PLANS = 'hooks; init; transcript; done_ "<plan>{\\"order\\":[1,2]}</plan>"';
export const composed = (f: { stub: string }, reason: RegExp): void => {
  assert.ok(calls(f.stub).includes("composer mode=auto"), "the partial PR is filed through the composer");
  const prompt = readFileSync(path.join(f.stub, "prompt.composer"), "utf8");
  assert.match(prompt, /`partial`/);
  assert.match(prompt, reason);
};

/** Ends a session as Claude Code does at an overload. */
export const OVERLOADED = 'result "API Error: 529 overloaded"; exit 1';
/** LANDS, counting the sessions in $k; before anything else, each session runs what `tries` holds for it. */
export const NTH = (tries: Record<number, string>): string =>
  'k=$(cat "$STUB_DIR/tries" 2>/dev/null || echo 0); k=$((k+1)); echo $k > "$STUB_DIR/tries"; ' +
  'git status --porcelain > "$STUB_DIR/dirt.$k"; git log -1 --format=%s > "$STUB_DIR/tip.$k"\ncase $k in\n' +
  Object.entries(tries).map(([k, body]) => k + ") hooks; init; transcript; " + body + " ;;\n").join("") +
  "esac\n" + LANDS;

/** Puts one commit of a person's on agent/demo and publishes it, so the branch has work a PR can hold. */
export const withWork = (f: ReturnType<typeof driverFixture>): string => {
  const wt = path.join(f.root, "work");
  G(f.target, "worktree", "add", "-q", wt, ...(spawnSync("git", ["-C", f.target, "rev-parse", "--verify", "-q", "agent/demo"]).status === 0 ? ["agent/demo"] : ["-b", "agent/demo", "main"]));
  put(wt, "work.txt");
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", "work");
  G(wt, "push", "-q", "origin", "agent/demo");
  G(f.target, "worktree", "remove", "--force", wt);
  return G(f.target, "rev-parse", "agent/demo");
};

/** A verdict for the commits after the fork point, up to `kept` when the script set it, or else HEAD. */
export const VERDICT = 'RANGE=$(git merge-base origin/main HEAD)..$(git rev-parse "${kept:-HEAD}") ' + String.raw`node -e 'const fs=require("fs");const f=process.env.STUB_DIR+"/comments.json";const c=fs.existsSync(f)?JSON.parse(fs.readFileSync(f)):[];c.push({id:"v"+c.length,body:"<!-- to-done:reviewed -->\n## Cross-check report\n\nStatus: approved\nReviewed: "+process.env.RANGE+"\nArtifact: PR #7\n\n## Branch review\n\nA review.",viewerDidAuthor:true});fs.writeFileSync(f,JSON.stringify(c))'`;
export const outcome = (kept: string) => 'done_ "<outcome>{\\"kept\\":\\"' + kept + '\\"}</outcome>"';

/** Posts a verdict on the PR before the run: `outcome` for the commits after `start` up to `end`. */
export function posted(f: { stub: string }, outcome: string, start: string, end: string): string {
  const id = "v" + comments(f).length;
  const body = "<!-- to-done:reviewed -->\n## Cross-check report\n\nStatus: " + outcome + "\nReviewed: " + start + ".." + end + "\nArtifact: PR #7\n\n## Branch review\n\nA review.";
  writeFileSync(path.join(f.stub, "comments.json"), JSON.stringify([...comments(f), { id, body, viewerDidAuthor: true }]));
  return id;
}
/** Commits `name` to agent/demo and publishes it. */
export function followUp(f: { root: string; target: string }, name: string): string {
  const wt = path.join(f.root, name);
  G(f.target, "worktree", "add", "-q", wt, "agent/demo");
  put(wt, name);
  G(wt, "add", "-A");
  G(wt, "commit", "-q", "-m", name);
  G(f.target, "worktree", "remove", "--force", wt);
  G(f.target, "push", "-q", "origin", "agent/demo");
  return G(f.target, "rev-parse", "agent/demo");
}
export const comments = (f: { stub: string }): { id: string; body: string }[] => {
  const file = path.join(f.stub, "comments.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
};
export const labelsOf = (f: { stub: string }): string[] => JSON.parse(readFileSync(path.join(f.stub, "pr.json"), "utf8")).labels;

/** How many reviewer sessions the run started. */
export const reviewers = (f: { stub: string }): number =>
  existsSync(path.join(f.stub, "calls")) ? readFileSync(path.join(f.stub, "calls"), "utf8").split("\n").filter((l) => l.startsWith("reviewer ")).length : 0;

/** Commits work-<n>.txt, posts the close note, and reports the ticket done. */
export const LANDS = String.raw`hooks; init; transcript
n=$(git branch --show-current | sed 's/.*\.//')
echo "$n" > "work-$n.txt"; git add -A; git commit -q -m "work $n"
gh issue comment "$n" --body "Landed $(git rev-parse HEAD)"
done_ '<outcome>{"result":"closed","reason":""}</outcome>'
`;
export const OPENS_PR = 'hooks; init; transcript; [ -f "$STUB_DIR/pr.json" ] || echo "{\\"labels\\":[]}" > "$STUB_DIR/pr.json"; done_';
export const APPROVES = "hooks; init; transcript; " + VERDICT + "; " + outcome("$(git rev-parse HEAD)");
export const issue = (f: { stub: string }, n: number): { state: string; labels: string[] } =>
  JSON.parse(readFileSync(path.join(f.stub, "issues.json"), "utf8")).find((i: { number: number }) => i.number === n);
export const implementers = (f: { stub: string }): number => calls(f.stub).filter((c) => c.startsWith("implementer ")).length;

/** Refuses the pushes to refs matching `refs` with `said`, while <root>/open does not exist. */
export const refusePushes = (f: { root: string }, said: string, refs = "refs/heads/agent/demo") =>
  writeFileSync(path.join(f.root, "origin.git/hooks/update"), '#!/bin/sh\n[ -f "' + f.root + '/open" ] && exit 0\ncase "$1" in ' + refs + ") echo '" + said + "' >&2; exit 1 ;; esac\n", { mode: 0o755 });
export const allowPushes = (f: { root: string }) => writeFileSync(path.join(f.root, "open"), "");
export const github = (...issues: Issue[]): ReturnType<typeof driverFixture> => {
  const f = driverFixture({ issues });
  script(f, "planner", PLANS);
  script(f, "implementer", LANDS);
  script(f, "composer", OPENS_PR);
  script(f, "reviewer", APPROVES);
  return f;
};
export const setIssue = (f: { stub: string }, n: number, change: object): void => {
  const file = path.join(f.stub, "issues.json");
  writeFileSync(file, JSON.stringify(JSON.parse(readFileSync(file, "utf8")).map((i: { number: number }) => (i.number === n ? { ...i, ...change } : i))));
};
export const flag = (f: { stub: string }, name: string, content = "") => writeFileSync(path.join(f.stub, name), content);
export const unflag = (f: { stub: string }, name: string) => rmSync(path.join(f.stub, name));
export const dispatches = (r: { stderr: string }): string[] => [...r.stderr.matchAll(/^→ ticket (\d+)/gm)].map((m) => m[1]!);
export const CLOSE_403 = "ticket 1's work is published, but closing it failed: HTTP 403: Resource not accessible by personal access token; relaunch to try again, or close it by hand";
export const onOrigin = (f: { root: string }, ref: string): string => G(f.root + "/origin.git", "rev-parse", ref);

/** Asks a question on ticket 1, leaving half-done code beside it; then ends as told. */
export const ASKS = (end: string) => String.raw`hooks; init; transcript
f=.scratch/demo/issues/01-a.md
echo half > half.txt; git add half.txt; git commit -q -m half
sed -i 's/^Status: .*/Status: waiting/' "$f"; printf '\n## Comments\n\nWhich date format?\n' >> "$f"
` + end;
export const BAILS = "done_ '<outcome>{\"result\":\"bailed\",\"reason\":\"which date format?\"}</outcome>'";
/** ASKS for ticket 1, CLOSES for any other. */
export const ASKS_OR_CLOSES = 'case "$(git branch --show-current)" in *.1) ' + ASKS(BAILS) + "\n;; *) " + CLOSES + "\n;; esac";
export const TICKET_1 = ".scratch/demo/issues/01-a.md";
/** A local queue whose needs-info label is "waiting", on a published agent/demo. */
export const localQueue = (): ReturnType<typeof driverFixture> & { before: string } => {
  const f = driverFixture({ labels: { "needs-info": "waiting" } });
  script(f, "planner", PLANS);
  script(f, "composer", OPENS_PR);
  G(f.target, "push", "-q", "origin", "main:refs/heads/agent/demo");
  G(f.target, "fetch", "-q", "origin", "agent/demo:agent/demo");
  return { ...f, before: G(f.target, "rev-parse", "agent/demo") };
};

/** A drained queue on a published agent/demo, an open stalled PR #7, and a reviewer script. */
export function reviewFixture(reviewer: string | ((tag: string) => string), opts?: Parameters<typeof driverFixture>[0]) {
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
export const fix = (n: number) => "echo " + n + " > fix" + n + ".txt; git add -A; git commit -q -m fix" + n + "; ";
/** VERDICT, for the commits after `start`. */
export const verdictFrom = (start: string) => VERDICT.replace("$(git merge-base origin/main HEAD)", start);
/** Puts the driver's clock seven hours ahead once a script has touched $STUB_DIR/late. */
export const lateOnceTouched = (f: { stub: string; env: NodeJS.ProcessEnv }): void => {
  const clock = path.join(f.stub, "clock.mjs");
  writeFileSync(clock, 'import { existsSync } from "node:fs"; const now = Date.now; if (process.argv[1]?.endsWith("loop.mts")) Date.now = () => now() + (existsSync(process.env.STUB_DIR + "/late") ? 7 * 3600_000 : 0);\n');
  f.env.NODE_OPTIONS += " --import=" + pathToFileURL(clock).href;
};
/** Puts JavaScript in front of what the stub gh does with a call, `a`. */
export const ghFirst = (f: { stub: string }, code: string): void => {
  const gh = path.join(f.stub, "bin/gh");
  writeFileSync(gh, readFileSync(gh, "utf8").replace('if (a === "--version")', () => code + '\nif (a === "--version")'));
};
/** Refuses the first gh call that `when` holds for, once `first` has run. */
export const ghBlips = (f: { stub: string }, when: string, { first = "", says = "HTTP 502" } = {}): void =>
  ghFirst(f, "if (" + when + ' && !has("blipped")) {\n  fs.writeFileSync(dir + "/blipped", "");\n  ' + first + "\n  refuse(" + JSON.stringify(says) + ");\n}");
