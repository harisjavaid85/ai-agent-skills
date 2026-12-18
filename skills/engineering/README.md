# Engineering

Skills I use daily for code work.

## User-invoked

Reachable only when you type them (Claude Code: `disable-model-invocation: true`; Codex: `policy.allow_implicit_invocation: false` in `agents/openai.yaml`).

- **[ask-author](./ask-author/SKILL.md)**: Ask which skill or flow fits your situation. A router over the user-invoked skills in this repo.
- **[grill-with-context](./grill-with-context/SKILL.md)**: Grilling session that also builds your project's domain model, sharpening terminology and updating `GLOSSARY.md` and ADRs inline.
- **[bootstrap-glossary](./bootstrap-glossary/SKILL.md)**: Create or refresh the repo's domain-language glossary and glossary map in a single batched pass; the audit counterpart to `/domain-modeling`'s inline mode.
- **[triage](./triage/SKILL.md)**: Move issues through a state machine of triage roles.
- **[improve-codebase-architecture](./improve-codebase-architecture/SKILL.md)**: Scan a codebase for deepening opportunities, present them as a visual HTML report, then grill through whichever one you pick.
- **[setup-repo-skills](./setup-repo-skills/SKILL.md)**: Configure the current repo for the engineering skills: issue-tracker conventions, repo mode, triage/commit-tag vocabularies, verify tiers, per-language coding standards, and agent guidance. Run once per repo.
- **[to-spec](./to-spec/SKILL.md)**: Turn the current conversation into a spec and publish it to the issue tracker.
- **[to-tickets](./to-tickets/SKILL.md)**: Break any plan, spec, or conversation into a set of tracer-bullet tickets, each declaring its blocking edges, whether as text in a local file or as native blocking links on a real tracker.
- **[implement-spec](./implement-spec/SKILL.md)**: Implement a whole spec on one integration branch. Works the tickets as a task graph, running implementer subagents across the ready frontier for maximum concurrency, then closes out with `/code-review`.
- **[wayfinder](./wayfinder/SKILL.md)**: Plan a huge chunk of work (more than one agent session can hold) as a shared map of decision tickets on the issue tracker, resolved one at a time until the way to the destination is clear.
- **[retro](./retro/SKILL.md)**: Suggest improvements to the coding agent's environment (navigation, automated checks, coding standards, steering files, tooling) after a session, most severe first.

## Model-invoked

Model- or user-reachable (rich trigger phrasing so the model can reach for them).

- **[prototype](./prototype/SKILL.md)**: Build a throwaway prototype to answer a design question: a single shareable HTML file for state/logic, or several toggleable UI variations.

- **[diagnosing-bugs](./diagnosing-bugs/SKILL.md)**: Disciplined diagnosis loop for hard bugs and performance regressions: build a feedback loop that goes red on this bug → minimise → hypothesise → instrument → fix → regression-test.
- **[research](./research/SKILL.md)**: Investigate a question against high-trust primary sources and capture the findings as a cited Markdown file in the repo, run as a background agent.
- **[tdd](./tdd/SKILL.md)**: Test-driven development with a red-green-refactor loop. Builds features or fixes bugs one vertical slice at a time.
- **[implement](./implement/SKILL.md)**: Build one explicit issue, plan, or settled conversation autonomously through `/tdd` and one remediated `/code-review`, leaving the result uncommitted.
- **[domain-modeling](./domain-modeling/SKILL.md)**: Actively build and sharpen a project's domain model by challenging terms, stress-testing with scenarios, and updating `GLOSSARY.md` and ADRs inline.
- **[codebase-design](./codebase-design/SKILL.md)**: Shared discipline and vocabulary for designing deep modules: small interfaces, clean seams, testable through the interface.
- **[writing-findings](./writing-findings/SKILL.md)**: One format for the findings in any report, grouped by what you must do (Needs your decision, Declined, Fixed), each titled as the problem, with its source and the call made on it.
- **[code-review](./code-review/SKILL.md)**: Two-axis review of the complete working-tree change set since a fixed point: **Standards** (does each changed file follow the repo's documented standard for its kind, plus a Fowler smell baseline for code?) and **Spec** (does it faithfully implement the originating issue/spec?), run as parallel sub-agents.
- **[pr](./pr/SKILL.md)**: The shape a pull request body should take: a summary as the smallest visual that makes the change clear, before/after evidence that it works, and a merge-danger call (one-way or two-way door, plus blast radius).
- **[commit](./commit/SKILL.md)**: Stage and commit working-tree changes: group them into a sensible commit plan, write concise tagged messages following the repo's convention, and commit only after approval.
- **[open-pr](./open-pr/SKILL.md)**: Push the current branch and open or update its GitHub PR in a standard format: a tagged title, a summary, and a curated change list, with optional spec-slug enrichment.
- **[resolving-merge-conflicts](./resolving-merge-conflicts/SKILL.md)**: Work through an in-progress git merge or rebase conflict hunk by hunk, resolving by intent read from each side's commits, PRs, and issues with their comments, then finish the operation, never `--abort`, and report each non-trivial resolution in one line you can override.
- **[merge](./merge/SKILL.md)**: Land a branch on a named base through its GitHub pull request: keep the head level with the base, resolving conflicts by intent and pausing for the ones that need your decision, wait for CI, merge with a merge commit, follow the runs the merge triggers, and delete the head when it is short-lived.
- **[wizard](./wizard/SKILL.md)**: Generate an interactive bash wizard that walks a human through steps only they can perform: provisioning infrastructure, setting up credentials or CI secrets, walking an unfamiliar third-party dashboard, or running a one-off migration or cutover.
