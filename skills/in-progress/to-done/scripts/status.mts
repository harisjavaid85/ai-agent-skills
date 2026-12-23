// The run's state as data: status.json in the run directory, rewritten
// atomically (a temporary file, then a rename) on every change, so a reader
// never parses console.log. Every milestone line goes through say(), so the
// console and the file cannot disagree.

import { renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export type Outcome = {
  /** finished: exit 0. refused: it ended before any phase session started. stopped: any other exit. */
  result: "finished" | "stopped" | "refused";
  exitCode: number;
  /** The last line said as a reason: why it stopped, refused, or kept the PR from a human. Empty when there was none. */
  reason: string;
};

export type Status = {
  schema: 1;
  pid: number;
  slug: string;
  command: string;
  runtime: string;
  base: string | null;
  pr: number | null;
  /** The phase session running or last run; "startup" before the first. */
  phase: string;
  current: { ticket: number; attempt: number } | null;
  /** remaining: the queue as last read, null until the first read. */
  tickets: { closed: number[]; stuck: { ticket: number; branch: string }[]; remaining: number[] | null };
  /** The loop marked the PR ready for a human. */
  handed: boolean;
  outcome: Outcome | null;
};

export class RunStatus {
  #file: string | undefined;
  #reason = "";
  readonly status: Status;

  constructor(pid: number) {
    this.status = {
      schema: 1,
      pid,
      slug: "",
      command: "",
      runtime: "",
      base: null,
      pr: null,
      phase: "startup",
      current: null,
      tickets: { closed: [], stuck: [], remaining: null },
      handed: false,
      outcome: null,
    };
  }

  /** From now on, every change is written to dir/status.json. */
  attach(dir: string, run: Pick<Status, "slug" | "command">): void {
    Object.assign(this.status, run);
    this.#file = path.join(dir, "status.json");
    this.#write();
  }

  /** Applies a change without a console line. */
  update(change: (s: Status) => void): void {
    change(this.status);
    this.#write();
  }

  /** A milestone: prints the line, then applies the change. A reason line, without its indent, is what the outcome reports, unless a later one replaces it. */
  say(line: string, change?: (s: Status) => void, opts: { reason?: boolean } = {}): void {
    console.error(line);
    if (opts.reason) this.#reason = line.trimStart();
    this.update(change ?? (() => {}));
  }

  /** At exit: the outcome, written once. */
  end(exitCode: number): void {
    if (this.status.outcome) return;
    const result = exitCode === 0 ? "finished" : this.status.phase === "startup" ? "refused" : "stopped";
    this.update((s) => {
      s.current = null;
      s.outcome = { result, exitCode, reason: this.#reason };
    });
  }

  #write(): void {
    if (!this.#file) return;
    const tmp = this.#file + ".tmp";
    writeFileSync(tmp, JSON.stringify(this.status, null, 2) + "\n");
    renameSync(tmp, this.#file);
  }
}
