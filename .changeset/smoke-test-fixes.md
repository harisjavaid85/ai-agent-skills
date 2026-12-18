---
"ai-agent-skills": patch
---

`writing-findings` limits no longer count a quoted statement. `to-done`'s reviewer names PR comments by their URL number, the `review` phase reports its hand-over, and GitHub tickets fall back to creation order oldest first. New smoke tests: `tests/to-done-base-launch.sh` drives startup's base resolution, and `tests/check-findings.mts` checks a report against the findings format.
