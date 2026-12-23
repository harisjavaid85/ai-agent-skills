import { test } from "node:test";
import assert from "node:assert/strict";
import { blockedByRefs, ticketStatus } from "./ticket-file.mts";

const LINES: [line: string, blockers: number[] | undefined][] = [
  ["01", [1]],
  ["#12", [12]],
  ["01, 02", [1, 2]],
  ["#12; #13 and #14", [12, 13, 14]],
  ["None", []],
  ["None (can start immediately)", []],
  ["n/a", []],
  ["01 (Export all Users as CSV)", [1]],
  ["01 Export all Users as CSV", [1]],
  ["01: Add OAuth2 support", [1]],
  ["01 (Add login, logout and session expiry)", [1]],
  ["01 (Add login, logout), #02 (Import and export)", [1, 2]],
  ["01 (Add (a, b) and c; d), 02", [1, 2]],
  ["01 (A)), 02", [1, 2]],
  ["#12, the payments API", undefined],
  ["the payments API", undefined],
  ["01: Add login, logout", undefined],
  ["01, (02)", undefined],
  ["(#12)", undefined],
  ["01 (unclosed", undefined],
  ["01 (A, #02", undefined],
];

for (const [line, blockers] of LINES) {
  test("the blockers of \"" + line + "\": " + (blockers ? "[" + blockers.join(", ") + "]" : "unreadable"), () => {
    assert.deepEqual(blockedByRefs("# T\n\n**Blocked by:** " + line + "\n\n**Status:** open\n"), blockers);
    assert.deepEqual(blockedByRefs("# T\n\n## Blocked by\n\n- " + line + "\n\n## Comments\n"), blockers);
  });
}

test("a list of blockers is read line by line, so a parenthesis one line leaves open hides no other", () => {
  assert.deepEqual(blockedByRefs("## Blocked by\n\n- #12 (Add login, logout)\n- #13\n"), [12, 13]);
  assert.equal(blockedByRefs("## Blocked by\n\n- #12 (Add login\n- #13 logout)\n"), undefined);
});

test("a body that declares no blocker has none", () => {
  assert.deepEqual(blockedByRefs("# T\n\nStatus: open\n"), []);
});

test("a ticket's status is what follows `Status:`, not a sentence that starts with the word", () => {
  for (const line of ["Status: closed", "**Status:** closed", "**Status:** `closed`", "status: closed", "**Status:**\nclosed"]) assert.equal(ticketStatus("# T\n\n" + line + "\n"), "closed", line);
  assert.equal(ticketStatus("Status codes come from the table below.\n\n**Status:** closed\n"), "closed");
  assert.equal(ticketStatus("Status codes come from the table below.\n"), "");
});
