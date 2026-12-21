# Plan doc format

A plan doc is a planning session's output when its caller names no other. It is `<slug>.md` in the repo's plans directory: the one its agent guide (`AGENTS.md` or `CLAUDE.md`) names, else `.plans/`. The slug is kebab-case and topical, with no date.

Update it after the user answers each round and before the next is asked: add the newly settled decisions, record changes and parked points, and replace Open with the new frontier. Writing it is recording, not acting: grilling's "do not act until the user confirms" holds for everything else.

```md
# Plan: <topic>

## Goal

<The request, in the user's words.>

## Decisions

1. <One per settled branch of the design tree.>

## Records

<Record changes, in the format of [RECORDS-FORMAT.md](./RECORDS-FORMAT.md). "None." when there are none yet.>

## Parked

- <One line per point raised and deliberately left out of this plan, with why. "None." when there are none.>

## Open

- <One line per question on the current frontier.>
```

A decision states what was settled precisely enough to build from: a choice still phrased with "e.g.", "or", or "TBD" stays in Open. It gives its reason only when the reason limits a later choice.
