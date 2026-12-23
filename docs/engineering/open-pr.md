## What it does

`open-pr` pushes the current branch and opens (or updates) its GitHub pull request in a standard format: a tagged title, a summary, and a curated change list. It is idempotent: re-running pushes new commits and refreshes the same PR rather than opening a duplicate. The title names the outcome in plain words, and a branch that adds or amends an ADR or a glossary term lists each change under Notes, so a reviewer sees every decision the branch records.

The defining constraint is that it **only opens the PR**: it never commits and never merges. A dirty working tree stays dirty; what exists on the branch is what gets proposed. Nor does it push new commits onto a branch other PRs merge into: those need their own branch and PR.

## When to reach for it

Type `/open-pr`, or the agent reaches for it automatically when a task fits.

Reach for it when a branch is ready for review. Plain `/open-pr` composes title and body and waits for approval; `/open-pr auto` pushes and creates or updates without blocking, the path an agent driving the loop takes. Optional arguments cover drafts, base-branch overrides, and slug enrichment.

## Slug enrichment

Passed a `<slug>`, the skill adds the parent spec and all its completed tickets to the PR, keeping the lifecycle traceable from ticket to merge. A slug with no spec, a queue of tickets alone, still gets its completed tickets with `Closes #n`. It probes the slug rather than the repo's configuration: any issue carrying `spec:<slug>` on GitHub, or a `.scratch/<slug>/` directory committed on the branch. The tracker is a property of the slug, so a repo wired to GitHub can still carry a local queue for one feature, and a local spec is linked by commit permalink, since those files exist only on the branch until the PR merges. A caller that has already resolved the slug, such as the to-done loop, passes `tracker=` and `spec=`, and the skill uses them instead of probing. It reads the spec as its comments amend it, by the same rule as [implement](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/implement.md), so a change you settled in a comment is not reported as a deviation. Without a slug, the PR stands on its own: tagged title, summary, change list.

## PR stacks

A branch whose history is nothing but merged PRs, such as a release branch headed for `main`, is a **PR stack**. Its commits were already reviewed one PR at a time, so the body lists the PRs (`#12 Add the export button`) instead of a wall of commits, and the title says what the PR is: `[Merge] Merge release branch into main`, written in the repo's own tag style.

## Common questions

**Why did it overwrite the description I edited by hand?**
`/open-pr auto` regenerates the body on every re-run, because it is the path an agent takes and has no one to ask. Plain `/open-pr` compares the fresh body with the live one and asks whether to keep, replace, or merge them, so hand edits survive.

**Why did it stop instead of pushing my commits?**
The branch is long-lived: it is the default branch, the repo's agent instructions name it, GitHub protects it, or other PRs have merged into it. New commits there belong on their own branch with their own PR.

**Why does the change list differ from my local `main`?**
The skill compares with the base as GitHub holds it, fetched fresh, never your local copy, so a stale or missing local base cannot change the body. When the base cannot be fetched, it stops and says so.

**Will it mark my draft PR ready?**
No. Draft or ready is chosen once, when the PR is created, and a re-run never changes it.

## It's working if

- Re-running on the same branch updates one PR; a second PR for the branch never appears.
- The title's tag matches what your commits already use, and the body names only things a reviewer can open.
- The title reads as an outcome, with no function or column name in it.
- A PR that merges a branch of already-merged PRs lists them by number, not as a wall of commits.

## Where it fits

The public face of the build chain: [to-tickets](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/to-tickets.md) shapes the work, [implement](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/implement.md) builds it, [commit](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/commit.md) writes the history, `open-pr` proposes it for review, and [merge](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/merge.md) lands it. [ask-author](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/ask-author.md) routes the wider system.
