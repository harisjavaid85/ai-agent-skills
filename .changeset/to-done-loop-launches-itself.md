---
"ai-agent-skills": minor
---

`to-done` launches with one command: `loop.mts <slug> ... --background` makes the run directory, starts the loop in a session of its own with `run=<dir>` and its output in `console.log`, and prints the directory's absolute path once the loop has started. A loop that cannot be started, or a directory that cannot be made, is refused and prints no directory. The skill no longer has the agent copy a shell block to name the directory and `setsid` the loop. `--background` with `run=` is a usage error.
