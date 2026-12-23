import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { classify, ContractError, RemoteError, SessionError } from "./failures.mts";

// Case 7: classify() verdicts, including the new session-limit systemic match.
test("classify: session limit is systemic", () => {
  assert.equal(
    classify(new Error("You've hit your session limit · resets 6:40pm (UTC)")),
    "systemic",
  );
});

test("classify: keeps its existing verdicts", () => {
  assert.equal(classify(new Error("429 too many requests")), "transient");
  assert.equal(classify(new Error("503 bad gateway")), "transient");
  assert.equal(classify(new Error("ECONNRESET")), "transient");
  assert.equal(classify(new Error("401 unauthorized")), "systemic");
  assert.equal(classify(new Error("bad credentials")), "systemic");
  assert.equal(classify(new Error("something the loop cannot place")), "local");
});

test("classify: a ContractError is systemic whatever its text, also as a cause", () => {
  assert.equal(classify(new ContractError("ECONNRESET 429")), "systemic");
  const wrapped = new Error("exited with code 1\nOAuth token expired\nAPI Error: 429", {
    cause: new ContractError("the planner session started in permission mode default, not auto."),
  });
  assert.equal(classify(wrapped), "systemic");
  assert.equal(classify(new Error("API Error: 401 x")), "systemic");
  assert.equal(classify(new Error("API Error: 500 x")), "transient");
});

/** The error a failed command throws: `command` in its text, `said` on its stderr. */
const failed = (command: string, said: string): unknown => {
  try {
    execSync(": " + command + "; echo '" + said + "' >&2; exit 1", { stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    return e;
  }
};

for (const ticket of [1, 401, 429]) {
  test("classify: a failure on ticket " + ticket + " is judged by what the command reported, not by the ticket's number", () => {
    const close = "gh issue close " + ticket;
    const missing = "GraphQL: Could not resolve to an issue or pull request with the number of " + ticket + ". (repository.issue)";
    assert.equal(classify(failed(close, missing)), "local");
    assert.equal(classify(failed(close, "HTTP 403: Resource not accessible")), "local");
    assert.equal(classify(failed(close, "HTTP 401: Bad credentials")), "systemic");
    assert.equal(classify(failed(close, "HTTP 401")), "systemic");
    assert.equal(classify(failed(close, "HTTP 429")), "transient");
    assert.equal(classify(new Error("push of agent/demo." + ticket + " failed: Command failed: " + close + "\nHTTP 403")), "local", "wrapped, too");
  });
}

test("classify: an HTTP status counts however a tool words it", () => {
  for (const said of ["API Error: Request rejected (429)", "The requested URL returned error: 503", "429 {}", "responded with 502", "statusCode: 504"]) {
    assert.equal(classify(new Error(said)), "transient", said);
  }
  for (const said of ["remote: 401 unauthorized", "status code 401", "API Error (401 x)"]) assert.equal(classify(new Error(said)), "systemic", said);
});

test("classify: a RemoteError is judged by its detail, which its message leaves out", () => {
  const e = new RemoteError("could not read agent/s on origin", "fatal: unable to access 'https://x/': The requested URL returned error: 503");
  assert.equal(classify(e), "transient");
  assert.doesNotMatch(e.message, /https/);
});

// The status and the start of the text Claude Code reports; all but the older limit and the refused request as 2.1.357 gave them.
for (const [label, status, text, expected] of [
  ["the 5-hour limit", 429, "You've hit your 5-hour limit · resets 3:15am", "transient"],
  ["an overload", 529, "API Error: 529 Overloaded", "transient"],
  ["a server error", 500, "API Error: 500", "transient"],
  ["a bad token", 401, "Failed to authenticate. API Error: 401", "systemic"],
  ["a revoked token", 403, "Failed to authenticate: OAuth token revoked. Log in again.", "systemic"],
  ["no credit", 400, "Credit balance is too low", "systemic"],
  ["a refused connection", null, "API Error: Connection refused (ECONNREFUSED)", "transient"],
  ["an older usage limit", null, "You've hit your session limit · resets 6:40pm (UTC)", "systemic"],
  ["a refused request", 400, "API Error: 400 messages: text content blocks must be non-empty", "local"],
] as const) {
  test("classify: a session that ended with " + label + " is " + expected, () => {
    const e = new SessionError("claude-code exited with code 1", { status, text });
    assert.equal(classify(e), expected);
    assert.equal(e.message, text, "the reason is the provider's own");
  });
}

test("classify: a session that ended without a provider's error is local, whatever its text says", () => {
  for (const text of ["claude-code exited with code 1:\nunauthorized, API Error: 529", "Agent idle for 1200 seconds: consider increasing the idle timeout"]) {
    const e = new SessionError(text);
    assert.deepEqual([classify(e), e.message], ["local", text]);
  }
});

test("classify: a service that fails or does not answer is transient, a number that is no status is not", () => {
  for (const code of [500, 502, 503, 504, 520, 522, 529]) assert.equal(classify(new Error("gh: Something (HTTP " + code + ")")), "transient", String(code));
  for (const said of [
    "fatal: unable to access 'https://github.com/a/b/': Could not resolve host: github.com",
    "fatal: unable to access 'https://github.com/a/b/': Failed to connect to github.com port 443 after 2 ms: Could not connect to server",
    "fatal: unable to access 'https://github.com/a/b/': Failed to connect to github.com port 443 after 2 ms: Couldn't connect to server",
    "dial tcp 192.0.2.1:443: connect: network is unreachable",
    "ssh: connect to host github.com port 22: Connection refused",
    "Connection reset by peer",
    "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com",
    "dial tcp: lookup api.github.com: no such host",
  ]) assert.equal(classify(new Error(said)), "transient", said);
  for (const said of ["lint ended with 512 errors", "HTTP 501", "HTTP 505"]) assert.equal(classify(new Error(said)), "local", said);
});
