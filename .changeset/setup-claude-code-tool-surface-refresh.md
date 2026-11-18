---
"ai-agent-skills": patch
---

Update `/setup-claude-code`'s tool surface levels.

- `leanest` writes `"enableArtifact": false` in place of `"disableArtifact": true`.
- `lean` also denies `SendUserFile` and `ShareOnboardingGuide`.
- `ListAgents`, `SubagentHandback`, `Monitor`, and `TaskStop` stay enabled at every level.

Re-run `/setup-claude-code host` to apply.
