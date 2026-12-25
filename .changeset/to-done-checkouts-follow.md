---
"ai-agent-skills": minor
---

`to-done` now moves every checkout of `agent/<slug>` whenever it moves the branch, so a checkout switched to it mid-run, or the one a run starts from, shows the landed work instead of going stale. Edits and staged changes the move does not touch are kept. A checkout it cannot move without losing something, or one that changed meanwhile, keeps its files and index, is left detached at the commit it showed, and gets an `attention` line with the command to go back.
