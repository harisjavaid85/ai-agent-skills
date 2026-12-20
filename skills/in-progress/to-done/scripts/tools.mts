// The agent-tool registry: everything the agent tools (claude, git, gh,
// codex) read except their binaries, declared once. The loop iterates it for
// the environment, private config, credentials and probes, and names no tool
// outside it.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  claudeCode,
  findClaudeSessionOnHost,
  type AgentProvider,
  type ClaudeCodeOptions,
  type MountConfig,
} from "@ai-hero/sandcastle";
import { gitIn, quote, word } from "./git.mts";
import { fixedEnv, type Runtime, type RuntimeName } from "./runtime.mts";

type AgentSessionStorage = NonNullable<AgentProvider["sessionStorage"]>;

export type Role = "driver" | "phase" | "review";
/** One preflight check. `fails` turns its exit status and first output line into a problem, or nothing. */
export type Probe = {
  id: string;
  argv: string[];
  roles: Role[];
  read: "version" | "identity" | "usable" | "abi";
  fails(status: number, line: string, environment: string): string | undefined;
};
export type Binding = {
  /** Credential env for phase sessions. */
  env: Record<string, string>;
  /** Directories outside the run the tool's config links to. */
  outsideDirs: string[];
  /** The file outside the run the tool's private config links to. */
  link?: string;
  /** Its part of the startup banner (`Auth:` or `Codex:`). */
  label: string;
  /** Set: the binding is unusable. */
  problem?: string;
  /** Re-checks the bound credential itself: a problem or nothing. */
  revalidate(): string | undefined;
};
export type ResolveInputs = {
  run: string;
  secrets: Record<string, string>;
  launchEnv: Record<string, string | undefined>;
  runtime: Runtime;
};
/** One entry of setup-claude-code's profiles.json. */
export type Profile = { additionalDirectories: string[]; deny: string[]; ask: string[]; allow: string[] };
export type WriteInputs = ResolveInputs & {
  profile: Profile;
  hookPath: string;
  skills: string[];
  gitUser: { name: string; email: string };
};
export type ProbeInputs = WriteInputs & { githubUrls: string[] };
export type AgentTool = {
  name: string;
  /** Owned env prefixes: every launching variable under them is removed. */
  prefixes: string[];
  /** The secrets keys it reads. */
  secrets: string[];
  /** A binding problem refuses startup when these include driver or phase, and warns when only review. */
  roles: Role[];
  /** The startup line its binding's label joins. */
  banner: "Auth" | "Codex";
  /** Private-config env values. */
  config(run: string): Record<string, string>;
  /** Appended to the tool's command line in phase sessions. */
  args: string[];
  /** Set on exactly one entry: the agent phase sessions run. */
  session?: (model: string, options: ClaudeCodeOptions, run: string) => AgentProvider;
  bind(inputs: ResolveInputs): Binding;
  write(inputs: WriteInputs, binding: Binding): void;
  probes(inputs: ProbeInputs): Probe[];
};

const SECRETS = ".to-done/secrets";
const toolDir = (run: string, name: string): string => path.join(run, "tools", name);

/** The first of `names` set in secrets, as the binding's env; only that one reaches a session. */
function staticBinding(inputs: ResolveInputs, names: string[], metered: string[] = []): Binding {
  const found = names.find((n) => inputs.secrets[n]?.trim());
  if (!found) {
    const problem = `${SECRETS} sets no ${names.join(" or ")}`;
    return { env: {}, outsideDirs: [], label: "none", problem, revalidate: () => problem };
  }
  return {
    env: { [found]: inputs.secrets[found]!.trim() },
    outsideDirs: [],
    label: metered.includes(found) ? `${found} (metered)` : found,
    revalidate: () => undefined,
  };
}

const NO_BINDING: Binding = { env: {}, outsideDirs: [], label: "", revalidate: () => undefined };

