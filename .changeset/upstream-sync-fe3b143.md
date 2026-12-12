---
"ai-agent-skills": minor
---

Sync with upstream `mattpocock/skills` at `fe3b143`. Fork-side changes:

- Every skill reads `GLOSSARY.md` and `GLOSSARY-MAP.md` in place of `CONTEXT.md` and `CONTEXT-MAP.md`. In each repo, `git mv` the old files, then re-run `/setup-repo-skills`.
- `bootstrap-context` is renamed `bootstrap-glossary`. Re-run `scripts/link-skills.sh` to relink.
- `setup-repo-skills` creates missing triage labels on GitLab too. Its GitHub tracker template posts a closing comment before closing, checks the target repo before the first new issue of a session, gives the command to make an issue a sub-issue, and reads a wayfinder map's next ticket from its sub-issues.
- `to-tickets` makes each ticket a sub-issue of the issue it was cut from.
- `implement` states the ticket's title before starting.
- `resolving-merge-conflicts` stays, though upstream removed it.
- `scripts/link-skills.sh` no longer links `misc/` skills.
