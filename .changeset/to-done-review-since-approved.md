---
"ai-agent-skills": minor
---

`/to-done <slug> review since=approved` cross-checks only the commits made since the PR was last approved, so a small follow-up, such as a fix for a PR comment, does not pay for a full review again. The loop finds the approved commit from the PR's verdicts; when there is none, or nothing is new, it starts no reviewer session, and names the full `review` command unless the PR only had to be handed over. Plain `review` and the review at the end of a run stay full.
