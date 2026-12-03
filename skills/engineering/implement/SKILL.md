---
name: implement
description: "Implement one concrete work item autonomously, test-first, and leave the reviewed changes uncommitted. Use when the user wants a named issue, ticket, plan, or settled conversation built end to end, mentions implementing or building a specific work item."
---

# Implement

Implement exactly one work item from an explicit source. An issue, path, or settled conversation is a work item; a lifecycle slug or collection of tickets is not.

## 1. Resolve the source

Use the source named by the invocation:

- An issue URL or number means that exact issue. Fetch it through the repository's documented issue-tracker workflow and state its title before starting.
- A path means that exact local plan, spec, or ticket.
- No argument means the settled current conversation.
- Use more than one source only when the user explicitly asks to combine them. In that case, later explicit user instructions override conflicts; incidental conversation does not expand scope.

Do not search for or guess a work item. If the source is a lifecycle slug, an unresolved collection, or absent from both the invocation and conversation, emit the final `BLOCKED` report and stop.

An issue or ticket is its body plus its comments, read in order:

- A human comment amends the body. Where a later human comment conflicts with the body or an earlier comment, the later one wins.
- An **agent report**, text an agent posted to report on the work, is context, not a requirement. Use it to learn what was tried, ruled out, or already landed, so dead ends are not repeated; it never adds to or changes what to build.
- An **agent brief**, text written as the specification for an agent to work from, is the specification itself: the body and earlier discussion are context to it, and a later human comment still amends it.

An AI disclaimer, in any wording, marks text an agent wrote; whether that text is a report or a brief is its role: an account of work done, or a specification to work from. Where text carries no disclaimer, tell its author by its content.

When the ticket belongs to a spec, also read the parent spec and its comments through the repository's documented issue-tracker workflow. The spec is context; the ticket is the work item. Where the ticket or its comments conflict with the spec, the ticket wins, and the conflict goes under **Open questions for a human** in the final report. A ticket with no parent, or whose parent cannot be found, proceeds on the ticket alone.

When the ticket has a `## Records` section, resolve the text of each entry it names from the spec it references, as that spec's human comments amend it. An entry whose text cannot be found ends the run `BLOCKED`.

**Complete when:** one authoritative work item and any explicit overrides are identified, and the text of every Records entry it names is resolved.

## 2. Establish the baseline

**Repository guidance is binding.** Read the repository's agent instructions and every authoritative convention, standard, and guideline they point to for issue access, implementation, code comments, review, and verification. Apply that guidance throughout the run, weighed against the work source by **Precedence and stopping**. Record `git rev-parse HEAD` as the review fixed point and inspect `git status --short`.

When the working tree is dirty, ask the user to classify the existing changes, unless the invocation already does, as a caller resuming its own run does:

- **Fold in**: include them in this work item and its review.
- **Ignore**: preserve those paths and exclude them from implementation and review.

If implementation later needs an ignored path, ask whether to fold it in before editing it.

**Complete when:** the binding repository guidance is read, and the fixed point and included and excluded paths are identified.

## 3. Build in red-green slices

Proceed without a plan-approval pause. For behavioural implementation, collect the public seams named by the source; where a behaviour has none, choose and record the narrowest existing public seam. Invoke `/tdd` once for the work item with those seams. Implement changes without meaningful observable behaviour directly.

Make every record change the work item authorizes. File each Records entry from the text resolved in step 1, word for word. A new ADR takes the next number in its directory; an amended ADR or glossary entry replaces the whole file or entry; a removed ADR or term is deleted. Only the ADR number and links change.

Where the work source and the repository's standards or records pull apart, act as **Precedence and stopping** says. Resolve ordinary ambiguity with the smallest conservative interpretation permitted by the binding repository guidance identified in step 2 and relevant existing patterns: preserve compatibility and avoid speculative behaviour. Continue until every source requirement is implemented as precedence resolves it. When **Precedence and stopping** calls for `BLOCKED`, emit the final report with its kind and the partial state, and stop.

Apply the verification instructions identified in step 2. When none exist, use applicable existing project scripts; do not install or configure verification tooling solely to create a check.

**Complete when:** every source requirement is implemented through the applicable red-green slices as precedence resolves it, each departure is recorded, and every authorized record change is made; or a `BLOCKED` kind applies.

## 4. Review and remediate once

Run the `/code-review` skill exactly once. Pass it:

- The fixed point from step 2.
- The exact work source and explicit overrides from step 1, with the requirements as its comments amended them.
- The resolved text of each Records entry the ticket files.
- Each departure recorded so far: a route set aside for a standard, or ticket detail set aside for a record, naming the standard or record behind it.
- Any paths excluded in step 2.

