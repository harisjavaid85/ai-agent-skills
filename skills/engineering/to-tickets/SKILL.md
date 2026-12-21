---
name: to-tickets
description: Break a plan, spec, or the current conversation into a set of tracer-bullet tickets, each declaring its blocking edges, published to the configured tracker (edges as text in one file per ticket locally, or native blocking links on a real tracker). An optional lifecycle slug groups the tickets into one queue, under their parent spec when one exists.
disable-model-invocation: true
---

# To Tickets

Break a plan, spec, or conversation into a set of **tickets**: tracer-bullet vertical slices, each declaring the tickets that **block** it.

The issue tracker and triage label vocabulary should have been provided to you. If not, tell the user to run `/setup-repo-skills`.

## Arguments

Invoke as `/to-tickets [source] [slug=<slug>]`.

- No source: use the current conversation.
- An issue number, URL, or path (a spec, or a plan doc): use that artifact as the source.
- One bare kebab-case token: when the tracker config defines **Spec lifecycle operations**, treat it as a lifecycle slug; otherwise treat it as a source path or reference.
- `slug=<slug>`, with or without a source: group the published tickets under that lifecycle slug.

Lifecycle slugs are optional and affect only trackers whose config defines **Spec lifecycle operations**.

## Process

### 1. Gather context

Resolve the slug, then the source, using the commands in the tracker config's **Spec lifecycle operations** where it defines them:

1. **Slug.** A source tracker issue carries the slug of its one lifecycle label; stop when it has several. A supplied slug must match a carried one. The slug is the supplied or carried one; with neither, the tickets are ungrouped.
2. **Parent spec.** With a slug, the parent is the slug's open parent spec: one match is the parent, none means no parent, and several stop with a report rather than a guess. With no slug, a source argument that is a parent spec, as the tracker config defines one, is the parent. A source spec that is not the parent this resolves stops with a report. With no parent, the tickets alone make up the queue.
3. **Source.** The parent spec, when there is one: it holds the agreed stories and Records, so a source argument naming anything else stops with a report. Otherwise the source argument, else the current conversation. Read an artifact source in full: its body and comments.

### 2. Explore the codebase (optional)

If you have not already explored the codebase, do so to understand the current state of the code. Ticket titles and descriptions should use the project's domain glossary vocabulary, and respect ADRs in the area you're touching.

Look for opportunities to prefactor the code to make the implementation easier. "Make the change easy, then make the easy change."

### 3. Draft vertical slices

Break the work into **tracer bullet** tickets.

<vertical-slice-rules>

- Each slice cuts a narrow but COMPLETE path through every layer (schema, API, UI, tests): vertical, NOT a horizontal slice of one layer
- A completed slice is demoable or verifiable on its own
- Each slice is sized to fit in a single fresh context window
- Any prefactoring should be done first

</vertical-slice-rules>

Give each ticket its **blocking edges**: the other tickets that must complete before it can start. A ticket with no blockers can start immediately.

When the source spec has numbered user stories, map every ticket to the story numbers it covers. A pure enabling or prefactoring ticket may map to `None`.

When the source has record changes (a `## Records` section, or changes the conversation agreed), assign each entry to exactly one ticket: the earliest that implements any part of it. With a parent spec, a ticket's Records name the spec's entry numbers with the spec reference the tracker resolves: `1, 2 and 3 of #789 (Spec: data-integrity)`, or `1 of .scratch/<slug>/spec.md` on a local tracker. With none, they carry the entries in domain-modeling's Records format (call the Skill tool with "domain-modeling").

Draft acceptance criteria using the rules under **Acceptance criteria** below.

**Wide refactors are the exception to vertical slicing.** A **wide refactor** is one mechanical change (rename a column, retype a shared symbol) whose **blast radius** fans across the whole codebase, so a single edit breaks thousands of call sites at once and no vertical slice can land green. Don't force it into a tracer bullet; sequence it as **expand–contract**. First expand: add the new form beside the old so nothing breaks. Then migrate the call sites over in batches sized by blast radius (per package, per directory), each batch its own ticket blocked by the expand, keeping CI green batch to batch because the old form still exists. Finally contract: delete the old form once no caller remains, in a ticket blocked by every migrate batch. When even the batches can't stay green alone, keep the sequence but let them share an integration branch that all block a final integrate-and-verify ticket; green is promised only there.

