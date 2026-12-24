// The runtime declaration: where a phase session's processes run. The loop
// never tests which runtime it is in; it reads this declaration and the
// agent-tool registry (tools.mts) and derives everything else from them.

import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { constants } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import {
  createBindMountSandboxProvider,
  type AgentProvider,
  type BindMountSandboxHandle,
  type MountConfig,
  type SandboxProvider,
} from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";
import { ContractError, type ProviderError } from "./failures.mts";
import { gitIn, quote } from "./git.mts";
import type { Probe, Role } from "./tools.mts";

export type PermissionMode = "auto" | "bypassPermissions";

/** What the sandbox preconditions check the image against. */
export type ImageCheck = { imageName: string; contract: string; build: string };

export type Runtime = {
  /** The probe runner; "host" is also the driver's. */
  runner: "host" | "docker";
  provider(where: { run: string; session: string; imageName: string }, env: Record<string, string>, mounts: MountConfig[]): SandboxProvider;
  /** The first refusal, in the order each check depends on the one before, or nothing. */
  preconditions(image: ImageCheck): string | undefined;
  /** The runtime's own mounts. */
  mounts(run: string): MountConfig[];
  /** Mounts the bindings' outside directories. */
  mountsOutside: boolean;
  profile: "host" | "guardrails";
  permissionMode: PermissionMode;
  reviewerIsolation: "native" | "external";
  reviewProbes: Probe[];
};

const reviewerSandbox: Probe = {
  id: "reviewer-sandbox",
  argv: ["codex", "sandbox", "--", "true"],
  roles: ["review"],
  read: "usable",
  fails: (status, line) => (status === 0 ? undefined : `Codex's reviewer sandbox cannot start here: ${line}`),
};

function imagePreconditions({ imageName, contract, build }: ImageCheck): string | undefined {
  const info = spawnSync("docker", ["info"], { encoding: "utf8" });
  if (info.status !== 0) return `Docker is not reachable:\n${(info.stderr || info.error?.message || "").trim()}`;
  const label = spawnSync("docker", ["image", "inspect", "--format", '{{ index .Config.Labels "to-done.contract" }}', imageName], {
    encoding: "utf8",
  });
  if (label.status !== 0) return `Docker image "${imageName}" not found. Build it with:\n  ${build}`;
  const got = label.stdout.trim();
  if (!got || got === "<no value>") {
    return `Refusing to start: image ${imageName} carries no to-done.contract label, so it predates this version. Rebuild it: ${build}`;
  }
  if (got !== contract) {
    return (
      `Refusing to start: image ${imageName} was built from other Dockerfiles (contract ${got.slice(0, 12)}; this run needs ${contract.slice(0, 12)}). ` +
      `Rebuild it from a checkout whose to-done Dockerfile matches this run's skills: ${build}`
    );
  }
  return undefined;
}

export const RUNTIMES = {
  host: {
    runner: "host",
    provider: ({ session }) => hostProvider({ session }),
    preconditions: () => undefined,
    mounts: () => [],
    mountsOutside: false,
    profile: "host",
    permissionMode: "auto",
    reviewerIsolation: "native",
    reviewProbes: [reviewerSandbox],
  },
  sandbox: {
    runner: "docker",
    provider: ({ imageName }, env, mounts) => docker({ imageName, env, mounts }),
    preconditions: imagePreconditions,
    mounts: (run) => [
      { hostPath: run, sandboxPath: run },
      { hostPath: path.join(run, "skills"), sandboxPath: path.join(run, "skills"), readonly: true },
    ],
    mountsOutside: true,
    profile: "guardrails",
    permissionMode: "bypassPermissions",
    reviewerIsolation: "external",
    reviewProbes: [],
  },
} satisfies Record<string, Runtime>;
export type RuntimeName = keyof typeof RUNTIMES;
export const RUNTIME_NAMES = Object.keys(RUNTIMES) as RuntimeName[];

