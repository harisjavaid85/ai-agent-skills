import {
  run,
  Output,
  StructuredOutputError,
  type AgentProvider,
  type OutputObjectDefinition,
  type RunOptions,
  type RunResult,
} from "@ai-hero/sandcastle";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { commitOf, git, message, quote, sh, word } from "./git.mts";
import { causes, classify, ContractError, IncompleteError, Refusal } from "./failures.mts";
import { branchExists, commitOnto, isSlug, namespaceTags, reviewBranch, ticketBranch, ticketBranches } from "./branches.mts";
import { clearReview, clearTicket, dropReviewCopies, publishStuckBranches, saveBailOut, type Save, type SaveCtx } from "./save.mts";
import { baseRefusal, compareToOrigin, resolveBase } from "./base.mts";
import { blockFor, Lifecycle, PrMismatch, SETTLE_MS, SETTLE_STEP_MS, shellHost, STILL_OPEN, type Attempt, type Config as LifecycleConfig } from "./lifecycle.mts";
import { RunStatus } from "./status.mts";
import { ticketNumber, ticketsIn, ticketStatus } from "./ticket-file.mts";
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

// Up here, like fail: every milestone and the exit go through it (status.mts).
const STATUS = new RunStatus(process.pid);
process.on("exit", (code) => STATUS.end(code));

// Up here: the agent table below validates at module scope, past its const's TDZ.
const fail = (reason: string): never => {
  STATUS.say(reason, undefined, { reason: true });
  process.exit(2);
};
const refuse = (e: unknown): never => {
  if (e instanceof Refusal) return fail(`Refusing to start: ${e.message}`);
  throw e;
};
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
  STATUS.say(e instanceof IncompleteError ? `Incomplete: ${e.message}` : message(e), undefined, { reason: true });
};
// The one failure boundary: whatever throws, at module scope or in main(),
// exits here with its reason recorded. An incomplete run exits 1, any other 2.
process.on("uncaughtException", (e) => {
  report(e);
  if (e instanceof IncompleteError) process.exit(1);
  if (e instanceof Error && e.stack) console.error(e.stack);
  process.exit(2);
});
const refuseAll = (items: string[]): void => {
  if (items.length === 1) fail(`Refusing to start: ${items[0]}`);
  if (items.length > 1) fail(`Refusing to start:\n${items.map((i) => `   - ${i}`).join("\n")}`);
};

const USAGE =
  "Usage: loop.mts <slug> [auto | plan | implement <ticket> | pr | review [since=approved]] [base=<branch>] [runtime=host|sandbox] [skills=<ref>|worktree] [--force] [run=<dir>]";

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

const { slug, phase, phaseArg, force, keywords, usage } = parseArgs(process.argv.slice(2));
const explicitBase = keywords.base;

const RUN_DIR = keywords.run !== undefined ? path.resolve(keywords.run) : runDirFor(TARGET, slug, process.pid, new Date());
const LOG_DIR = path.join(RUN_DIR, "logs");
// First, so every later exit, a refusal included, leaves its outcome in the run directory.
try {
  if (keywords.run !== undefined) adoptRun(runsDir(TARGET), RUN_DIR);
  else createRun(RUN_DIR);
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
  parseEnvFile(path.resolve(".to-done", "config")),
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

const LIMITS = {
  outerIter: 50, // tickets, not planning rounds
  wallTimeMs: 6 * 60 * 60 * 1000,
  ticketTries: 3, // the third dispatch forces a bail-out
  consecutiveFailures: 4, // circuit breaker; any closed ticket resets it
  transientRetries: 3, // per phase, on top of the ticket-level retry
  retryBaseMs: 30_000, // doubles each attempt
  plannerMaxIter: 1,
  implementerMaxIter: 1,
  prComposerMaxIter: 1,
  reviewerMaxIter: 1,
  implementerIdleSeconds: 1200,
};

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
};

const EMPTY_FRONTIER: Frontier = { workable: [], remaining: [], excluded: [] };

/** The GitHub tickets this run closed, and when. */
const closedHere = new Map<number, number>();

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// Repo-relative, because most reads go through a git ref rather than the disk.
const SCRATCH_DIR = `.scratch/${slug}`;
const SCRATCH_ISSUES = `${SCRATCH_DIR}/issues`;
const BRANCH = `agent/${slug}`;
const REVIEW_BRANCH = reviewBranch(BRANCH);
// Local when the queue is on the shared branch (seeded) or in the working copy (not yet).
const TRACKER = (() => {
  try {
    return queueRef() !== null || existsSync(path.resolve(SCRATCH_ISSUES)) ? "local" : "github";
  } catch (e) {
    return fail(`Could not read ${BRANCH} to find the ${slug} queue: ${message(e)}`);
  }
})();
// Local git config, so a re-run from any checkout finds the base without base=.
const BASE_KEY = `branch.${BRANCH}.toDoneBase`;
const SPEC_LABEL = `spec:${slug}`;

// One image per repo; build-image.sh derives the same name from the same repo.
const IMAGE_NAME = setting("IMAGE") || `to-done:${repoTag()}`;

const LABELS = resolveLabels();
// Run context for the save subsystem, so it reads nothing from module scope.
const saveCtx: SaveCtx = {
  shared: BRANCH,
  disclaimer: DISCLAIMER,
  ...(TRACKER === "local"
    ? { tracker: TRACKER, queue: { issues: SCRATCH_ISSUES, needsInfo: LABELS.needsInfo, publish: () => publish() } }
    : { tracker: TRACKER }),
};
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
console.error(`Tracker: ${TRACKER}  Branch: ${BRANCH}`);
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
  else console.error(`Warning: ${problem}.\n  The review phase will refuse to start.`);
}
console.error(`Agent env: ${Object.keys(AGENT_ENV).sort().join("  ")}`);
refuseAll([...bindingRefusals, ...("refusals" in GIT_USER ? GIT_USER.refusals : [])]);

