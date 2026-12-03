---
"ai-agent-skills": patch
---

`/grill-with-context` now tells the agent to call the Skill tool twice, once for `grilling` and once for `domain-modeling`, matching upstream's `grill-with-docs`. The old wording let an agent pass both names in a single call.
