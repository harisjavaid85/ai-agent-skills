---
name: code-review
description: "Review the complete working-tree change set since a fixed point along two axes: Standards (does each changed file follow this repo's documented standards for its kind?) and Spec (does the change set match what the originating issue/spec asked for?). Runs both reviews in parallel sub-agents and reports them side by side. Use when the user wants to review a branch, a PR, work-in-progress changes, or asks to \"review since X\"."
---

Two-axis review of the complete change set between the current working tree and a fixed point the user supplies:

- **Standards**: does each changed file conform to this repo's documented standard for its kind: code, ADR, glossary, commit subject?
- **Spec**: does the change set faithfully implement the originating issue / spec?

Both axes run as **parallel sub-agents** so they don't pollute each other's context, then this skill aggregates their findings. Start every sub-agent with a fresh context window.

The issue tracker should have been provided to you. If `docs/agents/issue-tracker.md` is missing, tell the user to run `/setup-repo-skills`.

## Process

### 1. Pin the fixed point

Whatever the user said is the fixed point (a commit SHA, branch name, tag, `main`, `HEAD~5`, etc.). If they didn't specify one, ask for it.

Resolve the merge-base once, then capture the complete working-tree change set:

```bash
git rev-parse <fixed-point>
review_base=$(git merge-base <fixed-point> HEAD)
git diff "$review_base"
git ls-files --others --exclude-standard
git log "$review_base"..HEAD --oneline
```

The tracked diff includes committed, staged, and unstaged changes. Treat the complete contents of every listed untracked file as part of the change set. If the caller supplied excluded paths, add `-- . ':(exclude)<path>'` (one exclusion pathspec per path) to both change-set commands and record the exclusions for the sub-agents.

Before going further, confirm the fixed point resolves and the included change set is non-empty. A bad ref or empty change set should fail here, not inside two parallel sub-agents.

### 2. Identify the spec source

Look for the originating spec, in this order:

1. A path, fetched issue, or settled requirements the caller supplied.
2. Issue references in the commit messages (`#123`, `Closes #45`, GitLab `!67`, etc.), fetched via the workflow in `docs/agents/issue-tracker.md`.
3. A spec file under `docs/`, `specs/`, or `.scratch/` matching the branch name or feature.
4. If nothing is found, ask the user where the spec is. If they say there isn't one, the **Spec** sub-agent will skip and report "no spec available".

A caller-supplied source is authoritative; do not replace or expand it through discovery. A caller may also supply the text of the Records entries the work item files and the departures it recorded; both go to the Spec sub-agent.

### 3. Identify the standards sources

Start from the repo's agent guide (`AGENTS.md` or `CLAUDE.md`) and follow every standards pointer it carries, since the guide names where this repo keeps them. Add anything else that documents how code or docs should be written; when `CODING_STANDARDS.md` or `CONTRIBUTING.md` exists, it must be on the list, whether or not the guide mentions it. Hold each changed file to the repo's standards for its kind, and to these formats besides. Load each only when the change set touches its kind, and run none of its skill's workflow here:

- **An ADR**: call the Skill tool with "domain-modeling" for its `ADR-FORMAT.md`, including the reversal test.
- **A glossary (`GLOSSARY.md`)**: call the Skill tool with "domain-modeling" for its `GLOSSARY-FORMAT.md`.
- **Commit subjects in the commit list**: call the Skill tool with "commit" for the summary rules under its **Message style**.

On top of whatever the repo documents, the Standards axis always carries the **smell baseline** below for code: a fixed set of Fowler code smells (_Refactoring_, ch.3) that applies even when a repo documents nothing. Two rules bind it:

- **The repo overrides.** A documented repo standard always wins; where it endorses something the baseline would flag, suppress the smell.
- **Always a judgement call.** Each smell is a labelled heuristic ("possible Feature Envy"), never a hard violation. Like any standard here, skip anything tooling already enforces.

Each smell reads *what it is* → *how to fix*; match it against the change set:

