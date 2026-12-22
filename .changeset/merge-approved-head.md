---
"ai-agent-skills": minor
---

`merge` takes an optional `approved=<sha>`, the full SHA of the commit you approved, and lands that commit, plus any the run adds on top, or stops. Any other commit on the remote branch, or an extra one on the local branch, stops the run before it pushes or merges, with both SHAs in the report. A user who pushes an override during an `approved=` run renews the approval with the new full SHA, and the report names the approved and the merged SHA. A run without `approved=` works as before.
