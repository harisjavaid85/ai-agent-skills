// What bounds a run. Pure, so the limits on dispatching are tested without one.

export const LIMITS = {
  attempts: 50, // every dispatch, a try that a service's fault stopped included
  wallTimeMs: 6 * 60 * 60 * 1000,
  ticketTries: 3, // the third failed try is the ticket's last
  consecutiveFailures: 4, // circuit breaker; any closed ticket resets it
  transientRetries: 3, // waits for a fault to pass, before it stops the run
  retryBaseMs: 30_000, // doubles each attempt
  idleSeconds: 1200, // a session's, before it is stopped
};

/** Why no further ticket may be dispatched, or undefined while one may. */
export function limitReached(attempts: number, elapsedMs: number): string | undefined {
  if (elapsedMs > LIMITS.wallTimeMs) return `wall-time limit of ${LIMITS.wallTimeMs / 3_600_000}h reached after ${attempts} attempt(s)`;
  if (attempts >= LIMITS.attempts) return `limit of ${LIMITS.attempts} attempts reached`;
  return undefined;
}