const versionProbe = (tool: string, argv: string[], roles: Role[], min?: [number, number]): Probe => ({
  id: tool,
  argv,
  roles,
  read: "version",
  fails(status, line, env) {
    if (status !== 0) return `${tool} is not usable in ${env}: ${line}`;
    if (!min) return undefined;
    const v = line.match(/(\d+)\.(\d+)/);
    if (v && (Number(v[1]) < min[0] || (Number(v[1]) === min[0] && Number(v[2]) < min[1]))) {
      return `${tool} ${v[0]} in ${env} is older than ${min.join(".")}, which GIT_CONFIG_GLOBAL needs`;
    }
    return undefined;
  },
});

// ---------------------------------------------------------------------------
// claude
// ---------------------------------------------------------------------------

/** A phase session's user settings: the profile's lists and the Bash hook. The mode is passed per session. */
export function claudeSettings(profile: Profile, hookPath: string): object {
  return {
    permissions: { deny: profile.deny, ask: profile.ask, allow: profile.allow },
    // A shell command: quoted, so a checkout path holding a space still runs the hook.
    hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: word(hookPath) }] }] },
  };
}

/**
 * Transcripts live in the run's one projects directory, which both sides of a
 * session share, so they are found by session id and never copied. (Sandcastle
 * rebuilds the directory name from the working directory differently from
 * Claude Code for any path holding `.`, such as every host worktree.)
 */
export function sharedSessionStorage(dir: string): AgentSessionStorage {
  const found = new Map<string, string>();
  const lookup = async (id: string): Promise<string | undefined> => {
    const { path: p } = await findClaudeSessionOnHost(id, dir);
    if (p) found.set(id, p);
    return p;
  };
  const require = async (id: string): Promise<void> => {
    if (!(await lookup(id))) throw new Error(`no transcript for session ${id} under ${dir}`);
  };
  return {
    findByIdOnHost: (id) => findClaudeSessionOnHost(id, dir),
    existsOnHost: async (_cwd, id) => (await lookup(id)) !== undefined,
    readHostSession: async (_cwd, id) => {
      const p = await lookup(id);
      return p ? readFileSync(p, "utf8") : undefined;
    },
    captureToHost: ({ sessionId }) => require(sessionId),
    resumeIntoSandbox: ({ sessionId }) => require(sessionId),
    hostSessionFilePath: (_cwd, id) => found.get(id) ?? path.join(dir, `${id}.jsonl`),
  };
}

/** The provider with `args` appended to every print command. */
export function withArgs(provider: AgentProvider, args: string[]): AgentProvider {
  return {
    ...provider,
    buildPrintCommand(options) {
      const cmd = provider.buildPrintCommand(options);
      return { ...cmd, command: [cmd.command, ...args.map(word)].join(" ") };
    },
  };
}

