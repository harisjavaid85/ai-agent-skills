---
"ai-agent-skills": patch
---

`open-pr` compares the branch with the base as GitHub holds it, fetched fresh, so a stale or missing local base no longer changes the PR body. It finds the branch's PR by its head repository, so a fork's same-named branch is never edited.
