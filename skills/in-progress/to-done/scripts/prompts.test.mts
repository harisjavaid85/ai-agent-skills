// The prompts leave every PR label and the assignee to the loop (lifecycle.mts),
// and the verdict keeps the shape handOver reads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Lifecycle, type Comment, type Host } from "./lifecycle.mts";

const read = (name: string) => readFileSync(new URL("../" + name, import.meta.url), "utf8");

/** The numbered step whose bold opening starts with `title`. */
const stepOf = (text: string, title: string): string => {
  const line = text.split("\n").find((l) => /^\d\. /.test(l) && l.includes("**" + title));
  assert.ok(line, "no step " + title);
  return line;
};

for (const name of ["planner.md", "pr-reviewer.md", "pr-composer.md", "implementer.md"]) {
  test(name + " uses every value the loop passes it, and no other", () => {
    const args = read("scripts/loop.mts").split('promptPath("' + name + '")')[1]?.match(/promptArgs: \{\n([^]*?)\n *\},/)?.[1] ?? "";
    const passed = new Set([...args.matchAll(/^ *([A-Z_]+)\b/gm)].map((m) => m[1]));
    const used = new Set([...read(name).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]));
    assert.ok(passed.size > 0);
    assert.deepEqual([...used].sort(), [...passed].sort());
  });
}

/** A row of pr-reviewer.md's table of endings: what comes next, and the verdict's header lines. */
function ending(which: RegExp): { next: string; header: string } {
  const table = read("pr-reviewer.md").split("### How the review ends\n")[1] ?? "";
  const rows = table.split("\n").filter((l) => l.startsWith("| ")).map((l) => l.split(" | "));
  const row = rows.find(([name]) => which.test(name!));
  assert.ok(row, "no ending " + which);
  return { next: row[1]!, header: row[2]! };
}

const [FORK, APPROVED, HEAD] = ["a", "b", "c"].map((c) => c.repeat(40)) as [string, string, string];
const MARKER = "<!-- to-done:reviewed -->";

/** The prompt's own verdict, filled in for one outcome and range. */
function verdict(id: string, outcome: string, start: string, end: string): Comment {
  const template = read("pr-reviewer.md").match(/```markdown\n(\{\{REVIEW_MARKER\}\}\n[^]*?)```/)?.[1];
  assert.ok(template, "no verdict template");
  const body = template.replace("{{REVIEW_MARKER}}", MARKER).replace("<status>", outcome).replace("{{FIXED_POINT}}", start).replace("<end>", end);
  return { id, body, createdAt: "2026-01-01T00:00:0" + id + "Z", viewerDidAuthor: true };
}

/** The approval the loop reads from those verdicts, once a commit follows them. */
function approvalOf(...comments: Comment[]) {
  const host = { comments: () => comments, isAncestor: () => true } as unknown as Host;
  const cfg = { branch: "agent/s", base: "main", specLabel: "spec:s", stalled: "needs-info", ready: "ready-for-human", marker: MARKER };
  return new Lifecycle(host, cfg).approval(1, FORK, "d".repeat(40));
}

/** The `Status:` value the reviewer writes when no report supplies one. */
function ownOutcome(header: string): string {
  assert.match(header, /`Reviewed:` and `Artifact:` only/);
  const outcome = header.match(/`Status: ([^`]+)`/)?.[1];
  assert.ok(outcome, "no outcome in " + header);
  return outcome;
}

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

test("the verdict opens with the marker, the heading, the status line, the range line, the artifact, the copied lines and the disclaimer", () => {
  const text = read("pr-reviewer.md");
  assert.match(text, /\{\{REVIEW_MARKER\}\}\n## Cross-check report\n\nStatus: <status>\nReviewed: \{\{FIXED_POINT\}\}\.\.<end>\nArtifact: PR #\{\{PR\}\}\n<[^\n]+>\n\n\{\{DISCLAIMER\}\}/);
});

test("the verdict copies the cross-check's header lines when one ran, an unavailable one included", () => {
  assert.match(read("pr-reviewer.md"), /Name the artifact `PR #\{\{PR\}\}`, in a partial review too/);
  const ran = ending(/^\| The cross-check completed a round/);
  assert.match(ran.next, /^step 5$/);
  assert.match(ran.header, /unchanged and in their order, all but `Audit record:`.*`Reviewed:` added after `Status:`/);
  const unavailable = ending(/could not complete a single round/);
  assert.match(unavailable.next, /^step 7; a review of your own is not independent$/);
  assert.match(unavailable.header, /the same, .*`unavailable` report/);
});

