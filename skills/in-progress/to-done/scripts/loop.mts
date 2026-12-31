import {
  run,
  Output,
  StructuredOutputError,
  type AgentProvider,
  type OutputObjectDefinition,
  type RunOptions,
  type RunResult,
} from "@ai-hero/sandcastle";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { constants as osConstants } from "node:os";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { commitOf, explain, git, message, quote, sh, word } from "./git.mts";
import { causes, classify, ContractError, IncompleteError, isServiceFault, Refusal, RemoteError, SessionError } from "./failures.mts";
import { branchExists, commitOnto, isAncestor, isSlug, moveBranch, moveShared, namespaceTags, reviewBranch, ticketBranch, ticketBranches, tipOf } from "./branches.mts";
import { clearReview, clearTicket, dropReviewCopies, holder, holdsWork, INTERRUPTED, publishStuckBranches, saveBailOut, stuckTickets, type BranchSession, type SaveCtx, type StuckBranch } from "./save.mts";
import { baseRefusal, compareToOrigin, resolveBase } from "./base.mts";
import { blockFor, Diverged, Lifecycle, PrMismatch, SETTLE_MS, SETTLE_STEP_MS, shellHost, type Config as LifecycleConfig, type Standing } from "./lifecycle.mts";
import { RunStatus } from "./status.mts";
import { LIMITS, limitReached } from "./limits.mts";
import { blockedByRefs, ticketNumber, ticketsIn, ticketStatus } from "./ticket-file.mts";
import {
  adoptRun,
  checkIgnored,
  createRun,
  parseEnvFile,
  rerunCommand,
  resolveSettings,
  runDirFor,
  runsDir,
  secretsOf,
  settingsLine,
  specOf,
  takeLock,
} from "./run.mts";
import {
  baseDockerfileOf,
  collectSkills,
  extractSkills,
  resolveSkills,
  skillsRootOf,
  toDoneTree,
  toDoneTreeOf,
} from "./snapshot.mts";import {
  boundary,
  contractOf,
  ENDING_SIGNALS,
  installHandlers,
  probeEnvironments,
  probeScript,
  readProbes,
  RUNTIME_NAMES,
  RUNTIMES,
  runProbeScript,
  type ProbeEnvironment,
  type Runtime,
  type RuntimeName,
} from "./runtime.mts";
import { checkRemote, gitUser, REGISTRY, registryOf, withArgs, type Probe, type ProbeInputs, type Profile } from "./tools.mts";

// Drains a spec's agent-ready tickets to a reviewed draft PR:
//   plan → implement one ticket → re-plan → … → compose PR → review
// Each phase is a fresh agent session, on this machine or in a sandbox, under
// one contract (runtime.mts, tools.mts). Agents own the tracker mutations that
// carry content; this script owns the verdicts, limits, branch sequencing, and
// closing a GitHub ticket, plus any tracker state no agent is there to set.
//
// Rules. In parentheses, what carries each: lifecycle.mts invariants, or a function.
// 1. Only the loop moves the shared branch; every session works on a branch of
//    its own (5, 13).
// 2. Every try starts like the first: it reads the facts, saves what an earlier
//    one left, cuts its branch new, and runs. Nothing is retried in place, and
//    nothing finished is done again (13).
// 3. A fault belongs to what caused it: a ticket pays only for its own
//    failures, and the reason a run gives is the real one (6).
// 4. Decide from facts that outlive the run: git, the tracker, the PR and its
//    comments. So a run and a relaunch give the same answer (9, 11).
// 5. Absent is an answer; unreadable is not: what cannot be read never counts
//    as a yes, a no or a none (4, 11). Known gap: gitOrUndefined reads every git
//    error as absent, the stored base and the local refs included.
// 6. Each fact has one home (12).
// 7. The loop does every mechanical step, one that needs no judgement and no
//    consent; SKILL.md keeps the judgement calls, what needs the user's
//    consent, and what depends on the harness. On purpose in SKILL.md: the
//    sandbox image build and the credentials setup (relaunch(): the launch).
// 8. A checkout of the shared branch shows the branch: when the loop moves it,
//    every checkout follows. One that would lose an edit, a staged change or a
//    file, that git cannot switch, or that changes meanwhile, keeps its files
//    and index, is detached at the commit it shows, and is reported with the way
//    back. A checkout rebasing the branch is already off it, and is reported
//    (moveShared in branches.mts).

// Up here, like fail: every milestone and the exit go through it (status.mts).
const STATUS = new RunStatus(process.pid);
// A closure: attend reads a private field, so the bare method throws when passed.
const attend = (line: string, key?: string): void => STATUS.attend(line, key);
process.on("exit", (code) => {
  recordInFlight();
  STATUS.end(code);
});
installHandlers({
  signal: (name) => STATUS.say(`stopped by ${name}`, undefined, { reason: true }),
  warn: (line) => STATUS.attend(line),
});

// Up here: the agent table below validates at module scope, past its const's TDZ.
const fail = (reason: string): never => {
  STATUS.say(reason, undefined, { reason: true });
  process.exit(2);
};
const refuse = (e: unknown): never => {
  if (e instanceof Refusal) return fail(`Refusing to start: ${e.message}`);
  throw e;
};
/** Lifecycle invariant 6: whether a failure ends the run early, whichever phase it is. */
const endsEarly = (e: unknown): boolean => e instanceof IncompleteError || isServiceFault(e);
/**
 * The one way a failure becomes the run's reason, said once per failure: a
 * reason recorded after it (finalizing a partial run) is not overwritten when
 * it reaches the exit.
 */
const reported = new WeakSet<object>();
const report = (e: unknown): void => {
  if (typeof e === "object" && e !== null) {
    if (reported.has(e)) return;
    reported.add(e);
  }
  STATUS.say(endsEarly(e) ? `Incomplete: ${message(e)}` : message(e), undefined, { reason: true });
};
// The one failure boundary: whatever throws, at module scope or in main(),
// exits here with its reason recorded. A run that ends early exits 1, any other 2.
process.on("uncaughtException", (e) => {
  report(e);
  if (endsEarly(e)) process.exit(1);
  if (e instanceof Error && e.stack) console.error(e.stack);
  process.exit(2);
});
const refuseAll = (items: string[]): void => {
  if (items.length === 1) fail(`Refusing to start: ${items[0]}`);
  if (items.length > 1) fail(`Refusing to start:\n${items.map((i) => `   - ${i}`).join("\n")}`);
};

const USAGE =
  "Usage: loop.mts <slug> [auto | plan | implement <ticket> | pr | review [since=approved]] [base=<branch>] [runtime=host|sandbox] [skills=<ref>|worktree] [--force] [--background] [run=<dir>]";

// The target is the repository in the working directory: variables that point
// git at another repository or index are not honored, from the first git call on.
for (const name of execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" }).split("\n")) {
  if (name) delete process.env[name];
}

const LOOP_PATH = fileURLToPath(import.meta.url);
const SKILL_DIR = path.resolve(LOOP_PATH, "../..");
const SKILLS_ROOT = skillsRootOf(SKILL_DIR);
const TARGET = process.cwd();
const registry = registryOf(REGISTRY);

// ---------------------------------------------------------------------------
// Startup, step 1: resolve. Local only; nothing visible changes.
// ---------------------------------------------------------------------------

const { slug, phase, phaseArg, force, background, keywords, usage } = parseArgs(process.argv.slice(2));
const explicitBase = keywords.base;

/**
 * Without run=, makes the run directory and runs the loop again naming it. So
 * every loop process carries run=<its directory>, which is how a supervisor
 * tells a live run from a reused pid. With --background the loop gets a session
 * of its own, so it outlives the caller's, and this process prints the
 * directory once the loop has started; otherwise it exits as that loop does.
 */
async function relaunch(): Promise<never> {
  const dir = runDirFor(TARGET, slug, process.pid, new Date());
  try {
    createRun(dir);
  } catch (e) {
    refuse(e);
  }
  const args = [...process.execArgv, LOOP_PATH, ...process.argv.slice(2).filter((a) => a !== "--background"), `run=${dir}`];
  if (background) {
    const log = openSync(path.join(dir, "console.log"), "a", 0o600);
    const loop = spawn(process.execPath, args, { detached: true, stdio: ["ignore", log, log] });
    try {
      await once(loop, "spawn");
    } catch (e) {
      fail(`Refusing to start: could not run ${process.execPath}: ${message(e)}`);
    }
    loop.unref();
    console.log(dir);
    return process.exit(0);
  }
  const loop = spawn(process.execPath, args, { stdio: "inherit" });
  // The loop records why it stopped; this process only passes the signal on.
  for (const signal of ENDING_SIGNALS) {
    process.removeAllListeners(signal);
    process.on(signal, () => loop.kill(signal));
  }
  const [code, signal] = (await once(loop, "exit")) as [number | null, NodeJS.Signals | null];
  if (signal) {
    for (const s of ENDING_SIGNALS) process.removeAllListeners(s);
    process.kill(process.pid, signal);
  }
  return process.exit(code ?? 128 + osConstants.signals[signal!]);
}

const RUN_DIR = path.resolve(keywords.run ?? (await relaunch()));
const LOG_DIR = path.join(RUN_DIR, "logs");
// First, so every later exit, a refusal included, leaves its outcome in the run directory.
try {
  adoptRun(runsDir(TARGET), RUN_DIR);
} catch (e) {
  refuse(e);
}
STATUS.attach(RUN_DIR, { slug, command: phase });
console.error(`Run: ${RUN_DIR} (pid ${process.pid})`);
if (usage) fail(usage);

/** Every run setting with the level it came from. Nothing reads process.env.TO_DONE_* after this. */
const SETTINGS = resolveSettings(
  { runtime: keywords.runtime, skills: keywords.skills },
  process.env,
  parseEnvFile(path.resolve(".to-done", "config"), (line) => STATUS.attend(line)),
);

// TO_DONE_<KNOB> sets every phase; TO_DONE_<KNOB>_<PHASE> overrides one.
const setting = (knob: string, phase?: string): string | undefined =>
  (phase ? SETTINGS.get(`TO_DONE_${knob}_${phase}`)?.value : undefined) ?? SETTINGS.get(`TO_DONE_${knob}`)?.value;

const model = (phase: string, fallback: string): string => setting("MODEL", phase) ?? fallback;

// The levels Claude Code's --effort accepts. A typo fails here at startup, not mid-drain.
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
type Effort = (typeof EFFORTS)[number];
const isEffort = (value: string): value is Effort => (EFFORTS as readonly string[]).includes(value);

const effort = (phase: string, fallback: Effort): Effort => {
  const value = setting("EFFORT", phase);
  if (value === undefined) return fallback;
  if (isEffort(value)) return value;
  return fail(
    `TO_DONE_EFFORT_${phase} or TO_DONE_EFFORT is "${value}"; expected one of: ${EFFORTS.join(", ")}.`,
  );
};

// The reviewer is the last gate before a human reads the PR, so it thinks hardest.
const AGENTS = {
  planner: { model: model("PLANNER", "sonnet"), effort: effort("PLANNER", "medium") },
  implementer: { model: model("IMPLEMENTER", "opus"), effort: effort("IMPLEMENTER", "medium") },
  prComposer: { model: model("PR_COMPOSER", "sonnet"), effort: effort("PR_COMPOSER", "medium") },
  prReviewer: { model: model("PR_REVIEWER", "opus"), effort: effort("PR_REVIEWER", "high") },
};

const RUNTIME_NAME = ((): RuntimeName => {
  const value = setting("RUNTIME")!;
  return (RUNTIME_NAMES as string[]).includes(value)
    ? (value as RuntimeName)
    : fail(`TO_DONE_RUNTIME is "${value}"; expected one of: ${RUNTIME_NAMES.join(", ")}.`);
})();
const RUNTIME: Runtime = RUNTIMES[RUNTIME_NAME];
STATUS.update((s) => {
  s.runtime = RUNTIME_NAME;
});
console.error(settingsLine(SETTINGS));
console.error(`Runtime: ${RUNTIME_NAME}`);

const COMPLETION_SIGNAL = "<promise>COMPLETE</promise>";

// Lets the driver find the reviewer's verdict comment without reading it.
const REVIEW_MARKER = "<!-- to-done:reviewed -->";

// Substituted into every prompt, so the rule and the signal have one home.
const DISCIPLINE = `The Procedure is a single multi-step transaction. From any intermediate step, continue to the next, and do not stop. The only valid termination is a step that emits ${COMPLETION_SIGNAL}.`;
const DISCLAIMER = "_Generated by an AI agent._";

// Up here: resolveLabels() reads it at module scope, past its const's TDZ.
const TRIAGE_DOC = "docs/agents/triage-labels.md";
const SECRETS_AT = secretsOf(TARGET);
const SECRETS_FILE = SECRETS_AT.file;

