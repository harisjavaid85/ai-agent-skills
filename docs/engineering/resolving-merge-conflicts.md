## What it does

`resolving-merge-conflicts` works through an in-progress git merge or rebase, hunk by hunk, finishes the operation with a commit, checks the result with the project's own checks, and reports how it resolved each conflict and why.

It refuses to treat a conflict as a text problem. Before touching a hunk it traces each side back to its **[primary sources](https://www.aihero.dev/ai-coding-dictionary/primary-source)** (the commits, their PRs, the issues those PRs close, and the parent spec, each read with its comments), so it is choosing between two **intents** rather than between two blocks of text, and it preserves both wherever they are compatible. Where they genuinely are not, the latest statement that decides the point wins; where nothing decides it, it keeps the base side and hands the call to you. It invents no new behaviour to paper over a clash, and `--abort` is not an option it has: the merge is always carried to a finished commit.

## When to reach for it

Type `/resolving-merge-conflicts`, or the [agent](https://www.aihero.dev/ai-coding-dictionary/agent) reaches for it automatically when a task fits.

Reach for it when git has already stopped on conflicts it could not resolve itself. It is scoped to the conflict in front of you, not to anything either side of it:

| Your situation | Skill |
| --- | --- |
| Mid-merge or mid-rebase, conflict markers in the tree | This one |
| Merge finished, something now misbehaves for reasons you can't see | [diagnosing-bugs](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/diagnosing-bugs.md) |
| Planning how to slice work so branches collide less | Neither: see the parallel-work question below |

## Primary sources over `ours` and `theirs`

The skill exists to prevent resolving by flag: `--ours`, `--theirs`, or hand-deleting whichever block looks less important, so the markers go away and the build compiles. That resolution can be syntactically perfect and still silently drop a change somebody made on purpose.

You cannot preserve an intent you have not read. So the work starts in the history (commits, PRs, [tickets](https://www.aihero.dev/ai-coding-dictionary/ticket)) and only then moves to the diff. Another step in the loop exists for the same reason: the skill finds the repo's own [automated checks](https://www.aihero.dev/ai-coding-dictionary/automated-check) and runs them on the finished result, fixing what broke in a commit on top, because a merge is the easiest place in git to produce code that satisfies both branches and passes neither's tests.

An issue counts as its body amended by its comments and by its PR's human comments, in order, with a later human comment winning: the design change you post on a ticket after testing outranks the ticket's original body. PR descriptions, commit messages, and comments an agent posted to report on its own work are read as context and never decide anything. A comment that records what you decided counts as yours, even when an agent wrote it.

## The resolution report

The report opens with `Status: done`, or `Status: stopped (<reason>)` when a check still fails or the operation could not be finished.

Every non-trivial conflict is one item in the [writing-findings](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/writing-findings.md) format, titled as the point the two sides disagree on and grouped by how much it needs you:

| Group | What happened | What you do |
| --- | --- | --- |
| Needs your decision | the intents clash and no statement on either side decides it, so the base side was kept | pick an option: keep base, or take head's side; the one the intents favour comes first, marked recommended |
| Fixed | a later statement settled the clash (a spec or comment, quoted, or your own decision with its time), or both intents survive, adapted to fit | check the statement was read right; skim the rest |

Trivial conflicts (independent additions, a regenerated lockfile) are counted below the groups, not listed.

Each item names every place the conflict touched, what was kept over what, and why, so overriding a call never means re-reading the whole merge. The items are written into the message of the commit that carries the resolution, so the reasoning survives in `git log`, and a resolution you ran yourself is still asked about when the branch is later landed through [merge](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/merge.md). A report that joins several commits' records adds each item's commit. When nothing decides a clash, keeping the base side changes nothing already reviewed and landed, and the other option names the edit that restores the head's side. A merge run through [merge](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/merge.md) pauses before landing for exactly these items.

## Common questions

**I changed the design in a comment after testing. Will the resolution follow it?**

Yes, when the comment decides the disputed point. A human comment on the ticket, or on the PR that closes it, amends the ticket the way a later comment always does, and between the two sides the more recent deciding statement wins. PR descriptions and commit messages only describe the change, so they inform the intent and never decide it. A comment that only touches the same area decides nothing either, and a clash nothing decides lands under **Needs your decision** rather than being guessed.

**Claude Code already resolves conflicts pretty well on its own. Why does this need a skill?**

The added value is the "find the primary sources" and "run feedback loops" steps, which you otherwise have to prompt by hand every time. An unprompted agent will usually produce a plausible resolution from the diff alone and stop there. The skill's value is the two steps it will not let the agent skip: reading why each side exists, and running the checks afterwards. That is a small gain over a good [model](https://www.aihero.dev/ai-coding-dictionary/model), and that is intended. At least one reader has predicted this is a whole skill that becomes a no-op as models improve.

**Should I keep parallel agents off the same files to avoid conflicts in the first place?**

Mostly no. Zoning files off between parallel tasks costs more than it saves, because agents are good enough at merge conflicts that the tradeoff is not as harsh as it looks. The one piece of discipline worth keeping is to do large refactors first. A large rename landing after ten branches have forked off it is the case that stays expensive.

One caveat from a user report on parallel worktrees: when sibling [sessions](https://www.aihero.dev/ai-coding-dictionary/session) each build a ticket in their own tree, the merge back is best done by the session that wrote the change, because it is the one that already knows the intent. If one agent resolves everybody's conflicts at the end, it loses the [context](https://www.aihero.dev/ai-coding-dictionary/context) that step 2 of this skill must then rebuild.

**Why never `--abort`?**

Aborting throws away the resolution work and returns you to the same conflict, unchanged, the next time you try. The skill is written for the case where the merge is going to happen. If you have decided it should not happen, that is a decision to make before invoking, not a branch inside the loop.

## It's working if

- The agent quotes commit messages, PRs or issues at you while resolving, not just diff hunks.
- Every conflict ends up with both sides' behaviour, or with one report item naming what was dropped, why, and the statement that decided it.
- Clashes nothing decides sit at the top of the report, each with its options and a recommendation.
- Nothing appears in the result that was on neither branch.
- Typecheck, tests and format were located and run green on the finished merge, with any fix in its own commit, or the report names the failing check and whether the base already fails it.
- You end with everything it changed committed and the operation completed, including every remaining commit in a multi-commit rebase.

## Where it fits

A reach-for-it-anytime standalone that depends only on [writing-findings](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/writing-findings.md), the format of its report: it starts when git stalls and ends when everything it changed is committed. It reads GitHub but writes only to the local repository, which is why the [merge](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/merge.md) skill can call it mid-run and own the push and the PR comment itself. Its only real neighbour is [diagnosing-bugs](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/diagnosing-bugs.md), which takes over at the point where a merge resolved cleanly but the merged code misbehaves: a diagnosis problem, not a conflict one. It sits off the main idea-to-ship flow entirely, so [ask-author](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/ask-author.md) is the map for what runs before and after it.