test("a feedback fix that is not kept goes to the verdict without a cross-check, and the loop reads no approval from it", () => {
  assert.match(stepOf(read("pr-reviewer.md"), "Fix the accepted feedback"), /not kept, the review ends early \(\*\*How the review ends\*\*\)/);
  const { next, header } = ending(/fix of step 3 was not kept/);
  assert.match(next, /^step 7, with no cross-check/);
  assert.equal(ownOutcome(header), "not approved (a fix was blocked)");
  assert.match(String(approvalOf(verdict("1", "approved", FORK, APPROVED), verdict("2", ownOutcome(header), FORK, HEAD))), /has no approved commit/);
});

test("a fix is not kept when it is blocked, leaves changes behind, or would start from an unclean tree, so every review ends in a verdict", () => {
  const text = read("pr-reviewer.md");
  const rule = text.match(/^A fix is \*\*not kept\*\* when .*$/m)?.[0] ?? "";
  for (const cause of [/tree is not clean before it/, /`stopped`, of either kind/, /commit leaves changes behind/]) assert.match(rule, cause);
  assert.match(rule, /make no more fixes in this review/);
  assert.match(rule, /leave the tree as it is, uncommitted/);
  assert.match(rule, /what stopped it as its reason/);
  assert.match(rule, /`an earlier fix in this review was blocked`/);
  assert.doesNotMatch(text, /stop the review/);
});

test("the verdict's range ends at the commit reported as kept, and its first sentence says full or partial", () => {
  const text = read("pr-reviewer.md");
  assert.match(text, /`<end>` is the full 40-character sha of the commit you report as `kept`/);
  assert.match(text, /whatever the `Status:` value/);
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
  assert.match(text, /No decision item in this comment changes the verdict/);
});

test("an empty range skips the cross-check and keeps the approval; a commit already there does not", () => {
  const text = read("pr-reviewer.md");
  const { next, header } = ending(/^\| HEAD is still \*\*FIXED_POINT\*\*/);
  assert.match(next, /^step 5, with no cross-check$/);
  const kept = approvalOf(verdict("1", "approved", FORK, APPROVED), verdict("2", ownOutcome(header), APPROVED, APPROVED));
  assert.deepEqual(kept, { commit: APPROVED, verdict: "2" });
  assert.match(text, /When HEAD is still \*\*FIXED_POINT\*\*, there is nothing to cross-check, so skip this step/);
  assert.match(text, /even when you declined every comment/);
});

