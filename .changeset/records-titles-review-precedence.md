---
"ai-agent-skills": minor
---

Treat the glossary and ADRs as records, write titles in plain words, and settle conflicts between a ticket and the repo's standards without stalling an unattended run.

- `setup-repo-skills`: the agent guide it seeds names the glossary and ADRs as **records** the code conforms to, changed only by a decision the work item or user makes; every other written fact is a **description** kept by the cache test. `domain.md` scopes the cache test to descriptions, has a contradicted record reported rather than synced, and bars a code identifier standing in for a glossary term in a title. `commit-tags.md` now carries only the tag strings and the subject template.
- `domain-modeling`: `ADR-FORMAT.md` adds what belongs in an ADR, held to the **reversal test** (only reversing the decision could make a sentence false), and how an ADR is edited: when the code drifts the ADR stands and the drift is reported; a changed decision amends its ADR in place, listing the dropped approach under Considered Options; a replaced or retired ADR is deleted, and the Status field goes.
- `to-spec` spells out every agreed ADR and glossary change in a new `## Records` section, additions and amendments in full and removals by name; `to-tickets` assigns each entry to exactly one ticket and blocks publication until every entry is filed once.
- `implement` files a ticket's records word for word, weighs the work source against the repo's standards by one precedence (outcome and contracts bind, routes yield unless the work source gives a reason), stops only for two kinds of blocker (`decision` for the user, `fault` for diagnosis), re-reads every line of prose the change wrote, and reports **Routes set aside** and **Open questions for a human**.
- `code-review` holds each changed file to the standard for its kind: code, ADR, glossary, commit subject. Its Spec axis checks filed records against their entries and accepts departures the caller reports.
- `commit`, `open-pr`, `to-spec`, and `to-tickets` share one title line: the outcome in plain words, glossary names where the repo keeps them, identifiers in the body. `open-pr` lists the branch's record changes under Notes.
