---
"ai-agent-skills": patch
---

Every try at a `to-done` ticket starts on a branch cut new, one after a provider's overload included: it used to inherit the failed try's files, so finished work could be rejected as "committed nothing" and half-done files could land. What the failed try left is saved first, and the queue is read again, so a ticket handed back, closed or blocked in the meantime is not built again. `implement <ticket>` now waits out such a fault too.

No session works on `agent/<slug>` any more: the planner and the PR composer use the review branch. You can keep `agent/<slug>` checked out while a run goes on, and nothing such a session commits is published.
