import { said } from "./git.mts";

/** Terminal for this run: stop dispatching, file a partial PR, exit 1. */
export class IncompleteError extends Error {}

/** Why a run must not start; its message is the text after `Refusing to start: `. */
export class Refusal extends Error {}

/** A failure classify judges by `detail` alone, not by its message. */
class DetailedError extends Error {
  readonly detail: string;
  constructor(text: string, detail: string, options?: ErrorOptions) {
    super(text, options);
    this.detail = detail;
  }
}

/** A failure to reach origin. Git's own account can hold the push URL, so only `detail` has it. */
export class RemoteError extends DetailedError {}

/** The error Claude Code reports of its provider. `status`: null when it got no answer. */
export type ProviderError = { status: number | null; text: string };

/** A phase session failed once its agent ran. Only the provider's error is judged, never what the agent wrote, and its text is then the reason. */
export class SessionError extends DetailedError {
  constructor(text: string, provider?: ProviderError, options?: ErrorOptions) {
    super(provider?.text || text, provider ? `status ${provider.status}\n${provider.text}` : "", options);
  }
}

/** A phase session broke the contract (runtime.mts `boundary`): systemic wherever it sits in a cause chain. */
export class ContractError extends Error {}

// Failure classes (lifecycle invariant 6): transient may pass, waiting cannot
// cure systemic, and local is whatever cannot be told to be either.

export type FailureClass = "transient" | "local" | "systemic";

/** An HTTP status where a tool reports one, so another number (a ticket's) never reads as one. */
const statusPattern = (codes: string): string =>
  `(?:http(?:/[\\d.]+)?|status|code|error|with|returned|received)["'\\s:=(]{1,4}(?:${codes})\\b|\\((?:${codes})\\)|^\\s*(?:remote:\\s*)?(?:${codes})\\b`;
const TRANSIENT = new RegExp(
  `${statusPattern("429|50[0234]|52\\d")}|rate.?limit|overloaded|too many requests|bad gateway|could not resolve host|could(?: not|n't) connect|network is unreachable|connection (?:refused|reset)|error connecting|no such host|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|socket hang up|timed? ?out`,
  "im",
);
const SYSTEMIC = new RegExp(
  `${statusPattern("401")}|unauthorized|invalid.{0,10}(api.?key|token)|authentication fail|failed to authenticate|bad credentials|credit balance|insufficient.{0,10}quota|session limit`,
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

const brokeContract = (e: unknown): boolean => causes(e).some((c) => c instanceof ContractError);

export function classify(e: unknown): FailureClass {
  if (brokeContract(e)) return "systemic";
  const text = e instanceof DetailedError ? e.detail : said(e);
  // Transient wins a tie: a rate-limited 403 says "rate limit" too.
  if (TRANSIENT.test(text)) return "transient";
  if (SYSTEMIC.test(text)) return "systemic";
  return "local";
}

/** Lifecycle invariant 6: whether a service the run uses failed, which a broken contract is not. */
export const isServiceFault = (e: unknown): boolean => classify(e) !== "local" && !brokeContract(e);
