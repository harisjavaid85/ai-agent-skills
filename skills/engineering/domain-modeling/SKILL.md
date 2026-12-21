---
name: domain-modeling
description: Build and sharpen a project's domain model. Use when discussing codebase terminology, writing or editing a GLOSSARY.md, or recording or editing an ADR.
---

# Domain Modeling

Actively build and sharpen the project's domain model as you design. This is the *active* discipline: challenging terms, inventing edge-case scenarios, and recording glossary and ADR changes the moment they crystallise. (Merely *reading* `GLOSSARY.md` for vocabulary is not this skill: that's a one-line habit any skill can do. This skill is for when you're changing the model, not just consuming it.)

## File structure

Most repos have a single context:

```
/
├── GLOSSARY.md
├── KNOWLEDGE.md                      ← learned facts
├── docs/
│   └── adr/
│       ├── 0001-event-sourced-orders.md
│       └── 0002-postgres-for-write-model.md
└── src/
```

If a `GLOSSARY-MAP.md` exists at the root, the repo has multiple contexts. The map points to where each one lives:

```
/
├── GLOSSARY-MAP.md
├── KNOWLEDGE.md                      ← system-wide learned facts
├── docs/
│   └── adr/                          ← system-wide decisions
├── src/
│   ├── ordering/
│   │   ├── GLOSSARY.md
│   │   ├── KNOWLEDGE.md              ← context-specific facts
│   │   └── docs/adr/                 ← context-specific decisions
│   └── billing/
│       ├── GLOSSARY.md
│       ├── KNOWLEDGE.md              ← context-specific facts
│       └── docs/adr/
```

Create files lazily: `GLOSSARY.md` with its first term, `docs/adr/` with its first ADR.

## During the session

### Challenge against the glossary

When the user uses a term that conflicts with the existing language in `GLOSSARY.md`, call it out immediately. "Your glossary defines 'cancellation' as X, but you seem to mean Y. Which is it?"

### Sharpen fuzzy language

When the user uses vague or overloaded terms, propose a precise canonical term. "You're saying 'account': do you mean the Customer or the User? Those are different things."

### Discuss concrete scenarios

When domain relationships are being discussed, stress-test them with specific scenarios. Invent scenarios that probe edge cases and force the user to be precise about the boundaries between concepts.

### Cross-reference with code

When the user states how something works, check whether the code agrees. If you find a contradiction, surface it: "Your code cancels entire Orders, but you just said partial cancellation is possible. Which is right?"

### Record each change as it settles

When a term resolves or an ADR earns its place, write the change right then into the `## Records` section of the session's output, for `implement` to file with the code. Read [RECORDS-FORMAT.md](./RECORDS-FORMAT.md) before writing or editing any entry, in every session, and write in its format. Don't batch these up. The session's output is the one its caller names (a spec, an agent brief, a resolution comment); with none named, it is a plan doc in the format of [PLAN-FORMAT.md](./PLAN-FORMAT.md).

A session whose output is the record itself (establishing a glossary, writing one ADR) writes `GLOSSARY.md` or the ADR directly, in the format of [GLOSSARY-FORMAT.md](./GLOSSARY-FORMAT.md) or [ADR-FORMAT.md](./ADR-FORMAT.md).

`GLOSSARY.md` should be totally devoid of implementation details. Do not treat `GLOSSARY.md` as a spec, a scratch pad, or a repository for implementation decisions. It is a glossary and nothing else.

### Offer ADRs sparingly

Only offer to create an ADR when all three are true:

1. **Hard to reverse**: the cost of changing your mind later is meaningful
2. **Surprising without context**: a future reader will wonder "why did they do it this way?"
3. **The result of a real trade-off**: there were genuine alternatives and you picked one for specific reasons

If any of the three is missing, skip the ADR.