test("implementer.md leaves closing on GitHub to the loop, and closes a local ticket in its committed file", () => {
  const text = read("implementer.md");
  assert.doesNotMatch(text, /gh issue close/);
  const close = stepOf(text, "Write the close note");
  assert.match(close, /Post it as a ticket comment/);
  assert.match(close, /On `github`, leave the issue open with its labels as they are/);
  assert.match(close, /On `local`, also set the ticket file's `Status:` line to `closed`, then commit again/);
});

test("implementer.md hands back with the repo's own labels, on the local tracker in the ticket file", () => {
  const text = read("implementer.md");
  assert.match(text, /\*\*A ticket comment\*\*: on `github`, a comment on the issue; on `local`, text appended under the ticket file's `## Comments` heading/);
  const back = stepOf(text, "Hand the ticket back");
  assert.match(back, /Post the summary as a ticket comment/);
  assert.match(back, /mark the ticket `\{\{NEEDS_INFO\}\}`: on `github`, swap its `\{\{READY_FOR_AGENT\}\}` label for that one; on `local`, set the ticket file's `Status:` line to it/);
});

test("implementer.md reports the outcomes the loop reads, and bails out of a blocked report or a commit that keeps failing", () => {
  const text = read("implementer.md");
  assert.match(text, /<outcome>\n\{ "result": "closed", "reason": "" \}\n<\/outcome>/);
  assert.match(text, /`bailed` means you took \*\*Bail out\*\*/);
  assert.match(stepOf(text, 'Call the Skill tool with "implement"'), /`stopped`, go to \*\*Bail out\*\*/);
  assert.match(stepOf(text, 'Call the Skill tool with "commit"'), /If the commit keeps failing, go to \*\*Bail out\*\*/);
});

test("pr-reviewer.md counts a close note only when the commits it names are on the branch", () => {
  const text = read("pr-reviewer.md");
  assert.match(text, /a commit is \*\*on the branch\*\* when `git merge-base --is-ancestor <sha> HEAD` succeeds/);
  assert.match(text, /A close note counts only when every commit it names is on the branch/);
});

test("pr-reviewer.md reports the last kept commit in the outcome the loop reads", () => {
  assert.match(read("pr-reviewer.md"), /`<outcome>\{ "kept": "<sha>" \}<\/outcome>`/);
});

test("pr-reviewer.md judges against the spec or the tickets as their comments amend them, and tells the independent reviewer each amendment", () => {
  const text = read("pr-reviewer.md");
  assert.match(text, /The \*\*intent\*\* you judge against is that spec as its comments amend it \(the rule step 1 below loads\)/);
  assert.match(text, /closed in this run and earlier, each as its comments amend it, read with the close notes that count \(step 2\)/);
  assert.match(text, /to read implement's step 1, for how comments amend a source/);
  assert.match(text, /under the request's settled constraints state each amendment a comment makes to the intent, and link its source/);
});

test("pr-reviewer.md corrects the PR body after its last fix and before the verdict, and only where it is wrong", () => {
  const text = read("pr-reviewer.md");
  const at = (step: string) => text.search(new RegExp("^\\d\\. \\*\\*" + step, "m"));
  assert.ok(at("Review it") < at("Check the PR body") && at("Check the PR body") < at("Post the verdict"));
  assert.match(text, /remove each deviation from the spec that the intent settles; every other line stays as it is/);
  assert.match(text, /gh pr edit \{\{PR\}\} --body-file/);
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
  assert.match(text, /An entry whose `branch` is `null` has no branch to name: list it by its ticket/);
});

test("pr-composer.md passes open-pr a section only for what the run left, and no block when it left nothing", () => {
  const text = read("pr-composer.md");
  const [rule, ...others] = text.split("\n").filter((l) => l.startsWith("Include "));
  assert.equal(others.length, 0);
  assert.match(rule!, /\*\*Stopped early\*\* in `partial` mode, its \*\*Not attempted\*\* part when \*\*EXCLUDED\*\* is non-empty, and \*\*Stuck work\*\* when \*\*WIP_BRANCHES\*\* is non-empty, in either mode/);
  for (const heading of ["## Stopped early", "### Not attempted (<K>)", "## Stuck work"]) assert.ok(text.includes("\n" + heading + "\n"), heading);
  assert.match(stepOf(text, "Compose the caller extra block"), /When neither of its sections has content, pass no block/);
});

test("SKILL.md describes the fields a caller reads, and its report relays every attention line", () => {
  const text = read("SKILL.md");
  assert.match(text, /^- `attention`: /m);
  assert.match(text, /`handed`: true when this run handed the PR over/);
  assert.match(text, /relay every `attention` line, after a successful run too/);
});