### 4. Quiz the user

Present the proposed breakdown as a numbered list. For each ticket, show:

- **Title**: A title names the outcome in plain words a reader who hasn't seen the code would follow, calling an existing domain concept by its glossary name when the repo keeps one. Code identifiers go in the body; ~50 characters is a soft limit.
- **Blocked by**: which other tickets (if any) must complete first
- **What it delivers**: the end-to-end behaviour this ticket makes work
- **Covers user stories**: source story numbers, only when the source has numbered stories
- **Records**: the record changes it files, only when the source has any

Ask the user:

- Does the granularity feel right? (too coarse / too fine)
- Are the blocking edges correct: does each ticket only depend on tickets that genuinely gate it?
- Should any tickets be merged or split further?

When numbered stories exist, calculate and report any uncovered story numbers. Publication remains blocked until every story is covered or the source spec is updated to remove it.

When the source has record changes, report any entry no ticket files or more than one ticket files. Publication remains blocked until every entry is filed by exactly one ticket.

Iterate until the user approves the breakdown.

### 5. Publish the tickets to the configured tracker

Publish the approved tickets. **How** depends on the tracker `/setup-repo-skills` configured; the tickets are the same either way, only the shape of the blocking edges changes:

- **Local files** → write one file per ticket under `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01` in dependency order (blockers first). Each file's "Blocked by" lists the numbers/titles it depends on. Use the per-ticket file template below: one ticket per file, never a single combined file.
- **A real issue tracker (GitHub, Linear, …)** → publish one issue per ticket in dependency order (blockers first) so each ticket's blocking edges can reference real identifiers. Use the platform's native blocking / sub-issue relationship where it has one, and omit the body's **Blocked by** section: the link is then the only record, and the tracker renders it. Where the platform has none, set each ticket's "Blocked by" to the blocking issues. If the source was an existing issue, make each ticket its sub-issue (tracker doc's operation). Apply the `ready-for-agent` triage label unless instructed otherwise; the tickets are agent-grabbable by construction.
- **A tracker with Spec lifecycle operations, when a slug is in play** → also ensure the lifecycle label exists (create it idempotently) and apply it to every published ticket.

Work the **frontier**: any ticket whose blockers are all done. For a purely linear chain that means top to bottom.

Do NOT close or modify any parent issue.

<local-ticket-template>

# <NN>: <Ticket title>

**What to build:** the end-to-end behaviour this ticket makes work, from the user's perspective, not a layer-by-layer implementation list.

**Blocked by:** the numbers/titles of the tickets that gate this one, or "None (can start immediately)".

**Status:** ready-for-agent

## Covers user stories

<Source story numbers and a source reference when one exists. Omit this section when the source has no numbered stories. Use `None` for a pure enabling ticket.>

## Records

<The Records step 3 assigns this ticket. Omit when it files none.>

## Acceptance criteria

- [ ] Criterion 1
- [ ] Criterion 2

</local-ticket-template>

<issue-template>

## Parent (optional)

The parent issue's title followed by its reference on the tracker.

## What to build

The end-to-end behaviour this ticket makes work, from the user's perspective, not layer-by-layer implementation.

## Covers user stories

<Source story numbers and a source reference when one exists. Omit this section when the source has no numbered stories. Use `None` for a pure enabling ticket.>

## Records

<The Records step 3 assigns this ticket. Omit when it files none.>

## Acceptance criteria

- [ ] Criterion 1
- [ ] Criterion 2

## Blocked by

<Only when the tracker has no native blocking relationship; where it has one, that link is the record and this section is a second place for the two to disagree. A reference to each blocking ticket, or "None (can start immediately)".>

</issue-template>

### Acceptance criteria

Each criterion:

- Uses imperative voice.
- States an explicit, independently verifiable success condition.
- Names a stable symbol, command, endpoint, or interface when technical precision is useful.
- Describes the target without file paths or code snippets: they go stale fast.
- States its reason when a detail deliberately departs from the repo's standards; without one, the implementer follows the standard.

Exception: if a prototype produced a snippet that encodes a decision more precisely than prose can (state machine, reducer, schema, type shape), inline it and note briefly that it came from a prototype. Trim to the decision-rich parts, not a working demo, just the important bits.
