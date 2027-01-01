---
name: cross-check
description: Cross-checks an identified artifact with an independent reviewer agent (Codex or Claude, at a chosen model and effort) through a review loop, reconciles material findings, and preserves a local audit record. Use when the user asks to check, cross-check, review, or get a second opinion from Codex, Claude, or another model on a plan, diagnosis, design, implementation, or other artifact.
---

# Cross-check

The Requester authors or identifies the artifact, an independent Reviewer reviews it, and the Requester reconciles the findings. Either Claude Code or Codex can be the Requester, and either can be the Reviewer.

Read [REVIEW-FORMAT.md](REVIEW-FORMAT.md) before starting. The script automatically gives the Reviewer the complete [REVIEW-INSTRUCTIONS.md](REVIEW-INSTRUCTIONS.md) on the initial review and compact [REVISION-INSTRUCTIONS.md](REVISION-INSTRUCTIONS.md) on resumed reviews; the Requester must not copy or alter those instructions in review packets.

## Terms

- **Requester**: you, the agent running this skill. You resolve the review, author or identify the artifact, write the packets, classify and reconcile findings, revise when permitted, and report.
- **Reviewer**: the agent that independently reviews the artifact through the bundled script, identified by harness, model, and effort.
- **Harness**: the agent CLI that runs an agent: `codex` or `claude`.
- **Model**: the model the harness runs, passed through unchanged. When omitted, the script's default for that harness applies.
- **Effort**: the reasoning-effort level, passed through unchanged and never mapped between harnesses. Codex accepts `minimal`, `low`, `medium`, `high`, `xhigh`; Claude Code accepts `low`, `medium`, `high`, `xhigh`, `max`. The harness rejects an invalid value.
- **Author**: who wrote the artifact under review: `requester`, `user`, or `external`. It governs revision permission. You cross-checking your own plan is `requester`; the user's `docs/design.md` is `user`; another agent's implementation you were asked to review is `external`.
- **Review session**: the Reviewer's resumable conversation (a Codex thread or a Claude session), named by the script's `SESSION_ID`.
- **Audit record**: the local directory `.cross-checks/<review-slug>/` holding every round's packet, prompt, review, and response, and the review state recording who took part.
- **Round**: one Reviewer pass (`start` or `resume`) producing `review-N.md`.

## Quick Start

Examples:

- "Check your implementation plan with Codex."
- "Cross-check `docs/design.md` with Codex, focusing on operational risks."
- "Cross-check this plan with Claude Opus at high effort."
- "Have Codex review it with gpt-6.1-sol."
- "Have Codex review this once, but do not revise it."
- "Check the implementation with Codex, up to two reviews."

Defaults:

- The Reviewer's harness is the other harness from yours: a Claude Code Requester gets `codex`, a Codex Requester gets `claude`. Use the same harness only when the user asks for it.
- The Reviewer's model and effort are the script's defaults for that harness, which `<skill-dir>/scripts/review.sh --help` lists.
- Revisions are allowed for artifacts whose Author is `requester`.
- The review budget is 10 rounds.
- Stop early when both blocking issue counters are zero.
- "Review only" means no revisions and a budget of one round.
- An explicit review budget may be 1 through 10; never exceed 10.

Revision permission and review budget are independent. With a one-round budget, you may revise accepted findings when permitted, but the result is then never `approved`, because nothing re-reviewed the revision.

## Workflow

### 1. Resolve The Review

Identify:

- The original user request, preferably verbatim.
- The artifact to review: the latest substantive artifact matching the user's instruction, or the path the user named.
- The Author: `requester`, `user`, or `external`.
- The Reviewer's harness, model, and effort, from the invocation ("with claude opus at high effort"), else the defaults above.
- Your own harness, model, and effort as the Requester, from what you know about yourself or what the user stated. Record any value you cannot determine as `unknown`; never guess it.
- The review objective derived from the invocation. Use a comprehensive review by default.
- Settled constraints and explicit exclusions.
- Revision permission and review budget.

Ask for clarification only when multiple plausible artifacts exist, the requested focus conflicts with the artifact type, or the requested Reviewer harness is ambiguous.

You may revise an artifact whose Author is `requester`, and a tracked document explicitly placed under review. Revise a `user` or `external` artifact only when the user explicitly permits it. Never revise the original request or settled constraints without the user.