const claude: AgentTool = {
  name: "claude",
  prefixes: ["CLAUDE", "ANTHROPIC_"],
  secrets: ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"],
  roles: ["phase"],
  banner: "Auth",
  config: (run) => ({ CLAUDE_CONFIG_DIR: toolDir(run, "claude") }),
  args: ["--setting-sources", "user,project"],
  session: (model, options, run) => ({
    ...claudeCode(model, options),
    sessionStorage: sharedSessionStorage(path.join(toolDir(run, "claude"), "projects")),
  }),
  bind: (inputs) => staticBinding(inputs, ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"], ["ANTHROPIC_API_KEY"]),
  write(inputs) {
    const dir = toolDir(inputs.run, "claude");
    mkdirSync(path.join(dir, "skills"), { recursive: true });
    mkdirSync(path.join(dir, "projects"));
    writeFileSync(path.join(dir, "settings.json"), JSON.stringify(claudeSettings(inputs.profile, inputs.hookPath), null, 2) + "\n");
    for (const skill of inputs.skills) symlinkSync(skill, path.join(dir, "skills", path.basename(skill)));
  },
  probes: () => [versionProbe("claude", ["claude", "--version"], ["phase"])],
};

// ---------------------------------------------------------------------------
// git: its own global config, gh's helper as the only credential, and
// command-line config read after every file, the repo's own included.
// ---------------------------------------------------------------------------

const GIT_CLI_CONFIG: [string, string][] = [
  ["credential.helper", ""], // drops every helper configured before
  ["credential.helper", "!gh auth git-credential"],
  ["http.extraHeader", ""], // drops every generic extra header
  ["status.showUntrackedFiles", "normal"], // new files count as work, one line per new directory
];

const IDENTITY_FAILS = (subject: (env: string) => [none: string, other: string]) =>
  (status: number, _line: string, env: string): string | undefined =>
    status === 0 ? undefined : subject(env)[status === 3 ? 0 : 1];

const gitTokenProbe = (url: string, k: number): Probe => ({
  id: `git-token-${k}`,
  argv: [
    "sh", "-c",
    't=$(printf "url=%s\\n\\n" "$1" | GIT_TERMINAL_PROMPT=0 git credential fill 2>/dev/null | sed -n "s/^password=//p") || exit 3; [ -n "$t" ] || exit 3; [ "$t" = "$GH_TOKEN" ]',
    "sh", url,
  ],
  roles: ["driver", "phase"],
  read: "identity",
  fails: IDENTITY_FAILS((env) => [
    `git in ${env} presents no credential for ${url}`,
    `git in ${env} presents another credential for ${url} than GH_TOKEN in ${SECRETS}.`,
  ]),
});

const git: AgentTool = {
  name: "git",
  prefixes: ["GIT_"],
  secrets: [],
  roles: ["driver", "phase"],
  banner: "Auth",
  config: (run) => ({
    GIT_CONFIG_GLOBAL: path.join(toolDir(run, "git"), "config"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: String(GIT_CLI_CONFIG.length),
    ...Object.fromEntries(
      GIT_CLI_CONFIG.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, v]]),
    ),
  }),
  args: [],
  bind: () => NO_BINDING,
  write({ run, gitUser }) {
    const file = path.join(toolDir(run, "git"), "config");
    mkdirSync(path.dirname(file), { recursive: true });
    const set = (...args: string[]) => execFileSync("git", ["config", "--file", file, ...args], { stdio: "ignore" });
    set("user.name", gitUser.name);
    set("user.email", gitUser.email);
    set("url.https://github.com/.insteadOf", "git@github.com:");
    set("--add", "url.https://github.com/.insteadOf", "ssh://git@github.com/");
    set("core.excludesFile", "/dev/null");
  },
  probes: ({ githubUrls }) => [
    versionProbe("git", ["git", "--version"], ["driver", "phase"], [2, 32]),
    ...githubUrls.map((url, i) => gitTokenProbe(url, i + 1)),
  ],
};

/** A remote URL's parts, in `<scheme>://[<user>@]<host>[:<port>]/<path>` or scp form `[<user>@]<host>:<path>`; undefined for a local path. */
type Url = { scheme: string; user?: string; host: string; path: string; rebuild(user: string | undefined): string };

/** The one parser for detecting, masking and removing user info: the user is everything before the authority's last `@`. */
function parseUrl(url: string): Url | undefined {
  const full = url.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/]*)(\/.*)?$/);
  if (full) {
    const [, prefix, authority, rest = ""] = full as unknown as [string, string, string, string?];
    const at = authority.lastIndexOf("@");
    const hostPort = authority.slice(at + 1);
    return {
      scheme: prefix.slice(0, -3).toLowerCase(),
      user: at >= 0 ? authority.slice(0, at) : undefined,
      host: hostPort.replace(/:\d*$/, "").toLowerCase(),
      path: rest.replace(/^\//, ""),
      rebuild: (user) => `${prefix}${user === undefined ? "" : `${user}@`}${hostPort}${rest}`,
    };
  }
  const scp = url.match(/^(?:(.*)@)?([^@/:]+):(.*)$/);
  if (!scp) return undefined;
  const [, user, host, rest] = scp as unknown as [string, string | undefined, string, string];
  return {
    scheme: "ssh",
    user,
    host: host.toLowerCase(),
    path: rest,
    rebuild: (u) => `${u === undefined ? "" : `${u}@`}${host}:${rest}`,
  };
}

/** The URL as a diagnostic may print it: any user info replaced. */
const masked = (url: string): string => {
  const p = parseUrl(url);
  return p?.user === undefined ? url : p.rebuild("***");
};