// ---------------------------------------------------------------------------
// Step 2: check locally.
// ---------------------------------------------------------------------------

refuseAll([...checkIgnored(TARGET, RUN_DIR, SECRETS_AT), ...namespaceTags(TARGET, slug)]);
if (existsSync(path.join(TARGET, ".sandcastle/.env"))) {
  console.error(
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
requireQueue();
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
const lc = new Lifecycle(shellHost(lifecycleConfig(BASE), handOverRemaining, LAUNCH.repo), lifecycleConfig(BASE), LAUNCH.pr, (pr) =>
  STATUS.update((s) => {
    s.pr = pr;
  }),
);
STATUS.update((s) => {
  s.base = BASE;
});
/** The queue's parent spec as every phase prompt names it, resolved once. */
const SPEC = resolveSpec();
if (phase !== "plan") {
  const refusal = lc.refusal();
  if (refusal) fail(`Refusing to start: ${refusal}`);
  // A run that died after opening the PR left it without its labels or assignee.
  let missing: string | undefined;
  try {
    missing = lc.repair(ASSIGNEE);
  } catch (e) {
    fail(`Refusing to start: ${message(e)}`);
  }
  if (missing) fail(`Refusing to start: ${missing}; fix it on GitHub, then retry.`);
}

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
 * run() settles, whatever it did.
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
    throw e;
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
const phaseOpts = ({ branch, base, deps }: { branch: string; base?: string; deps: boolean }) => {
  const setup = setting("SETUP");
  return {
    branchStrategy: {
      type: "branch" as const,
      branch,
      ...(base ? { baseBranch: base } : {}),
    },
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

/** Sandcastle fails fast on provider errors; without this one 429 ends the run. */
async function withRetry<T>(label: string, fn: () => Promise<T> | T): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const kind = classify(e);
      if (kind === "systemic") {
        throw new IncompleteError(`${label} hit a systemic fault: ${message(e)}`);
      }
      if (kind === "local" || attempt > LIMITS.transientRetries) throw e;
      const waitMs = LIMITS.retryBaseMs * 2 ** (attempt - 1);
      console.error(
        `   ${label}: transient failure, retrying in ${waitMs / 1000}s ` +
          `(${attempt}/${LIMITS.transientRetries}): ${message(e)}`,
      );
      await sleep(waitMs);
    }
  }
}

const PHASE_TAIL_LINES = 25;

// Narrow by design: the agent's own prose says "rate limit" often enough that
// matching the whole log would retry a phase that was never going to succeed.
const PROVIDER_FAILURE =
  /^.*\b(?:API Error|Failed to authenticate|Invalid API key|OAuth|credit balance)\b.*$/gim;

/**
 * Sandcastle's AgentError carries the exit line, not the reason (a revoked token
 * arrives as "exited with code 1" with the 401 left in the log). Tails the log
 * and folds provider errors into the error text where classify() can see them.
 */
async function runPhase<T>(name: string, fn: () => Promise<T>): Promise<T> {
  STATUS.update((s) => {
    s.phase = name;
  });
  try {
    return await fn();
  } catch (e) {
    let log: string;
    try {
      log = readFileSync(path.join(LOG_DIR, `${name}.log`), "utf8");
    } catch {
      throw e;
    }
    const tail = log.split("\n").filter(Boolean).slice(-PHASE_TAIL_LINES);
    console.error(`   ${name} failed. Last ${tail.length} line(s) of ${name}.log:`);
    for (const line of tail) console.error(`   | ${line}`);

    const provider = [...new Set((log.match(PROVIDER_FAILURE) ?? []).map((l) => l.trim()))];
    if (provider.length === 0) throw e;
    throw new Error([message(e), ...provider].join("\n"), { cause: e });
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
      const specs = openIssuesWith(SPEC_LABEL, "kind:spec");
      if (specs.length > 1) {
        return fail(`Refusing to start: more than one open kind:spec issue carries ${SPEC_LABEL} (${specs.map((s) => `#${s.number}`).join(", ")}); close all but one.`);
      }
      return specs.length === 1 ? `#${specs[0]!.number}` : "none";
    }
    const file = `${SCRATCH_DIR}/spec.md`;
    const ref = queueRef();
    const found = ref === null ? existsSync(path.resolve(file)) : git(`ls-tree --full-tree --name-only ${headRef(ref)} -- ${quote(file)}`) !== "";
    return found ? file : "none";
  } catch (e) {
    return fail(`Refusing to start: could not look up the ${slug} queue's parent spec: ${message(e)}`);
  }
}

/** Every read of the queue: status.json's `remaining` is the last one. */
function recorded(frontier: Frontier): Frontier {
  STATUS.update((s) => {
    s.tickets.remaining = frontier.remaining.map((t) => t.number);
  });
  return frontier;
}

function computeFrontier(): Frontier {
  return recorded(TRACKER === "github" ? githubFrontier() : localFrontier());
}

/** For hand-over: the branch's queue, read fresh; a failed or empty read throws rather than reading as drained. */
function handOverRemaining(): number {
  if (TRACKER === "github") return recorded(githubFrontier()).remaining.length;
  const files = ticketFilesAt(BRANCH);
  if (ticketsIn(files).length === 0) throw new Error(`no queue on ${BRANCH}`);
  return recorded(localFrontier(readLocalTickets(BRANCH, files))).remaining.length;
}

type GithubIssue = {
  number: number;
  title: string;
  labels: { name: string }[];
  body: string;
};

/**
 * Every open issue carrying all of `labels`, pull requests excluded: complete,
 * through every page of the REST issues endpoint. Every slug-scoped issue read
 * goes through here, so none stops at a page or a limit.
 */
function openIssuesWith(...labels: string[]): GithubIssue[] {
  const endpoint = `repos/{owner}/{repo}/issues?state=open&per_page=100&labels=${labels.map(encodeURIComponent).join(",")}`;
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
  const candidates = openIssuesWith(SPEC_LABEL).sort((a, b) => a.number - b.number);

  const remaining: Ticket[] = [];
  const workable: Ticket[] = [];
  const excluded: Excluded[] = [];

  for (const issue of candidates) {
    const labels = issue.labels.map((l) => l.name);
    if (labels.includes("kind:spec") || !inQueue(labels)) continue;

    const ticket = { number: issue.number, title: issue.title, body: issue.body };
    remaining.push(ticket);
    if (!labels.includes(LABELS.readyForAgent)) continue;
    if (closedHere.has(issue.number)) {
      excluded.push({ number: issue.number, reason: "this run closed it, but GitHub still lists it as open; relaunch if you reopened it" });
      continue;
    }

    const state = githubBlockerState(issue);
    if ("reason" in state) excluded.push({ number: issue.number, reason: state.reason });
    else if (state.open === 0) workable.push(ticket);
  }

  return { workable, remaining, excluded };
}

type BlockerState = { open: number } | { reason: string };

/**
 * Fails closed on an unreadable tracker: a failed API call declares nothing and
 * is skipped rather than dispatched. The native `issue_dependencies_summary`
 * count is authoritative; the body is read only to catch it contradicting the
 * link, and the `refs` path survives for a tracker that omits the field.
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
  if (typeof native === "number") {
    if (native > 0) return { open: native };
    // The link says nothing gates this but the body names a blocker; a human
    // believes the body, so the loop has not established state.
    const contradicted = (refs ?? []).filter((ref) => !isClosedIssue(ref));
    if (contradicted.length > 0) {
      return {
        reason:
          `its body declares blocker(s) ${contradicted.map((n) => `#${n}`).join(", ")} ` +
          `that the tracker holds no dependency link for`,
      };
    }
    return { open: 0 };
  }

  if (!refs) return { reason: "its `Blocked by:` line could not be parsed" };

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

/**
 * Reads the blocker at the start of each comma-separated segment, not every
 * digit on the line (which would take the `2` from "Add OAuth2 support").
 * `undefined` means unparseable, which callers treat as unverifiable.
 * Handles both the inline `**Blocked by:** …` and the `## Blocked by` heading.
 */
function blockedByRefs(body: string): number[] | undefined {
  const inline = body.match(/^\**Blocked by:?\**[ \t]*(.*)$/im)?.[1];
  const afterHeading = body.split(/^#{1,6}[ \t]*Blocked by[ \t]*$/im)[1];
  const declaration = (inline || afterHeading?.split(/^#{1,6}[ \t]/m)[0] || "").trim();
  if (!declaration) return [];

  const refs: number[] = [];
  for (const segment of declaration.split(/[,;\n]|\band\b/)) {
    const named = segment.replace(/^[-*\s]+/, "").trim();
    if (!named) continue;
    if (/^(none|n\/a|nothing)\b/i.test(named)) continue;
    const ref = named.match(/^#?(\d+)\b/)?.[1];
    if (!ref) return undefined;
    refs.push(Number(ref));
  }
  return refs;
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

  for (const [number, record] of [...tickets].sort((a, b) => a[0] - b[0])) {
    if (record.status === "closed" || !inQueue([record.status])) continue;

    const ticket = { number, title: record.title, body: record.body };
    remaining.push(ticket);
    if (record.status !== LABELS.readyForAgent) continue;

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

  return { workable, remaining, excluded };
}

/**
 * The seed commit is the handover: before it the queue is the working copy,
 * after it the branch, where implementers record a close. Reading the tree
 * afterwards redispatches closed tickets. `null` means the working tree.
 */
function queueRef(): string | null {
  return branchExists(BRANCH) && ticketFilesAt(BRANCH).length > 0 ? BRANCH : null;
}

// Declarations, not `const` arrows: requireQueue() reads these at module scope,
// past a const's TDZ.

/** A branch as git must read it: by its full name, so a same-named tag never stands in. */
function headRef(branch: string): string {
  return quote(`refs/heads/${branch}`);
}

function refName(ref: string | null): string {
  return ref ?? "your working tree";
}

/** The queue's file names at ref (`null`: the working copy), [] when it has none there. A failed read throws, so it never passes for an empty queue. */
function ticketFilesAt(ref: string | null): string[] {
  if (ref === null) {
    return existsSync(path.resolve(SCRATCH_ISSUES)) ? readdirSync(path.resolve(SCRATCH_ISSUES)) : [];
  }
  return git(`ls-tree --full-tree --name-only ${headRef(ref)} -- ${SCRATCH_ISSUES}/`)
    .split("\n")
    .filter(Boolean)
    .map((f) => path.posix.basename(f));
}

/**
 * Puts the human's queue on the branch (all of `.scratch/<slug>/`, so the spec
 * sits beside the ticket). `--force` since the queue is often gitignored.
 */
function seedQueue(): void {
  commitOnto(BRANCH, `[Chore] Seed the ${slug} ticket queue\n\n${DISCLAIMER}`, (staged) => staged(`add --force -- ${SCRATCH_DIR}`));
}

/** Fails rather than warns: `--force` overrides a judgement call, not a missing queue. */
function requireQueue(): void {
  if (TRACKER !== "local") return;
  const ref = queueRef();
  if (ticketsIn(ticketFilesAt(ref)).length === 0) {
    fail(`No \`NN-*.md\` tickets for ${slug} in ${refName(ref)}: it holds no files named \`NN-*.md\`. Wrong slug?`);
  }
  if (ref === null) return; // nothing to drift from yet; the seed comes later

  // Blob hashes, not `git diff`: the queue lives only on the branch, so a diff
  // against the index would read every file as deleted. Every version the branch
  // has had counts, since the loop's own changes to a ticket are no local edit.
  const drifted = new Set<string>();
  try {
    const versions = new Set<string>();
    // diff-merges and showRoot: a merge's and a root commit's versions are otherwise left out.
    const log = git(`-c log.showRoot=true log --full-history --diff-merges=separate --raw -z --no-abbrev --no-renames --format= ${headRef(ref)} -- ${SCRATCH_ISSUES}/`);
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
    console.error(
      `Warning: your working tree and ${ref} disagree on ${[...drifted].sort().join(", ")}. ` +
        `The loop reads the branch, so those edits are ignored; commit them there, or ` +
        `delete ${ref} to restart the spec.`,
    );
  }
}

/** The local queue's tickets by number. */
function readLocalTickets(ref: string | null, files = ticketFilesAt(ref)): Map<number, LocalTicket> {
  const tickets = new Map<number, LocalTicket>();
  for (const file of ticketsIn(files)) {
    const number = ticketNumber(file)!;
    const body =
      ref === null
        ? readFileSync(path.join(path.resolve(SCRATCH_ISSUES), file), "utf8")
        : git(`show ${quote(`refs/heads/${ref}:${SCRATCH_ISSUES}/${file}`)}`);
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

/** Launch-time conditions no in-run guard catches: whether the loop was aimed right at all. */
function launchWarnings(frontier: Frontier): string[] {
  const warnings: string[] = [];

  if (frontier.excluded.length > 0) {
    warnings.push(
      `${frontier.excluded.length} ticket(s) could not be read, which usually means ` +
        `the tracker or the token is unhealthy rather than the tickets:\n` +
        frontier.excluded.map((e) => `     ${e.number}: ${e.reason}`).join("\n"),
    );
  }

  if (frontier.workable.length === 0) {
    warnings.push(
      frontier.remaining.length === 0
        ? `no open ${LABELS.readyForAgent} tickets carry ${SPEC_LABEL}: wrong slug, or nothing to do`
        : `${frontier.remaining.length} ticket(s) remain but none are workable: ` +
            `every one is blocked by work outside the loop`,
    );
  }

  // A stray .scratch directory silently wins over a live GitHub queue.
  if (TRACKER === "local") {
    try {
      if (openIssuesWith(SPEC_LABEL).length > 0) {
        warnings.push(
          `${SCRATCH_ISSUES} made this a local run, but GitHub also has open ` +
            `${SPEC_LABEL} issues. Only one of them will be worked.`,
        );
      }
    } catch {
      /* no gh, no remote, no ambiguity */
    }
  }

  return warnings;
}

/** `ref` is where a local ticket is read: its own branch until it lands, then the shared one. */
function ticketIsClosed(ticket: number, ref: string): boolean {
  if (TRACKER === "github") {
    return sh(`gh api repos/{owner}/{repo}/issues/${ticket} --jq .state`) === "closed";
  }
  return readLocalTickets(ref).get(ticket)?.status === "closed";
}

// ---------------------------------------------------------------------------
// Branch lifecycle: each ticket runs on its own branch cut from the shared tip,
// so a bail-out cannot contaminate later tickets; only a verified success
// advances the shared branch.
// ---------------------------------------------------------------------------

/** Cuts from origin/<base>. Seeds whenever the branch carries no queue, so a hand-cut branch is seeded too. */
function ensureSharedBranch(): void {
  if (!branchExists(BRANCH)) git(`branch --no-track ${BRANCH} ${quote(`refs/remotes/origin/${BASE}`)}`);
  storeBase();
  if (TRACKER === "local" && ticketFilesAt(BRANCH).length === 0) seedQueue();
}

function storeBase(): void {
  git(`config ${BASE_KEY} ${quote(BASE)}`);
}

/**
 * Advances the shared branch to a branch or commit without a checkout, so the
 * host's tree is not ours to move. Always a fast-forward (serial loop, cut from
 * this tip); the assertion makes a surprise loud.
 */
function fastForwardShared(to: string): void {
  git(`merge-base --is-ancestor ${quote(`refs/heads/${BRANCH}`)} ${quote(to)}`);
  git(`update-ref refs/heads/${BRANCH} ${git(`rev-parse ${quote(to)}`)}`);
}

/** Recuts start here: whatever an earlier attempt left is saved first (save.mts). */
const clearTicketBranch = (ticket: number): Promise<void> => clearTicket(saveCtx, ticketBranch(BRANCH, ticket), ticket);

/** Lifecycle invariant 9: before the first queue read of a phase that dispatches, saves what a killed run left on any ticket's branch. */
async function saveLeftovers(): Promise<void> {
  const tickets = ticketBranches(BRANCH);
  if (tickets.length === 0) return;
  ensureSharedBranch(); // a save measures the attempt against it
  for (const ticket of tickets) await clearTicketBranch(ticket);
}

/** The local ticket file for the save commit's `Ticket:` line; `undefined` on `github`. */
function ticketFilePath(ticket: number): string | undefined {
  if (TRACKER !== "local") return undefined;
  const file = ticketFilesAt(queueRef()).find((f) => ticketNumber(f) === ticket);
  return file ? `${SCRATCH_ISSUES}/${file}` : undefined;
}

function bailSave(ticket: number, reason: string, attempt: number, tries: number): Save {
  return { reason, attempt, tries, ticketFile: ticketFilePath(ticket) };
}

// ---------------------------------------------------------------------------
// Phases
// ---------------------------------------------------------------------------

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
    const result = await runPhase("planner", () =>
      runSession("planner", {
        ...phaseOpts({ branch: BRANCH, deps: false }),
        name: "planner",
        agent: agentFor("planner"),
        promptFile: promptPath("planner.md"),
        promptArgs: {
          SPEC_SLUG: slug,
          SPEC,
          WORKABLE: JSON.stringify(workable),
          DISCIPLINE,
        },
        maxIterations: LIMITS.plannerMaxIter,
        completionSignal: COMPLETION_SIGNAL,
        output: Output.object({
          tag: "plan",
          schema: rankingSchema,
          maxRetries: 1,
        }),
      }),
    );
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
      ...phaseOpts({ branch, base: BRANCH, deps: true }),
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
      maxIterations: LIMITS.implementerMaxIter,
      idleTimeoutSeconds: LIMITS.implementerIdleSeconds,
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
    if (!ticketIsClosed(ticket, branch)) return "reported the ticket closed but it is still open";
  } catch (e) {
    return `could not confirm the ticket closed: ${message(e)}`;
  }
  return undefined;
}

async function runPrComposer(
  mode: "complete" | "partial",
  reason: string,
  frontier: Frontier,
  wipBranches: string[],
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
  await runPhase("pr-composer", () =>
    runSession("pr-composer", {
      ...phaseOpts({ branch: BRANCH, deps: false }),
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
        WIP_BRANCHES: JSON.stringify(wipBranches),
        DISCIPLINE,
      },
      maxIterations: LIMITS.prComposerMaxIter,
      completionSignal: COMPLETION_SIGNAL,
    }),
  );
}

const reviewOutcomeSchema = z.object({ kept: z.string() });

/**
 * The reviewer's `kept`, checked before any git call uses it: the full id of
 * the one commit it names, between the review's start and its branch's tip.
 * Undefined otherwise.
 */
function reviewPostcondition(kept: unknown, reviewStart: string): string | undefined {
  try {
    const id = typeof kept === "string" ? commitOf(".", kept) : undefined;
    if (!id) return undefined;
    git(`merge-base --is-ancestor ${quote(reviewStart)} ${quote(id)}`);
    git(`merge-base --is-ancestor ${quote(id)} ${quote(`refs/heads/${REVIEW_BRANCH}`)}`);
    return id;
  } catch {
    return undefined;
  }
}

/**
 * Runs the reviewer once, on its own branch cut at reviewStart: the loop lands
 * its whole fixes up to the commit it reports and saves the rest. Only a
 * verdict this attempt posts counts, and only if it finished. Returns what the
 * PR is missing, without starting a session, when it is not ready for review.
 * `since`: the since= argument; without it the review is full.
 */
async function runPrReviewer(pr: number, reviewStart: string, assignee: string, since?: string): Promise<Attempt | string> {
  const forkPoint = git(`merge-base ${quote(`refs/remotes/origin/${BASE}`)} ${quote(reviewStart)}`);
  // Every attempt: one that failed may have posted a verdict. Before the stall, so a refusal leaves the labels alone.
  const approval = since === undefined ? undefined : lc.approval(pr, forkPoint, reviewStart);
  if (typeof approval === "string") return `${approval}. Run a full review: ${rerun("review")}`;

  // Before anything else, so whatever stops this attempt leaves the PR stalled.
  const before = lc.beginReview(pr, reviewStart, assignee);
  if (typeof before === "string") return before;

  const refusal = reviewRefusal();
  if (refusal) fail(`Cannot review PR #${pr}: ${refusal}.\nFix that, then run the review on its own: ${rerun("review", since)}`);

  await clearReview(saveCtx, REVIEW_BRANCH, pr);
  const fixedPoint = approval?.commit ?? forkPoint;
  let kept = reviewStart;
  let unfinished: string | undefined;
  try {
    const result = await runPhase("pr-reviewer", () =>
      runSession("pr-reviewer", {
        ...phaseOpts({ branch: REVIEW_BRANCH, base: reviewStart, deps: true }),
        name: "pr-reviewer",
        agent: agentFor("prReviewer"),
        promptFile: promptPath("pr-reviewer.md"),
        promptArgs: {
          SPEC_SLUG: slug,
          SPEC,
          TRACKER,
          BRANCH: REVIEW_BRANCH,
          BASE,
          FIXED_POINT: fixedPoint,
          FORK_POINT: forkPoint,
          APPROVED_VERDICT: approval?.verdict ?? "none",
          PR: String(pr),
          REVIEW_MARKER,
          DISCIPLINE,
          DISCLAIMER,
        },
        maxIterations: LIMITS.reviewerMaxIter,
        completionSignal: COMPLETION_SIGNAL,
        output: Output.object({ tag: "outcome", schema: reviewOutcomeSchema, maxRetries: 1 }),
      }),
    );
    const checked = reviewPostcondition(result.output.kept, reviewStart);
    if (checked) kept = checked;
    else unfinished = "it reported no valid outcome";
  } catch (e) {
    const noOutcome = causes(e).some((c) => c instanceof StructuredOutputError) && classify(e) !== "systemic";
    if (!noOutcome) {
      // Nothing lands from a review that stopped: its branch is saved whole.
      try {
        await clearReview(saveCtx, REVIEW_BRANCH, pr, message(e));
      } catch (saveErr) {
        console.error(`   could not save the review's work: ${message(saveErr)}`);
      }
      throw e;
    }
    unfinished = "it reported no valid outcome";
  }

  if (git(`rev-parse ${quote(`refs/heads/${BRANCH}`)}`) === reviewStart) {
    fastForwardShared(kept);
    if (kept !== reviewStart) console.error(`   review kept ${git(`rev-parse --short ${kept}`)} on ${BRANCH}`);
  } else {
    // Not thrown: handOver then names the commits, and the PR stays stalled.
    unfinished ??= `${BRANCH} moved during the review`;
  }
  const slot = await saveBailOut(saveCtx, REVIEW_BRANCH, { review: pr }, { reason: unfinished ?? "a fix was blocked" });
  if (slot) {
    console.error(`   kept the review's unfinished work as ${slot}`);
    unfinished ??= `a fix was blocked; its work is saved as ${slot}`;
  }
  return { before, range: { start: fixedPoint, end: kept }, unfinished };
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
    console.error(`   could not resolve who to hand the PR to: ${message(e)}`);
    return "";
  }
}

/** GitHub tickets whose work is on the local shared branch, not yet known to be published. */
const landed = new Set<number>();

/** Every push of the shared branch. The GitHub tickets it publishes are closed by it, whichever push that is. */
async function publish(): Promise<void> {
  await withRetry("push", () => lc.publish());
  for (const ticket of landed) {
    landed.delete(ticket); // first: a failed close stops the run, and must not also stop its partial PR
    await closeOnGithub(ticket);
  }
}

/** Reviews the PR, publishes the fixes, then hands it over or keeps it stalled. Returns what it lacks. */
async function reviewAndHandOver(pr: number, assignee: string, since?: string): Promise<string | undefined> {
  // Pinned across retries, so a branch that moves between attempts is caught.
  const reviewStart = git(`rev-parse ${quote(`refs/heads/${BRANCH}`)}`);
  const attempt = await withRetry("pr-reviewer", () => runPrReviewer(pr, reviewStart, assignee, since));
  if (typeof attempt === "string") return `Not reviewing: ${attempt}`;
  if (since) console.error(`   To review again since the last approval: ${rerun("review", since)}`);
  await publish();
  return withRetry("hand over", () => lc.handOver(pr, attempt, assignee));
}

async function finalize(
  mode: "complete" | "partial",
  frontier: Frontier,
  reason = "",
): Promise<void> {
  const assignee = ASSIGNEE;

  // First: publishStuck deletes a closed ticket's copies, so its work must be published by then.
  await publish();
  const wipBranches = await withRetry("publish stuck work", publishStuck);
  await withRetry("pr-composer", () => runPrComposer(mode, reason, frontier, wipBranches));

  // Every PR lands stalled; only a finished review promotes it, so a run that
  // dies anywhere still leaves an accurate signal.
  const failure = lc.adopt(assignee);
  if (failure) STATUS.say(`   ${failure}`, undefined, { reason: true });
  const pr = lc.pr;
  if (pr === undefined) return;

  if (mode === "partial") {
    STATUS.say(`Stopped early. PR #${pr} left at \`${LABELS.needsInfo}\`.`);
    return;
  }
  const missing = await reviewAndHandOver(pr, assignee);
  if (missing) STATUS.say(`   ${missing}`, undefined, { reason: true });
  else finishHandOver(pr, assignee);
}

const finishHandOver = (pr: number, assignee: string): void => {
  STATUS.say(`Handed PR #${pr} to ${assignee ? `@${assignee}` : LABELS.readyForHuman}.`, (s) => {
    s.handed = true;
  });
  dropReviewCopies(BRANCH);
};

/** Publishes each stuck ticket's latest attempt and deletes each closed ticket's copies; returns the branch names the PR lists. */
function publishStuck(): string[] {
  const stuck = publishStuckBranches(BRANCH, (ticket) => ticketIsClosed(ticket, BRANCH));
  STATUS.update((s) => {
    s.tickets.stuck = stuck.map(({ ticket, remote }) => ({ ticket, branch: remote }));
  });
  return stuck.map((s) => s.remote);
}

// ---------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------

// Every dispatch, the automatic loop's or the implement phase's, goes through
// these three.

function startTicket(ticket: Ticket, attempt: number, tries: number): void {
  STATUS.say(`→ ticket ${ticket.number} (attempt ${attempt}/${tries}): ${ticket.title}`, (s) => {
    s.current = { ticket: ticket.number, attempt };
  });
}

/** Lifecycle invariant 9: only for work already published. A failure stops the run, since the ticket would be dispatched again. */
async function closeOnGithub(ticket: number): Promise<void> {
  try {
    await withRetry(`close ticket ${ticket}`, () => {
      sh(`gh issue close ${ticket}`);
      closedHere.set(ticket, Date.now());
      sh(`gh issue edit ${ticket} --remove-label ${quote(LABELS.readyForAgent)}`);
    });
  } catch (e) {
    throw new IncompleteError(`ticket ${ticket}'s work is published on ${BRANCH}, but closing the ticket failed (${STILL_OPEN}): ${message(e)}`);
  }
}

/** A finished ticket lands on the shared branch, is published, and only then counts as closed; it leaves `remaining` as it joins `closed`. */
async function landTicket(ticket: number, branch: string): Promise<void> {
  fastForwardShared(`refs/heads/${branch}`);
  if (TRACKER === "github") landed.add(ticket);
  await publish();
  await clearTicketBranch(ticket);
  STATUS.say(`✓ ticket ${ticket} closed`, (s) => {
    s.current = null;
    s.tickets.closed.push(ticket);
    s.tickets.remaining = s.tickets.remaining?.filter((n) => n !== ticket) ?? null;
  });
}

/** The work survives on its parked slot, carrying whatever was reached. `reason`: this line is why the run stops. */
async function parkTicket(ticket: number, branch: string, failed: string, attempt: number, tries: number, reason = false): Promise<void> {
  await saveBailOut(saveCtx, branch, { ticket }, bailSave(ticket, failed, attempt, tries));
  STATUS.say(`   ticket ${ticket} did not close: ${failed}`, (s) => {
    s.current = null;
  }, { reason });
}

/** Parks a ticket whose session threw, before the run stops. A failed save is logged; the session's reason still wins. */
async function parkStopped(ticket: number, branch: string, e: unknown, attempt: number, tries: number): Promise<void> {
  try {
    await saveBailOut(saveCtx, branch, { ticket }, bailSave(ticket, message(e), attempt, tries));
  } catch (saveErr) {
    console.error(`   could not save ticket ${ticket}: ${message(saveErr)}`);
  }
}

type SkipReason = "handed back" | "out of tries";

/** Names the skipped and the blocked tickets, so the partial PR points a human at both. */
function noneWorkableReason(frontier: Frontier, skipped: Map<number, SkipReason>): string {
  const remaining = frontier.remaining.map((t) => t.number);
  const handedBack = remaining.filter((t) => skipped.get(t) === "handed back");
  const outOfTries = remaining.filter((t) => skipped.get(t) === "out of tries");
  const blocked = remaining.filter((t) => !skipped.has(t) && !frontier.workable.some((w) => w.number === t));
  const parts: string[] = [];
  if (handedBack.length > 0) {
    parts.push(`${handedBack.length} handed back (${handedBack.join(", ")})`);
  }
  if (outOfTries.length > 0) {
    parts.push(`${outOfTries.length} skipped after ${LIMITS.ticketTries} attempts (${outOfTries.join(", ")})`);
  }
  if (blocked.length > 0) {
    parts.push(`${blocked.length} blocked, unreadable or waiting on information (${blocked.join(", ")})`);
  }
  return (
    `${frontier.remaining.length} ticket(s) remain, none workable: ` +
    `${parts.length > 0 ? parts.join("; ") : "their state could not be read"}. Left for a human.`
  );
}

async function auto(): Promise<void> {
  const startedAt = Date.now();
  const tries = new Map<number, number>();
  // Handed back, or failed ticketTries times: not dispatched again, so one stuck
  // ticket does not end the run for the rest. Says why a ticket is left, and
  // holds for a hand-back whose status the implementer did not set.
  const skipped = new Map<number, SkipReason>();
  let consecutiveFailures = 0;
  await saveLeftovers();
  let frontier = computeFrontier();
  let finalized = false;

  // Refuse the wrong launches, rather than confirming every right one.
  const warnings = launchWarnings(frontier);
  if (warnings.length > 0 && !force) {
    fail(
      `Refusing to start:\n${warnings.map((w) => `   - ${w}`).join("\n")}\n\n` +
        `Run \`${rerun("plan")}\` to inspect, or re-run with --force to go anyway.`,
    );
  }

  ensureSharedBranch();

  try {
    for (let i = 0; i < LIMITS.outerIter; i++) {
      if (Date.now() - startedAt > LIMITS.wallTimeMs) {
        throw new IncompleteError(
          `wall-time limit of ${LIMITS.wallTimeMs / 3_600_000}h reached after ${i} ticket(s)`,
        );
      }

      frontier = await withRetry("frontier", computeFrontier);
      for (const { number, reason } of frontier.excluded) {
        console.error(`   skipping ticket ${number}: ${reason}`);
      }

      // Skipped tickets stay in `remaining` (so the run ends `partial`) but are
      // not offered for dispatch again.
      const workable = frontier.workable.filter((t) => !skipped.has(t.number));

      if (workable.length === 0) {
        if (frontier.remaining.length === 0) {
          STATUS.say("Queue drained.");
          finalized = true;
          await finalize("complete", frontier);
          return;
        }
        throw new IncompleteError(noneWorkableReason(frontier, skipped));
      }

      const ticket = (await runPlanner(workable))[0]!;

      const attempt = (tries.get(ticket.number) ?? 0) + 1;
      tries.set(ticket.number, attempt);

      startTicket(ticket, attempt, LIMITS.ticketTries);

      // Recut from the current tip: a retry must not inherit the failed tree.
      const branch = ticketBranch(BRANCH, ticket.number);
      await clearTicketBranch(ticket.number);

      let failed: string | undefined;
      let handedBack = false;
      try {
        const result = await withRetry(`implementer-${ticket.number}`, () =>
          runImplementer(ticket.number, branch),
        );
        handedBack = result.output.result === "bailed";
        failed = implementerPostcondition(ticket.number, result, branch);
      } catch (e) {
        if (e instanceof IncompleteError) {
          await parkStopped(ticket.number, branch, e, attempt, LIMITS.ticketTries);
          throw e;
        }
        failed = message(e);
      }

      if (!failed) {
        await landTicket(ticket.number, branch);
        consecutiveFailures = 0;
        continue;
      }

      await parkTicket(ticket.number, branch, failed, attempt, LIMITS.ticketTries);
      consecutiveFailures++;
      if (handedBack) {
        skipped.set(ticket.number, "handed back");
        console.error(`   ticket ${ticket.number} was handed back; leaving it for a human`);
      } else if (attempt >= LIMITS.ticketTries) {
        skipped.set(ticket.number, "out of tries");
        console.error(
          `   ticket ${ticket.number} failed ${LIMITS.ticketTries} times; ` +
            `leaving it in the queue for a human`,
        );
      }
      if (consecutiveFailures >= LIMITS.consecutiveFailures) {
        throw new IncompleteError(
          `${consecutiveFailures} tickets in a row failed to close: ` +
            `the environment is likely broken, not the tickets`,
        );
      }
    }

    throw new IncompleteError(`ticket limit of ${LIMITS.outerIter} reached`);
  } catch (e) {
    if (!(e instanceof IncompleteError)) throw e;
    report(e);
    if (!finalized) {
      try {
        await finalize("partial", frontier, e.message);
      } catch (finalizeError) {
        console.error(`Could not file the partial PR: ${message(finalizeError)}`);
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
  const secrets = parseEnvFile(SECRETS_FILE);
  const unread = Object.keys(secrets).filter((k) => !registry.declaredSecrets.includes(k));
  if (unread.length > 0) {
    console.error(`Warning: ${SECRETS_FILE} sets ${unread.join(", ")}, which the loop does not read. Delete them.`);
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
      if (problem && reviewOnly(probe)) console.error(`Warning: ${problem}.\n  The review phase will refuse to start.`);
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
 * The host `node_modules` is copied into every worktree, so a native addon built
 * against the host's Node ABI loads under the runtime's and surfaces as the
 * repo's own suite throwing from a package no ticket touched.
 */
function warnIfAbiDiffers(abi: string, environment: ProbeEnvironment): void {
  if (!existsSync(path.resolve("node_modules")) || abi === process.versions.modules) return;
  console.error(
    `Warning: this host builds native modules for Node ABI ${process.versions.modules}; ` +
      `${environment.label} runs ABI ${abi}.\n` +
      `  node_modules is copied from here into every worktree, so any dependency with an\n` +
      `  ABI-bound binary will fail to load in phase sessions. N-API packages are unaffected.\n` +
      `  Rebuild the ones that are not, from TO_DONE_SETUP: \`pnpm rebuild <pkg>\`.`,
  );
}

/** Before the review: its probes again, then every review credential the run bound, re-checked. */
function reviewRefusal(): string | undefined {
  const environment = probeEnvironments(RUNTIME_NAME).find((e) => e.roles.includes("review"))!;
  const review = registry.probes(PROBE_INPUTS).filter((p) => p.roles.includes("review"));
  const probed = runProbes({ ...environment, roles: ["review"] }, review).find((r) => r.problem)?.problem;
  if (probed) return probed;
  for (const tool of registry.tools) {
    if (!tool.roles.includes("review")) continue;
    const problem = BINDINGS.get(tool.name)!.revalidate();
    if (problem) return problem;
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
  const unknown = all.filter((a) => a.startsWith("--") && a !== "--force");
  if (unknown.length > 0) problems.push(`Unknown option: ${unknown[0]}\n${USAGE}`);
  if (!["auto", "plan", "implement", "pr", "review"].includes(phase)) {
    problems.push(`Unknown phase: ${phase}\n${USAGE}`);
  }
  if (keywords.since !== undefined && keywords.since !== "approved") problems.push(`since= must be approved\n${USAGE}`);
  else if (keywords.since !== undefined && phase !== "review") problems.push(`since=approved goes with the review phase only\n${USAGE}`);
  if (phase === "implement" && !Number.isFinite(Number(phaseArg))) {
    problems.push("Usage: loop.mts <slug> implement <ticket>");
  }
  return { slug, phase, phaseArg, force, keywords, usage: problems[0] };
}

// Declarations, not consts: resolveLaunchBase() runs at module scope, past a const's TDZ.
function gitOrUndefined(args: string): string | undefined {
  try {
    return git(args) || undefined;
  } catch {
    return undefined;
  }
}

function isAncestor(a: string, b: string): boolean {
  try {
    git(`merge-base --is-ancestor ${a} ${b}`);
    return true;
  } catch {
    return false;
  }
}

/** Read once at startup: switching the checkout mid-run changes nothing. */
function resolveLaunchBase(): { base: string; pr?: number; repo: string } {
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
    pr = new Lifecycle(shellHost(lifecycleConfig(""), () => 0, fetched), lifecycleConfig("")).find();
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
  const refusal = baseRefusal(base, cmp);
  if (refusal) fail(`Refusing to start: ${refusal}`);

  console.error(`Base: ${base} (${source})`);
  return { base, pr: pr?.number, repo: fetched };
}

async function main(): Promise<void> {
  switch (phase) {
    case "auto":
      return auto();

    case "plan": {
      const frontier = computeFrontier();
      const warnings = launchWarnings(frontier);
      // The planner runs on the shared branch, which only a launch cuts: inspection writes nothing.
      const canRank = frontier.workable.length > 0 && branchExists(BRANCH);
      if (frontier.workable.length > 0 && !canRank) {
        warnings.push(`workable is in creation order: ${BRANCH} does not exist yet, and the first launch cuts it`);
      }
      const ranked = canRank ? await runPlanner(frontier.workable) : frontier.workable;
      console.log(
        JSON.stringify(
          {
            base: BASE,
            ...frontier,
            workable: titlesOnly(ranked),
            remaining: titlesOnly(frontier.remaining),
            warnings,
          },
          null,
          2,
        ),
      );
      return;
    }

    case "implement": {
      const ticket = Number(phaseArg);
      await saveLeftovers();
      // The one dispatch rule, named or picked: only a workable ticket of this queue.
      const frontier = computeFrontier();
      const named = frontier.workable.find((t) => t.number === ticket);
      if (!named) {
        const excluded = frontier.excluded.find((t) => t.number === ticket);
        const why = excluded
          ? excluded.reason
          : frontier.remaining.some((t) => t.number === ticket)
            ? "it is not agent-ready, or an open ticket blocks it"
            : `it is not an open ticket in the ${slug} queue`;
        fail(`Refusing to start: ticket ${ticket} is not workable: ${why}.`);
      }
      const branch = ticketBranch(BRANCH, ticket);
      ensureSharedBranch();
      startTicket(named, 1, 1);
      await clearTicketBranch(ticket);
      const result = await runImplementer(ticket, branch).catch(async (e: unknown) => {
        await parkStopped(ticket, branch, e, 1, 1);
        throw e;
      });
      const failure = implementerPostcondition(ticket, result, branch);
      if (failure) {
        await parkTicket(ticket, branch, failure, 1, 1, true);
        process.exit(2);
      }
      await landTicket(ticket, branch);
      console.log(JSON.stringify(result.output, null, 2));
      return;
    }

    case "pr": {
      const frontier = computeFrontier();
      const mode = frontier.remaining.length === 0 ? "complete" : "partial";
      ensureSharedBranch();
      // Before the composer: open-pr pushes too, and knows nothing of labels.
      await publish();
      await runPrComposer(
        mode,
        mode === "partial" ? "run by hand" : "",
        frontier,
        publishStuck(),
      );
      const failure = lc.adopt(ASSIGNEE);
      if (failure) fail(failure);
      return;
    }

    case "review": {
      const pr = lc.pr;
      if (pr === undefined) return fail(`No open pull request for ${BRANCH}.`);
      storeBase();
      const assignee = ASSIGNEE;
      const missing = await reviewAndHandOver(pr, assignee, keywords.since);
      if (missing) fail(missing);
      finishHandOver(pr, assignee);
      return;
    }
  }
}

await main();
