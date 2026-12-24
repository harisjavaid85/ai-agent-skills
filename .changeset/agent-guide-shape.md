---
"ai-agent-skills": minor
---

Give every question the agent guide answers one section in `/setup-repo-skills`.

The seeded guide had no home for a rule about how code in the repo is written, for how the parts fit together, or for steps to carry out, so agents filed them in ADRs, `coding-standards.md`, or whichever doc was open. **Where things go** now has a row for each kind, and sends a rule to a check first, then to a row for the moment it applies, then to the rules for every change. **Before you…** replaces the pointers that were spread over four sections with one table keyed by the moment they apply. **Producing code & docs** holds every rule that binds any change, with a default naming rule and the repo's own.

The left side of both tables is the skill's and the right side is the repo's, so a repo keeps its own docs layout and rows across re-runs, and setup picks up a layout already in use. When a guide is restructured, every line moves and nothing is dropped without asking.

`domain.md` no longer lists the homes a second time, and it now tells a decision from a rule and a structure from a fact. `coding-standards.md` says it holds style-guide bindings, the cross-language rule and comment rules only, and its Python block no longer claims a verify tier runs the linter. **Verify** tells agents to read a gate's output from a file rather than rerun the gate.
