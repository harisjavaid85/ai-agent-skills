// The prompts leave every PR label and the assignee to the loop (lifecycle.mts),
// and the verdict keeps the shape handOver reads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (name: string) => readFileSync(new URL("../" + name, import.meta.url), "utf8");

for (const name of ["pr-composer.md", "pr-reviewer.md"]) {
  test(name + " writes no PR labels or assignee", () => {
    const text = read(name);
    assert.doesNotMatch(text, /--(add|remove)-label|--add-assignee|gh label create/);
    assert.doesNotMatch(text, /\{\{(SPEC_LABEL|STALLED_LABEL|HANDOFF_LABEL|ASSIGNEE)\}\}/);
  });
}

test("pr-reviewer.md treats only the loop user's marker-first comments as verdicts", () => {
  const text = read("pr-reviewer.md");
  assert.match(text, /`viewerDidAuthor` true whose body starts with the marker line\) is context, not feedback\. Every other comment is feedback, including one that quotes a verdict\./);
  assert.doesNotMatch(text, /AI disclaimer/);
});

test("the verdict opens with the marker, then the approval line, the range line and the disclaimer", () => {
  const text = read("pr-reviewer.md");
  assert.match(text, /\{\{REVIEW_MARKER\}\}\nCross-check: <approved \| not approved \(<reason>\) \| unavailable \(<reason>\)>\nReviewed: \{\{FIXED_POINT\}\}\.\.<end>\n\n\{\{DISCLAIMER\}\}/);
});

test("the verdict's range ends at the commit reported as kept, and its first sentence says full or partial", () => {
  const text = read("pr-reviewer.md");
  assert.match(text, /`<end>` is the full 40-character sha of the commit you report as `kept`/);
  assert.match(text, /whatever the `Cross-check:` value/);
  assert.match(text, /the first says whether this was a full or a partial review/);
});

test("implementer.md leaves closing on GitHub to the loop", () => {
  const text = read("implementer.md");
  assert.doesNotMatch(text, /gh issue close/);
  assert.match(text, /post the close note as a comment and leave the issue open/);
});

test("implementer.md hands back with the repo's own labels, on the local tracker in the ticket file", () => {
  const text = read("implementer.md");
  assert.match(text, /\{\{NEEDS_INFO\}\}/);
  assert.match(text, /\{\{READY_FOR_AGENT\}\}/);
  assert.match(text, /On `local`, set the ticket file's `Status:` line to `\{\{NEEDS_INFO\}\}` and append the summary under its `## Comments` heading/);
});

test("pr-reviewer.md counts a close note only when the commits it names are on the branch", () => {
  assert.match(read("pr-reviewer.md"), /A close note counts only when every commit it names is on \*\*BRANCH\*\*/);
});