/** Derived, not declared: the env every phase session gets besides the registry's. */
export function fixedEnv(name: RuntimeName): Record<string, string> {
  return { TO_DONE_RUNTIME: name, CI: "true", CROSS_CHECK_REVIEWER_SANDBOX: RUNTIMES[name].reviewerIsolation };
}

export type ProbeEnvironment = { label: string; runner: Runtime["runner"]; roles: Role[] };

/** The driver's environment (always the host runner), plus the runtime's when that is another one. */
export function probeEnvironments(name: RuntimeName): ProbeEnvironment[] {
  const runtime: Runtime = RUNTIMES[name];
  const own = `the ${name} runtime`;
  if (runtime.runner === "host") return [{ label: own, runner: "host", roles: ["driver", "phase", "review"] }];
  return [
    { label: "the driver", runner: "host", roles: ["driver"] },
    { label: own, runner: runtime.runner, roles: ["phase", "review"] },
  ];
}

/** The target and its git directories as sandcastle mounts them for a session, so a probe reads the same repository config. */
export function repoMounts(target: string): string[] {
  const rev = (arg: string) =>
    path.resolve(target, gitIn(target, ["rev-parse", arg]));
  const inside = (p: string) => p === target || p.startsWith(target + path.sep);
  return [target, ...new Set([rev("--absolute-git-dir"), rev("--git-common-dir")].filter((p) => !inside(p)))];
}

// ---------------------------------------------------------------------------
// Probes: one script per environment, one tab-separated line per probe. The
// identity probes compare inside the script and report only an exit status.
// ---------------------------------------------------------------------------

export function probeScript(probes: Probe[], roles: Role[]): string {
  const lines = [
    // A failure reports its first line; a success the first line holding a version (a tool may warn first).
    `p() { n=$1; shift; out=$("$@" 2>&1); s=$?; l=$(printf '%s\\n' "$out" | head -n 1); [ "$s" = 0 ] && l=$(printf '%s\\n' "$out" | grep -m 1 '[0-9][.][0-9]' || printf '%s\\n' "$l"); printf '%s\\t%s\\t%s\\n' "$n" "$s" "$l"; }`,
    `q() { n=$1; shift; "$@" >/dev/null 2>&1; printf '%s\\t%s\\t\\n' "$n" "$?"; }`,
  ];
  for (const probe of probes) {
    if (!probe.roles.some((r) => roles.includes(r))) continue;
    lines.push([probe.read === "identity" ? "q" : "p", probe.id, ...probe.argv.map((a) => quote(a))].join(" "));
  }
  return lines.join("\n") + "\n";
}

export function readProbes(output: string): Map<string, { status: number; line: string }> {
  const results = new Map<string, { status: number; line: string }>();
  for (const line of output.split("\n")) {
    const [id, status, ...rest] = line.split("\t");
    if (id && status !== undefined && /^\d+$/.test(status)) results.set(id, { status: Number(status), line: rest.join("\t") });
  }
  return results;
}

/** Runs a probe script in an environment, as a phase session there would see it. */
export function runProbeScript(
  environment: ProbeEnvironment,
  script: string,
  where: { target: string; run: string; imageName: string; envNames: string[] },
): string {
  const r =
    environment.runner === "host"
      ? spawnSync("sh", ["-c", script], { cwd: where.target, encoding: "utf8" })
      : spawnSync(
          "docker",
          [
            "run", "--rm", "--entrypoint", "sh",
            ...repoMounts(where.target).flatMap((d) => ["-v", `${d}:${d}:ro`]),
            // Read-write, as a session mounts it: codex writes under its CODEX_HOME there.
            "-v", `${where.run}:${where.run}`,
            "-w", where.target,
            ...where.envNames.flatMap((n) => ["-e", n]),
            where.imageName, "-c", script,
          ],
          { encoding: "utf8" },
        );
  return r.stdout ?? "";
}

/** The image contract: the base Dockerfile and the repo overlay, hashed the way build-image.sh labels it. */
export function contractOf(baseDockerfile: string, overlay: string | undefined): string {
  const h = (s: string) => createHash("sha256").update(s).digest("hex");
  return h(`base:${h(baseDockerfile)}\noverlay:${overlay === undefined ? "none" : h(overlay)}\n`);
}

