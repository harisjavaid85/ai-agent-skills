---
"ai-agent-skills": patch
---

`to-done` reviews only a PR it could hand over afterwards. Before every reviewer attempt, retries included, it checks that the PR is open on its base, that its head and the local branch are both at the commit the review starts from, and that it has its spec label, its assignee and a drained queue. When something is missing it starts no reviewer session, `--force` or not, and says what: `Not reviewing: PR #119 is missing a drained queue (1 ticket remains)`. The same check runs before the PR is marked ready and in the read that confirms it, and a PR that cannot be confirmed is stalled again. When the branch moves during a review, none of the review's fixes land: they are saved as `agent/<slug>.review-<k>`, and the report names both commits.
