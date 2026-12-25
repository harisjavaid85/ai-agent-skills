---
"ai-agent-skills": patch
---

Name the allowed form when `/setup-claude-code`'s Bash hook blocks a comment edit.

The hook lets an agent edit one issue or PR comment only as a plain call of its own. Its block message did not say so, so agents gave up on the edit and `/merge` left outdated conflict reports on merged PRs. What the hook allows is unchanged. Re-run `/setup-claude-code` to install the updated hook.