/**
 * One identity for git: origin pushes to exactly one URL, carries no credentials, gets
 * no extra header, and reaches GitHub over https only, under the run's config.
 * Returns the first refusal, and the GitHub URLs the identity probes check.
 */
export function checkRemote(target: string): { refusal?: string; githubUrls: string[] } {
  const urls = (push: boolean): string[] => {
    try {
      return gitIn(target, ["remote", "get-url", ...(push ? ["--push"] : []), "--all", "origin"]).split("\n").filter(Boolean);
    } catch {
      return []; // no origin: the repository lookup after this names it
    }
  };
  const fetch = urls(false);
  const push = urls(true);
  const all: [kind: "fetch" | "push", url: string][] = [
    ...fetch.map((u): ["fetch", string] => ["fetch", u]),
    ...push.map((u): ["push", string] => ["push", u]),
  ];
  const githubUrls = [...new Set(all.map(([, u]) => u))].filter((u) => parseUrl(u)?.host === "github.com");
  if (push.length > 1) {
    return {
      refusal: `origin has ${push.length} push URLs; a run pushes to exactly one. Keep one: git remote set-url --delete --push origin ${masked(push.at(-1)!)}`,
      githubUrls,
    };
  }
  for (const [kind, url] of all) {
    const p = parseUrl(url);
    if (p?.user !== undefined) {
      return {
        refusal:
          `origin's ${kind} URL carries credentials (${masked(url)}). A run reaches GitHub with GH_TOKEN only; remove them: ` +
          `git remote set-url ${kind === "push" ? "--push " : ""}origin ${p.rebuild(undefined)}`,
        githubUrls,
      };
    }
  }
  for (const url of githubUrls) {
    const header = spawnSync("git", ["config", "--get-urlmatch", "http.extraHeader", url], { cwd: target, encoding: "utf8" }).stdout.trim();
    if (header) {
      return {
        refusal:
          `git sends an extra HTTP header to ${url}, which would stand in for GH_TOKEN. Find it with: ` +
          `git config --show-origin --name-only --get-regexp '^http\\..*extraheader$' and remove it.`,
        githubUrls,
      };
    }
  }
  for (const [kind, url] of all) {
    const p = parseUrl(url);
    if (p?.host === "github.com" && url !== `https://github.com/${p.path}`) {
      return {
        refusal: `origin's ${kind} URL ${masked(url)} reaches GitHub over ${p.scheme}, which this run cannot authenticate; use https://github.com/${p.path}`,
        githubUrls,
      };
    }
  }
  return { githubUrls };
}

/** The identity git commits as in the target repo, read from the launching config. Returns it, or the refusals. */
export function gitUser(target: string): { name: string; email: string } | { refusals: string[] } {
  const read = (key: string): string => {
    try {
      return gitIn(target, ["config", key]);
    } catch {
      return "";
    }
  };
  const name = read("user.name");
  const email = read("user.email");
  const refusals = [
    ...(name ? [] : [`git has no user.name in this repo. Set it: git config --global user.name "<name>"`]),
    ...(email ? [] : [`git has no user.email in this repo. Set it: git config --global user.email "<email>"`]),
  ];
  return refusals.length > 0 ? { refusals } : { name, email };
}

// ---------------------------------------------------------------------------
// gh
// ---------------------------------------------------------------------------

const gh: AgentTool = {
  name: "gh",
  prefixes: ["GH_", "GITHUB_"],
  secrets: ["GH_TOKEN"],
  roles: ["driver", "phase"],
  banner: "Auth",
  config: (run) => ({ GH_CONFIG_DIR: toolDir(run, "gh") }),
  args: [],
  bind: (inputs) => staticBinding(inputs, ["GH_TOKEN"]),
  write: ({ run }) => void mkdirSync(toolDir(run, "gh"), { recursive: true }),
  probes: () => [
    versionProbe("gh", ["gh", "--version"], ["driver", "phase"]),
    {
      id: "gh-token",
      argv: ["sh", "-c", 't=$(gh auth token 2>/dev/null) || exit 3; [ "$t" = "$GH_TOKEN" ]'],
      roles: ["driver", "phase"],
      read: "identity",
      fails: IDENTITY_FAILS((env) => [
        `gh in ${env} cannot present a token`,
        `gh in ${env} presents another token than GH_TOKEN in ${SECRETS}. Every GitHub call of a run acts as one identity; look for a gh wrapper or token source on PATH (command -v gh).`,
      ]),
    },
  ],
};

