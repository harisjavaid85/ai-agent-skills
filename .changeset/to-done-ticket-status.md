---
"ai-agent-skills": minor
---

A `to-done` ticket's status never claims more than has happened. On GitHub the loop, not the implementer, closes a ticket and removes its `ready-for-agent` label, and only after the work is on the published `agent/<slug>`; a close that fails stops the run, naming the ticket. A local ticket handed back with a question is now committed to `agent/<slug>` (its file only) and pushed however the attempt ended, so a relaunch leaves it alone until someone answers and sets it back to `ready-for-agent`. What a killed run left behind is saved before the queue is read. The skill says how to close a published ticket that is still open, and how to answer a handed-back one.
