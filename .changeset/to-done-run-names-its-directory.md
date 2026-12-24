---
"ai-agent-skills": patch
---

`to-done`'s loop started without `run=` (a foreground `plan`, say) now makes its run directory and runs again with `run=<dir>`, so every loop process names its run directory. A supervisor that tells a live run by that argument, as Agent Hub does, no longer takes such a run for dead and kills its `gh` and `git` calls partway.
