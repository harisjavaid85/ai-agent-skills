---
"ai-agent-skills": patch
---

`stuck` in `to-done`'s `status.json` lists every open ticket that the run tried or that has a saved copy, with `branch: null` when no work of it was saved. It was built from the saved copies alone, so it lacked a ticket handed back before any change, and the one in flight when a signal stopped the run. The PR's **Stuck work** section names those tickets too.
