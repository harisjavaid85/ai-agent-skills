## What it does

`implement` turns one concrete work item into reviewed, verified code and leaves the result uncommitted for a separate commit step. Its source is the exact issue or path you name, or the settled current conversation when you supply no argument; it never selects work from a lifecycle or ticket collection.

It executes autonomously once invoked. Ordinary gaps and conflicts get a decision and an item under **Needs your decision**, so an unattended run keeps going; it ends `stopped`, with the reason, only for a **decision** you never made, which continuing would build on, or a **fault** it cannot get past, such as infrastructure that is down.

## When to reach for it

Type `/implement` to invoke it directly. The agent may also reach for it on its own once a work item is settled and named, which is what lets an orchestrating skill dispatch it one ticket at a time.

Reach for it when one issue, local plan, or settled conversation is ready to become code. Name multiple sources only when you want them combined explicitly. For a multi-ticket spec, choose one ready ticket before invoking `implement`; [to-tickets](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/to-tickets.md) handles the decomposition and ordering.

## Prerequisites

A GitHub issue source requires the issue-tracker wiring created by [setup-repo-skills](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/setup-repo-skills.md). Repository agent instructions remain authoritative for implementation and verification commands.

`implement` starts from a clean working tree when possible. If work is already present, it asks whether those changes belong to the work item or should remain outside the implementation and review.

## Autonomous red-green

The build advances through **red-green slices** at public **seams**. Seams named by the work source are already agreed; for any behaviour without one, the agent chooses the narrowest existing public interface and records the choice. Each behavioural slice starts red and becomes green before the next one begins. Changes without meaningful observable behaviour do not acquire artificial tests.

Existing patterns and compatibility resolve ordinary ambiguity without reopening the plan, keeping the command suitable for unattended loops as well as interactive use.

## The ticket owns what, the standards own how

The work source decides **what** gets delivered: its outcome, its acceptance criteria, and every **contract**, meaning anything outside the ticket depends on it (a public interface, a schema, a name other tickets use). Everything else a ticket names, such as which file a helper lives in, is a **route**, and a route yields to the repo's standards unless the ticket gives a reason for it. A ticket that contradicts an ADR or the glossary loses to the record and the conflict is listed for you.

The glossary and ADRs are **records**: the code conforms to them. When a work item files a record, `implement` copies the entry's text word for word: from the work item itself when the entry is written out there (a plan doc, an agent brief, a ticket with no parent spec), or from the parent spec when the ticket names it by number. The decision is written by the session that made it, not reconstructed from the diff. An entry that amends or removes a record names the commit it was written against; if the record has changed since, `implement` ends `stopped` for your decision rather than overwrite the other change.

## One review, clean handoff

After implementation, `implement` runs [code-review](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/code-review.md) once over the complete included working tree. It fixes findings it judges valid, records why it declines any others, and runs the repository's prescribed verification after remediation. The report lists every finding, route, and open question in the [writing-findings](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/writing-findings.md) format: **Needs your decision**, **Declined**, **Fixed**. The review is intentionally bounded to one pass.

The report opens with `Status: done` or `Status: stopped (<reason>)`. When the work goes on after a stopped report, it ends with a new one, so the last report is always true. The run leaves issue state, PR state, and Git history untouched. Use [commit](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/commit.md) when you are ready to turn the working tree into history; use [cross-check](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/productivity/cross-check.md) separately when the implementation warrants an independent review by another harness or model.

## Common questions

**Does it read the ticket's comments?**

Yes. A comment is how you change or clarify a ticket without rewriting it: a human comment amends the body, and the later of two conflicting ones wins. A comment that records what you decided counts as yours, even when an agent wrote it. An agent's report on its own work only tells the next run what was already tried, because a bail-out's suggested fix is an unreviewed guess and should not become a requirement. An agent brief, such as the one [triage](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/triage.md) posts, is the exception: it is the specification.

**Does it read the parent spec?**

Yes, when the ticket belongs to one. The spec is context, read as its comments amend it; the ticket is the work. Where they disagree the ticket wins, because it is the work item you named, and the report lists the conflict under **Needs your decision**. A ticket with no findable parent proceeds on its own.

**Why did it put the code somewhere other than the ticket said?**

The placement was a **route**, and the repo's standards won. The report lists it under **Declined**, naming the standard. Give a reason in the ticket when a placement matters, and it binds.

## It's working if

- Exactly one explicit work item defines the scope.
- A clarifying comment on the ticket shows up in what gets built.
- Behaviour is built in red-green slices through public seams.
- One Standards + Spec review is remediated before final verification.
- The report's status line reads `done`, or `stopped` with a reason in a few words.
- Every call it made without you is in the report: a route it set aside under **Declined**, anything you might decide differently under **Needs your decision** with what the code does now, why, and your options.
- An ADR or glossary entry it files reads exactly as its Records entry wrote it.
- The completed working tree remains uncommitted.

## Where it fits

`implement` is the autonomous build-and-review step in the main chain:

```txt
grill-with-context → to-spec → to-tickets → implement → commit → open-pr → retro
```

Its upstream neighbour is [to-tickets](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/to-tickets.md), which produces one tracer-bullet ticket per invocation; internally it drives [tdd](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/tdd.md) and [code-review](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/code-review.md). [Ask-author](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/ask-author.md) routes the wider system.
