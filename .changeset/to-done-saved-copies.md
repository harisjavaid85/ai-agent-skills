---
"ai-agent-skills": patch
---

`to-done` cleans up the branches it saves. When a run opens or refreshes the PR, it deletes the copies of every closed ticket, `agent/<slug>.wip-<N>` on origin first and then the local `agent/<slug>.wip-<N>-<k>`; a review that approves and leaves nothing over deletes the local `agent/<slug>.review-<k>` of earlier ones. The local copies of a ticket stay when its remote branch holds work this machine did not save, or cannot be read or deleted, and a copy someone has committed to or checked out stays too. The console names every branch that stays and the sha of every deleted one. **Copies saved by earlier versions are deleted too once their ticket is closed, or such a review settles them, so take what you still need first.** The warning that your working tree and `agent/<slug>` disagree now fires only for a ticket file that matches no version the branch has had, and `outcome.reason` in `status.json` has no leading spaces.
