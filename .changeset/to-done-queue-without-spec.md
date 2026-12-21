---
"ai-agent-skills": minor
---

`to-done` runs a queue with no parent spec: the loop passes each phase the parent spec or `none`, and the reviewer then judges against the queue's tickets. `open-pr` lists every completed ticket of a slug, with or without a spec. Every run writes `status.json` to its run directory at each milestone and at exit (the outcome, the PR, whether it was handed over, the tickets closed, stuck and remaining), and the skill reads the outcome from it. Credentials come from the main worktree's `.to-done/secrets`, so a launch from a linked worktree finds them. The console names the secrets file it read and the commit a review kept.