// ---------------------------------------------------------------------------
// Host provider: sandcastle's bind-mount provider over this machine. Each
// command leads its own process group, and closing the handle ends every
// process in its groups, as removing a container ends every process in it.
// ---------------------------------------------------------------------------

/** Members of a process group that are alive; a zombie is dead. Linux only. */
export function liveMembers(pgid: number): number {
  let n = 0;
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    let stat: string;
    try {
      stat = readFileSync(`/proc/${entry}/stat`, "utf8");
    } catch {
      continue; // gone before its file was read
    }
    // The command name may hold spaces and parentheses: fields follow the last ")".
    const [state, , pgrp] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (Number(pgrp) === pgid && state !== "Z") n++;
  }
  return n;
}

type Kill = (pid: number, signal: NodeJS.Signals) => void;
const signalGroup = (kill: Kill, pgid: number, signal: NodeJS.Signals): void => {
  try {
    kill(-pgid, signal);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
  }
};
const survived = (pgid: number, session: string): string =>
  `Warning: process group ${pgid} of the ${session} session survived SIGKILL; see it with: ps -o pid,stat,cmd -g ${pgid}`;

/** Every open group of this process, for the signal and exit teardown. */
const openGroups = new Map<number, string>();
let teardownKill: Kill = (pid, sig) => process.kill(pid, sig);
let handlersInstalled = false;
let tornDown = false;

/** Ends `groups`: SIGTERM, up to 10 s, SIGKILL, up to 5 s. `wait` sleeps 100 ms. Returns the survivors. */
function endGroups(groups: Set<number>, kill: Kill, wait: () => void | Promise<void>): Promise<number[]> | number[] {
  const live = () => [...groups].filter((g) => liveMembers(g) > 0);
  const poll = (ms: number): Promise<void> | void => {
    const deadline = Date.now() + ms;
    const step = (): Promise<void> | void => {
      if (live().length === 0 || Date.now() >= deadline) return;
      const w = wait();
      return w instanceof Promise ? w.then(step) : step();
    };
    return step();
  };
  for (const g of groups) signalGroup(kill, g, "SIGTERM");
  const afterTerm = () => {
    for (const g of live()) signalGroup(kill, g, "SIGKILL");
    const p = poll(5_000);
    return p instanceof Promise ? p.then(live) : live();
  };
  const p = poll(10_000);
  return p instanceof Promise ? p.then(afterTerm) : (afterTerm() as number[]);
}

const syncSleep = (): void => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100) as unknown as void;

/**
 * The teardown a signal or an exit runs: synchronous, as docker()'s is, so no
 * driver code runs before every open group is gone. Once per process.
 */
export function teardownAll(): void {
  if (tornDown) return;
  tornDown = true;
  const groups = new Set(openGroups.keys());
  if (groups.size === 0) return;
  for (const g of endGroups(groups, teardownKill, syncSleep) as number[]) told.warn(survived(g, openGroups.get(g)!));
}

/** The signals that end a driver, which tears its sessions down first. */
export const ENDING_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** What the process tells its driver: the signal that ends it, before the exit, and each warning. */
const told = { signal: (_name: string): void => {}, warn: (line: string): void => console.error(line) };

/** The one handler of a signal and an exit. The driver calls it first, so whatever ends the run has a reason. */
export function installHandlers(tell: Partial<typeof told> = {}): void {
  Object.assign(told, tell);
  if (handlersInstalled) return;
  handlersInstalled = true;
  for (const signal of ENDING_SIGNALS) {
    process.on(signal, () => {
      teardownAll();
      told.signal(signal);
      process.exit(128 + constants.signals[signal]);
    });
  }
  process.on("exit", teardownAll);
}

/** Keeps the last `max` characters. */
const tail = (max: number) => {
  let s = "";
  return { push: (c: string) => void (s = (s + c).slice(-max)), toString: () => s };
};

