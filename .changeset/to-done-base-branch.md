---
"ai-agent-skills": patch
---

`to-done` works against one base branch: `agent/<slug>` is cut from `origin/<base>`, the draft PR targets it, and the final review starts where the branch left it. The base is the open PR's, else the stored one, else `base=<branch>`, else the branch checked out at launch. Startup refuses a detached HEAD when neither `base=`, an earlier run nor an open PR names the base, an `agent/*` or invalid base, a base origin lacks, cutting `agent/<slug>` while the local base has commits origin lacks, and a `gh` repository other than origin's; the loop stops before composing or reviewing a PR retargeted to another base. Another repository's same-named branch is never taken for the run's PR.
