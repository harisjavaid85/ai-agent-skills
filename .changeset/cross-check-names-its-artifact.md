---
"ai-agent-skills": minor
---

A `cross-check` report opens with a fixed verdict and names what was checked, so its first two lines are enough to say "Plan cross-check not approved":

```text
Cross-check: not approved (1 decision pending)
Artifact: plan .plans/csv-export.md
```

The verdict is `approved`, `not approved (<reason>)` or `unavailable (<reason>)`, and the artifact is a `plan`, `spec`, `tickets`, `PR`, `code` or `document`. The round count moves to a `Rounds:` line, so tools that match the old `approved after <n> reviews` need updating.

When a cross-check ran, `to-done`'s PR reviewer copies that header into its verdict comment, all but the audit path, instead of working out a verdict of its own. When its fix for the PR feedback is blocked, it skips the cross-check and posts `not approved (a fix was blocked)`.
