## What it does

`merge` lands one branch on one base through its GitHub pull request. It finds the PR or opens it with [open-pr](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/open-pr.md), brings the base into the head when the PR is conflicting or behind, waits for CI, merges with a merge commit, follows the runs the merge triggers, and deletes the head when it is short-lived.

It merges only when you ask for it in your own words and name the base. An [agent](https://www.aihero.dev/ai-coding-dictionary/agent) or skill deciding the work is ready is never enough. Every write to the remote head is pinned to the SHA the run is tracking, so a push someone else made mid-run stops it rather than being merged or deleted unseen. Give it the commit you approved as `approved=<sha>`, and it lands that commit, plus any the run adds on top, or stops.

## When to reach for it

Type `/merge <head> into <base>` (or `/merge this into main`), or the agent reaches for it when you ask it to merge a branch or PR. Reach for it when a branch's work is done and reviewed and should land.

| You want to | Use |
| --- | --- |
| Open or refresh the PR, without merging | [open-pr](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/open-pr.md) |
| Finish a merge or rebase already stopped on conflicts | [resolving-merge-conflicts](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/resolving-merge-conflicts.md) |
| Land the branch, start to finish | `merge` |
| Promote one long-lived branch into another (`release` into `main`) | `merge` |

## Prerequisites

A GitHub remote and an authenticated `gh`. A fine-grained token needs write access to pull requests and contents, plus actions to rerun a failed run.

## What you approve

The run lands what you approved, plus its own commits on top (bringing the base in, resolving conflicts), and nothing else.

| You type | You approve |
| --- | --- |
| `/merge my-branch into main` | The branch as you have it, commits you have not pushed included |
| `/merge my-branch into main approved=<full sha>` | That one commit: any other on the remote branch, or an extra one on your local copy, stops the run before it pushes or merges |

Reach for `approved=` when the commit you reviewed is the one that must land. If you push a change yourself while an `approved=` run is waiting on you, it asks for the new SHA before going on.

## Long-lived and short-lived branches

The run's writes depend on which kind each branch is. A **long-lived** branch is one other branches merge into by PR: the default branch, one the repo's agent instructions name, one GitHub protects, or one that has been the base of a merged PR. It never takes a direct push and is never deleted. When a long-lived head needs the base merged in, the run hands you the commands for a `merge/<base>-into-<head>` branch and stops. Every other branch is **short-lived**: the run may merge the base into it, push the resolution after the repo's checks pass, and delete it once the PR lands.

## Conflicts and your decisions

Conflicts are resolved by **intent** through [resolving-merge-conflicts](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/resolving-merge-conflicts.md), and every resolution the PR lands is gathered into one conflict report comment on the PR, including resolutions someone made by hand before the run. While any item in it still **needs your decision**, the run asks before merging: go ahead, override some, or hold. Your answer is recorded on the PR and passed to every later resolution on it.

## Common questions

**A workflow failed. Why didn't it fix it?**
The merge is the deliverable, not the workflows. A run that failed on its own gets its failed jobs rerun once (up to three times for a known flake such as a registry rate limit), and only while its commit is still the branch's tip. Anything else, including a failure caused by a repository setting, is reported with the log excerpt and what you can do about it. A run that the merge started and that stays failed is under **Needs your decision**: the branch has landed, so what happens next is your call.

**Why did it stop instead of pushing?**
The head is long-lived, it moved since the run recorded it, it is not at the `approved=` commit you gave, or the repo's checks failed on the resolution. The report names which, with the SHAs or the check output.

**Does it squash or rebase?**
No. It always merges with a merge commit, so each commit and its resolution records stay in the history.

## It's working if

- The PR closes as merged with a merge commit, and the head branch is gone unless the report says why it was kept.
- A conflicting PR gets one conflict report comment, updated in place on re-runs.
- The run pauses before merging only when a conflict item needs your decision.
- With `approved=`, the report names the commit you approved and the one it merged. They differ only by commits the run added.
- The report's status line reads `done` once the PR is merged, or `stopped` with the step and the reason: `stopped (open the PR: it is a draft)`. When you ask it to go on after that, it ends with a new report.
- The report lists every CI and post-merge run with its conclusion, and any failed attempt.

## Where it fits

The last chain step: [commit](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/commit.md) writes the history, [open-pr](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/open-pr.md) proposes it, and `merge` lands it. [ask-author](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/ask-author.md) routes the wider system.