- **Mysterious Name**: a function, variable, or type whose name doesn't reveal what it does or holds. → rename it; if no honest name comes, the design's murky.
- **Duplicated Code**: the same logic shape appears in more than one hunk or file in the change. → extract the shared shape, call it from both.
- **Feature Envy**: a method that reaches into another object's data more than its own. → move the method onto the data it envies.
- **Data Clumps**: the same few fields or params keep travelling together (a type wanting to be born). → bundle them into one type, pass that.
- **Primitive Obsession**: a primitive or string standing in for a domain concept that deserves its own type. → give the concept its own small type.
- **Repeated Switches**: the same `switch`/`if`-cascade on the same type recurs across the change. → replace with polymorphism, or one map both sites share.
- **Shotgun Surgery**: one logical change forces scattered edits across many files in the change set. → gather what changes together into one module.
- **Divergent Change**: one file or module is edited for several unrelated reasons. → split so each module changes for one reason.
- **Speculative Generality**: abstraction, parameters, or hooks added for needs the spec doesn't have. → delete it; inline back until a real need shows.
- **Message Chains**: long `a.b().c().d()` navigation the caller shouldn't depend on. → hide the walk behind one method on the first object.
- **Middle Man**: a class or function that mostly just delegates onward. → cut it, call the real target direct.
- **Refused Bequest**: a subclass or implementer that ignores or overrides most of what it inherits. → drop the inheritance, use composition.

### 4. Spawn both sub-agents in parallel

Send a single message with two `Agent` tool calls, in the foreground, and aggregate the reports they return. Use the `general-purpose` subagent for both. Give both sub-agents the tracked-diff command, commit list, complete untracked-file list, and exclusions; tell them to inspect each included untracked file in full.

**Standards sub-agent prompt** should include:

- The change-set commands and commit list.
- The list of standards-source files you found in step 3, **plus the smell baseline from step 3** pasted in full (the sub-agent has no other access to it). Paste each format from step 3 in full too, but only when the change set touches its kind: `ADR-FORMAT.md` for an ADR, `GLOSSARY-FORMAT.md` for a glossary, the commit skill's subject rules when the commit list is non-empty.
- The brief: "Report, per file/hunk where relevant, (a) every place the change set violates a documented standard or format for its kind: cite the standard (file + the rule); and (b) any baseline smell you spot in code: name it and quote the change. Distinguish hard violations from judgement calls: documented-standard breaches can be hard, but baseline smells are always judgement calls, and a documented repo standard overrides the baseline. Skip anything tooling enforces. For each finding give the problem as a short statement, and what to change and why. Under 400 words."

**Spec sub-agent prompt** should include:

- The change-set commands and commit list.
- The path or fetched contents of the spec, plus any Records entry text and departures the caller supplied.
- The brief: "Report: (a) requirements the spec asked for that are missing or partial; (b) behaviour in the change set that wasn't asked for (scope creep); (c) requirements that look implemented but where the implementation looks wrong; (d) an ADR or glossary entry filed from a supplied Records entry that differs from it, apart from the ADR number and links. A departure the caller reports is a recorded decision, not a missing requirement. For each finding give the problem as a short statement, the quoted spec line, and what to change and why. Under 400 words."

If the spec is missing, skip the Spec sub-agent and note this in the final report.

### 5. Aggregate

Call the Skill tool with "writing-findings". Present the two reports under `## Standards` and `## Spec` headings, each holding every finding its sub-agent returned as a **Reported** item, or `No findings.` Do **not** merge or rerank findings, because the two axes are deliberately separate (see _Why two axes_).

End with a one-line summary: total findings per axis, and the worst issue _within each axis_ (if any). Don't pick a single winner across axes: that's the reranking the separation exists to prevent.

This skill reports findings only; the caller owns remediation.

## Why two axes

A change can pass one axis and fail the other:

- Code that follows every standard but implements the wrong thing → **Standards pass, Spec fail.**
- Code that does exactly what the issue asked but breaks the project's conventions → **Spec pass, Standards fail.**

Reporting them separately stops one axis from masking the other.
