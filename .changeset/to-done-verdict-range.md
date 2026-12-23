---
"ai-agent-skills": minor
---

`to-done`'s review verdict names the commits it covers: its third line, right after `Cross-check:`, is `Reviewed: <start>..<end>` with full shas, whatever the outcome, and its first sentence says whether the review was full or partial. The loop hands the PR over only when the ranges of approved verdicts join up from where the branch left its base to the PR's head; otherwise the PR stays stalled, with a reason naming the range it needs.
