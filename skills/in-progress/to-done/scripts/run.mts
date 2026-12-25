// One invocation's run: its settings, its private run directory, the driver
// lock that makes one spec one driver, and the commands that repeat it.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { Refusal } from "./failures.mts";
import { gitIn, word } from "./git.mts";

// ---------------------------------------------------------------------------
// Settings: keyword, then the launching environment, then
// .to-done/config, then the default.
// ---------------------------------------------------------------------------

export type Level = "keyword" | "environment" | ".to-done/config" | "default";
export type Setting = { value: string; level: Level };
/** Every TO_DONE_* setting that has a value, by name. */
export type Settings = Map<string, Setting>;

/** The keywords that are settings; `base=`, `since=` and `run=` are keyword-only. */
export const SETTING_KEYWORDS = { runtime: "TO_DONE_RUNTIME", skills: "TO_DONE_SKILLS" } as const;
export const DEFAULTS: Record<string, string> = { TO_DONE_RUNTIME: "host", TO_DONE_SKILLS: "HEAD" };

export function resolveSettings(
  keywords: Partial<Record<keyof typeof SETTING_KEYWORDS, string>>,
  env: Record<string, string | undefined>,
  config: Record<string, string>,
): Settings {
  const named = new Map<string, string>();
  for (const [k, name] of Object.entries(SETTING_KEYWORDS)) {
    const v = keywords[k as keyof typeof SETTING_KEYWORDS];
    if (v !== undefined) named.set(name, v);
  }
  const names = new Set([
    ...named.keys(),
    ...Object.keys(env).filter((k) => k.startsWith("TO_DONE_")),
    ...Object.keys(config).filter((k) => k.startsWith("TO_DONE_")),
    ...Object.keys(DEFAULTS),
  ]);
  const settings: Settings = new Map();
  for (const name of [...names].sort()) {
    const levels: [Level, string | undefined][] = [
      ["keyword", named.get(name)],
      ["environment", env[name]],
      [".to-done/config", config[name]],
      ["default", DEFAULTS[name]],
    ];
    const hit = levels.find(([, v]) => v !== undefined && v.trim() !== "");
    if (hit) settings.set(name, { value: hit[1]!.trim(), level: hit[0] });
  }
  return settings;
}

/** The startup `Settings:` line. */
export function settingsLine(settings: Settings): string {
  const set = [...settings].filter(([, s]) => s.level !== "default");
  return set.length === 0 ? "Settings: defaults" : `Settings: ${set.map(([n, s]) => `${n}=${s.value} (${s.level})`).join("  ")}`;
}

