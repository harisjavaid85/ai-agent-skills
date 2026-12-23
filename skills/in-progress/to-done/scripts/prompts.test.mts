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

test("a partial review narrows only the cross-check, and reads one earlier verdict", () => {
  const text = read("pr-reviewer.md");
  assert.match(text, /\*\*APPROVED_VERDICT\*\*: `\{\{APPROVED_VERDICT\}\}`/);
  assert.match(text, /\*\*FORK_POINT\*\*: `\{\{FORK_POINT\}\}`/);
  assert.match(text, /Only the cross-check is narrowed/);
  assert.match(text, /Of the earlier verdicts, read only \*\*APPROVED_VERDICT\*\*: the others are neither feedback nor a record of what was settled/);
  assert.match(text, /every commit subject on the branch \(`git log \{\{FORK_POINT\}\}\.\.HEAD`\)/);
});

test("a partial review judges the decisions its verdict left open, and an open one does not withhold approval", () => {
  const text = read("pr-reviewer.md");
  assert.match(text, /each decision item still open in it against the branch as it is now/);
  assert.match(text, /A carried decision does not by itself make the review `not approved`/);
});

test("an empty range skips the cross-check and keeps the approval; a commit already there does not", () => {
  const text = read("pr-reviewer.md");
  assert.match(text, /When HEAD is still \*\*FIXED_POINT\*\*, the range is empty/);
  assert.match(text, /For an empty range it is `approved`, since the approval it starts from stands, unless a fix in this review was blocked: then it is `not approved \(a fix was blocked\)`/);
  assert.match(text, /even when you declined every comment/);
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

test("pr-composer.md leaves every push to the loop, and tells open-pr so", () => {
  const text = read("pr-composer.md");
  assert.match(text, /already published/);
  assert.match(text, /push nothing/);
  assert.doesNotMatch(text, /owns the push/);
});

test("pr-composer.md lists each stuck ticket's branch, and says when only the machine that ran the loop has it, and why", () => {
  const text = read("pr-composer.md");
  assert.match(text, /\*\*WIP_BRANCHES\*\* \(JSON array of `\{ "ticket", "branch", "why"\? \}`\)/);
  assert.match(text, /only on the machine that ran the loop: <why>/);
});

test("SKILL.md describes the fields a caller reads, and its report relays every attention line", () => {
  const text = read("SKILL.md");
  assert.match(text, /^- `attention`: /m);
  assert.match(text, /`handed`: true when this run handed the PR over/);
  assert.match(text, /relay every `attention` line, after a successful run too/);
});
