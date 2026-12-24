## What it does

`setup-repo-skills` wires a repo for the engineering skills: `.gitignore` and Claude Code settings, the `AGENTS.md`/`CLAUDE.md` agent guide, and the `docs/agents/` config that the other skills read: issue-tracker conventions, triage-label and commit-tag vocabularies, coding standards, and domain-doc rules.

The defining constraint is the authority split: this skill owns only **structural** setup, what's derivable from disk and convention. It never decides the repo's domain layout (single- vs multi-context); that judgment belongs to [bootstrap-glossary](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/bootstrap-glossary.md).

## When to reach for it

You invoke this by typing `/setup-repo-skills`, and the agent won't reach for it on its own.

Reach for it once per repo, before the issue-lifecycle skills. [to-spec](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/to-spec.md), [to-tickets](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/to-tickets.md), and [triage](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/triage.md) stop and ask for it when their config is missing. It walks you through one section at a time, leading with the recommended answer: repo mode, issue tracker (GitHub, GitLab, or local markdown), label vocabularies, verify tiers, coding standards.

## What it writes

Everything lands in reviewable files, not hidden state: the agent guide gains operating-mode and verify sections, and `docs/agents/` gains the config the skills consume at runtime. The agent guide answers each question in one place: **Producing code & docs** holds the rules that bind every change, **Before you…** says what to follow at a given moment, such as committing or merging a branch, **Where things go** gives everything worth recording a home, and **Verify** says which quality gates to run and when. A repo adds its own rows and changes the homes to match its docs layout; a layout already in use is picked up at setup. The guide also tells agents that the glossary and ADRs are **records** the code conforms to, never edited to match it, and that every other written fact describes the code and is fixed when the code changes. All of it is yours to edit afterwards; re-running the skill updates in place rather than clobbering.

## Common questions

**Where did `/setup-matt-pocock-skills` go?**
`setup-repo-skills` replaces it. The old skill is kept under `deprecated/` as a record and is no longer installed.

**Do I re-run it after the skills update?**
Yes, when the text it seeds has changed. A re-run merges rather than regenerates: rule prose comes from the new seed, and your decisions (repo mode, tracker, labels, tags, verify commands, doc homes, and every rule you added) stay as your files have them. If your agent guide has a different section structure, the re-run shows how its sections map onto the current one and asks before moving anything.

## It's working if

- `docs/agents/` exists with issue-tracker, triage-label, commit-tag, and domain-doc config
- The repo's `AGENTS.md` or `CLAUDE.md` names its repo mode and verify commands
- Lifecycle skills stop asking you where issues live

## Where it fits

The **run-once keystone** of the whole system: every other engineering skill assumes its output. Follow it with [bootstrap-glossary](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/bootstrap-glossary.md) to establish the domain glossary. [ask-author](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/ask-author.md) routes the wider system.
