## What it does

`to-spec` turns its source (the current conversation, or a plan doc or issue you name) and your codebase understanding into a spec, then publishes it as the parent artifact in your issue tracker. An optional lifecycle slug groups that spec with its implementation tickets on GitHub.

It does **not** interview you again. By the time you reach for it, the alignment work is done, and `to-spec` synthesises what the source settled rather than asking a fresh round of questions.

## When to reach for it

You invoke this by typing `/to-spec`, and the agent won't reach for it on its own.

Reach for it once a change has been talked through and the domain language is settled, and you want that shared understanding written down before any code is written. After a grilling, pass its plan doc and slug: `/to-spec <path> slug=<slug>`. Given an issue, it reads the body, the comments, and every issue it links as holding a decision, so a cleared [wayfinder](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/wayfinder.md) map comes in whole: `/to-spec #<map>`. If you *haven't* aligned yet, grill first. For that, use [grill-with-context](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/grill-with-context.md). To split the finished spec into tickets, use [to-tickets](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/to-tickets.md).

## Prerequisites

`to-spec` publishes into your issue tracker, so [setup-repo-skills](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/setup-repo-skills.md) must have configured the tracker and labels for this repo first. On GitHub the published parent carries the `kind:spec` marker and no triage-state label, because `ready-for-agent` belongs to implementation tickets.

## What the spec includes

- **Problem statement**: what is broken or missing, and why it's worth solving, in the project's own vocabulary.
- **Solution**: the shape of the fix at a high level, before any implementation detail.
- **User stories**: an extensive, numbered list of the concrete behaviours the change must support, each one independently checkable.
- **Implementation decisions**: the choices the source already settled, so they aren't relitigated later, with a reason for any deliberate departure from the repo's standards.
- **Records**: every ADR and glossary change the source agreed that the base branch does not hold yet, additions and amendments in full and removals by name, for the implementing ticket to file word for word. Records from a plan doc or a resolution comment are copied unchanged.
- **Testing decisions**: the seams the feature will be tested at, and what "done" looks like.
- **Out-of-scope items**: what this change deliberately does *not* cover, to keep the ticket bounded.
- **Further notes**: anything else worth carrying forward that doesn't fit the sections above.

## Lifecycle slug

Invoke `/to-spec` without a slug for an ungrouped parent spec, or pass a kebab-case slug (`slug=<slug>`, with or without a source) to establish a GitHub lifecycle such as `spec:payments-redesign`. A grilling's slug is the natural choice, so one name runs through plan doc, label and branch. A slug identifies one parent spec across its whole lifetime and is shared by every ticket produced from it.

## Deep modules

Before writing the spec, `to-spec` sketches the **seams** at which the feature will be tested and looks for **deep module** opportunities: a lot of functionality hidden behind a small, stable interface. It prefers existing seams to new ones and the highest seam possible, ideally just one across the whole change.

That matters for agentic development: a good interface gives tests something durable to target, so the code underneath can change without the tests moving.

## Common questions

**Where did `/to-prd` go?**
It was renamed `to-spec`. "Spec" is the one term the whole chain uses, from the parent issue to the tickets built from it.

**Why does the spec carry whole ADRs and glossary entries?**
Because whoever implements a ticket later has only the code in front of them, and an ADR written from a diff drifts into describing the diff. The session that made the decision writes each record in full (in its plan doc, a wayfinder resolution comment, or the conversation `to-spec` reads), and carrying that text in the spec lets the ticket that implements it file it unchanged.

## It's working if

- It starts writing the spec instead of asking you a fresh round of questions.
- It checks the seams with you before writing, and proposes as few as possible.
- The spec comes back in your project's domain vocabulary, not generic boilerplate.
- A slugged GitHub spec carries one unique lifecycle label.
- Every ADR or glossary change you agreed on appears in the spec ready to file: new and amended text in full, removals by name.
- Given a plan doc, its Decisions all reach the spec and its Records entries appear word for word.

## Where it fits

`to-spec` is a step in the main build chain:

```txt
grill-with-context → to-spec → to-tickets → implement → commit → open-pr → retro
```

Reach for it after the plan and domain language are resolved, and before you break the work into implementation tickets. Its key neighbours are [grill-with-context](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/grill-with-context.md), whose plan doc is the spec's usual source, and [to-tickets](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/to-tickets.md), which turns the spec into a set of tickets for [implement](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/implement.md) to build. When you're unsure which skill or flow fits, [ask-author](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/ask-author.md) routes you.
