---
name: writing-findings
description: "Format for listing findings in a report: what was found, what was done about each, and what the reader must decide. Use when writing or merging a report of review findings, dispositions, open questions, or decisions, or when another skill needs the findings format."
---

# Writing Findings

A **finding** is anything a report asks its reader to know about or decide, whoever raised it: a review finding, a human comment, a ticket's open question, a route the work item named and the agent set aside, a check of a PR title.

Every finding is a **call**: something was at stake, someone made a call for a reason, and the reader may overrule it. An item carries only as much text as the action it asks of the reader: two lines for what they only need to know, a short block for what they must decide. Evidence stays where it lives (a commit, an audit record, a comment), reached through the item's source or ref.

## Groups

Group items by what the reader must do, in this order. Omit an empty group; give each label its count. Each finding appears once, in the group of its final state: a call the reader still owes outranks anything done along the way, so a finding still disputed when the work stops needs a decision, even if it was declined.

| Label | Holds |
| --- | --- |
| `Needs your decision (N)` | Calls the reader must make |
| `Declined (N)` | Calls not to act; the reader may overrule |
| `Fixed (N)` | Calls acted on; for information |
| `Reported (N)` | Findings no one has disposed of yet, such as a review's raw output |

Each group opens with its label in bold on its own line, then its items: `**Needs your decision (2):**`. The label text is fixed, since tools match it. A label, not a `#` heading, so the groups survive in a commit message, where git drops `#` lines as comments.

## Items

```text
- F<n>: <the problem> (<source>)
  <the call>
  - <option> (recommended): <its consequence>
  - <option>: <its consequence>
```

**Identity line.** `F<n>` numbers items per report, F1 upward in report order, unique across all groups. The title names the problem, never the outcome, so it still reads right if the item moves to another group. Plain text: no backticks, no bold. The source is the last parenthesised group on the line, so a title may contain parentheses of its own.

**Source**: who raised the finding, plus that source's own key when it has one. The key, not `F<n>`, is what stays stable across rounds and tools.

- `cross-check F<k>`, `cross-check R<k>`: a cross-check Reviewer's finding or request risk.
- `Standards: <file> <rule>`, `Spec: <spec ref> "<quoted line>"`: a code-review axis, with `, judgement call` appended when the finding is one.
- `comment <id>`, `ticket <ref>`, `spec <ref>`, with the reference in the tracker's own form (`ticket #831`).
- `work item`: a work source with no reference of its own.
- `conflict <path>:<line>[, <path>:<line> ...]`: a merge conflict, naming every place it touched. It has no key of its own, so its title is what stays stable.
- A check of an artifact names the artifact.
- Several keys chain outermost first, comma-separated. A **carried** item, copied from one report into another, puts the carrier's source in front of its own: `(ticket #832, Standards: CODING_STANDARDS.md naming)`.

**The call** is one sentence with the opening its group takes:

| Group | Opening |
| --- | --- |
| Fixed | `Fixed by …, in <ref>.` |
| Declined | `Declined to …, because ….`, naming what was asked, then why not |
| Needs your decision | `Currently …, because …. Your call:` when the work already does something (an applied default, or behaviour the source never addressed), which shipping as-is keeps |
| Needs your decision | `Not done, because …. Your call:` when nothing was done and the work waits on the reader |
| Reported | `Suggest …, because ….` |

`<ref>` is where the fix can be seen: a short commit SHA, else `<path> (uncommitted)`, else `the revised <artifact>` for one outside the repository, such as a plan in the conversation or a PR's title. Leave out `, in <ref>` when the whole report covers one uncommitted change, or sits in the message of the commit it covers; a carrier that later commits the fix, or copies the report out of its commit, adds the SHA.

**Options** follow a decision's call: two to four sub-bullets, the recommended one first and marked `(recommended)`, each naming its consequence. The trade-off is the difference between the options.

Separate items with a blank line, so each reads as its own block in a terminal.

**Limits**: a title of at most 20 words, a call of at most 35, an option of at most 30, not counting a quoted statement. They bind what you write; a title carried from another report keeps its words.

Write plain Markdown that reads the same raw in a terminal and rendered on GitHub: no tables or HTML inside the groups, and at most one level of nesting.

## Merging reports

Every report shares this grammar, so merging is putting lines under the right label: concatenate group by group, renumber F1 upward in the merged report's order, and keep each carried item's source with its carrier in front.

## Example

```markdown
**Needs your decision (2):**

- F1: Spec and comment 2481 disagree on a run that cannot read the project (comment 2481)
  Currently follows the spec, because it keeps "Out of date" accurate. Your call:
  - Keep the spec (recommended): nothing changes.
  - Follow the comment: the run reads Failed until a check runs; amends spec #814 and one test.

- F2: Retries can double-charge a card (cross-check F4)
  Not done, because the fix changes the payment contract. Your call:
  - Idempotency key per attempt (recommended): one migration, callers unchanged.
  - Disable retries: no migration, more failed checkouts.

**Declined (2):**

- F3: Two canvas tests duplicate their setup (cross-check F7)
  Declined to extract a shared harness, because it is churn outside the spec.

- F4: Ticket placed the helper in utils/ (ticket #831)
  Declined to follow that route, because CODING_STANDARDS.md puts helpers beside their caller.

**Fixed (1):**

- F5: A failed run could overwrite newer evidence (cross-check F2)
  Fixed by ordering checks, runs and saves by when each began, in 18cfa67.
```

## Done when

Re-read the finished report against this format: every item sits in its group under its fixed label, each call opens as its group requires, every decision offers options with the recommended one first, numbering runs F1 upward without gaps, and every limit holds. Tools that read these reports parse tolerantly and flag what does not parse, so the re-read is the check.