/** `KEY=value` lines; comments and blanks skipped. A warning names a bad line by number, never its text. */
export function parseEnvFile(file: string, warn: (line: string) => void = console.error): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(file)) return out;
  readFileSync(file, "utf8").split("\n").forEach((line, i) => {
    if (/^\s*(#|$)/.test(line)) return;
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) return warn(`Warning: ignoring unparseable line ${i + 1} in ${file}`);
    out[match[1]!] = match[2]!.trim().replace(/^(['"])([\s\S]*)\1$/, "$2");
  });
  return out;
}

/**
 * The command that runs a phase again as this run did: each setting a keyword
 * or the launching environment gave, as a keyword. A value from the config or
 * a default resolves the same way again.
 */
export function rerunCommand(loopPath: string, slug: string, phase: string, settings: Settings, base?: string, since?: string): string {
  const args = ["node", loopPath, slug, phase];
  if (since !== undefined) args.push(`since=${since}`);
  if (base !== undefined) args.push(`base=${base}`);
  for (const [keyword, name] of Object.entries(SETTING_KEYWORDS)) {
    const s = settings.get(name);
    if (s && (s.level === "keyword" || s.level === "environment")) args.push(`${keyword}=${s.value}`);
  }
  return args.map(word).join(" ");
}

// ---------------------------------------------------------------------------
// Run directory: private (0700), one per invocation, gitignored.
// ---------------------------------------------------------------------------

const stamp = (now: Date): string => now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

export const runsDir = (target: string): string => path.join(target, ".to-done", "runs");

export const runDirFor = (target: string, slug: string, pid: number, now: Date): string =>
  path.join(runsDir(target), `${slug}-${stamp(now)}-${pid}`);

/** A run's own directory, made atomically. */
export function createRun(dir: string): void {
  try {
    mkdirSync(path.dirname(dir), { recursive: true });
  } catch (e) {
    throw new Refusal(`could not create ${dir}: ${(e as Error).message}`);
  }
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Refusal(`${dir} already exists; every invocation gets its own run directory.`);
    }
    throw new Refusal(`could not create ${dir}: ${(e as Error).message}`);
  }
}

/** The directory a launch made (the loop's own, or a caller's passing run=): directly under <runs>, a real directory of ours, 0700, holding only console.log. */
export function adoptRun(runs: string, dir: string): void {
  const refuse = () =>
    new Refusal(`run=${dir} must be a fresh directory under ${runs}, mode 0700, holding only console.log; the loop's launch creates it.`);
  try {
    const stat = lstatSync(dir);
    const ok =
      realpathSync(path.dirname(path.resolve(dir))) === realpathSync(runs) &&
      stat.isDirectory() &&
      stat.uid === process.getuid?.() &&
      (stat.mode & 0o777) === 0o700 &&
      readdirSync(dir).every((e) => e === "console.log");
    if (!ok) throw refuse();
  } catch (e) {
    throw e instanceof Refusal ? e : refuse();
  }
}

/**
 * The exact paths the loop and sandcastle write inside the repo must be ignored
 * by the repo's own rules (its .gitignore files and .git/info/exclude), and
 * none of it tracked, each in the worktree that holds it: the secrets in the
 * main worktree, the launch's own paths in the launching one. Sandcastle writes
 * only its worktrees there. Returns the refusal items.
 */
export function checkIgnored(target: string, runDir: string, secrets: Secrets): string[] {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const items: string[] = [];
  const paths = [
    { worktree: secrets.worktree, ignored: SECRETS_PATH, tracked: SECRETS_PATH },
    { worktree: target, ignored: `${path.relative(target, runDir)}/`, tracked: ".to-done/runs" },
    { worktree: target, ignored: ".sandcastle/worktrees/", tracked: ".sandcastle/worktrees" },
  ];
  const named = (worktree: string, p: string) => (worktree === target ? p : path.join(worktree, p));
  for (const { worktree, ignored: p } of paths) {
    const ignored = spawnSync("git", ["-c", "core.excludesFile=/dev/null", "check-ignore", "-q", p], { cwd: worktree, env });
    if (ignored.status !== 0) {
      items.push(`${named(worktree, p)} is not gitignored by this repo; .to-done/.gitignore needs runs/ and secrets, and the root .gitignore needs .sandcastle/ (or .sandcastle/.gitignore needs worktrees/)`);
    }
  }
  for (const { worktree, tracked: p } of paths) {
    const tracked = gitIn(worktree, ["ls-files", "--", p], { env });
    const git = worktree === target ? "git" : `git -C ${word(worktree)}`;
    if (tracked) items.push(`${named(worktree, p)} is tracked; untrack it: ${git} rm -r --cached ${p}`);
  }
  return items;
}

// ---------------------------------------------------------------------------
// The driver lock: one driver per spec of a repository.
// ---------------------------------------------------------------------------

/** The repository's main worktree (a bare repository's own directory): the one home of per-repository files that are never committed. */
export const mainWorktreeOf = (target: string): string =>
  gitIn(target, ["worktree", "list", "--porcelain"]).split("\n")[0]!.replace(/^worktree /, "");

const SECRETS_PATH = ".to-done/secrets";
/** The run's credentials file and the worktree that holds it. */
export type Secrets = { worktree: string; file: string };

/** Resolved once per run: the main worktree's `.to-done/secrets`, whichever worktree launches. */
export function secretsOf(target: string): Secrets {
  const worktree = mainWorktreeOf(target);
  return { worktree, file: path.join(worktree, SECRETS_PATH) };
}

/** commonDir: the real path of the repository's `git rev-parse --git-common-dir`. */
export type Spec = { commonDir: string; slug: string };

export const specOf = (target: string, slug: string): Spec => ({
  commonDir: realpathSync(path.resolve(target, gitIn(target, ["rev-parse", "--git-common-dir"]))),
  slug,
});

const lockName = (spec: Spec): string =>
  `\0to-done:${createHash("sha256").update(`${spec.commonDir}\0${spec.slug}`).digest("hex")}`;

/** Who holds the lock, as its server answers: `<pid>\t<run>`, or undefined after 1 s. */
function askHolder(name: string): Promise<{ pid: string; run: string } | undefined> {
  return new Promise((resolve) => {
    let data = "";
    const sock = net.connect(name);
    const done = (v: { pid: string; run: string } | undefined) => {
      clearTimeout(timer);
      sock.destroy();
      resolve(v);
    };
    const timer = setTimeout(() => done(undefined), 1000);
    sock.on("data", (d) => {
      data += d;
      const line = data.split("\n")[0]!;
      if (data.includes("\n")) {
        const [pid, run] = line.split("\t");
        done(pid && run ? { pid, run } : undefined);
      }
    });
    sock.on("error", () => done(undefined));
    sock.on("end", () => done(undefined));
  });
}

/**
 * Takes the spec's lock: an abstract Unix socket the kernel releases when the
 * process ends, however it ends. Held until then; it never keeps the process alive.
 */
export async function takeLock(spec: Spec, holder: { pid: number; run: string }): Promise<void> {
  const name = lockName(spec);
  const server = net.createServer((sock) => sock.end(`${holder.pid}\t${holder.run}\n`));
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(name, () => resolve());
    });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
    const other = await askHolder(name);
    throw new Refusal(
      other
        ? `another to-done run of ${spec.slug} is running in this repository: pid ${other.pid}, run ${other.run}. Wait for it, or stop it: kill ${other.pid}`
        : `another to-done run of ${spec.slug} is running in this repository; its pid could not be read.`,
    );
  }
  server.unref();
}
