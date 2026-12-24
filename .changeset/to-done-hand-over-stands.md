---
"ai-agent-skills": minor
---

`to-done` hands a PR over whenever its approval stands, not only in the run that reviewed it. When a run stops between the approval and the ready label, a relaunch, or `review since=approved`, hands the PR over without a new review.

The approval stands only while its verdict is the PR's last comment, no review began since, and no unfinished review work is left. **So a comment posted after the verdict, a bot's included, or a later verdict that does not approve, `unavailable` included, now keeps the PR stalled until a review approves it again.** The reason names the comment, the verdict or the saved copy.