type Ticket = { number: number; title: string; body: string };
type Excluded = { number: number; reason: string };

/** Drops bodies: only the planner's prompt ranks from them; everywhere else they are noise. */
const titlesOnly = (tickets: Ticket[]) => tickets.map(({ number, title }) => ({ number, title }));

/** What the driver knows about the queue, recomputed before every dispatch. */
type Frontier = {
  /** Open, agent-ready, and verified to have no open blockers. */
  workable: Ticket[];
  /** The queue (see inQueue): open tickets left to no human, dispatchable or not. A superset of `workable`. */
  remaining: Ticket[];
  /** Agent-ready but not dispatchable, each with the reason it was skipped. */
  excluded: Excluded[];
  /** Waiting on a person's answer, whichever run handed them back. */
  handedBack: number[];
};

/** The GitHub tickets this run closed, and when. */
const closedHere = new Map<number, number>();
/** Tickets whose work is on the shared branch and which do not count as closed yet: when the work landed (ms), and on GitHub why the last close failed. */
const landed = new Map<number, { at: number; failed?: string }>();
/** Tickets this run tried whose work did not land. */
const triedHere = new Set<number>();
/** Handed back, or failed ticketTries times: not dispatched again, also when the implementer did not set a hand-back's status. */
const skipped = new Map<number, "handed back" | "out of tries">();

// The keys of the attention entries this file takes back (status.mts).
const ticketKey = (ticket: number): string => `ticket ${ticket}`;
const PR_KEY = "pull request";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// Repo-relative, because most reads go through a git ref rather than the disk.
const SCRATCH_DIR = `.scratch/${slug}`;
const SCRATCH_ISSUES = `${SCRATCH_DIR}/issues`;
const BRANCH = `agent/${slug}`;
const REVIEW_BRANCH = reviewBranch(BRANCH);
const SHARED_REF = `refs/heads/${BRANCH}`;

// Set once by chooseQueue(), at the commit the launch works from: nothing reads
// the queue before.
/** Local when the queue is on the shared branch (seeded) or in the working copy (not yet). */
let TRACKER: "github" | "local";
/** The queue's parent spec as every phase prompt names it. */
let SPEC: string;
/** Run context for the save subsystem, so it reads nothing from module scope. */
let saveCtx: SaveCtx;
/** The commit a launch works from, standing in for the shared branch until that is level with it: `plan` moves no branch, so it keeps it. */
let launchAt: string | undefined;
// Local git config, so a re-run from any checkout finds the base without base=.
const BASE_KEY = `branch.${BRANCH}.toDoneBase`;
const SPEC_LABEL = `spec:${slug}`;

// One image per repo; build-image.sh derives the same name from the same repo.
const IMAGE_NAME = setting("IMAGE") || `to-done:${repoTag()}`;

const LABELS = resolveLabels();
const SECRETS = readSecrets();
/** The run's credential bindings, fixed here: nothing re-resolves them. */
const BINDINGS = registry.bindAll({ run: RUN_DIR, secrets: SECRETS, launchEnv: { ...process.env }, runtime: RUNTIME });
const GIT_USER = gitUser(TARGET);
const SKILLS = (() => {
  try {
    return resolveSkills(setting("SKILLS")!, SKILLS_ROOT);
  } catch (e) {
    return refuse(e);
  }
})();
/** Every variable a phase session gets from the loop: the registry's values and the runtime's fixed env. */
const AGENT_ENV = registry.agentEnv(RUN_DIR, BINDINGS, RUNTIME_NAME);

console.error(`Skills: ${SKILLS.label}`);
console.error(`Branch: ${BRANCH}`);
console.error(
  `Agents: ${Object.entries(AGENTS)
    .map(([p, a]) => `${p}=${a.model} (${a.effort})`)
    .join("  ")}`,
);
console.error(`Secrets: ${SECRETS_FILE}`);
for (const banner of [...new Set(registry.tools.map((t) => t.banner))]) {
  const labels = registry.tools.filter((t) => t.banner === banner).map((t) => BINDINGS.get(t.name)!.label).filter(Boolean);
  console.error(`${banner}: ${labels.join("  ")}`);
}
const bindingRefusals: string[] = [];
for (const tool of registry.tools) {
  const { problem } = BINDINGS.get(tool.name)!;
  if (!problem) continue;
  if (tool.roles.some((r) => r !== "review")) bindingRefusals.push(problem);
  else STATUS.attend(`Warning: ${problem}.\n  The review phase will refuse to start.`, `review binding ${tool.name}`);
}
console.error(`Agent env: ${Object.keys(AGENT_ENV).sort().join("  ")}`);
refuseAll([...bindingRefusals, ...("refusals" in GIT_USER ? GIT_USER.refusals : [])]);

// ---------------------------------------------------------------------------
// Step 2: check locally.
// ---------------------------------------------------------------------------

refuseAll([...checkIgnored(TARGET, RUN_DIR, SECRETS_AT), ...namespaceTags(TARGET, slug)]);
if (existsSync(path.join(TARGET, ".sandcastle/.env"))) {
  STATUS.attend(
    `Warning: ${TARGET}/.sandcastle/.env is ignored; a run's environment comes only from .to-done/secrets, .to-done/config and the launching environment.`,
  );
}
{
  const running = toDoneTree(SKILLS_ROOT);
  const snapshot = toDoneTreeOf(SKILLS.tree, SKILLS_ROOT);
  if (running !== snapshot) {
    fail(
      `Refusing to start: this run's skills tree holds another to-done (${snapshot.slice(0, 12)}) than the loop.mts running now (${running.slice(0, 12)}). ` +
        `Launch the loop.mts of the same skills, or pass skills=worktree.`,
    );
  }
}
const OVERLAY = path.join(TARGET, ".to-done", "Dockerfile");
const CONTRACT = contractOf(
  baseDockerfileOf(SKILLS.tree, SKILLS_ROOT),
  existsSync(OVERLAY) ? readFileSync(OVERLAY, "utf8") : undefined,
);
{
  const build = `${word(path.join(SKILL_DIR, "scripts/build-image.sh"))} --image-name ${word(IMAGE_NAME)}`;
  const refusal = RUNTIME.preconditions({ imageName: IMAGE_NAME, contract: CONTRACT, build });
  if (refusal) fail(refusal);
}

// ---------------------------------------------------------------------------
// Step 3: create the run's files, under the spec's lock.
// ---------------------------------------------------------------------------

await takeLock(specOf(TARGET, slug), { pid: process.pid, run: RUN_DIR }).catch(refuse);
writeFileSync(path.join(RUN_DIR, "run.pid"), `${process.pid}\n`);
mkdirSync(LOG_DIR);
const SKILLS_DIR = extractSkills(SKILLS.tree, SKILLS_ROOT, RUN_DIR);
const COLLECTED = (() => {
  try {
    return collectSkills(SKILLS_DIR, SKILLS_ROOT);
  } catch (e) {
    return refuse(e);
  }
})();
const promptPath = (name: string): string => path.join(SKILLS_DIR, "in-progress/to-done", name);
const SCC_DIR = path.join(SKILLS_DIR, "productivity/setup-claude-code");
const WRITE_INPUTS = {
  run: RUN_DIR,
  secrets: SECRETS,
  launchEnv: { ...process.env },
  runtime: RUNTIME,
  profile: (JSON.parse(readFileSync(path.join(SCC_DIR, "profiles.json"), "utf8")) as Record<string, Profile>)[RUNTIME.profile]!,
  hookPath: path.join(SCC_DIR, "scripts/block-dangerous-bash.sh"),
  skills: COLLECTED,
  gitUser: GIT_USER as { name: string; email: string },
};
registry.writeTools(WRITE_INPUTS, BINDINGS);

// ---------------------------------------------------------------------------
// Step 4: sanitize. From here every git and gh call, the loop's own included,
// runs with the run's config and credentials.
// ---------------------------------------------------------------------------

registry.sanitizeEnv(process.env, AGENT_ENV);

// ---------------------------------------------------------------------------
// Step 5: the remote check, then the probes in each probe environment.
// ---------------------------------------------------------------------------

const REMOTE = checkRemote(TARGET);
if (REMOTE.refusal) fail(`Refusing to start: ${REMOTE.refusal}`);
if (RUNTIME.runner === "docker") console.error(`Image: ${IMAGE_NAME} (contract ${CONTRACT.slice(0, 12)})`);
const PROBE_INPUTS: ProbeInputs = { ...WRITE_INPUTS, githubUrls: REMOTE.githubUrls };
preflight();

// ---------------------------------------------------------------------------
// Step 6: remote. Every call carries the run's identity.
// ---------------------------------------------------------------------------

const LAUNCH = resolveLaunchBase();
// Resolved once: hand-over requires the same assignee repair and adoption gave the PR.
const ASSIGNEE = tokenOwner();
const BASE = LAUNCH.base;
// Every push, label and hand-over goes through here (lifecycle.mts).
const lc = new Lifecycle(shellHost(lifecycleConfig(BASE), handOverRemaining, LAUNCH.repo, attend), lifecycleConfig(BASE), LAUNCH.pr, (pr) =>
  STATUS.update((s) => {
    s.pr = pr;
  }),
);
STATUS.update((s) => {
  s.base = BASE;
});
/** The rerun command for a phase, with this run's keyword and environment settings. */
const rerun = (phase: string, since?: string): string => rerunCommand(LOOP_PATH, slug, phase, SETTINGS, explicitBase, since);

// ---------------------------------------------------------------------------
// Phase sessions
// ---------------------------------------------------------------------------

const sessionTool = registry.sessionTool();
const agentFor = (phase: keyof typeof AGENTS) =>
  withArgs(
    sessionTool.session!(AGENTS[phase].model, { effort: AGENTS[phase].effort, permissionMode: RUNTIME.permissionMode }, RUN_DIR),
    sessionTool.args,
  );

/**
 * Built per phase session, not once per run: sandcastle closes a provider's
 * handle with its session. The credential binding it mounts is the run's,
 * fixed at startup.
 */
const phaseProvider = (session: string) =>
  RUNTIME.provider(
    { run: RUN_DIR, session, imageName: IMAGE_NAME },
    AGENT_ENV,
    [...RUNTIME.mounts(RUN_DIR), ...registry.outsideMounts(BINDINGS, RUNTIME)],
  );

type SessionOptions = Omit<RunOptions<AgentProvider>, "sandbox" | "logging">;

/**
 * The only caller of sandcastle's run(): wraps the agent and the provider with
 * the session boundary, and throws a recorded violation as ContractError once
 * run() settles, whatever it did. Any other failure is a SessionError once an
 * agent has run; before that no agent wrote any of it, and it is thrown as it is.
 */
async function runSession<T>(session: string, opts: SessionOptions & { output: OutputObjectDefinition<T> }): Promise<RunResult & { output: T }>;
async function runSession(session: string, opts: SessionOptions): Promise<RunResult>;
async function runSession(session: string, opts: SessionOptions): Promise<RunResult> {
  // Sandcastle checks a branch out by its short name: no tag may stand in for it, whatever arrived since startup.
  const clash = namespaceTags(TARGET, slug)[0];
  if (clash) throw new ContractError(clash);
  const b = boundary(opts.agent, phaseProvider(session), {
    session,
    env: AGENT_ENV,
    permissionMode: RUNTIME.permissionMode,
    skills: COLLECTED,
  });
  let result: RunResult;
  try {
    result = await run({ ...opts, agent: b.agent, sandbox: b.provider, logging: { type: "file", path: path.join(LOG_DIR, `${session}.log`) } });
  } catch (e) {
    const violation = b.violation();
    if (violation) throw new ContractError(violation, { cause: e });
    const last = b.last();
    throw last ? new SessionError(message(e), last.error, { cause: e }) : e;
  }
  const violation = b.violation();
  if (violation) throw new ContractError(violation);
  return result;
}

/**
 * Shared run config for every phase. `branch` is always set: an unset strategy
 * would run the phase in the host's own working tree. `deps` gates the copied
 * `node_modules` and the repo's install command together.
 */
const phaseOpts = ({ branch, deps }: { branch: string; deps: boolean }) => {
  const setup = setting("SETUP");
  return {
    branchStrategy: {
      type: "branch" as const,
      branch,
    },
    idleTimeoutSeconds: LIMITS.idleSeconds,
    copyToWorktree: deps && existsSync(path.resolve("node_modules")) ? ["node_modules"] : [],
    hooks: {
      sandbox: {
        onSandboxReady: deps && setup ? [{ command: setup, timeoutMs: 600_000 }] : [],
      },
    },
    timeouts: {
      copyToWorktreeMs: 120_000,
      gitSetupMs: 30_000,
      commitCollectionMs: 60_000,
      mergeToHostMs: 60_000,
    },
  };
};