**Complete when:** the artifact, Author, Reviewer, Requester, objective, constraints, revision permission, and budget are each identified.

### 2. Create The Local Audit Record

Use:

```text
.cross-checks/<review-slug>/
```

at the repository root. Build `<review-slug>` from a short kebab-case task or artifact description plus a timestamp:

```text
p2a-implementation-plan-20260616-143022
```

Keep review records local. Ensure `.cross-checks/` is listed in the repository's exclude file, the path `git rev-parse --git-path info/exclude` prints; leave the tracked `.gitignore` untouched.

Create `request.md` as defined in the review format. Record the starting commit SHA and `git status --short`, but do not include a diff or selected evidence in the initial review packet.

The initial packet must not include your reasoning, suspected weaknesses, selected evidence, or interpretation of the repository. The Reviewer must independently inspect the repository and establish its own evidence.

**Complete when:** the directory is git-excluded and holds `request.md`.

### 3. Start The Independent Review

Run the bundled script from the repository root:

```bash
<skill-dir>/scripts/review.sh start \
  --author <requester|user|external> \
  --requester-harness <codex|claude> --requester-model <model|unknown> --requester-effort <level|unknown> \
  --harness <codex|claude> [--model M] [--effort L] \
  --packet .cross-checks/<review-slug>/request.md \
  --output .cross-checks/<review-slug>/review-1.md
```

Pass the Author and your own harness, model, and effort from step 1, and always pass `--harness`. Pass `--model` and `--effort` only when the user named them. The script combines the instructions with the round packet, preserves the exact result as `prompt-N.md`, runs the Reviewer read-only, records both participants and the Author in `.review-state`, validates mechanical output invariants, and prints `SESSION_ID`, the two counters, and `REVIEW_FILE`. Resumed rounds keep everything set on start.

How the Reviewer stays read-only:

- A Codex Reviewer runs in Codex's own read-only sandbox (`CROSS_CHECK_REVIEWER_SANDBOX=native`, the default), or without one when the caller already isolates it, such as in a container (`external`).
- A Claude Reviewer runs with harness-enforced permissions: every tool call that writes is denied, no settings file can pre-approve one, and the file-writing tools are withheld. It can run read-only commands but no verification that writes anything, even to `/tmp`, so it reviews by reading.

`external` exists because Codex's sandbox needs an unprivileged user namespace that a default Docker container denies, and when the sandbox cannot start Codex still exits 0 having read nothing; under `native` the script therefore refuses to start when the sandbox cannot. For every harness and mode, the script snapshots the repository before the round and fails, and undoes, any round that changed the working tree, index, branch, or HEAD.

**Complete when:** the script printed `SESSION_ID` and both counters.

### 4. Validate And Classify Findings

After the script's mechanical validation, validate the review semantically:

- Counters match the active blocking findings.
- Every blocking finding has a stable ID, classification, impact, and recommendation.
- `NEEDS_REVISION` findings cite evidence or identify a concrete reasoning gap.
- Request or constraint risks are separate from artifact defects.
- There are no more than three non-blocking notes.

If the output is malformed, request a corrected response by resuming the same review session. This is an operational retry and does not consume a round.

Call the Skill tool with "practical-design" before you classify.

Classify each finding:

- `accepted`: the finding is valid and will be addressed.
- `rejected with rationale`: you disagree and record why.
- `needs user decision`: resolution changes a settled constraint, expands scope, or requires a consequential trade-off.

Do not blindly follow the Reviewer. Do not continue the loop for style preferences, optional improvements, or findings already rejected with rationale unless the Reviewer presents new concrete evidence.

A finding that holds but stays as it is counts as `rejected with rationale`. Give the facts: what has to come together, what happens then, and what the user does. It goes under **Declined**.

**Complete when:** every finding carries one of the three classifications.

### 5. Pause For User Decisions

If the Reviewer reports any `NEEDS_USER_DECISION`, or you classify a finding as needing a user decision, stop and report as step 7 describes, each decision a **Needs your decision** item. When the user decides, update the settled constraints, revise when necessary, and resume the same review session. A user-decision pause does not consume a round.

**Complete when:** no finding waits for the user's decision, or the report carrying those that do is delivered.

### 6. Revise And Resume

