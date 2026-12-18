---
"ai-agent-skills": patch
---

`to-done`'s final review fixes accepted PR feedback before its cross-check, makes every fix through `/implement` and `/commit`, rolling back one that blocks, and posts its verdict in the `writing-findings` format, including the implementers' ticket items. It marks the PR ready only when the cross-check approved; otherwise the PR stays stalled and the verdict says why.