// ---------------------------------------------------------------------------
// Retry and phase wrappers (classify() and the failure classes live in
// failures.mts).
// ---------------------------------------------------------------------------

/** Waits before the try after a failure, the `failures`th in a row. Throws when waiting cannot cure it, or has not by now. */
async function waitOut(label: string, e: unknown, failures: number): Promise<void> {
  if (e instanceof IncompleteError) throw e;
  const kind = classify(e);
  if (kind === "systemic") {
    throw new IncompleteError(`${label} hit a systemic fault: ${message(e)}`);
  }
  if (kind === "local" || failures > LIMITS.transientRetries) throw e;
  const waitMs = LIMITS.retryBaseMs * 2 ** (failures - 1);
  console.error(
    `   ${label}: transient failure, retrying in ${waitMs / 1000}s ` +
      `(${failures}/${LIMITS.transientRetries}): ${message(e)}`,
  );
  await sleep(waitMs);
}

/** Sandcastle fails fast on provider errors; without this one 429 ends the run. For a step that starts from the facts each time (invariant 13). */
async function withRetry<T>(label: string, fn: () => Promise<T> | T): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    // A turn of the event loop, so a signal that came during synchronous work ends the run here.
    await new Promise((r) => setImmediate(r));
    try {
      return await fn();
    } catch (e) {
      await waitOut(label, e, attempt);
    }
  }
}

const PHASE_TAIL_LINES = 25;

