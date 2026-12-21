## What it does

`to-tickets` breaks a plan, spec, or the current conversation into a set of **tickets**, each a tracer-bullet vertical slice, and publishes them to your configured tracker, with every ticket declaring the tickets that block it. On GitHub, a lifecycle slug groups the published tickets into one queue, under their parent spec when one exists.

Every ticket is a **tracer bullet**: a thin *vertical* slice that cuts through all integration layers end-to-end (schema, API, UI, tests), never a horizontal slice of one layer. A completed slice is demoable or verifiable on its own, which is what makes each ticket safe to hand to an agent. Numbered user stories are mapped across the tickets before publication so decomposition cannot silently drop required behavior, and each of the source's **Records** entries (an ADR or glossary change it spells out) goes to exactly one ticket, the earliest that implements it.

## When to reach for it

You invoke this by typing `/to-tickets`, and the agent won't reach for it on its own.

Reach for it once you have an agreed plan or a written spec and you want it split into tickets. Point it at the conversation, a spec or issue reference, or a [grill-with-context](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/grill-with-context.md) plan doc, and add `slug=<slug>` to group the tickets under a GitHub lifecycle; its label is created as the tickets publish if no spec made it. A spec you point it at is the parent; with a slug too, it must be that slug's open spec. When the slug already has an open parent spec, that spec is the source, and naming a different source stops the run rather than slicing a second document that may disagree with it. For work too small for a spec, cut tickets straight from the plan doc: `/to-tickets <path> slug=<slug>`. Otherwise write the spec first. For that, use [to-spec](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/to-spec.md).

## Prerequisites

`to-tickets` publishes into your issue tracker, so [setup-repo-skills](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/setup-repo-skills.md) must have configured the tracker and its triage label vocabulary for this repo first. On a real tracker it applies the ready-for-agent label as it publishes.

## One artifact, two readings

The blocking edges are the whole point. They make one set of tickets read two ways, depending on the tracker:

- **Local files** → one file per ticket under `.scratch/<feature>/issues/`, numbered blockers-first, the edges written as text. You work them top-to-bottom, by hand, staying in the loop.
- **A real tracker (GitHub, Linear)** → one issue per ticket, the edges as native blocking links. Tickets cut from an existing issue, such as a published spec, become its sub-issues. Any ticket whose blockers are all done is on the **frontier** and can be grabbed, so several agents can run at once.

The edges live in the ticket regardless of medium; the medium only decides whether anything acts on them in parallel. `to-tickets` produces the artifact; how you run it (sequential by hand, or a parallel fleet) is up to you.

## Vertical slices, not horizontal ones

The whole skill turns on one distinction. A **horizontal** slice ships one layer of the change (all the schema, or all the API) and nothing works until every layer lands. A **vertical** slice, the tracer bullet, ships one narrow path through *every* layer at once, so it can be demoed the moment it's done.

Before slicing, `to-tickets` looks for prefactoring ("make the change easy, then make the easy change") and orders that work first. It then quizzes you on the breakdown (granularity, blocking edges, what to merge or split) before publishing anything, and publishes blockers first so each ticket's blocking edges can reference a real ticket. Every acceptance criterion states an independently verifiable success condition, and a detail that deliberately departs from the repo's standards states its reason. Ticket titles name the outcome in plain words; identifiers go in the body.

## The wide-refactor exception

One shape breaks the tracer-bullet rule: a **wide refactor**: a single mechanical change (rename a column, retype a shared symbol) whose **blast radius** fans across the whole codebase, so one edit breaks thousands of call sites at once and no vertical slice can land green. `to-tickets` slices it as **expand–contract** instead: expand (add the new form beside the old so nothing breaks), migrate (move call sites over in batches sized by blast radius, one ticket per batch, CI green throughout because the old form still exists), then contract (delete the old form once no caller remains). When even the batches can't stay green alone, they share an integration branch that all block a final integrate-and-verify ticket, and green is promised only there.

## Common questions

**Where did `/to-issues` and `/to-plan` go?**
Both merged into `to-tickets`. One artifact, a set of tickets with blocking edges, now covers what the two produced.

**Why does only one ticket carry each ADR or glossary change?**
So the record lands once, from the earliest ticket that implements it, and every later ticket builds against it. Under a parent spec the ticket names the spec's entry numbers; with no parent spec, the ticket carries each entry in full.

## It's working if

- It reports any user story or Records entry no ticket covers before it publishes anything.
- Each ADR or glossary change in the source sits under exactly one ticket's Records, written out in full when there is no parent spec.
- Ticket titles read as outcomes, with no function or column names in them.
- On a real tracker, every ticket with no open blockers can be picked up at once.

## Where it fits

`to-tickets` is a step in the main build chain:

```txt
grill-with-context → to-spec → to-tickets → implement → commit → open-pr → retro
```

It sits between [to-spec](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/to-spec.md), which hands it a settled spec with user stories to slice against (or, for work too small for a spec, grill-with-context's plan doc), and [implement](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/implement.md), which builds each ticket, driving [tdd](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/tdd.md) internally to write the tests test-first, before its [code-review](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/code-review.md) pass. Work the frontier one ticket per fresh context, clearing between them. When you're unsure which skill or flow fits, [ask-author](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/ask-author.md) routes you.
