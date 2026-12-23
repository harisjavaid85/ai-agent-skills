---
"ai-agent-skills": minor
---

A `to-done` run now stops only when it must, and `status.json` says everything a person has to act on. A new `attention` list names each ticket, saved copy, label or warning that needs someone, `outcome.reason` says why the run ended (a signal included), and `tickets.stuck` names the branch that really holds each unfinished attempt.

A launch finishes what an earlier run left instead of refusing: it pushes or fetches `agent/<slug>` until it is level with origin, closes GitHub tickets whose work had already landed without building them again, and, when no ticket is left, opens and reviews the PR. A failed close, an unreadable ticket or a PR label that cannot be set is reported and the run goes on. New refusals protect against building on the wrong thing: a branch whose PR was squash-merged, and, in every phase, a local queue beside open GitHub issues. `--force` now means only that the local queue is used. A stuck attempt is no longer force-pushed over work another machine saved. **A launch with tickets open but none workable now exits 1, not 2.**