Judge every finding by **Precedence and stopping**, and fix every finding that holds for the work item. An accepted finding that sets a route aside goes under **Routes set aside**, naming the route it replaced. A finding against the text of a filed record goes under **Open questions for a human**, and the filed text stays as the spec wrote it. For each declined finding record what the reviewer asked for and why you declined it. Do not rerun `/code-review`.

After remediation, re-read every line of prose the change wrote, from the files rather than from memory, each against its own format:

- A code comment against the binding guidance from step 2: cut each one it would not have earned.
- A doc against the format its repository guidance sets.
- A record filed from the Records section against its entry, word for word.
- Any other record change the work item authorizes against [ADR-FORMAT.md](../domain-modeling/ADR-FORMAT.md) or [GLOSSARY-FORMAT.md](../domain-modeling/GLOSSARY-FORMAT.md), every ADR sentence against the reversal test.

Then run the verification required by the repository's instructions, or the existing project scripts selected in step 3.

**Complete when:** every review finding has a disposition, every line of prose the change wrote has been re-read against its format, and post-remediation verification has completed or produced a concrete blocker.

## 5. Report the handoff

Print the final report in the terminal. Leave the working tree uncommitted and leave issue and PR state unchanged. Use `COMPLETE` only when every source requirement is implemented as precedence resolves it, each departure is recorded, every authorized record change is made, accepted review findings are fixed, and required verification passes; otherwise use `BLOCKED`.

**Complete when:** the report below is emitted.

## Precedence and stopping

The work source owns **what** the change delivers; the repository's standards and records own **how**. The glossary and ADRs are **records**: the code conforms to them, and they change only by a decision the work item or the user makes. The work item **authorizes** a record change through a Records entry it files, or by directing the change outright, as a settled conversation can. Read the records as they stand once every authorized change is made.

1. **Outcome and contracts bind.** What the work source delivers, the outcome each acceptance criterion verifies, and anything outside the work item depends on: public interfaces, schema, seams, names other tickets or callers use. The test for a contract: does anything outside this work item depend on it?
2. **Everything else the work source names is a route**, wherever it appears, an acceptance criterion included: file placement, internal helper names and shapes, test layout. A route yields to the repository's standards unless the work source states a reason for it, and to its records always.
3. **A conflict the first two rules do not settle is the user's.** Act as the table says, and list it under **Open questions for a human**.

The work lands on a branch a human reviews, where a wrong call is cheap to correct and a stopped run is expensive. Stop only for a **decision** the user never made, which continuing would build on, or a **fault** the run cannot get past:

| Situation | Action |
| --- | --- |
| A route with no stated reason conflicts with a standard | Follow the standard; list the route under **Routes set aside** |
| A route with a stated reason conflicts with a standard | Follow the route |
| An outcome or contract conflicts with a standard | Follow the work source; list it under **Open questions for a human** |
| The work source contradicts a record, and the outcome can still be delivered as the record says | Follow the record; list it under **Open questions for a human** |
| Ordinary ambiguity | The smallest conservative interpretation (step 3); list it under **Open questions for a human** |
| A decision only the user can make: a record change the outcome needs and the work item does not authorize, a missing or unresolvable source, a Records entry whose text cannot be found, irreconcilable requirements, an operation with no safe default | `BLOCKED`, kind `decision` |
| A fault: unavailable required infrastructure, verification that stays red | `BLOCKED`, kind `fault` |

Each entry under **Open questions for a human** says what was chosen and why.

## Final report

```markdown
## Implementation

Status: COMPLETE | BLOCKED
Source: <issue, path, or current conversation>
Fixed point: <starting SHA>

### Changes

- <behavioural outcome>

### TDD

- Seams: <public interfaces>
- Red-green slices: <brief summary>
- Exceptions: <non-behavioural changes and why no test applied, if any>

### Code review

- Status: completed once | not run: <blocker>
- Findings accepted and fixed: <count; omit when not run>
- Findings declined: <count; omit when not run>
  - `<file:line>`: <what the reviewer asked for>. Declined: <why, specific enough to judge without asking>

### Verification

- `<command>`: <outcome>

### Routes set aside

- <the route the work source named> → <the standard followed instead>, <during the build | from finding `<file:line>`>; omit when none

### Open questions for a human

- <what was chosen, and why; omit when none>

### Blocker

- Kind: decision | fault
- <for `decision`: what must be decided, naming the record and the conflict when it is a record change; for `fault`: the failure and the partial state; only in a `BLOCKED` report>

Working tree is uncommitted.
```