/** Records the phase, and shows the end of its log when it fails. */
async function runPhase<T>(name: string, fn: () => Promise<T>): Promise<T> {
  STATUS.update((s) => {
    s.phase = name;
  });
  try {
    return await fn();
  } catch (e) {
    const file = path.join(LOG_DIR, `${name}.log`);
    if (existsSync(file)) {
      const tail = readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-PHASE_TAIL_LINES);
      console.error(`   ${name} failed. Last ${tail.length} line(s) of ${name}.log:`);
      for (const line of tail) console.error(`   | ${line}`);
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Frontier, computed here and never taken from an agent
// ---------------------------------------------------------------------------

/**
 * The queue: a spec's open tickets, except those left to a human or dropped.
 * It drains when none is left; only the agent-ready ones are dispatched.
 */
function inQueue(roles: string[]): boolean {
  return !roles.includes(LABELS.readyForHuman) && !roles.includes(LABELS.wontfix);
}

/**
 * The queue's parent spec: the open `kind:spec` issue, or the spec file beside
 * the tickets where the queue is read; `none` only when the lookup succeeded
 * and found none. More than one, or a failed lookup, refuses the run.
 */
function resolveSpec(): string {
  try {
    if (TRACKER === "github") {
      const specs = issuesWith("open", SPEC_LABEL, "kind:spec");
      if (specs.length > 1) {
        return fail(`Refusing to start: more than one open kind:spec issue carries ${SPEC_LABEL} (${specs.map((s) => `#${s.number}`).join(", ")}); close all but one.`);
      }
      return specs.length === 1 ? `#${specs[0]!.number}` : "none";
    }
    const file = `${SCRATCH_DIR}/spec.md`;
    const at = queueRef();
    const found = at === null ? existsSync(path.resolve(file)) : git(`ls-tree --full-tree --name-only ${quote(at)} -- ${quote(file)}`) !== "";
    return found ? file : "none";
  } catch (e) {
    return fail(`Refusing to start: could not look up the ${slug} queue's parent spec: ${message(e)}`);
  }
}

/**
 * Every read of the queue: status.json's `remaining`, `stuck` and each ticket's
 * attention entry follow the last one. Only what may be dispatched stays workable.
 */
function recorded(read: Frontier): Frontier {
  const frontier = { ...read, workable: read.workable.filter((t) => !landed.has(t.number) && !skipped.has(t.number)) };
  const before = STATUS.status.tickets.remaining ?? [];
  STATUS.update((s) => {
    s.tickets.remaining = frontier.remaining.map((t) => t.number);
  });
  for (const ticket of before) if (!frontier.remaining.some((t) => t.number === ticket)) STATUS.settle(ticketKey(ticket));
  noteTickets(frontier);
  recordStuck();
  return frontier;
}

type WhyLeft = { kind: "unclosed" | "handed back" | "out of tries" | "unreadable"; line: string };

/** Why a ticket of the queue is left to a person, or undefined when it is not: workable, blocked by an open ticket, or not agent-ready. */
function whyLeft(ticket: number, frontier: Frontier): WhyLeft | undefined {
  const failed = landed.get(ticket)?.failed;
  if (failed !== undefined) return { kind: "unclosed", line: closeFailed(ticket, failed) };
  if (skipped.get(ticket) === "out of tries") {
    return { kind: "out of tries", line: `ticket ${ticket} failed ${LIMITS.ticketTries} times; leaving it in the queue for a human` };
  }
  if (skipped.has(ticket) || frontier.handedBack.includes(ticket)) {
    return { kind: "handed back", line: `ticket ${ticket} was handed back; leaving it for a human` };
  }
  const reason = frontier.excluded.find((t) => t.number === ticket)?.reason;
  return reason === undefined ? undefined : { kind: "unreadable", line: `skipping ticket ${ticket}: ${reason}` };
}

const closeFailed = (ticket: number, why: string): string =>
  `ticket ${ticket}'s work is published, but closing it failed: ${why}; relaunch to try again, or close it by hand`;

/** One attention entry per ticket left to a person, and none for the rest. */
function noteTickets(frontier: Frontier): void {
  for (const { number } of frontier.remaining) {
    const why = whyLeft(number, frontier);
    if (why) STATUS.attend(`   ${why.line}`, ticketKey(number));
    else STATUS.settle(ticketKey(number));
  }
}

/** Whether a ticket reads as closed now. One that cannot be read counts as open. */
function readsClosed(ticket: number): boolean {
  try {
    return knownClosed(ticket);
  } catch {
    return false; // publishStuck reports it when it has a copy
  }
}

/** Whether a ticket needs no more work, by the queue as last read: closed, or its work landed. */
const settled = (ticket: number): boolean => landed.has(ticket) || (!STATUS.status.tickets.remaining?.includes(ticket) && readsClosed(ticket));

/** `copies`, and each of the `tried` tickets that has none there. */
const withTried = (copies: StuckBranch[], tried: number[]): StuckBranch[] => {
  const uncopied = tried.filter((ticket) => !copies.some((c) => c.ticket === ticket));
  return [...copies, ...uncopied.map((ticket) => ({ ticket, branch: null }))].sort((a, b) => a.ticket - b.ticket);
};

/** status.json's `stuck`, at every queue read and every save, so it holds however the run ends. */
function recordStuck(): void {
  setStuck(withTried(stuckTickets(BRANCH, settled), [...triedHere].filter((ticket) => !settled(ticket))));
}

/** At the exit, which clears `current`: a ticket still in flight joins `stuck`, unless its work landed. */
function recordInFlight(): void {
  const { current, tickets } = STATUS.status;
  if (current && !landed.has(current.ticket)) setStuck(withTried(tickets.stuck, [current.ticket]));
}

function setStuck(stuck: StuckBranch[]): void {
  STATUS.update((s) => {
    s.tickets.stuck = stuck.map(({ ticket, branch }) => ({ ticket, branch }));
  });
}

/** Whether a ticket is closed where the queue is, or this run closed it. */
const knownClosed = (ticket: number): boolean => closedHere.has(ticket) || ticketIsClosed(ticket, queueRef());

function computeFrontier(): Frontier {
  return recorded(TRACKER === "github" ? githubFrontier() : localFrontier());
}

/** For hand-over: the branch's queue, read fresh; a failed or empty read throws rather than reading as drained. */
function handOverRemaining(): number {
  if (TRACKER === "github") return recorded(githubFrontier()).remaining.length;
  const files = ticketFilesAt(SHARED_REF);
  if (ticketsIn(files).length === 0) throw new Error(`no queue on ${BRANCH}`);
  return recorded(localFrontier(readLocalTickets(SHARED_REF, files))).remaining.length;
}

type GithubIssue = {
  number: number;
  title: string;
  labels: { name: string }[];
  body: string;
};

/**
 * Every issue in `state` carrying all of `labels`, pull requests excluded:
 * complete, through every page of the REST issues endpoint. Every slug-scoped
 * issue read goes through here, so none stops at a page or a limit.
 */
function issuesWith(state: "open" | "all", ...labels: string[]): GithubIssue[] {
  const endpoint = `repos/{owner}/{repo}/issues?state=${state}&per_page=100&labels=${labels.map(encodeURIComponent).join(",")}`;
  const each = '.[] | select(.pull_request | not) | {number, title, body: (.body // ""), labels: [.labels[] | {name}]}';
  return sh(`gh api --paginate ${quote(endpoint)} --jq ${quote(each)}`)
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as GithubIssue);
}

/**
 * Lifecycle invariant 8, for the queue: waits up to SETTLE_MS from a close for
 * the list to drop the ticket, and for the tickets it blocked to come free when
 * nothing else is workable.
 */
function githubFrontier(): Frontier {
  for (;;) {
    const frontier = readGithubQueue();
    const recent = [...closedHere].filter(([, at]) => Date.now() - at < SETTLE_MS).map(([ticket]) => ticket);
    const listed = frontier.remaining.some((t) => recent.includes(t.number));
    const stuck = frontier.remaining.length > 0 && frontier.workable.length === 0;
    if (recent.length === 0 || (!listed && !stuck)) return frontier;
    blockFor(SETTLE_STEP_MS);
  }
}

function readGithubQueue(): Frontier {
  // Creation order is the fallback ranking.
  const candidates = issuesWith("open", SPEC_LABEL).sort((a, b) => a.number - b.number);

  const remaining: Ticket[] = [];
  const workable: Ticket[] = [];
  const excluded: Excluded[] = [];
  const handedBack: number[] = [];

  for (const issue of candidates) {
    const labels = issue.labels.map((l) => l.name);
    if (labels.includes("kind:spec") || !inQueue(labels)) continue;

    const ticket = { number: issue.number, title: issue.title, body: issue.body };
    remaining.push(ticket);
    if (!labels.includes(LABELS.readyForAgent)) {
      if (labels.includes(LABELS.needsInfo)) handedBack.push(issue.number);
      continue;
    }
    if (closedHere.has(issue.number)) {
      excluded.push({ number: issue.number, reason: "this run closed it, but GitHub still lists it as open; relaunch if you reopened it" });
      continue;
    }

    const state = githubBlockerState(issue);
    if ("reason" in state) excluded.push({ number: issue.number, reason: state.reason });
    else if (state.open === 0) workable.push(ticket);
  }

  return { workable, remaining, excluded, handedBack };
}

type BlockerState = { open: number } | { reason: string };

/**
 * Fails closed: a tracker or a `Blocked by:` line that cannot be read skips the
 * ticket rather than dispatching it. An open link, by the native
 * `issue_dependencies_summary` count, gates it whatever the body says. The body
 * catches a blocker that has no link, and is all there is on a tracker that
 * omits the count.
 */
function githubBlockerState(issue: GithubIssue): BlockerState {
  let full: {
    issue_dependencies_summary?: { blocked_by?: number };
    body?: string;
  };
  try {
    full = JSON.parse(sh(`gh api repos/{owner}/{repo}/issues/${issue.number}`));
  } catch (e) {
    return { reason: `blocker state unreadable: ${message(e)}` };
  }

  const refs = blockedByRefs(full.body ?? issue.body ?? "");
  const native = full.issue_dependencies_summary?.blocked_by;
  if (native) return { open: native };
  if (!refs) return { reason: "its `Blocked by:` line could not be parsed" };
  if (native === 0) {
    // The link says nothing gates this but the body names a blocker; a human
    // believes the body, so the loop has not established state.
    const contradicted = refs.filter((ref) => !isClosedIssue(ref));
    if (contradicted.length > 0) {
      return {
        reason:
          `its body declares blocker(s) ${contradicted.map((n) => `#${n}`).join(", ")} ` +
          `that the tracker holds no dependency link for`,
      };
    }
    return { open: 0 };
  }

  let open = 0;
  for (const ref of refs) {
    try {
      if (sh(`gh api repos/{owner}/{repo}/issues/${ref} --jq .state`) !== "closed") open++;
    } catch (e) {
      return { reason: `blocker #${ref} unreadable: ${message(e)}` };
    }
  }
  return { open };
}

/** Unreadable counts as still gating: a blocker we cannot see is not one we can rule out. */
function isClosedIssue(ref: number): boolean {
  try {
    return sh(`gh api repos/{owner}/{repo}/issues/${ref} --jq .state`) === "closed";
  } catch {
    return false;
  }
}

type LocalTicket = {
  title: string;
  status: string;
  body: string;
  blockedBy: number[] | undefined;
};

function localFrontier(tickets = readLocalTickets(queueRef())): Frontier {
  const remaining: Ticket[] = [];
  const workable: Ticket[] = [];
  const excluded: Excluded[] = [];
  const handedBack: number[] = [];

  for (const [number, record] of [...tickets].sort((a, b) => a[0] - b[0])) {
    if (record.status === "closed" || !inQueue([record.status])) continue;

    const ticket = { number, title: record.title, body: record.body };
    remaining.push(ticket);
    if (record.status !== LABELS.readyForAgent) {
      if (record.status === LABELS.needsInfo) handedBack.push(number);
      continue;
    }

    let open = 0;
    let unreadable = record.blockedBy ? undefined : "its `Blocked by:` line could not be parsed";
    for (const ref of record.blockedBy ?? []) {
      const blocker = tickets.get(ref);
      if (!blocker) {
        unreadable = `blocker ${ref} has no ticket file`;
        break;
      }
      if (blocker.status !== "closed") open++;
    }

    if (unreadable) excluded.push({ number, reason: unreadable });
    else if (open === 0) workable.push(ticket);
  }

  return { workable, remaining, excluded, handedBack };
}

/**
 * The seed commit is the handover: before it the queue is the working copy,
 * after it the branch, where implementers record a close. Reading the tree
 * afterwards redispatches closed tickets. Returns the revision to read the
 * queue at, the branch by its full name so a same-named tag never stands in, or
 * `null` for the working tree.
 */
function queueRef(): string | null {
  const at = launchAt ?? (branchExists(BRANCH) ? SHARED_REF : undefined);
  return at !== undefined && ticketFilesAt(at).length > 0 ? at : null;
}

/** The queue's file names at a revision (`null`: the working copy), [] when it has none there. A failed read throws, so it never passes for an empty queue. */
function ticketFilesAt(at: string | null): string[] {
  if (at === null) {
    return existsSync(path.resolve(SCRATCH_ISSUES)) ? readdirSync(path.resolve(SCRATCH_ISSUES)) : [];
  }
  // -z: git quotes a name holding other than ASCII without it.
  return git(`ls-tree -z --full-tree --name-only ${quote(at)} -- ${SCRATCH_ISSUES}/`)
    .split("\0")
    .filter(Boolean)
    .map((f) => path.posix.basename(f));
}

/**
 * Puts the human's queue on the branch (all of `.scratch/<slug>/`, so the spec
 * sits beside the ticket). `--force` since the queue is often gitignored.
 */
function seedQueue(): void {
  const seed = (): boolean =>
    commitOnto(BRANCH, tipOf(BRANCH)!, `[Chore] Seed the ${slug} ticket queue\n\n${DISCLAIMER}`, (staged) => staged(`add --force -- ${SCRATCH_DIR}`), attend);
  while (!seed()); // the branch moved meanwhile: onto its new tip
}

/** Fails rather than warns: `--force` overrides a judgement call, not a missing queue. On GitHub an open spec makes a queue, and so does any ticket, a closed one too. */
function requireQueue(): void {
  if (TRACKER === "github") {
    if (SPEC !== "none") return;
    let tickets: GithubIssue[];
    try {
      tickets = issuesWith("all", SPEC_LABEL).filter((i) => !i.labels.some((l) => l.name === "kind:spec"));
    } catch (e) {
      return fail(`Refusing to start: could not look up the ${slug} queue's tickets: ${message(e)}`);
    }
    if (tickets.length === 0) fail(`No open spec and no ticket carries ${SPEC_LABEL}. Wrong slug?`);
    return;
  }
  const at = queueRef();
  if (ticketsIn(ticketFilesAt(at)).length === 0) {
    fail(`No \`NN-*.md\` tickets for ${slug} in ${at === null ? "your working tree" : BRANCH}: it holds no files named \`NN-*.md\`. Wrong slug?`);
  }
  if (at === null) return; // nothing to drift from yet; the seed comes later

  // Blob hashes, not `git diff`: the queue lives only on the branch, so a diff
  // against the index would read every file as deleted. Every version the branch
  // has had counts, since the loop's own changes to a ticket are no local edit.
  const drifted = new Set<string>();
  try {
    const versions = new Set<string>();
    // diff-merges and showRoot: a merge's and a root commit's versions are otherwise left out.
    const log = git(`-c log.showRoot=true log --full-history --diff-merges=separate --raw -z --no-abbrev --no-renames --format= ${quote(at)} -- ${SCRATCH_ISSUES}/`);
    for (const [, id, file] of log.matchAll(/:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) [A-Z]\0([^\0]+)/g)) {
      versions.add(`${id} ${path.posix.basename(file!)}`);
    }
    for (const f of ticketsIn(readdirSync(path.resolve(SCRATCH_ISSUES)))) {
      if (!versions.has(`${git(`hash-object ${quote(path.join(SCRATCH_ISSUES, f))}`)} ${f}`)) drifted.add(f);
    }
  } catch {
    /* the drift check is advisory */
  }
  if (drifted.size > 0) {
    STATUS.attend(
      `Warning: your working tree and ${BRANCH} disagree on ${[...drifted].sort().join(", ")}. ` +
        `The loop reads the branch, so those edits are ignored; commit them there, or ` +
        `delete ${BRANCH} to restart the spec.`,
    );
  }
}

/** The local queue's tickets by number. */
function readLocalTickets(at: string | null, files = ticketFilesAt(at)): Map<number, LocalTicket> {
  const tickets = new Map<number, LocalTicket>();
  for (const file of ticketsIn(files)) {
    const number = ticketNumber(file)!;
    const body =
      at === null
        ? readFileSync(path.join(path.resolve(SCRATCH_ISSUES), file), "utf8")
        : git(`show ${quote(`${at}:${SCRATCH_ISSUES}/${file}`)}`);
    // Strip the `# <NN>: ` (or older dash form) heading prefix; the number is the key.
    const title = (
      body.match(/^#\s+(.+)$/m)?.[1] ?? file.replace(/^\d+[-_]?/, "").replace(/\.md$/, "")
    )
      .replace(/^\d+\s*[:—–-]\s*/, "")
      .trim();
    tickets.set(number, { title, status: ticketStatus(body), body, blockedBy: blockedByRefs(body) });
  }
  return tickets;
}

// ---------------------------------------------------------------------------
// The launch. Every phase but `plan` goes through launch(), which refuses only
// for a reason in lifecycle invariant 6; `plan` says what it would do.
// ---------------------------------------------------------------------------

const refuseStart = (why: string): never => fail(`Refusing to start: ${why}`);
const commits = (n: number): string => `${n} commit${n === 1 ? "" : "s"}`;

/** A launch step: what fails in it refuses the start, except a fault that ends any run. */
async function launchStep<T>(label: string, fn: () => T): Promise<T> {
  try {
    return await withRetry(label, fn);
  } catch (e) {
    if (e instanceof IncompleteError) throw e;
    return refuseStart(message(e));
  }
}

/** In this order: nothing is written until the squash check has passed and the queue is chosen. */
async function launch(): Promise<void> {
  const standing = await launchStep(`read ${BRANCH}`, () => lc.standing());
  const merged = await launchStep("read merged PRs", () => lc.squashMerged(standing));
  if (merged) refuseStart(merged);
  if (standing.step === "stop") refuseStart(standing.why);
  launchAt = standing.tip;
  await chooseQueue(refuseStart);
  try {
    await bringLevel("an earlier run left");
  } catch (e) {
    if (e instanceof IncompleteError) throw e;
    refuseStart(message(e));
  }
  launchAt = undefined;
  await launchStep("complete the PR", completePr);
  for (const ticket of ticketBranches(BRANCH)) {
    const at = landedAt(ticket, SHARED_REF);
    if (at !== undefined) landed.set(ticket, { at });
  }
  await closeLanded(true);
  await saveLeftovers();
}

/** Lifecycle invariant 6: brings the shared branch level with origin. `which` names the commits a push publishes. Returns the step it took. */
async function bringLevel(which = "origin lacked"): Promise<Standing["step"]> {
  try {
    const { step } = await withRetry(`read ${BRANCH}`, () => lc.standing());
    if (step === "none") return step;
    const did = await withRetry(step === "push" ? "push" : `level ${BRANCH}`, () => lc.level());
    if (did.step === "push") console.error(`   published ${BRANCH}: ${commits(did.commits)} ${which}`);
    if (did.step === "fetch") console.error(`   fetched ${BRANCH}: ${commits(did.commits)} from origin`);
    return did.step;
  } catch (e) {
    if (e instanceof Diverged || e instanceof RemoteError) throw new IncompleteError(e.message);
    throw e;
  }
}

/** Whether the launch left the PR without a label or its assignee. */
let prIncomplete = false;

/** The PR's labels and assignee: a run that died after opening it left it without them. What cannot be set is reported, and the end of the run tries again. */
function completePr(): void {
  const missing = lc.repair(ASSIGNEE);
  prIncomplete = missing !== undefined;
  if (missing) STATUS.attend(`   ${missing}`, PR_KEY);
  else STATUS.settle(PR_KEY);
}

/** Fixes the tracker, the save context and the spec for the run. `refuse` gets what keeps the queue from being chosen. */
async function chooseQueue(refuse: (why: string) => void): Promise<void> {
  let seeded: boolean;
  try {
    seeded = queueRef() !== null;
  } catch (e) {
    return fail(`Could not read ${BRANCH} to find the ${slug} queue: ${message(e)}`);
  }
  TRACKER = seeded || existsSync(path.resolve(SCRATCH_ISSUES)) ? "local" : "github";
  saveCtx = {
    shared: BRANCH,
    disclaimer: DISCLAIMER,
    status: STATUS,
    ...(TRACKER === "local"
      ? { tracker: TRACKER, queue: { issues: SCRATCH_ISSUES, needsInfo: LABELS.needsInfo, level: async () => void (await bringLevel()), publish } }
      : { tracker: TRACKER }),
  };
  console.error(`Tracker: ${TRACKER}`);
  SPEC = resolveSpec();
  requireQueue();
  if (TRACKER === "local") {
    const doubled = await doubledQueue();
    if (doubled && (seeded || force)) STATUS.attend(`Warning: ${doubled}. The loop works the local queue.`);
    else if (doubled) refuse(`${doubled}. Only one queue can be worked: remove the other, or pass --force to use the local one.`);
  }
}

/** A stray .scratch directory would silently win over a live GitHub queue. Says so, or that it could not be checked. */
async function doubledQueue(): Promise<string | undefined> {
  try {
    const open = await withRetry(`read ${SPEC_LABEL} issues`, () => issuesWith("open", SPEC_LABEL).length);
    return open > 0 ? `${SCRATCH_ISSUES} makes this a local run, but GitHub also has open ${SPEC_LABEL} issues` : undefined;
  } catch (e) {
    return `${SCRATCH_ISSUES} makes this a local run, but GitHub could not be checked for open ${SPEC_LABEL} issues: ${explain(e)}`;
  }
}

/** Whether the shared branch, at `at`, has commits origin/<base> lacks. */
const hasWork = (at = branchExists(BRANCH) ? SHARED_REF : undefined): boolean =>
  at !== undefined && !isAncestor(at, `refs/remotes/origin/${BASE}`);

/** Where the shared branch, at `tip`, left the base. */
const forkOf = (tip: string): string => git(`merge-base ${quote(`refs/remotes/origin/${BASE}`)} ${quote(tip)}`);

/** Lifecycle invariant 2: whether the open PR needs no review at `tip` and is only still to be handed over. */
const awaitsHandOver = (tip = tipOf(BRANCH)!): boolean => lc.pr !== undefined && lc.awaitsHandOver(lc.pr, forkOf(tip), tip);

/** Why a run with no open ticket has nothing to do, or undefined when its work is still to be handed over. */
function nothingToDo(at: string | undefined): string | undefined {
  if (!at || !hasWork(at)) {
    return `the ${slug} queue has no open ticket, and ${BRANCH} has no commits origin/${BASE} lacks: wrong slug, or nothing to do`;
  }
  const tip = git(`rev-parse ${quote(at)}`);
  const pr = lc.handedOver(forkOf(tip), tip);
  if (pr === undefined) return undefined;
  return `the ${slug} queue has no open ticket, and PR #${pr} is already handed over, approved at ${tip}. To review it again, run ${rerun("review")}`;
}

/** What a launch would find and do, for `plan`: moves no branch and writes nothing to GitHub. */
async function inspectLaunch(): Promise<{ frontier: Frontier; warnings: string[] }> {
  const warnings: string[] = [];
  const would = (what: string): void => void warnings.push(`a launch would ${what}`);
  const refuse = (why: string): void => would(`refuse: ${why}`);
  launchAt = tipOf(BRANCH);
  try {
    const standing = await withRetry(`read ${BRANCH}`, () => lc.standing());
    launchAt = standing.tip;
    const merged = await withRetry("read merged PRs", () => lc.squashMerged(standing));
    if (merged) refuse(merged);
    else if (standing.step === "stop") refuse(standing.why);
    else if (standing.step === "push") would(`push ${BRANCH}: ${commits(standing.commits)} origin lacks`);
    else if (standing.step === "fetch") would(`fetch ${BRANCH}: ${commits(standing.commits)} from origin`);
  } catch (e) {
    refuse(message(e));
  }
  await chooseQueue(refuse);

  /** What a launch would measure leftovers against. */
  const from = launchAt ?? `refs/remotes/origin/${BASE}`;
  const closes: number[] = [];
  for (const ticket of ticketBranches(BRANCH)) {
    const at = TRACKER === "github" && launchAt ? landedAt(ticket, launchAt) : undefined;
    if (at === undefined) {
      if (holdsWork(ticketBranch(BRANCH, ticket), from)) would(`save what an earlier run left of ticket ${ticket}, which can hand the ticket back`);
      continue;
    }
    try {
      const issue = readIssue(ticket);
      if (issue.closed || reopenedSince(ticket, at)) continue;
      closes.push(ticket);
      would(`close ticket ${ticket}, whose work is on ${BRANCH}, which can free the tickets it blocks`);
    } catch (e) {
      would(`try to close ticket ${ticket}, whose work is on ${BRANCH}, but ${message(e)}`);
    }
  }

  if (branchExists(REVIEW_BRANCH) && holdsWork(REVIEW_BRANCH, from)) would(`save what ${holder(INTERRUPTED)} left`);

  const read = await withRetry("frontier", computeFrontier);
  const stays = ({ number }: { number: number }): boolean => !closes.includes(number);
  const frontier = { ...read, workable: read.workable.filter(stays), remaining: read.remaining.filter(stays), excluded: read.excluded.filter(stays) };
  if (frontier.workable.length > 0) {
    if (!launchAt && LAUNCH.unpushed) refuse(LAUNCH.unpushed);
  } else if (frontier.remaining.length > 0) {
    if (closes.length === 0) would(`stop: ${noneWorkableReason(frontier)}`);
  } else {
    const nothing = await withRetry("read the PR", () => nothingToDo(launchAt));
    if (nothing) refuse(nothing);
    else if (await withRetry("read the PR", () => awaitsHandOver(launchAt))) would(`hand over PR #${lc.pr}: its approval is current, and no review work is left over`);
    else would("open or refresh the PR and review it: no ticket is left");
  }
  return { frontier, warnings };
}

/** `at` is the revision a local ticket is read at: its own branch until it lands, then the shared one. */
function ticketIsClosed(ticket: number, at: string | null): boolean {
  if (TRACKER === "github") {
    return sh(`gh api repos/{owner}/{repo}/issues/${ticket} --jq .state`) === "closed";
  }
  return readLocalTickets(at).get(ticket)?.status === "closed";
}

// ---------------------------------------------------------------------------
// Branch lifecycle: each ticket runs on its own branch cut from the shared tip,
// so a bail-out cannot contaminate later tickets; only a verified success
// advances the shared branch.
// ---------------------------------------------------------------------------

/** Cuts from origin/<base>. Seeds whenever the branch carries no queue, so a hand-cut branch is seeded too. */
function ensureSharedBranch(): void {
  if (!branchExists(BRANCH)) {
    if (LAUNCH.unpushed) refuseStart(LAUNCH.unpushed);
    git(`branch --no-track ${BRANCH} ${quote(`refs/remotes/origin/${BASE}`)}`);
  }
  storeBase();
  if (TRACKER === "local" && ticketFilesAt(SHARED_REF).length === 0) seedQueue();
}

function storeBase(): void {
  git(`config ${BASE_KEY} ${quote(BASE)}`);
}

/**
 * Advances the shared branch to a commit, and its checkouts with it (moveShared).
 * Only as a fast-forward from the commit it is at now: false when the branch
 * holds commits `to` was not built on.
 */
function fastForwardShared(to: string): boolean {
  const at = tipOf(BRANCH)!;
  return isAncestor(at, to) && moveShared(BRANCH, git(`rev-parse ${quote(to)}`), at, attend);
}

/** Lifecycle invariant 13: before a cut, whatever an earlier try left is saved (save.mts). */
const clearTicketBranch = (ticket: number): Promise<void> => clearTicket(saveCtx, ticketBranch(BRANCH, ticket), ticket);

/** Lifecycle invariant 13: cuts a session's branch new, once what was on it is saved. Here, not in sandcastle, which would start from a published branch of that name. */
function cutBranch(branch: string, at: string): void {
  if (!moveBranch(branch, at, undefined)) throw new IncompleteError(`could not cut ${branch}: someone made it meanwhile`);
}

/** Lifecycle invariant 9: before the first queue read, saves what a killed run left on any session's branch. A landed ticket's branch is no leftover: it says the ticket is still to be closed. */
async function saveLeftovers(): Promise<void> {
  const tickets = ticketBranches(BRANCH).filter((ticket) => !landed.has(ticket));
  if (tickets.length === 0 && !branchExists(REVIEW_BRANCH)) return;
  ensureSharedBranch(); // a save measures the work against it
  for (const ticket of tickets) await clearTicketBranch(ticket);
  await clearReview(saveCtx, REVIEW_BRANCH);
}

/** The local ticket file for the save commit's `Ticket:` line; `undefined` on `github`. */
function ticketFilePath(ticket: number): string | undefined {
  if (TRACKER !== "local") return undefined;
  const file = ticketFilesAt(queueRef()).find((f) => ticketNumber(f) === ticket);
  return file ? `${SCRATCH_ISSUES}/${file}` : undefined;
}

// ---------------------------------------------------------------------------
// Phases
// ---------------------------------------------------------------------------

/**
 * Lifecycle invariant 13: one session about the whole branch, on the review
 * branch cut new at `start`. `session` runs it and lands what may land; the
 * rest is saved as `owner`'s. Returns the copy, if there is one.
 */
async function onReviewBranch<T>(owner: BranchSession, start: string, session: () => Promise<T>): Promise<{ result: T; slot?: string }> {
  await clearReview(saveCtx, REVIEW_BRANCH);
  cutBranch(REVIEW_BRANCH, start);
  let result: T;
  try {
    result = await session();
  } catch (e) {
    try {
      await clearReview(saveCtx, REVIEW_BRANCH, owner, message(e));
    } catch (saveErr) {
      STATUS.attend(`   could not save the ${owner.session}'s work: ${message(saveErr)}`);
    }
    throw e;
  }
  return { result, slot: await clearReview(saveCtx, REVIEW_BRANCH, owner, "it ended with this work not landed") };
}

const rankingSchema = z.object({
  order: z.array(z.number()),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
});

/** Ranking is an optimisation, not a gate: a planner failure costs only creation order. */
async function runPlanner(workable: Ticket[]): Promise<Ticket[]> {
  if (workable.length <= 1) return workable;

  const fallback = (why: string): Ticket[] => {
    console.error(`   planner fell back to creation order: ${why}`);
    return workable;
  };

  let order: number[];
  try {
    const planner = () =>
      runPhase("planner", () =>
        runSession("planner", {
          ...phaseOpts({ branch: REVIEW_BRANCH, deps: false }),
          name: "planner",
          agent: agentFor("planner"),
          promptFile: promptPath("planner.md"),
          promptArgs: {
            SPEC_SLUG: slug,
            SPEC,
            WORKABLE: JSON.stringify(workable),
            DISCIPLINE,
          },
          completionSignal: COMPLETION_SIGNAL,
          output: Output.object({
            tag: "plan",
            schema: rankingSchema,
            maxRetries: 1,
          }),
        }),
      );
    const { result } = await onReviewBranch({ session: "planner" }, tipOf(BRANCH)!, planner);
    if (result.output.error) {
      return fallback(`${result.output.error.code}: ${result.output.error.message}`);
    }
    order = result.output.order;
  } catch (e) {
    // A fallback never absorbs a systemic fault.
    if (classify(e) === "systemic") throw new IncompleteError(`planner hit a systemic fault: ${message(e)}`);
    return fallback(message(e));
  }

  const offered = workable.map((t) => t.number).sort((a, b) => a - b);
  const returned = [...order].sort((a, b) => a - b);
  if (returned.length !== offered.length || returned.some((n, i) => n !== offered[i])) {
    return fallback("the ranking was not a permutation of the workable set");
  }
  return order.map((n) => workable.find((t) => t.number === n)!);
}

const outcomeSchema = z.object({
  result: z.enum(["closed", "bailed"]),
  reason: z.string(),
});

async function runImplementer(ticket: number, branch: string) {
  return runPhase(`implementer-${ticket}`, () =>
    runSession(`implementer-${ticket}`, {
      ...phaseOpts({ branch, deps: true }),
      name: `implementer-${ticket}`,
      agent: agentFor("implementer"),
      promptFile: promptPath("implementer.md"),
      promptArgs: {
        TICKET: String(ticket),
        SPEC_SLUG: slug,
        SPEC,
        TRACKER,
        BRANCH: branch,
        READY_FOR_AGENT: LABELS.readyForAgent,
        NEEDS_INFO: LABELS.needsInfo,
        DISCIPLINE,
        DISCLAIMER,
      },
      completionSignal: COMPLETION_SIGNAL,
      output: Output.object({
        tag: "outcome",
        schema: outcomeSchema,
        maxRetries: 1,
      }),
    }),
  );
}

/** A self-report of success is an input to this, not the answer. */
function implementerPostcondition(
  ticket: number,
  result: Awaited<ReturnType<typeof runImplementer>>,
  branch: string,
): string | undefined {
  if (result.output.result === "bailed") return `bailed out: ${result.output.reason}`;
  if (result.commits.length === 0) return "reported the ticket closed but committed nothing";
  if (result.preservedWorktreePath) {
    return `left uncommitted changes in ${result.preservedWorktreePath}`;
  }
  // On GitHub the loop closes the ticket itself, once the work is published.
  if (TRACKER === "github") return undefined;
  try {
    if (!ticketIsClosed(ticket, `refs/heads/${branch}`)) return "reported the ticket closed but it is still open";
  } catch (e) {
    return `could not confirm the ticket closed: ${message(e)}`;
  }
  return undefined;
}

async function runPrComposer(
  mode: "complete" | "partial",
  reason: string,
  frontier: Frontier,
  stuck: StuckBranch[],
): Promise<void> {
  // Every attempt: composing for a retargeted PR would open a second PR to the old base.
  try {
    lc.track();
  } catch (e) {
    // A lookup failure propagates, so withRetry can retry it.
    if (!(e instanceof PrMismatch)) throw e;
    console.error(`   Not composing: ${e.message}`);
    return;
  }
  const composer = () =>
    runPhase("pr-composer", () =>
      runSession("pr-composer", {
        ...phaseOpts({ branch: REVIEW_BRANCH, deps: false }),
        name: "pr-composer",
        agent: agentFor("prComposer"),
        promptFile: promptPath("pr-composer.md"),
        promptArgs: {
          SPEC_SLUG: slug,
          SPEC,
          TRACKER,
          BRANCH,
          BASE,
          MODE: mode,
          INCOMPLETE_REASON: reason,
          REMAINING: JSON.stringify(titlesOnly(frontier.remaining)),
          EXCLUDED: JSON.stringify(frontier.excluded),
          WIP_BRANCHES: JSON.stringify(stuck),
          DISCIPLINE,
        },
        completionSignal: COMPLETION_SIGNAL,
      }),
    );
  await onReviewBranch({ session: "composer" }, tipOf(BRANCH)!, composer);
}

const reviewOutcomeSchema = z.object({ kept: z.string() });

/**
 * The reviewer's `kept`, checked before any git call uses it: the full id of
 * the one commit it names, between the review's start and its branch's tip.
 * Undefined otherwise; throws when git cannot read a commit.
 */
function reviewPostcondition(kept: unknown, reviewStart: string): string | undefined {
  const id = typeof kept === "string" ? commitOf(".", kept) : undefined;
  return id && isAncestor(reviewStart, id) && isAncestor(id, `refs/heads/${REVIEW_BRANCH}`) ? id : undefined;
}

/**
 * Runs the reviewer once, on the review branch cut at reviewStart: the loop
 * lands its whole fixes up to the commit it reports and saves the rest, whose
 * copy it returns. Returns what the PR is missing, without starting a session,
 * when it is not ready for review; otherwise calls `began` first. `since`: the
 * since= argument; without it the review is full.
 */
async function runPrReviewer(pr: number, reviewStart: string, began: () => void, since?: string): Promise<{ slot?: string } | string> {
  const forkPoint = forkOf(reviewStart);
  // Every attempt: one that failed may have posted a verdict. Before the stall, so a refusal leaves the labels alone.
  const approval = since === undefined ? undefined : lc.approval(pr, forkPoint, reviewStart);
  if (typeof approval === "string") return `${approval}. Run a full review: ${rerun("review")}`;

  // Before anything else, so whatever stops this attempt leaves the PR stalled.
  const missing = lc.beginReview(pr, reviewStart, ASSIGNEE);
  STATUS.settle(PR_KEY); // nothing is missing now, or the reason says what is
  if (missing) return missing;
  began();

  const refusal = reviewRefusal();
  if (refusal) {
    STATUS.settle(refusal.warned);
    fail(`Cannot review PR #${pr}: ${refusal.problem}.\nFix that, then run the review on its own: ${rerun("review", since)}`);
  }

  const review = async (): Promise<void> => {
    let kept: string | undefined;
    try {
      const result = await runPhase("pr-reviewer", () =>
        runSession("pr-reviewer", {
          ...phaseOpts({ branch: REVIEW_BRANCH, deps: true }),
          name: "pr-reviewer",
          agent: agentFor("prReviewer"),
          promptFile: promptPath("pr-reviewer.md"),
          promptArgs: {
            SPEC_SLUG: slug,
            SPEC,
            TRACKER,
            BRANCH: REVIEW_BRANCH,
            BASE,
            FIXED_POINT: approval?.commit ?? forkPoint,
            FORK_POINT: forkPoint,
            APPROVED_VERDICT: approval?.verdict ?? "none",
            PR: String(pr),
            REVIEW_MARKER,
            DISCIPLINE,
            DISCLAIMER,
          },
          completionSignal: COMPLETION_SIGNAL,
          output: Output.object({ tag: "outcome", schema: reviewOutcomeSchema, maxRetries: 1 }),
        }),
      );
      kept = reviewPostcondition(result.output.kept, reviewStart);
    } catch (e) {
      // The review's own result only when no fault kept it from giving one.
      if (classify(e) !== "local" || !causes(e).some((c) => c instanceof StructuredOutputError)) throw e;
    }
    if (!kept) console.error("   nothing of the review lands: it reported no valid outcome");
    await bringLevel();
    if (kept && kept !== reviewStart && tipOf(BRANCH) === reviewStart && fastForwardShared(kept)) {
      console.error(`   review kept ${git(`rev-parse --short ${kept}`)} on ${BRANCH}`);
    }
  };
  return onReviewBranch({ session: "review", pr }, reviewStart, review);
}

/**
 * owner/name, lowercased: of the URL a `git remote get-url` call prints, or of
 * gh's own repository. A URL lookup fails without detail, since its error can
 * carry the URL and any credential in it.
 */
function ghRepo(getUrlArgs?: string): string {
  if (!getUrlArgs) return sh("gh repo view --json nameWithOwner --jq .nameWithOwner").toLowerCase();
  try {
    return sh(`gh repo view "$(git remote get-url ${getUrlArgs})" --json nameWithOwner --jq .nameWithOwner`).toLowerCase();
  } catch {
    throw new Error(`gh could not resolve the repository of git remote get-url ${getUrlArgs}; check it with: git ls-remote origin`);
  }
}

function lifecycleConfig(base: string): LifecycleConfig {
  return {
    branch: BRANCH,
    base,
    specLabel: SPEC_LABEL,
    stalled: LABELS.needsInfo,
    ready: LABELS.readyForHuman,
    marker: REVIEW_MARKER,
  };
}

/** The login the PR is handed to: the owner of the token that opened it. */
function tokenOwner(): string {
  try {
    return sh("gh api user --jq .login");
  } catch (e) {
    STATUS.attend(`   could not resolve who to hand the PR to: ${message(e)}`);
    return "";
  }
}

/** Every push of the shared branch but the level step's, and the closes it allows. */
async function publish(): Promise<void> {
  await withRetry("push", () => lc.publish());
  await closeLanded(false);
}

/** Reviews the PR, publishes the fixes, then hands it over or keeps it stalled. Returns what it lacks. */
async function reviewAndHandOver(pr: number, since?: string): Promise<string | undefined> {
  // Pinned across retries, so a branch that moves between attempts is caught.
  const reviewStart = tipOf(BRANCH)!;
  let began = false;
  // A try that failed once its review began may have approved all there is.
  const review = await withRetry<{ slot?: string } | string>("pr-reviewer", () => (began && awaitsHandOver() ? {} : runPrReviewer(pr, reviewStart, () => (began = true), since)));
  if (typeof review === "string") return `Not reviewing: ${review}`;
  if (since) console.error(`   To review again since the last approval: ${rerun("review", since)}`);
  await publish();
  return handOver(pr, review.slot === undefined);
}

/**
 * Hands the PR over at the shared branch's tip, or keeps it stalled. Returns
 * what it lacks. `settled`: a review just left nothing over, so once its
 * approval is current the earlier copies go (lifecycle invariant 10).
 */
async function handOver(pr: number, settled = false): Promise<string | undefined> {
  STATUS.settle(PR_KEY); // as when a review begins
  const missing = await withRetry("hand over", () => {
    const tip = tipOf(BRANCH)!;
    if (settled && lc.current(pr, forkOf(tip), tip)) dropReviewCopies(saveCtx);
    return lc.handOver(pr, forkOf(tip), tip, ASSIGNEE);
  });
  if (!missing) {
    STATUS.say(`Handed PR #${pr} to ${ASSIGNEE ? `@${ASSIGNEE}` : LABELS.readyForHuman}.`, (s) => {
      s.handed = true;
    });
  }
  return missing;
}

/**
 * Opens or refreshes the PR, and reviews it when the queue drained, unless it
 * is only still to be handed over. A partial run uses the queue read its stop
 * was decided on, less the tickets closed since.
 */
async function finalize(
  mode: "complete" | "partial",
  read: Frontier,
  reason = "",
): Promise<void> {
  await bringLevel();
  const work = hasWork();
  // Before publishStuck, which deletes a closed ticket's copies: its work must be published by then.
  if (work) await publish();
  const stuck = await publishStuck();
  if (!work) {
    const none = `   no PR to open: ${BRANCH} has no commits origin/${BASE} lacks`;
    if (mode === "complete") STATUS.say(none, undefined, { reason: true });
    else console.error(none);
    return;
  }
  const reviewed = mode === "complete" && (await withRetry("read the PR", () => awaitsHandOver()));
  const open = ({ number }: { number: number }): boolean => !STATUS.status.tickets.closed.includes(number);
  const frontier = { ...read, remaining: read.remaining.filter(open), excluded: read.excluded.filter(open) };
  if (!reviewed) await withRetry("pr-composer", () => runPrComposer(mode, reason, frontier, stuck));

  // Every PR lands stalled; only a current approval promotes it, so a run that
  // dies anywhere still leaves an accurate signal.
  const failure = await withRetry("complete the PR", () => lc.adopt(ASSIGNEE));
  const pr = lc.pr;
  if (pr === undefined && mode === "complete") return STATUS.say(`   ${failure}`, undefined, { reason: true });
  if (failure) STATUS.attend(`   ${failure}`, PR_KEY);
  else STATUS.settle(PR_KEY);
  if (pr === undefined) return;

  if (mode === "partial") {
    const left = lc.stalled(pr) ? `left at \`${LABELS.needsInfo}\`` : `could not be confirmed at \`${LABELS.needsInfo}\``;
    STATUS.say(`Stopped early. PR #${pr} ${left}.`);
    return;
  }
  const missing = await (reviewed ? handOver(pr) : reviewAndHandOver(pr));
  if (missing) STATUS.say(`   ${missing}`, undefined, { reason: true });
}

/** Publishes each stuck ticket's latest attempt and deletes each closed ticket's copies; returns where each stuck one is, for the PR. */
async function publishStuck(): Promise<StuckBranch[]> {
  const copies = await publishStuckBranches(saveCtx, knownClosed, (ticket) => landed.has(ticket), withRetry);
  const stuck = withTried(copies, [...triedHere].filter((ticket) => !readsClosed(ticket)));
  setStuck(stuck);
  return stuck;
}

// ---------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------

/** How a try at a ticket ended. `faulted`: what stopped its session, a service's fault or a broken contract, says nothing of the ticket. */
type Tried = { end: "landed"; output: z.infer<typeof outcomeSchema> } | { end: "failed"; why: string; handedBack: boolean } | { end: "faulted"; fault: unknown };

/**
 * Lifecycle invariant 13: one try at a ticket, on the ticket's own branch cut
 * new, for `auto` and `implement` alike. Landing ends it, and leaves its branch
 * (invariant 9); any other end saves its work first. Throws when the run cannot
 * go on: the work cannot be saved, or the loop's own next step fails.
 */
async function tryTicket({ number: ticket, title }: Ticket, attempt: number, tries: number): Promise<Tried> {
  const branch = ticketBranch(BRANCH, ticket);
  STATUS.say(`→ ticket ${ticket} (attempt ${attempt}/${tries}): ${title}`, (s) => {
    s.current = { ticket, attempt };
  });
  await clearTicketBranch(ticket);
  cutBranch(branch, tipOf(BRANCH)!);
  triedHere.add(ticket);

  const done = (): void => STATUS.update((s) => void (s.current = null));
  const save = async (reason: string): Promise<void> => {
    await saveBailOut(saveCtx, branch, { ticket }, { reason, attempt, tries, ticketFile: ticketFilePath(ticket) });
    recordStuck();
    done();
  };
  /** Where the run stops anyway: a failed save is reported, and what stopped it stays the reason. */
  const saveStopped = (e: unknown): Promise<void> =>
    save(message(e)).catch((saveErr) => {
      STATUS.attend(`   could not save ticket ${ticket}: ${message(saveErr)}`);
      recordStuck();
    });
  const failed = async (why: string, handedBack = false): Promise<Tried> => {
    await save(why);
    return { end: "failed", why, handedBack };
  };

  let result: Awaited<ReturnType<typeof runImplementer>>;
  try {
    result = await runImplementer(ticket, branch);
  } catch (fault) {
    const kind = classify(fault);
    if (kind === "local") return failed(message(fault));
    await (kind === "systemic" ? saveStopped(fault) : save(message(fault)));
    return { end: "faulted", fault };
  }
  const why = implementerPostcondition(ticket, result, branch);
  if (why) return failed(why, result.output.result === "bailed");

  let at: number | undefined;
  try {
    await bringLevel();
    const now = Date.now();
    if (fastForwardShared(`refs/heads/${branch}`)) at = now;
  } catch (e) {
    await saveStopped(e);
    throw e;
  }
  // Someone committed to the shared branch meanwhile, and nobody tested the two together.
  if (at === undefined) return failed(`${BRANCH} moved while it was being built`);
  landed.set(ticket, { at });
  triedHere.delete(ticket);
  await publish();
  done();
  return { end: "landed", output: result.output };
}

type Issue = { closed: boolean; labels: string[] };

function readIssue(ticket: number): Issue {
  try {
    const issue = JSON.parse(sh(`gh api repos/{owner}/{repo}/issues/${ticket}`)) as { state: string; labels?: { name: string }[] };
    return { closed: issue.state === "closed", labels: (issue.labels ?? []).map((l) => l.name) };
  } catch (e) {
    throw new Error(`could not read the issue: ${explain(e)}`);
  }
}

/** Whether the issue was reopened at `at` (ms) or later. GitHub's times are whole seconds. */
function reopenedSince(ticket: number, at: number): boolean {
  const reopened = '.[] | select(.event == "reopened") | .created_at';
  try {
    return sh(`gh api --paginate ${quote(`repos/{owner}/{repo}/issues/${ticket}/events?per_page=100`)} --jq ${quote(reopened)}`)
      .split("\n")
      .filter(Boolean)
      .some((time) => Date.parse(time) >= Math.floor(at / 1000) * 1000);
  } catch (e) {
    throw new Error(`could not read the issue's history: ${explain(e)}`);
  }
}

/**
 * When an earlier run landed a ticket whose own branch is still here, in ms, or
 * undefined when it did not: that branch has commits made after it was cut,
 * `shared` contains them, and the shared branch's reflog says when it moved
 * there. A ticket's branch goes only once its issue is closed (finishTicket).
 */
function landedAt(ticket: number, shared: string): number | undefined {
  const own = ticketBranch(BRANCH, ticket);
  const tip = tipOf(own)!;
  const cut = git(`log -g --format=%H ${quote(`refs/heads/${own}`)} --`).split("\n").at(-1);
  if (!cut || cut === tip || !isAncestor(tip, shared)) return undefined;
  const moves = git(`log -g --date=unix --format='%H %gd' ${quote(SHARED_REF)} --`).split("\n").filter((move) => move.startsWith(tip));
  const seconds = moves.at(-1)?.match(/@\{(\d+)\}$/)?.[1];
  return seconds === undefined ? undefined : Number(seconds) * 1000;
}

/** Closes the tickets whose work is published, whichever push that took; `again`: also those a close failed for. */
async function closeLanded(again: boolean): Promise<void> {
  for (const [ticket, { failed }] of landed) if (again || failed === undefined) await closeTicket(ticket);
}

/**
 * Lifecycle invariant 9: the one place that closes issues, only for work already
 * published. It goes by what it reads: a close whose response was lost worked,
 * and an issue reopened since the work landed is an open ticket again. A failure
 * is reported, unless every later step would hit it too. A local ticket's work
 * and its status are published together, so nothing is left to close.
 */
async function closeTicket(ticket: number): Promise<void> {
  const work = landed.get(ticket)!;
  if (TRACKER === "local") {
    landed.delete(ticket);
    if (ticketIsClosed(ticket, SHARED_REF)) await finishTicket(ticket);
    return;
  }
  let issue: Issue | undefined;
  try {
    issue = await withRetry(`close ticket ${ticket}`, () => {
      const before = readIssue(ticket);
      if (before.closed) return before;
      if (reopenedSince(ticket, work.at)) return undefined;
      try {
        sh(`gh issue close ${ticket}`);
      } catch (e) {
        if (!closedAfterAll(ticket)) throw e;
      }
      return before;
    });
  } catch (e) {
    work.failed = explain(e);
    if (e instanceof IncompleteError) throw e;
    STATUS.attend(`   ${closeFailed(ticket, work.failed)}`, ticketKey(ticket));
    return;
  }
  landed.delete(ticket);
  if (!issue) {
    console.error(`   ticket ${ticket} was reopened after its work landed; it is an open ticket again`);
    return;
  }
  closedHere.set(ticket, Date.now());
  await finishTicket(ticket);
  if (!issue.labels.includes(LABELS.readyForAgent)) return;
  try {
    await withRetry(`label ticket ${ticket}`, () => sh(`gh issue edit ${ticket} --remove-label ${quote(LABELS.readyForAgent)}`));
  } catch (e) {
    STATUS.attend(`   ticket ${ticket} is closed, but its ${LABELS.readyForAgent} label could not be removed: ${explain(e)}`);
  }
}

function closedAfterAll(ticket: number): boolean {
  try {
    return readIssue(ticket).closed;
  } catch {
    return false;
  }
}

/** A ticket counts as closed: it leaves `remaining` as it joins `closed`, and its own branch goes. */
async function finishTicket(ticket: number): Promise<void> {
  STATUS.settle(ticketKey(ticket));
  STATUS.say(`✓ ticket ${ticket} closed`, (s) => {
    if (s.current?.ticket === ticket) s.current = null;
    s.tickets.closed.push(ticket);
    s.tickets.remaining = s.tickets.remaining?.filter((n) => n !== ticket) ?? null;
  });
  try {
    await clearTicketBranch(ticket);
  } catch (e) {
    STATUS.attend(`   kept ${ticketBranch(BRANCH, ticket)}: ticket ${ticket} is closed, but ${message(e)}`);
  }
  recordStuck();
}

/** Counts the tickets by why they are left, so the partial PR points a human at each. */
function noneWorkableReason(frontier: Frontier): string {
  const left = frontier.remaining.map(({ number }) => ({ number, kind: whyLeft(number, frontier)?.kind }));
  const part = (what: string, ...kinds: (WhyLeft["kind"] | undefined)[]): string[] => {
    const tickets = left.filter(({ kind }) => kinds.includes(kind)).map(({ number }) => number);
    return tickets.length > 0 ? [`${tickets.length} ${what} (${tickets.join(", ")})`] : [];
  };
  const parts = [
    ...part("built but not closed", "unclosed"),
    ...part("handed back", "handed back"),
    ...part(`skipped after ${LIMITS.ticketTries} attempts`, "out of tries"),
    ...part("blocked, unreadable or not agent-ready", "unreadable", undefined),
  ];
  return `${frontier.remaining.length} ticket(s) remain, none workable: ${parts.join("; ")}. Left for a human.`;
}

const didNotClose = (ticket: number, why: string): string => `   ticket ${ticket} did not close: ${why}`;

async function auto(): Promise<void> {
  const startedAt = Date.now();
  const tries = new Map<number, number>();
  let consecutiveFailures = 0;
  let faults = 0; // in a row
  let finalized = false;
  let frontier = await withRetry("frontier", computeFrontier);
  if (frontier.remaining.length === 0) {
    const nothing = await launchStep("read the PR", () => nothingToDo(tipOf(BRANCH)));
    if (nothing) refuseStart(nothing);
  }
  if (frontier.workable.length > 0 || hasWork()) ensureSharedBranch();

  try {
    for (let i = 0; ; i++) {
      const step = await bringLevel();
      if (i > 0 || step === "fetch") {
        await closeLanded(true);
        frontier = await withRetry("frontier", computeFrontier);
      }

      if (frontier.workable.length === 0) {
        if (frontier.remaining.length === 0) {
          STATUS.say("Queue drained.");
          finalized = true;
          await finalize("complete", frontier);
          return;
        }
        throw new IncompleteError(noneWorkableReason(frontier));
      }
      const limit = limitReached(i, Date.now() - startedAt);
      if (limit) throw new IncompleteError(limit);

      const ticket = (await runPlanner(frontier.workable))[0]!;

      const attempt = (tries.get(ticket.number) ?? 0) + 1;
      const tried = await tryTicket(ticket, attempt, LIMITS.ticketTries);
      if (tried.end === "faulted") {
        // Then the queue decides again: the ticket may be handed back, closed or blocked by now.
        await waitOut(`implementer-${ticket.number}`, tried.fault, ++faults);
        continue;
      }
      faults = 0;
      if (tried.end === "landed") {
        consecutiveFailures = 0;
        continue;
      }

      STATUS.say(didNotClose(ticket.number, tried.why));
      tries.set(ticket.number, attempt);
      consecutiveFailures++;
      if (tried.handedBack) skipped.set(ticket.number, "handed back");
      else if (attempt >= LIMITS.ticketTries) skipped.set(ticket.number, "out of tries");
      noteTickets(frontier);
      if (consecutiveFailures >= LIMITS.consecutiveFailures) {
        throw new IncompleteError(
          `${consecutiveFailures} attempts in a row failed to close: ` +
            `the environment is likely broken, not the tickets`,
        );
      }
    }
  } catch (e) {
    report(e);
    if (!finalized) {
      try {
        await finalize("partial", frontier, message(e));
      } catch (finalizeError) {
        STATUS.attend(`Could not file the partial PR: ${message(finalizeError)}`);
      }
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

/** This repo's actual label strings; a missing map would enumerate zero tickets and "drain". */
function resolveLabels(): {
  readyForAgent: string;
  readyForHuman: string;
  needsInfo: string;
  wontfix: string;
} {
  if (!existsSync(TRIAGE_DOC)) {
    fail(
      `${TRIAGE_DOC} not found; the loop cannot tell which labels this repo uses.\n` +
        `Run /setup-repo-skills in this repo first.`,
    );
  }
  const doc = readFileSync(TRIAGE_DOC, "utf8");
  const lookup = (role: string): string => {
    const actual = doc
      .match(new RegExp(`^\\|\\s*\`${role}\`\\s*\\|\\s*\`([^\`]+)\`\\s*\\|`, "m"))?.[1]
      ?.trim();
    return actual ?? fail(`${TRIAGE_DOC} does not map the ${role} role.`);
  };
  return {
    readyForAgent: lookup("ready-for-agent"),
    readyForHuman: lookup("ready-for-human"),
    needsInfo: lookup("needs-info"),
    wontfix: lookup("wontfix"),
  };
}

/**
 * Credentials come from the main worktree's `.to-done/secrets` only: an agent launching this skill
 * cannot see the human's exported env, so a fallback would work unevenly. The
 * registry declares which keys are read (tools.mts).
 */
function readSecrets(): Record<string, string> {
  if (!existsSync(SECRETS_FILE)) {
    fail(
      `${SECRETS_FILE} not found. Copy the template and fill it in:\n` +
        `  mkdir -p ${word(path.dirname(SECRETS_FILE))}\n` +
        `  cp ${word(path.join(SKILL_DIR, "secrets.example"))} ${word(SECRETS_FILE)}\n` +
        `  chmod 600 ${word(SECRETS_FILE)}\n` +
        `It must stay gitignored; .to-done/.gitignore is where that rule belongs.`,
    );
  }
  const secrets = parseEnvFile(SECRETS_FILE, (line) => STATUS.attend(line));
  const unread = Object.keys(secrets).filter((k) => !registry.declaredSecrets.includes(k));
  if (unread.length > 0) {
    STATUS.attend(`Warning: ${SECRETS_FILE} sets ${unread.join(", ")}, which the loop does not read. Delete them.`);
  }
  return secrets;
}

// Declarations, not consts: preflight() runs at module scope, past a const's TDZ.

/** Where every probe script runs, with the agent env's names passed to a sandbox by name only. */
function probeWhere() {
  return { target: TARGET, run: RUN_DIR, imageName: IMAGE_NAME, envNames: Object.keys(AGENT_ENV) };
}

/** Runs the probes an environment serves; each result judged by its own probe. */
function runProbes(environment: ProbeEnvironment, probes: Probe[]): { probe: Probe; status: number; line: string; problem?: string }[] {
  const ran = probes.filter((p) => p.roles.some((r) => environment.roles.includes(r)));
  const results = readProbes(runProbeScript(environment, probeScript(ran, environment.roles), probeWhere()));
  return ran.map((probe) => {
    const { status, line } = results.get(probe.id) ?? { status: 127, line: "the probe reported nothing" };
    return { probe, status, line, problem: probe.fails(status, line, environment.label) };
  });
}

function reviewOnly(p: Probe): boolean {
  return p.roles.every((r) => r === "review");
}

/**
 * Startup step 5: what every phase needs refuses the start; what only the
 * review needs warns, and the review refuses without it.
 */
function preflight(): void {
  const refusals: string[] = [];
  const probes = registry.probes(PROBE_INPUTS);
  for (const environment of probeEnvironments(RUNTIME_NAME)) {
    const tools: string[] = [];
    for (const { probe, status, line, problem } of runProbes(environment, probes)) {
      if (problem && reviewOnly(probe)) STATUS.attend(`Warning: ${problem}.\n  The review phase will refuse to start.`, `review probe ${probe.id}`);
      else if (problem) refusals.push(problem);
      if (probe.read === "version") {
        tools.push(`${probe.id} ${problem && reviewOnly(probe) ? "unusable" : (line.match(/\d+\.\d+(\.\d+)?/)?.[0] ?? "?")}`);
      }
      if (probe.read === "abi" && status === 0) {
        tools.push(`node ABI ${line}`);
        warnIfAbiDiffers(line, environment);
      }
    }
    console.error(`Tools (${environment.label}): ${tools.join("  ")}`);
  }
  refuseAll(refusals);
}

/**
 * The host `node_modules` is copied into the implementer's and the reviewer's
 * worktrees, so a native addon built against the host's Node ABI loads under the
 * runtime's and surfaces as the repo's own suite throwing from a package no
 * ticket touched.
 */
function warnIfAbiDiffers(abi: string, environment: ProbeEnvironment): void {
  if (!existsSync(path.resolve("node_modules")) || abi === process.versions.modules) return;
  STATUS.attend(
    `Warning: this host builds native modules for Node ABI ${process.versions.modules}; ` +
      `${environment.label} runs ABI ${abi}.\n` +
      `  node_modules is copied from here for the implementer and the reviewer, so any dependency\n` +
      `  with an ABI-bound binary will fail to load in their sessions. N-API packages are unaffected.\n` +
      `  Rebuild the ones that are not, from TO_DONE_SETUP: \`pnpm rebuild <pkg>\`.`,
  );
}

/** Before the review: its probes again, then every review credential the run bound, re-checked. `warned`: the key of the entry startup warned under. */
function reviewRefusal(): { problem: string; warned: string } | undefined {
  const environment = probeEnvironments(RUNTIME_NAME).find((e) => e.roles.includes("review"))!;
  const review = registry.probes(PROBE_INPUTS).filter((p) => p.roles.includes("review"));
  const probed = runProbes({ ...environment, roles: ["review"] }, review).find((r) => r.problem);
  if (probed) return { problem: probed.problem!, warned: `review probe ${probed.probe.id}` };
  for (const tool of registry.tools) {
    if (!tool.roles.includes("review")) continue;
    const problem = BINDINGS.get(tool.name)!.revalidate();
    if (problem) return { problem, warned: `review binding ${tool.name}` };
  }
  return undefined;
}

/** Docker tag for the repo the loop was launched against. */
function repoTag(): string {
  let root: string;
  try {
    root = sh("git rev-parse --show-toplevel");
  } catch {
    root = process.cwd();
  }
  return path
    .basename(root)
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "-");
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

/** The keyword arguments: `<key>=<value>` anywhere on the command line. */
type Keyword = "base" | "since" | "runtime" | "skills" | "run";

/**
 * Fails at once only on what locates the run directory (run= when given, else
 * the slug); any other problem is returned as `usage`, refused once the run's
 * status is attached.
 */
function parseArgs(all: string[]): {
  slug: string;
  phase: string;
  phaseArg?: string;
  force: boolean;
  background: boolean;
  keywords: Partial<Record<Keyword, string>>;
  usage?: string;
} {
  // Inside: parseArgs runs at module scope, past a const's TDZ.
  const KEYWORDS: Keyword[] = ["base", "since", "runtime", "skills", "run"];
  const keywords: Partial<Record<Keyword, string>> = {};
  const problems: string[] = [];
  const isKeyword = (a: string) => KEYWORDS.some((k) => a.startsWith(`${k}=`));
  for (const key of KEYWORDS) {
    const given = all.filter((a) => a.startsWith(`${key}=`)).map((a) => a.slice(key.length + 1));
    const problem =
      given.length > 1 ? `${key}= given more than once\n${USAGE}` : given[0] === "" ? `${key}= needs a value\n${USAGE}` : undefined;
    if (problem && key === "run") fail(problem);
    if (problem) problems.push(problem);
    else if (given[0] !== undefined) keywords[key] = given[0];
  }
  const argv = all.filter((a) => !a.startsWith("--") && !isKeyword(a));
  const [slug = "", phase = "auto", phaseArg] = argv;
  const slugProblem =
    !slug || slug.startsWith("-")
      ? USAGE
      : !isSlug(slug)
        ? `Refusing to start: ${slug} is not a spec slug; use lowercase letters, digits and single hyphens (it names the spec's branches).`
        : undefined;
  // The slug locates the run directory only when run= does not.
  if (slugProblem && keywords.run === undefined) fail(slugProblem);
  if (slugProblem) problems.push(slugProblem);

  if (keywords.runtime !== undefined && !(RUNTIME_NAMES as string[]).includes(keywords.runtime)) {
    problems.push(`runtime= must be one of ${RUNTIME_NAMES.join(", ")}\n${USAGE}`);
  }
  const force = all.includes("--force");
  const background = all.includes("--background");
  const unknown = all.filter((a) => a.startsWith("--") && a !== "--force" && a !== "--background");
  if (unknown.length > 0) problems.push(`Unknown option: ${unknown[0]}\n${USAGE}`);
  if (background && keywords.run !== undefined) problems.push(`--background goes without run=: run= means the caller launched the loop\n${USAGE}`);
  if (!["auto", "plan", "implement", "pr", "review"].includes(phase)) {
    problems.push(`Unknown phase: ${phase}\n${USAGE}`);
  }
  if (keywords.since !== undefined && keywords.since !== "approved") problems.push(`since= must be approved\n${USAGE}`);
  else if (keywords.since !== undefined && phase !== "review") problems.push(`since=approved goes with the review phase only\n${USAGE}`);
  if (phase === "implement" && !Number.isFinite(Number(phaseArg))) {
    problems.push("Usage: loop.mts <slug> implement <ticket>");
  }
  return { slug, phase, phaseArg, force, background, keywords, usage: problems[0] };
}

// Declarations, not consts: resolveLaunchBase() runs at module scope, past a const's TDZ.
function gitOrUndefined(args: string): string | undefined {
  try {
    return git(args) || undefined;
  } catch {
    return undefined;
  }
}

/** Read once at startup: switching the checkout mid-run changes nothing. `unpushed`: why the shared branch cannot be cut from origin/<base>, which only a cut refuses for. */
function resolveLaunchBase(): { base: string; pr?: number; repo: string; unpushed?: string } {
  // One repository: gh targets it, and origin fetches from it and pushes to it,
  // so the PR's head and base live in the repository the loop reads.
  let target = "";
  let fetched = "";
  let pushed = "";
  try {
    target = ghRepo();
    fetched = ghRepo("origin");
    pushed = ghRepo("--push origin");
  } catch (e) {
    fail(`Could not resolve the GitHub repository: ${message(e)}`);
  }
  if (target !== fetched) {
    fail(`Refusing to start: gh targets ${target} but origin fetches from ${fetched}; run gh repo set-default ${fetched}.`);
  }
  if (pushed !== fetched) {
    fail(`Refusing to start: origin pushes to ${pushed} but fetches from ${fetched}; the loop works in one repository.`);
  }
  let pr: { number: number; baseRefName: string } | undefined;
  try {
    // Base-free: listing the branch's PRs does not depend on the base being resolved.
    pr = new Lifecycle(shellHost(lifecycleConfig(""), () => 0, fetched, attend), lifecycleConfig("")).find();
  } catch (e) {
    fail(`Could not check for an open pull request: ${message(e)}`);
  }
  const resolved = resolveBase({
    explicit: explicitBase,
    stored: gitOrUndefined(`config --get ${BASE_KEY}`),
    pr: pr && { number: pr.number, base: pr.baseRefName },
    head: gitOrUndefined("symbolic-ref --short -q HEAD"),
  });
  if ("refusal" in resolved) return fail(`Refusing to start: ${resolved.refusal}`);

  const { base, source } = resolved;
  try {
    git(`check-ref-format ${quote(`refs/heads/${base}`)}`);
  } catch {
    fail(`Refusing to start: ${base} is not a valid branch name.`);
  }
  // Fresh, with an explicit refspec: neither a stale cache nor a narrowed fetch config decides.
  try {
    // --no-tags: a fetched tag must not take a name the spec's branches own.
    git(`fetch --quiet --no-tags origin ${quote(`+refs/heads/${base}:refs/remotes/origin/${base}`)}`);
  } catch (e) {
    fail(`Refusing to start: could not fetch origin/${base}: ${message(e)}`);
  }
  const local = gitOrUndefined(`rev-parse --verify --quiet ${quote(`refs/heads/${base}`)}`);
  const origin = gitOrUndefined(`rev-parse --verify --quiet ${quote(`refs/remotes/origin/${base}`)}`);
  const cmp = compareToOrigin({
    local,
    origin,
    localInOrigin: !!local && !!origin && isAncestor(local, origin),
    originInLocal: !!local && !!origin && isAncestor(origin, local),
  });
  const unpushed = baseRefusal(base, cmp);
  if (unpushed && cmp === "absent") fail(`Refusing to start: ${unpushed}`);

  console.error(`Base: ${base} (${source})`);
  return { base, pr: pr?.number, repo: fetched, unpushed };
}

async function main(): Promise<void> {
  if (phase !== "plan") await launch();
  switch (phase) {
    case "auto":
      return auto();

    case "plan": {
      const { frontier, warnings } = await inspectLaunch();
      const { workable, remaining, excluded } = frontier;
      // The planner reads the shared branch as it is here, on the review branch cut new, and inspection moves nothing that exists.
      const unranked =
        launchAt === undefined
          ? `${BRANCH} does not exist yet, and the first launch cuts it`
          : tipOf(BRANCH) !== launchAt
            ? `${BRANCH} here is not at the commit a launch would work from`
            : branchExists(REVIEW_BRANCH)
              ? `${REVIEW_BRANCH} is left from an interrupted session, and ranking would move it`
              : undefined;
      if (workable.length > 0 && unranked) warnings.push(`workable is in creation order: ${unranked}`);
      const ranked = unranked ? workable : await runPlanner(workable);
      console.log(JSON.stringify({ base: BASE, workable: titlesOnly(ranked), remaining: titlesOnly(remaining), excluded, warnings }, null, 2));
      return;
    }

    case "implement": {
      const ticket = Number(phaseArg);
      // The launch may have found it landed, with only the close left to do.
      if (STATUS.status.tickets.closed.includes(ticket)) {
        console.log(JSON.stringify({ result: "closed", reason: "its work had already landed" }, null, 2));
        return;
      }
      stopIfUnclosed(ticket);
      const closed = await implement(ticket).finally(retryPr);
      if (!closed) process.exit(2);
      return;
    }

    case "pr": {
      const frontier = await withRetry("frontier", computeFrontier);
      if (!hasWork()) return refuseStart(`${BRANCH} has no commits origin/${BASE} lacks, so there is no PR to open.`);
      const mode = frontier.remaining.length === 0 ? "complete" : "partial";
      ensureSharedBranch();
      await bringLevel();
      // Every PR this phase leaves is stalled: only handOver marks one ready.
      await publish();
      const stuck = await publishStuck();
      await withRetry("pr-composer", () => runPrComposer(mode, mode === "partial" ? "run by hand" : "", frontier, stuck));
      const failure = await withRetry("complete the PR", () => lc.adopt(ASSIGNEE));
      STATUS.settle(PR_KEY); // set now, or the reason says what is missing
      if (failure) fail(failure);
      return;
    }

    case "review": {
      const pr = lc.pr;
      if (pr === undefined) return fail(`No open pull request for ${BRANCH}.`);
      await withRetry("frontier", computeFrontier);
      storeBase();
      // Without since=, the user asks for a review whatever the PR has.
      const reviewed = keywords.since !== undefined && (await withRetry("read the PR", () => awaitsHandOver()));
      const missing = reviewed ? await handOver(pr) : await reviewAndHandOver(pr, keywords.since);
      if (missing) fail(missing);
      return;
    }
  }
}

/** Tries one ticket until a try ends without a service's fault, each time from the queue as it then is. False when it did not close, which the reason then says. */
async function implement(ticket: number): Promise<boolean> {
  for (let faults = 0; ; ) {
    // The one dispatch rule, named or picked: only a workable ticket of this queue.
    const frontier = await withRetry("frontier", computeFrontier);
    const named = frontier.workable.find((t) => t.number === ticket);
    if (!named) {
      const excluded = frontier.excluded.find((t) => t.number === ticket);
      const why = excluded
        ? excluded.reason
        : frontier.remaining.some((t) => t.number === ticket)
          ? "it is not agent-ready, or an open ticket blocks it"
          : `it is not an open ticket in the ${slug} queue`;
      const refusal = `ticket ${ticket} is not workable: ${why}.`;
      if (excluded || faults > 0) STATUS.settle(ticketKey(ticket)); // the reason says it
      if (faults === 0) return refuseStart(refusal);
      STATUS.say(`   ${whyLeft(ticket, frontier)?.line ?? refusal}`, undefined, { reason: true });
      return false;
    }
    ensureSharedBranch();
    await bringLevel();
    const tried = await tryTicket(named, 1, 1);
    if (tried.end === "faulted") {
      // A broken contract is this phase's own failure, not what ends a run early.
      if (!isServiceFault(tried.fault)) throw tried.fault;
      await waitOut(`implementer-${ticket}`, tried.fault, ++faults);
      continue;
    }
    if (tried.end === "failed") {
      STATUS.say(didNotClose(ticket, tried.why), undefined, { reason: true });
      if (tried.handedBack) skipped.set(ticket, "handed back");
      noteTickets(frontier);
      return false;
    }
    stopIfUnclosed(ticket);
    if (!STATUS.status.tickets.closed.includes(ticket)) {
      throw new IncompleteError(`ticket ${ticket} was reopened after its work landed, so it stays open; relaunch to build it again`);
    }
    console.log(JSON.stringify(tried.output, null, 2));
    return true;
  }
}

/** `implement` was asked for this one ticket, so its failed close is the reason, not attention. */
function stopIfUnclosed(ticket: number): void {
  const failed = landed.get(ticket)?.failed;
  if (failed === undefined) return;
  STATUS.settle(ticketKey(ticket));
  throw new IncompleteError(closeFailed(ticket, failed));
}

/** At the end of a phase that opens no PR: tries again to set what the launch could not. */
async function retryPr(): Promise<void> {
  if (!prIncomplete) return;
  try {
    await withRetry("complete the PR", completePr);
  } catch {
    // The launch's entry stands.
  }
}

await main();
