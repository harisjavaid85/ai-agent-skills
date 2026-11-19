---
"ai-agent-skills": patch
---

Guard release branches and GitHub Actions in `/setup-claude-code`'s Bash hook.

The hook now treats `main`, `master`, `staging`, `prod` and `production` as release branches and blocks direct pushes to any of them. It also blocks GitHub Actions writes (cancelling or deleting runs, starting, enabling or disabling workflows, deleting caches) and lets through only `gh run rerun --failed` without `--job`, which reruns just a run's failed jobs. The gh rules now also find the subcommand when `-R`/`--repo` sits between its words. Re-run `/setup-claude-code` to install the updated hook.
