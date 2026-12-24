---
"ai-agent-skills": patch
---

`to-done` reads tickets it used to leave unbuilt. A blocker's title in parentheses may hold commas and "and", as in `Blocked by: 01 (Login, logout and expiry)`, and a sentence that starts with "Status" is no longer taken for the `Status:` line. On GitHub, a `Blocked by:` line that cannot be read now excludes the ticket and says so, where it used to count as no blocker.

The `Blocked by` label counts however it is formatted: in a bullet, bold with the colon in or out, or a heading with a colon, with the blockers beside it or below it. Those forms used to read as no blocker, so a ticket could be built too early. `None, can start immediately` reads as none.

The limits of 6 hours and 50 attempts stop new tickets only, so a queue that has drained is still reviewed. A commit git cannot read stops the run instead of counting as work that never landed.
