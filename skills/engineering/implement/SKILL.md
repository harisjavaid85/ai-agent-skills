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

Do not search for or guess a work item. If the source is a lifecycle slug, an unresolved collection, or absent from both the invocation and conversation, emit the final report as `stopped` and end the run.

An issue or ticket is its body plus its comments, read in order:

- A human comment amends the body. Where a later human comment conflicts with the body or an earlier comment, the later one wins.
- A comment that records what the user decided counts as a human comment, even when an agent wrote it with an AI disclaimer.
- An **agent report**, text an agent posted to report on the work, is context, not a requirement. Use it to learn what was tried, ruled out, or already landed, so dead ends are not repeated; it never adds to or changes what to build.
- An **agent brief**, text written as the specification for an agent to work from, is the specification itself: the body and earlier discussion are context to it, and a later human comment still amends it.

An AI disclaimer, in any wording, marks text an agent wrote; whether that text is a report, a brief or a record of the user's decision is its role: an account of work done, a specification to work from, or what the user decided. Where text carries no disclaimer, tell its author by its content.

When the ticket belongs to a spec, also read the parent spec and its comments through the repository's documented issue-tracker workflow. The spec is context; the ticket is the work item. Where the ticket or its comments conflict with the spec as its comments amend it, the ticket wins, and the conflict is a **Needs your decision** item in the final report. A ticket with no parent, or whose parent cannot be found, proceeds on the ticket alone.

When the work item has a `## Records` section, resolve the text of each entry: an entry written out in the section is its own text; an entry named by number comes from the spec it references, as that spec's human comments amend it. An entry whose text cannot be found, or whose target entry no longer reads as it did at the base commit the entry names, ends the run `stopped`.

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

Where the work source and the repository's standards or records pull apart, act as **Precedence and stopping** says. Resolve ordinary ambiguity with the smallest conservative interpretation permitted by the binding repository guidance identified in step 2 and relevant existing patterns: preserve compatibility and avoid speculative behaviour. Continue until every source requirement is implemented as precedence resolves it. When **Precedence and stopping** calls for `stopped`, emit the final report with its kind and the partial state, and stop.

Apply the verification instructions identified in step 2. When none exist, use applicable existing project scripts; do not install or configure verification tooling solely to create a check.

**Complete when:** every source requirement is implemented through the applicable red-green slices as precedence resolves it, each departure is recorded, and every authorized record change is made; or a `stopped` kind applies.

## 4. Review and remediate once

Run the `/code-review` skill exactly once. Pass it:

- The fixed point from step 2.
- The exact work source and explicit overrides from step 1, with the requirements as its comments amended them.
- The resolved text of each Records entry the work item files.
- Each departure recorded so far: a route set aside for a standard, or ticket detail set aside for a record, naming the standard or record behind it.
- Any paths excluded in step 2.

Judge every finding by **Precedence and stopping**, and fix every finding that holds for the work item. Each finding becomes an item in the final report, placed by **Precedence and stopping** when it sets a route aside or contests the text of a filed record; the filed text stays as its entry wrote it. Do not rerun `/code-review`.

After remediation, re-read every line of prose the change wrote, from the files rather than from memory, each against its own format:

- A code comment against the binding guidance from step 2: cut each one it would not have earned.
- A doc against the format its repository guidance sets.
- A record filed from the Records section against its entry, word for word.
- Any other record change the work item authorizes against its format, every ADR sentence against the reversal test: call the Skill tool with "domain-modeling" for its `ADR-FORMAT.md` or `GLOSSARY-FORMAT.md`, and run none of its workflow here.

Then run the verification required by the repository's instructions, or the existing project scripts selected in step 3.

**Complete when:** every review finding has a disposition, every line of prose the change wrote has been re-read against its format, and post-remediation verification has completed or produced a concrete blocker.

## 5. Report the handoff

Print the final report in the terminal. Leave the working tree uncommitted and leave issue and PR state unchanged. The status is `done` only when every source requirement is implemented as precedence resolves it, each departure is recorded, every authorized record change is made, accepted review findings are fixed, and required verification passes; otherwise it is `stopped (<reason>)`, the reason in a few words for people: `stopped (verification stays red)`. Nothing follows the status on its line, not even a full stop: what else there is to say goes in the sections below.

When work goes on after a `stopped` report, in a later turn too, end it with a new report on the whole work item, so the last report is always true. An answer that changes nothing gets no report.

**Complete when:** the report below is emitted.

## Precedence and stopping

The work source owns **what** the change delivers; the repository's standards and records own **how**. The glossary and ADRs are **records**: the code conforms to them, and they change only by a decision the work item or the user makes. The work item **authorizes** a record change through a Records entry it files, or by directing the change outright, as a settled conversation can. Read the records as they stand once every authorized change is made.

1. **Outcome and contracts bind.** What the work source delivers, the outcome each acceptance criterion verifies, and anything outside the work item depends on: public interfaces, schema, seams, names other tickets or callers use. The test for a contract: does anything outside this work item depend on it?
2. **Everything else the work source names is a route**, wherever it appears, an acceptance criterion included: file placement, internal helper names and shapes, test layout. A route yields to the repository's standards unless the work source states a reason for it, and to its records always.
3. **A route is yours to set aside; every other call is the user's.** Act as the table says. A route set aside is a **Declined** item. Every other call the work makes without the user, a conflict settled or a gap filled, is a **Needs your decision** item, the table's action being what the work currently does.

The work lands on a branch a human reviews, where a wrong call is cheap to correct and a stopped run is expensive. Stop only for a **decision** the user never made, which continuing would build on, or a **fault** the run cannot get past:

| Situation | Action |
| --- | --- |
| A route with no stated reason conflicts with a standard, or any route conflicts with a record | Follow the standard or record |
| A route with a stated reason conflicts with a standard | Follow the route |
| An outcome or contract conflicts with a standard | Follow the work source |
| An outcome or contract contradicts a record, and the outcome can still be delivered as the record says | Follow the record |
| Ordinary ambiguity | The smallest conservative interpretation (step 3) |
| A decision only the user can make: a record change the outcome needs and the work item does not authorize, a missing or unresolvable source, a Records entry whose text cannot be found or whose target changed since its base commit, irreconcilable requirements, an operation with no safe default | `stopped`, kind `decision` |
| A fault: unavailable required infrastructure, verification that stays red | `stopped`, kind `fault` |

## Final report

Call the Skill tool with "writing-findings" for the findings groups.

```markdown
## Implement report

Status: done | stopped (<reason>)
Source: <issue, path, or current conversation>
Fixed point: <starting SHA>
Code review: completed once | not run: <blocker>

### Changes

- <behavioural outcome>

### TDD

- Seams: <public interfaces>
- Red-green slices: <brief summary>
- Exceptions: <non-behavioural changes and why no test applied, if any>

### Verification

- `<command>`: <outcome>

### Findings

<findings groups>

### Blocker

- Kind: decision | fault
- <for `decision`: the F<n> of its Needs your decision item; for `fault`: the failure and the partial state; only in a `stopped` report>

Working tree is uncommitted.
```