// ---------------------------------------------------------------------------
// codex: a static key, or the user's own login file linked in place (a
// refresh rewrites the real file through the link, so nothing is orphaned).
// ---------------------------------------------------------------------------

/** A local decode of the access token's expiry, no network call. */
function accessTokenExpiry(auth: unknown): number | undefined {
  const token = (auth as { tokens?: { access_token?: unknown } } | null)?.tokens?.access_token;
  if (typeof token !== "string") return undefined;
  const payload = token.split(".")[1];
  if (!payload) return undefined;
  try {
    const { exp } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof exp === "number" ? exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

export function humanDuration(ms: number): string {
  const hours = Math.max(0, Math.round(ms / 3_600_000));
  return hours >= 48 ? `${Math.round(hours / 24)}d` : `${hours}h`;
}

/** Missing, not JSON, or expired: the login file's problem, or its expiry. Quotes no file content. */
function readLogin(file: string): { problem: string } | { expiresAt?: number } {
  if (!existsSync(file)) return { problem: `${file} does not exist; run \`codex login\`` };
  let auth: unknown;
  try {
    auth = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { problem: `${file} is not valid JSON` };
  }
  const expiresAt = accessTokenExpiry(auth);
  if (expiresAt !== undefined && expiresAt <= Date.now()) {
    return {
      problem:
        `the access token in ${file} expired ${humanDuration(Date.now() - expiresAt)} ago, and ` +
        `clearing that needs an interactive \`codex login\`, which the loop cannot run`,
    };
  }
  return { expiresAt };
}

const realOrNull = (p: string | undefined): string | null => {
  try {
    return p ? realpathSync(p) : null;
  } catch {
    return null;
  }
};

/** Why the login's directory cannot be mounted read-write into a sandbox, or nothing. */
function sharedDirProblem(real: string, launchEnv: Record<string, string | undefined>): string | undefined {
  const dir = path.dirname(real);
  const name = path.basename(real);
  const homes = [realOrNull(path.join(homedir(), ".codex")), realOrNull(launchEnv.CODEX_HOME)];
  let why: string | undefined;
  if (homes.includes(dir)) why = "which is a Codex home";
  else if (lstatSync(dir).uid !== process.getuid?.()) why = "which another user owns";
  else {
    const others = readdirSync(dir).filter((e) => {
      const own = e === name || e === `${name}.lock` || e.startsWith(".auth-");
      return !(own && lstatSync(path.join(dir, e)).isFile());
    });
    if (others.length > 0) why = `which also holds ${others.sort().slice(0, 3).join(", ")}`;
  }
  if (!why) return undefined;
  const q = quote(real);
  // The command sits mid-message: callers end a problem with a period, which a pasted command must not carry.
  return (
    `${real} sits in ${dir}, ${why}, and a sandbox run mounts that directory read-write. Give the login a directory of its own once, with:\n` +
    `  mkdir -m 700 ~/.config/codex-auth && mv -n ${q} ~/.config/codex-auth/auth.json && ` +
    `{ ln -s ~/.config/codex-auth/auth.json ${q} || mv -n ~/.config/codex-auth/auth.json ${q}; }\n` +
    `  which leaves a link at the old path`
  );
}

const codex: AgentTool = {
  name: "codex",
  prefixes: ["CODEX_", "OPENAI_"],
  secrets: ["CODEX_API_KEY", "CODEX_AUTH_FILE"],
  roles: ["review"],
  banner: "Codex",
  config: (run) => ({ CODEX_HOME: toolDir(run, "codex") }),
  args: [],
  bind({ secrets, launchEnv, runtime }) {
    const key = secrets.CODEX_API_KEY?.trim();
    if (key) return { env: { CODEX_API_KEY: key }, outsideDirs: [], label: "CODEX_API_KEY (metered)", revalidate: () => undefined };

    const configured = secrets.CODEX_AUTH_FILE?.trim() || "~/.codex/auth.json";
    const file = configured.startsWith("~/") ? path.join(homedir(), configured.slice(2)) : path.resolve(configured);
    const none = (problem: string): Binding => ({ env: {}, outsideDirs: [], label: "none", problem, revalidate: () => problem });
    const read = readLogin(file);
    if ("problem" in read) return none(read.problem);
    const real = realpathSync(file);
    const shared = runtime.mountsOutside ? sharedDirProblem(real, launchEnv) : undefined;
    if (shared) return none(shared);
    return {
      env: {},
      outsideDirs: [path.dirname(real)],
      link: real,
      label: read.expiresAt === undefined ? real : `${real} (${humanDuration(read.expiresAt - Date.now())} left)`,
      revalidate: () => {
        const again = readLogin(real);
        return "problem" in again ? again.problem : undefined;
      },
    };
  },
  write({ run }, binding) {
    const dir = toolDir(run, "codex");
    mkdirSync(dir, { recursive: true });
    if (binding.link) symlinkSync(binding.link, path.join(dir, "auth.json"));
  },
  probes: () => [versionProbe("codex", ["codex", "--version"], ["review"])],
};

/** The four agent tools, in the order every startup line lists them. */
export const REGISTRY: AgentTool[] = [claude, git, gh, codex];

/** What the policy itself needs in a phase session: the hook runs jq. */
export const POLICY_PROBES: Probe[] = [versionProbe("jq", ["jq", "--version"], ["phase"])];

/** A diagnostic: the Node ABI phase sessions load the copied node_modules under. */
export const ABI_PROBE: Probe = {
  id: "node-abi",
  argv: ["node", "-p", "process.versions.modules"],
  roles: ["phase"],
  read: "abi",
  fails: () => undefined,
};

// ---------------------------------------------------------------------------
// The registry's operations, bound to a given list of tools.
// ---------------------------------------------------------------------------

export function registryOf(tools: AgentTool[]) {
  const ownedPrefixes = [...tools.flatMap((t) => t.prefixes), "TO_DONE_"];
  return {
    tools,
    ownedPrefixes,
    declaredSecrets: tools.flatMap((t) => t.secrets),
    /** Removes every owned variable from `env`, then sets `values`. */
    sanitizeEnv(env: Record<string, string | undefined>, values: Record<string, string>): void {
      for (const name of Object.keys(env)) if (ownedPrefixes.some((p) => name.startsWith(p))) delete env[name];
      Object.assign(env, values);
    },
    bindAll: (inputs: ResolveInputs): Map<string, Binding> => new Map(tools.map((t) => [t.name, t.bind(inputs)])),
    agentEnv(run: string, bindings: Map<string, Binding>, name: RuntimeName): Record<string, string> {
      return Object.assign(
        {},
        ...tools.map((t) => t.config(run)),
        ...tools.map((t) => bindings.get(t.name)?.env ?? {}),
        fixedEnv(name),
      );
    },
    outsideMounts: (bindings: Map<string, Binding>, runtime: Runtime): MountConfig[] =>
      runtime.mountsOutside
        ? [...bindings.values()].flatMap((b) => b.outsideDirs).map((d) => ({ hostPath: d, sandboxPath: d }))
        : [],
    writeTools(inputs: WriteInputs, bindings: Map<string, Binding>): void {
      for (const t of tools) t.write(inputs, bindings.get(t.name)!);
    },
    probes: (inputs: ProbeInputs): Probe[] => [...tools.flatMap((t) => t.probes(inputs)), ...POLICY_PROBES, ABI_PROBE, ...inputs.runtime.reviewProbes],
    sessionTool(): AgentTool {
      const with_ = tools.filter((t) => t.session);
      if (with_.length !== 1) throw new Error(`the registry declares ${with_.length} session tools; exactly one runs phase sessions`);
      return with_[0]!;
    },
  };
}
export type Registry = ReturnType<typeof registryOf>;
