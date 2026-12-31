// The run's state as data: status.json in the run directory, rewritten
// atomically (a temporary file, then a rename) on every change, so a reader
// never parses console.log. Every milestone line goes through say(), and every
// line that needs a person through attend(), so the console and the file cannot
// disagree. A line is the reason or attention, never both: the caller decides.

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
  /**
   * remaining: the queue as last read, null until the first read. stuck: every
   * open ticket that this run tried or that has a saved copy, its branch null
   * when it has none.
   */
  tickets: { closed: number[]; stuck: { ticket: number; branch: string | null }[]; remaining: number[] | null };
  /** This run handed the PR over: it marked it ready for a human. */
  handed: boolean;
  /** What else needs a person, besides outcome.reason: one line each. */
  attention: string[];
  outcome: Outcome | null;
};

export class RunStatus {
  #file: string | undefined;
  #reason = "";
  readonly #attention = new Map<string, string>();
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
      attention: [],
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

  /** A line a person must act on: printed, and recorded without its indent as `key`'s one entry. An entry that has not changed is not said again. */
  attend(line: string, key = line): void {
    const entry = line.trimStart();
    if (this.#attention.get(key) === entry) return;
    console.error(line);
    this.#attention.set(key, entry);
    this.#list();
  }

  /** Takes an entry back: it stopped being true, or the reason now says it. */
  settle(key: string): void {
    if (this.#attention.delete(key)) this.#list();
  }

  #list(): void {
    this.update((s) => {
      s.attention = [...this.#attention.values()];
    });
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
