import { execFileSync, execSync } from "node:child_process";

export const sh = (command: string): string =>
  execSync(command, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

/** Like `sh`, but pipes `input` to stdin (for a free-text `git commit -F -`). */
export const shInput = (command: string, input: string): string =>
  execSync(command, { encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"] }).trim();

export const git = (args: string): string => sh(`git ${args}`);

/** git in `dir` with an argument list, no shell. Trimmed, unless `trim: false` keeps porcelain whose first column may be a space. */
export const gitIn = (dir: string, args: string[], opts: { env?: NodeJS.ProcessEnv; trim?: boolean } = {}): string => {
  const out = execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: opts.env, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 30 });
  return opts.trim === false ? out : out.trim();
};

/** One shell word, whatever the value holds: a branch name may carry any character git allows. */
export const quote = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/** One shell word for a command a human reads: quoted only when it needs to be. */
export const word = (s: string): string => (/^[A-Za-z0-9_./=:,@%+-]+$/.test(s) ? s : quote(s));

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
