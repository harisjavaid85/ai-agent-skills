---
"ai-agent-skills": patch
---

`to-done`'s loop, not its reviewer, marks the PR ready: after publishing the review's commits, and only when that review's own verdict, posted by the loop's GitHub user, reads `Cross-check: approved`, the queue still drained, and the PR, its head and its base are the ones reviewed. Anything else leaves it stalled with the reason. The verdict's `Cross-check:` line now reads `approved`, `not approved (<reason>)`, or `unavailable (<reason>)`. Every push stalls a ready PR first, the loop rather than the composer sets the PR's labels and assignee (repairing them on the next run if a run died after opening the PR), `implement <ticket>` publishes its ticket, and every phase but `plan` refuses an `agent/<slug>` that is not level with its push remote, naming the git command that fixes it.
