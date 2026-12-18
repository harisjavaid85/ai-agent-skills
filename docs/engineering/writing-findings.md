## What it does

`writing-findings` is the one format every report in this repo uses to list what was found and what was done about it. A **finding** is anything a report asks you to know about or decide: a reviewer's finding, a human comment, a ticket's open question, a route the agent set aside. Each one is a **call** someone made, so each item says what was at stake, what was done, and why, in two lines, and only a decision you must make gets more: its options, recommended one first.

It is a reference, not a process. Other skills load it when they write their reports, so a cross-check, an implementation report, and a code review all read the same way and merge by label.

## When to reach for it

Type `/writing-findings`, or the agent reaches for it automatically when a task fits: writing or merging a report of findings, dispositions, or open questions. You rarely call it yourself; [cross-check](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/productivity/cross-check.md), [implement](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/implement.md), [code-review](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/code-review.md), [resolving-merge-conflicts](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/resolving-merge-conflicts.md), and [merge](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/merge.md) load it for their own reports.

## Grouped by what you must do

Items sit under fixed bold labels, in this order, so the part that needs you comes first:

| Label | Means |
|---|---|
| **Needs your decision** | A call only you can make, with options |
| **Declined** | Something an agent chose not to do; overrule it if you disagree |
| **Fixed** | Done; for information |
| **Reported** | A review's raw findings no one has acted on yet (`code-review`'s output) |

Each item is titled as the **problem**, not the outcome, and ends with its **source** in parentheses: `cross-check F4`, `comment 2481`, `ticket #831`, `Standards: CODING_STANDARDS.md naming`. The `F1`, `F2` numbers are local to one report; the source is what stays stable across rounds and tools, except for a merge conflict, which has no source key and keeps its title instead.

```markdown
**Needs your decision (1):**

- F1: Retries can double-charge a card (cross-check F4)
  Not done, because the fix changes the payment contract. Your call:
  - Idempotency key per attempt (recommended): one migration, callers unchanged.
  - Disable retries: no migration, more failed checkouts.

**Declined (1):**

- F2: Two canvas tests duplicate their setup (cross-check F7)
  Declined to extract a shared harness, because it is churn outside the spec.
```

## Common questions

**Why plain text in the items, and bold labels rather than headings?**
The same report is read raw in a terminal, rendered in a GitHub comment, stored in a commit message, and parsed by tools. Plain lines read the same in all of them. A `#` heading would not: git drops `#` lines from a commit message whenever an editor opens it.

**Is there a validator?**
No. The agent re-reads its report against the format before it hands it over, and a tool that reads reports flags what it cannot parse instead of rejecting it.

## It's working if

- Every report you get leads with what needs your decision, and you can act on an item without opening anything else.
- A title still reads right whether its item sits under Declined or Fixed.
- A merged report, such as a PR review that collects ticket notes and a cross-check, reads as one list with one numbering.

## Where it fits

`writing-findings` is the format layer underneath the review and build skills, beside [codebase-design](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/codebase-design.md) and [domain-modeling](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/domain-modeling.md) as the third shared reference. [ask-author](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/ask-author.md) routes the wider system.
