import { said } from "./git.mts";

/** Terminal for this run: stop dispatching, file a partial PR, exit 1. */
export class IncompleteError extends Error {}

/** Why a run must not start; its message is the text after `Refusing to start: `. */
export class Refusal extends Error {}

/** A failure to reach origin. Git's own account can hold the push URL, so it is kept in `detail`, for classify only. */
export class RemoteError extends Error {
  readonly detail: string;
  constructor(text: string, detail: string) {
    super(text);
    this.detail = detail;
  }
}

/** A phase session broke the contract (runtime.mts `boundary`): systemic wherever it sits in a cause chain. */
export class ContractError extends Error {}

// Failure classes, failing closed at ticket scope: only a systemic fault ends
// the run, everything else costs one ticket at most.

export type FailureClass = "transient" | "local" | "systemic";

/** An HTTP status where a tool reports one, so another number (a ticket's) never reads as one. */
const statusPattern = (codes: string): string =>
  `(?:http(?:/[\\d.]+)?|status|code|error|with|returned|received)["'\\s:=(]{1,4}(?:${codes})\\b|\\((?:${codes})\\)|^\\s*(?:remote:\\s*)?(?:${codes})\\b`;
const TRANSIENT = new RegExp(
  `${statusPattern("429|50[234]")}|rate.?limit|overloaded|too many requests|bad gateway|ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|socket hang up|timed? ?out`,
  "im",
);
const SYSTEMIC = new RegExp(
  `${statusPattern("401")}|unauthorized|invalid.{0,10}(api.?key|token)|authentication fail|bad credentials|credit balance|insufficient.{0,10}quota|session limit`,
  "im",
);

/** The error and every `cause` below it. */
export function causes(e: unknown): unknown[] {
  const chain: unknown[] = [];
  for (let at = e; at !== undefined && !chain.includes(at); at = (at as { cause?: unknown } | null)?.cause) {
    chain.push(at);
    if (!(at instanceof Error)) break;
  }
  return chain;
}

export function classify(e: unknown): FailureClass {
  if (causes(e).some((c) => c instanceof ContractError)) return "systemic";
  // Below a failed command's own line, runPhase() adds the provider's account of the failure.
  const text = e instanceof RemoteError ? e.detail : said(e);
  // Transient wins a tie: a rate-limited 403 says "rate limit" too.
  if (TRANSIENT.test(text)) return "transient";
  if (SYSTEMIC.test(text)) return "systemic";
  return "local";
}