export function hostProvider({ session, kill = (pid, sig) => process.kill(pid, sig) }: { session: string; kill?: Kill }): SandboxProvider {
  teardownKill = kill;
  installHandlers();
  return createBindMountSandboxProvider({
    name: "host",
    create: async (options): Promise<BindMountSandboxHandle> => {
      const groups = new Set<number>();
      const env = { ...process.env, ...options.env };
      const worktreePath = options.worktreePath;
      const copy = async (src: string, dest: string): Promise<void> => {
        if (path.resolve(src) === path.resolve(dest)) return;
        mkdirSync(path.dirname(dest), { recursive: true });
        copyFileSync(src, dest);
      };
      return {
        worktreePath,
        exec: (command, opts) =>
          new Promise((resolve, reject) => {
            const proc = spawn("sh", ["-c", command], {
              cwd: opts?.cwd ?? worktreePath,
              env,
              detached: true,
              stdio: [opts?.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
            });
            if (proc.pid !== undefined) {
              groups.add(proc.pid);
              openGroups.set(proc.pid, session);
            }
            // A command that exits before reading its input closes the pipe (EPIPE); its exit code tells.
            if (opts?.stdin !== undefined) proc.stdin!.on("error", () => {}).end(opts.stdin);
            proc.on("error", (e) => reject(new Error(`exec failed: ${e.message}`)));
            const out = tail(1 << 20);
            const err = tail(1 << 20);
            createInterface({ input: proc.stdout! }).on("line", (line) => {
              out.push(line + "\n");
              opts?.onLine?.(line);
            });
            proc.stderr!.on("data", (d) => err.push(String(d)));
            proc.on("close", (code, signal) =>
              resolve({
                stdout: out.toString(),
                stderr: err.toString(),
                exitCode: code ?? 128 + (signal ? constants.signals[signal] : 0),
              }),
            );
          }),
        copyFileIn: copy,
        copyFileOut: copy,
        close: async () => {
          const left = await endGroups(groups, kill, () => new Promise((r) => setTimeout(r, 100)));
          for (const g of [...groups]) {
            if (left.includes(g)) continue;
            groups.delete(g);
            openGroups.delete(g);
          }
          for (const g of left) told.warn(survived(g, session));
        },
      };
    },
  });
}

// ---------------------------------------------------------------------------
// The session boundary: one decorator for both runtimes, checking every agent
// invocation of a session.
// ---------------------------------------------------------------------------

/** The repo Claude configuration a phase session loads besides the profile (`--setting-sources user,project`). */
const CLAUDE_INPUTS = [".claude", "CLAUDE.md", ".mcp.json"];
const LOCAL_SETTINGS = ".claude/settings.local.json";

/** Absent is the only error the check may read as "nothing there". */
const absent = (e: unknown): boolean => ["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "");

/**
 * The worktree check, before every agent invocation: the worktree's Claude
 * inputs are as committed, ignored files included, and so is every file a
 * link among them reaches; no link leads out of the worktree; no repo skill
 * shadows a run skill. Returns the violation, or undefined; throws when it
 * cannot tell.
 */
export function worktreeViolation(session: string, worktree: string, skillNames: string[]): string | undefined {
  const root = realpathSync(worktree);

  // The effective inputs: the declared paths, every link met while resolving
  // them (each a hop of its own), and every file a link leads to, missing ones
  // included so a deleted tracked target shows.
  const reached: string[] = [];
  /** Every component a resolution passed that is not a link now: each must not have been a committed link. */
  const passed = new Set<string>();

  /** Resolves a path component by component, as the filesystem does: a link before any `..` after it. */
  const resolve = (rel: string): { real: string; exists: boolean } | { outside: string } => {
    const queue = rel.split(path.sep);
    const cur: string[] = [];
    let hops = 0;
    let lastLink = rel;
    while (queue.length > 0) {
      const part = queue.shift()!;
      if (part === "" || part === ".") continue;
      if (part === "..") {
        if (cur.length === 0) return { outside: lastLink };
        cur.pop();
        continue;
      }
      cur.push(part);
      let stat;
      try {
        stat = lstatSync(path.join(root, ...cur));
      } catch (e) {
        if (!absent(e)) throw e;
        // The missing component itself is an input too: a deleted committed link shows only under its own name.
        reached.push(path.join(...cur));
        return { real: path.join(...cur, ...queue.filter((p) => p !== "" && p !== ".")), exists: false };
      }
      if (!stat.isSymbolicLink()) {
        passed.add(path.join(...cur));
        continue;
      }
      if (++hops > 40) throw new Error(`too many links resolving ${rel}`);
      lastLink = path.join(...cur);
      reached.push(lastLink);
      const target = readlinkSync(path.join(root, ...cur));
      cur.pop();
      if (path.isAbsolute(target)) {
        // Components kept as written: a later `..` applies after the links before it resolve.
        if (target !== root && !target.startsWith(root + path.sep)) return { outside: lastLink };
        cur.length = 0;
        queue.unshift(...target.slice(root.length + 1).split(path.sep));
      } else {
        queue.unshift(...target.split(path.sep));
      }
    }
    return { real: path.join(...cur), exists: true };
  };

  /** Directories already walked: a link cycle or two aliases of one directory walk it once. */
  const walked = new Set<string>();
  /** viaLink: reached through a link, so even the local settings file is an input then. */
  const follow = (rel: string, viaLink: boolean): string | undefined => {
    if (!viaLink && rel === LOCAL_SETTINGS) return undefined;
    const before = reached.length;
    const r = resolve(rel);
    if ("outside" in r) return `the ${session} worktree's ${r.outside} links outside it`;
    const linked = viaLink || reached.length > before;
    if (linked) reached.push(r.real);
    if (r.exists && lstatSync(path.join(root, r.real)).isDirectory()) {
      if (walked.has(r.real)) return undefined;
      walked.add(r.real);
      for (const entry of readdirSync(path.join(root, r.real))) {
        const v = follow(path.join(r.real, entry), linked);
        if (v) return v;
      }
    }
    return undefined;
  };
  for (const input of CLAUDE_INPUTS) {
    const v = follow(input, false);
    if (v) return v;
  }

  // A committed link replaced by a directory or a file redirects what loads; git status of its
  // path alone would not show it without pulling in everything below it.
  if (passed.size > 0) {
    const committed = gitIn(root, ["ls-tree", "-z", "HEAD", "--", ...[...passed].map((p) => `:(literal)${p}`)], { trim: false });
    for (const entry of committed.split("\0")) {
      const [meta, name] = entry.split("\t");
      if (meta?.startsWith("120000 ") && name && passed.has(name)) {
        return `the ${session} worktree has uncommitted Claude configuration: ${name}`;
      }
    }
  }

  // Untrimmed: each line's two status columns may start with a space.
  const status = gitIn(root, [
    "status", "--porcelain", "--ignored=traditional", "--untracked-files=all", "--",
    ...CLAUDE_INPUTS,
    ...[...new Set(reached)].map((p) => `:(literal)${p}`),
    // The local settings file is no input of its own; reached through a link, it is.
    ...(reached.includes(LOCAL_SETTINGS) ? [] : [`:(exclude)${LOCAL_SETTINGS}`]),
  ], { trim: false });
  const first = status.split("\n")[0];
  if (first) return `the ${session} worktree has uncommitted Claude configuration: ${first.slice(3)}`;

  const names = new Set(skillNames.map((d) => path.basename(d)));
  let repoSkills: string[] = [];
  try {
    repoSkills = readdirSync(path.join(root, ".claude/skills"));
  } catch (e) {
    if (!absent(e)) throw e;
  }
  const shadow = repoSkills.find((name) => names.has(name));
  if (shadow) return `the target repo's .claude/skills/${shadow} shadows the run's skill ${shadow}; rename one of them`;
  return undefined;
}

export type Declared = {
  session: string;
  /** The run's agent env, with its values: all a session's env, whatever sandcastle merged. */
  env: Record<string, string>;
  permissionMode: PermissionMode;
  /** The run's collected skill directories, which no repo skill may shadow. */
  skills: string[];
};

/** One stream line before the init event: what it means for the check. */
export function checkInit(line: string, declared: Pick<Declared, "session" | "permissionMode">): "init-ok" | "pre-init" | "not-json" | string {
  let event: { type?: unknown; subtype?: unknown; permissionMode?: unknown };
  try {
    event = JSON.parse(line);
  } catch {
    return "not-json";
  }
  if (typeof event !== "object" || event === null) return "not-json";
  if (event.type === "system" && event.subtype === "init") {
    return event.permissionMode === declared.permissionMode
      ? "init-ok"
      : `the ${declared.session} session started in permission mode ${String(event.permissionMode)}, not ${declared.permissionMode}. ` +
          `Claude Code starts in Manual mode when auto mode is unavailable to this account or model.`;
  }
  if (event.type === "system") return "pre-init";
  return `an agent invocation of the ${declared.session} session reported a ${String(event.type)} event before its init event, so its permission mode is unverified`;
}

/** An agent invocation, and the provider's error when it ended with one. */
type Invocation = { error?: ProviderError };

/** What a stream line says of its invocation's end: only Claude Code's result event does. */
function endOf(line: string): Invocation | undefined {
  try {
    const event = JSON.parse(line) as { type?: unknown; is_error?: unknown; api_error_status?: number | null; result?: string };
    if (event.type !== "result") return undefined;
    return event.is_error === true ? { error: { status: event.api_error_status ?? null, text: event.result ?? "" } } : {};
  } catch {
    return undefined;
  }
}

/** last: the session's last agent invocation, undefined while its worktree is still being set up. */
export type Boundary = { agent: AgentProvider; provider: SandboxProvider; violation(): string | undefined; last(): Invocation | undefined };

export function boundary(agent: AgentProvider, provider: SandboxProvider, declared: Declared): Boundary {
  let violation: string | undefined;
  let last: Invocation | undefined;
  const invocations = new Set<string>();
  const noInit = `an agent invocation of the ${declared.session} session reported no init event, so its permission mode is unverified`;

  const wrappedAgent: AgentProvider = {
    ...agent,
    buildPrintCommand(options) {
      const cmd = agent.buildPrintCommand(options);
      invocations.add(cmd.command);
      return cmd;
    },
  };

  const wrap = (handle: BindMountSandboxHandle, hostWorktree: string): BindMountSandboxHandle => {
    const violate = (v: string): ContractError => {
      violation ??= v;
      void handle.close().catch(() => {});
      return new ContractError(violation);
    };
    return {
      ...handle,
      exec: async (command, options) => {
        if (violation) throw new ContractError(violation);
        if (!invocations.has(command)) return handle.exec(command, options);
        let before: string | undefined;
        try {
          before = worktreeViolation(declared.session, hostWorktree, declared.skills);
        } catch (e) {
          before = `the ${declared.session} worktree's Claude configuration could not be checked: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`;
        }
        if (before) throw violate(before);
        let init = false;
        last = {};
        const onLine = (line: string): void => {
          last = endOf(line) ?? last;
          if (!init && !violation) {
            const r = checkInit(line, declared);
            if (r === "init-ok") init = true;
            else if (r !== "pre-init" && r !== "not-json") violate(r);
          }
          options?.onLine?.(line);
        };
        let result;
        try {
          result = await handle.exec(command, { ...options, onLine });
        } catch (e) {
          if (!init) violate(noInit);
          throw e;
        }
        if (!init) violate(noInit);
        if (violation) throw new ContractError(violation);
        return result;
      },
    };
  };

  const p = provider as SandboxProvider & { create(o: { worktreePath: string; env: Record<string, string> }): Promise<BindMountSandboxHandle> };
  const wrappedProvider = {
    ...p,
    create: async (options: { worktreePath: string; env: Record<string, string> }) => {
      last = undefined;
      return wrap(await p.create({ ...options, env: declared.env }), options.worktreePath);
    },
  } as unknown as SandboxProvider;

  return { agent: wrappedAgent, provider: wrappedProvider, violation: () => violation, last: () => last };
}
