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
  ["None, can start immediately", []],
  ["None and ready", []],
  ["_None_", []],
  ["None (part of #280), can start immediately", []],
  ["None, #12", [12]],
  ["None except #12", undefined],
  ["None, except #12", undefined],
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

const LABELS = ["Blocked by:", "**Blocked by:**", "**Blocked by**:", "- **Blocked by:**", "* Blocked by:", "_Blocked by:_", "## Blocked by", "## Blocked by:", "### **Blocked by**"];

for (const label of LABELS) {
  test("`" + label + "` declares blockers, on its line or below it", () => {
    const field = label.replace("Blocked by", "Status").replace(/Status$/, "Status:");
    for (const eol of ["\n", "\r\n"]) {
      const read = (...lines: string[]) => blockedByRefs(["# T", "", ...lines, ""].join(eol));
      assert.deepEqual(read(label + " 01, 02", field + " open"), [1, 2]);
      assert.deepEqual(read(label, "", "  - 01", "  - 02", "", field + " open"), [1, 2]);
      assert.deepEqual(read(label, "01", "", "## Comments", "", "#3"), [1]);
      assert.deepEqual(read(label, "", field + " open"), []);
      assert.equal(read(label, "", "  - the payments API: its key", field + " open"), undefined);
    }
  });
}

test("the first declaration of a body is the one that counts", () => {
  assert.deepEqual(blockedByRefs("## Blocked by\n\n- #12\n\n## Comments\n\nBlocked by: the payments API\n"), [12]);
});

test("a body that declares no blocker has none", () => {
  for (const body of ["# T\n\nStatus: open\n", "The page is blocked by #12.\n", "Blocked bystanders: 3\n"]) assert.deepEqual(blockedByRefs(body), [], body);
});

test("a ticket's status is what follows `Status:`, not a sentence that starts with the word", () => {
  for (const line of ["Status: closed", "**Status:** closed", "**Status:** `closed`", "status: closed", "**Status:**\nclosed"]) assert.equal(ticketStatus("# T\n\n" + line + "\n"), "closed", line);
  assert.equal(ticketStatus("Status codes come from the table below.\n\n**Status:** closed\n"), "closed");
  assert.equal(ticketStatus("Status codes come from the table below.\n"), "");
});