When revisions are permitted, address accepted findings and run relevant verification. Write the round response defined in the review format.

Resume the same review session:

```bash
<skill-dir>/scripts/review.sh resume \
  --session-id <session-id> \
  --packet .cross-checks/<review-slug>/response-1.md \
  --output .cross-checks/<review-slug>/review-2.md
```

In the revision response, provide:

- The revised artifact or canonical path.
- Finding-by-finding classifications and actions.
- Rejection rationale.
- Verification results.
- Newly settled user decisions.

The packet gives facts, never how often you think a case happens.

**Complete when:** the resumed round printed its counters, or a stop condition in step 7 applies.

### 7. Stop And Report

Stop when:

- Both blocking counters are zero.
- A user decision is required.
- The review budget is exhausted.
- The Reviewer cannot complete a valid review after one operational retry.

When the budget is exhausted with unresolved findings, each disagreement becomes a user decision: your rationale is its call, and accepting or rejecting the finding are its options. Never declare approval unilaterally.

A reviewer sandbox that cannot start, or a review that changed the repository, is not an operational retry: report it as the blocker. The script has already undone any such change and lists it.

If the Reviewer fails twice because of authentication, command failure, timeout, or malformed output, preserve the failure record and report the blocker. You may still present the artifact, with the status beside it.

Call the Skill tool with "writing-findings", then report in this shape, taking `Rounds:`, `Requester:` and `Reviewer:` from `.review-state` as the review format describes:

```markdown
## Cross-check report

Status: <status>
Artifact: <kind> <where>
Rounds: <n>
Requester: <harness> / <model> / effort <effort>
Reviewer: <harness> / <model> / effort <effort>
Verification: <commands and outcomes, or not applicable>
Audit record: .cross-checks/<review-slug>/

<findings groups>
```

The heading, `Status:` and `Artifact:` are always there. Leave out any other line that has no value: when the first round fails there may be no `.review-state`, so no `Rounds:`, `Requester:` or `Reviewer:`.

**The status** is one of these, with nothing after it on the line, not even a full stop, because tools match it. The reason is for people, in a few words.

| Status | When |
| --- | --- |
| `approved` | the last round left no blocking finding, and nothing was revised after it |
| `not approved (<reason>)` | at least one round completed, but the review is not approved: `1 blocking finding`, `budget spent`, `last revision not re-reviewed` |
| `unavailable (<reason>)` | no round completed: `codex is not logged in` |

A request or constraint risk does not block approval, so an `approved` report can still hold **Needs your decision** items. When a failure ended the review, put the blocker and its fix right under the header.

**The artifact** is its kind, then where it is. The most specific kind wins: a plan saved as a file is `plan`, not `document`.

| Kind | Covers | Example |
| --- | --- | --- |
| `plan` | an implementation plan | `plan .plans/csv-export.md, .plans/csv-import.md` |
| `spec` | a spec | `spec #41 and tickets #42-#47` |
| `tickets` | one or more tickets | `tickets #42, #45, #47` |
| `PR` | a pull request | `PR #12` |
| `code` | any change not reviewed as a PR: uncommitted, commits or a branch | `code 3f2a91c..uncommitted` |
| `document` | everything else: a design, a diagnosis, an ADR, docs | `document docs/adr/` |

- Where is a path, a tracker reference, a commit range, or `in conversation`.
- A comma separates items of one kind, and `and` separates kinds. Name a folder reviewed whole once, and tickets in an unbroken run as a range.
- `code` takes `<start>..<end>` in short commit ids, never branch names, because branches move. `<start>` is the commit the change under review starts from: HEAD when only uncommitted changes are reviewed. `<end>` is `uncommitted` when local changes are included.

Below the header go the findings groups, each item titled with the Reviewer's own title. A finding is still open while a decision on it is pending, while the Reviewer holds it as blocking after seeing your last response on it, or while you have accepted it but not revised; every request or constraint risk (`cross-check R<k>`) is open too. The Reviewer's classifications stay in the audit record; the group follows the call that settled the finding. Non-blocking notes, and findings the Reviewer withdrew with no rejection from you, stay in the audit record too. The report stands in the answer that delivers the review. A later answer that started no new round has neither the heading nor a status.

**Complete when:** the report is delivered in this shape.
