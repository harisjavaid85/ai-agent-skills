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

test("the verdict opens with the marker, then the approval line and the disclaimer", () => {
  const text = read("pr-reviewer.md");
  assert.match(text, /\{\{REVIEW_MARKER\}\}\nCross-check: <approved \| not approved \(<reason>\) \| unavailable \(<reason>\)>\n\n\{\{DISCLAIMER\}\}/);
});
