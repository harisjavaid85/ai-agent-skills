import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { classify, ContractError, RemoteError } from "./failures.mts";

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
  assert.equal(classify(new Error("API Error: 500 x")), "local");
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
