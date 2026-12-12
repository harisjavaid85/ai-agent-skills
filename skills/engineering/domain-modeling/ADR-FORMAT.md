# ADR Format

ADRs live in `docs/adr/` and use sequential numbering: `0001-slug.md`, `0002-slug.md`, etc.

Create the `docs/adr/` directory lazily: only when the first ADR is needed.

## Template

```md
# {Short title of the decision}

{1-3 sentences: what's the context, what did we decide, and why.}
```

That's it. An ADR can be a single paragraph. The value is in recording *that* a decision was made and *why*, not in filling out sections.

## What belongs

The decision, its why, and the rejected options whose rejection is non-obvious. Every sentence passes the **reversal test**: reversing the decision is the one thing that could make it false. A sentence that a rename, a refactor, a release step, or a tuning change could falsify describes the code, and lives at the code. An identifier passes only when it is itself the decided thing: renaming a `verify:e2e` command the decision named reverses that decision; renaming a helper reverses nothing.

## Optional sections

Only include these when they add genuine value. Most ADRs won't need them.

- **Considered Options**: only when the rejected alternatives are worth remembering, including an approach an amendment dropped ("we did this, and dropped it, because...")
- **Consequences**: what this decision rules in or out for later choices, held to the reversal test like every other line

## Numbering

Take the highest number ever used and increment by one. Deleted ADRs keep their numbers, so look past `docs/adr/` to its history (`git log --diff-filter=D --name-only -- docs/adr/`) and to any removal pending in the working tree.

## Editing an ADR

An ADR is a record: the code conforms to it. When the code drifts from an ADR, the ADR stands and the drift is reported. An ADR changes only when its decision changes, as the work item or the user directs:

- A changed decision amends its ADR in place: the whole file reads as the current decision, in settled state, and the approach it dropped goes under Considered Options.
- A decision that a new ADR replaces, or that no longer holds, is deleted. Git keeps it.

## When to offer an ADR

All three of these must be true:

1. **Hard to reverse**: the cost of changing your mind later is meaningful
2. **Surprising without context**: a future reader will look at the code and wonder "why on earth did they do it this way?"
3. **The result of a real trade-off**: there were genuine alternatives and you picked one for specific reasons

If a decision is easy to reverse, skip it: you'll just reverse it. If it's not surprising, nobody will wonder why. If there was no real alternative, there's nothing to record beyond "we did the obvious thing."

### What qualifies

- **Architectural shape.** "We're using a monorepo." "The write model is event-sourced, the read model is projected into Postgres."
- **Integration patterns between contexts.** "Ordering and Billing communicate via domain events, not synchronous HTTP."
- **Technology choices that carry lock-in.** Database, message bus, auth provider, deployment target. Not every library: just the ones that would take a quarter to swap out.
- **Boundary and scope decisions.** "Customer data is owned by the Customer context; other contexts reference it by ID only." The explicit no-s are as valuable as the yes-s.
- **Deliberate deviations from the obvious path.** "We're using manual SQL instead of an ORM because X." Anything where a reasonable reader would assume the opposite. These stop the next engineer from "fixing" something that was deliberate.
- **Constraints not visible in the code.** "We can't use AWS because of compliance requirements." "Response times must be under 200ms because of the partner API contract."
- **Rejected alternatives when the rejection is non-obvious.** If you considered GraphQL and picked REST for subtle reasons, record it; otherwise someone will suggest GraphQL again in six months.
