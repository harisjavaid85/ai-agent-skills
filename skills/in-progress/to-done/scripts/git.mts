import { execFileSync, execSync } from "node:child_process";

export const sh = (command: string): string =>
  execSync(command, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 1 << 30,
  }).trim();

/** Like `sh`, but pipes `input` to stdin (for a free-text `git commit -F -`). */
export const shInput = (command: string, input: string): string =>
  execSync(command, { encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"] }).trim();

export const git = (args: string): string => sh(`git ${args}`);

/** git in `dir` with an argument list, no shell, `input` on its stdin. Trimmed, unless `trim: false` keeps porcelain whose first column may be a space. */
export const gitIn = (dir: string, args: string[], opts: { env?: NodeJS.ProcessEnv; trim?: boolean; input?: string } = {}): string => {
  const out = execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: opts.env, input: opts.input, stdio: [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"], maxBuffer: 1 << 30 });
  return opts.trim === false ? out : out.trim();
};

/**
 * The full id of the one commit that `id` names, given as a full or abbreviated
 * hex object id; undefined otherwise. A hex id means the same object from every
 * worktree and at any time, unlike HEAD or a branch name. The id is a prefix of
 * the full one, no longer than the repository's object format allows: git
 * disambiguates an overlong id by its prefix alone.
 */
export const commitOf = (dir: string, id: string): string | undefined => {
  const length = gitIn(dir, ["rev-parse", "--show-object-format"]) === "sha256" ? 64 : 40;
  if (!new RegExp(`^[0-9a-f]{4,${length}}$`).test(id)) return undefined;
  const matches = gitIn(dir, ["rev-parse", "--disambiguate=" + id]).split("\n").filter(Boolean);
  if (matches.length !== 1 || !matches[0].startsWith(id)) return undefined;
  return gitIn(dir, ["cat-file", "-t", matches[0]]) === "commit" ? matches[0] : undefined;
};

/** One shell word, whatever the value holds: a branch name may carry any character git allows. */
export const quote = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/** One shell word for a command a human reads: quoted only when it needs to be. */
export const word = (s: string): string => (/^[A-Za-z0-9_./=:,@%+-]+$/.test(s) ? s : quote(s));

/** What a failure reported, without the text of any command that failed: a command can name anything, a ticket numbered 401 included. "" when it reported nothing. */
export const said = (e: unknown): string => message(e).replace(/Command failed: .*(\n|$)/g, "").trim();

/**
 * Everything the error says. `execSync` sets `message` to "Command failed: <cmd>"
 * and puts the real reason in `stderr`, so the first line alone names the command
 * with no reason attached.
 */
export const message = (e: unknown): string => {
  if (!(e instanceof Error)) return String(e).trim();
  const stderr = (e as { stderr?: unknown }).stderr?.toString().trim();
  return (stderr ? `${e.message.split("\n")[0]}\n${stderr}` : e.message).trim();
};

/** Why a failure happened, for a line that already names what was tried. */
export const explain = (e: unknown): string => said(e) || message(e);
