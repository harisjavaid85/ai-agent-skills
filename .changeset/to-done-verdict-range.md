---
"ai-agent-skills": minor
---

`to-done`'s review verdict names the commits it covers: its third line, right after `Cross-check:`, is `Reviewed: <start>..<end>` with full shas, whatever the outcome, and its first sentence says whether the review was full or partial. The loop hands the PR over only when that line is the range it had reviewed and the PR's head is at its end; otherwise the PR stays stalled, with a reason naming the range or the head it needs.
