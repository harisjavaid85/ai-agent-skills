# After a run

## A run that stopped early

`outcome.reason` gives the cause. A relaunch carries on from what is done, and gives a ticket the run had given up on, after three failed tries, three new ones.

- **A usage limit, an outage or a bad credential** is no ticket's failure and costs none a try. The loop waits out a fault that may pass, for about 3.5 minutes, and stops when it cannot go on without that service; at a usage limit the reason gives the reset time. Relaunch once the fault is over or fixed.
- **A run limit**, 6 hours or 50 attempts, stops new ticket attempts only: a queue that has drained is still reviewed. Relaunch.

## Handing over

Before every reviewer attempt, retries included, the loop checks that the PR could be handed over afterwards: open on the base, its head and the local `agent/<slug>` both at the commit the review starts from, the `spec:<slug>` label, the assignee, and a drained queue. If anything is missing it starts no reviewer session, leaves an open PR stalled, and says what: `Not reviewing: PR #119 is missing a drained queue (1 ticket remains)`.

The PR is handed over when three things hold; otherwise it stays stalled, and the reason says which is missing:

- it passes the same check at the commit to be handed over;
- its approval is **current**: the PR's last comment is a verdict that approves the branch up to the PR's head, and no review has begun since. A new commit, any later PR comment, a bot's included, or a later review that does not approve ends that, and a review comes first;
- no unfinished review work is left (**Saved copies**).

A PR that meets all three but is not handed over yet, because the run stopped in between, needs no new review: relaunch, or run `review since=approved`, and the loop hands it over.

A verdict's `Reviewed: <start>..<end>` line names the commits it covers, after `<start>` up to `<end>`.

## Reviewing only what is new

`review` is a full review, and so is the one at the end of a run. `review since=approved` is a partial one, for a small change: it cross-checks only the commits after the approved commit, its own fixes for PR comments included, and still reads the PR comments, the ticket notes, the PR's title and body and the commit subjects for the whole branch. Either kind corrects what the PR body gets wrong by then, and leaves the rest of it as it is. The approved commit is where approved verdicts lead, joined end to start from the point where the branch left its base.

With `since=approved` the loop starts no reviewer session, posts no verdict, leaves the labels as they are, and names the full `review` command when:

- there is no approved commit: nothing approved yet, a later full review ended `not approved`, a verdict has no readable `Status:` or `Reviewed:` line, history was rewritten, the base was merged in, or the PR was retargeted;
- there is nothing new, no commit after the approved commit and no PR comment after its verdict (`nothing new since the approval at <sha>`), and the PR is handed over already, or needs a full review for another reason, such as a later review that ended `unavailable` or without a verdict, or that left unfinished work.

## Asking for changes

Leave a top-level comment on the PR (inline diff comments are not read) while no review is running (**Known limits**), then run `review since=approved`, or `review` for a full one. A plain relaunch works too: it builds what is open, then runs the full review.

For more work than a comment holds, publish another ticket with the slug's label (on `local`, a ticket file on `agent/<slug>`) and relaunch: the run keeps the branch and the PR, and builds only what is open. A ticket comment counts only if it is there when that ticket is dispatched: on `github`, on the ticket; on `local`, committed and pushed to `agent/<slug>`.

## Tickets left open

**A handed-back ticket** carries the `needs-info` label and a note with the question, and is not dispatched again until someone answers and sets it back to `ready-for-agent`. Answering is the user's. On `github`, they answer in a comment and swap the labels. On `local`, they do both in the ticket's file on `agent/<slug>`, in their checkout of it or a temporary worktree, as **The shared branch** in `SKILL.md` says: answer under `## Comments`, set the `Status:` line to the repo's `ready-for-agent` label, commit, and push. Then relaunch.

**A ticket skipped for its blockers**: `attention` says why they could not be established. The first line that opens with `Blocked by`, whatever Markdown is around it, declares them, on that line or as a list below it. There each blocker starts with its number, and commas, semicolons and `and` separate blockers, so a title that holds one goes in parentheses: `#12 (Login, logout and expiry), #14`. A part without a number makes the line unreadable. On `github`, an open blocker named there needs the dependency link too.

**A published ticket that is still open.** On `github` a ticket can be open though its work is on the published `agent/<slug>`: closing it failed, or the run was killed just before. Relaunch on the machine that built it, which closes it without building it again, or close it by hand.

## Saved copies

Unfinished work is saved, never merged: take what is useful by hand before it is deleted.

- **A ticket's attempts** are saved in the local repo as `agent/<slug>.wip-<N>-<k>`, the highest `<k>` being the latest. The PR's **Stuck work** section names each stuck ticket and the branch that holds its latest attempt: `agent/<slug>.wip-<N>` on origin, or the local copy when it could not be published, with the reason. A ticket that this run tried without leaving any work to save is named there without a branch. The loop never overwrites work on that remote branch that this machine did not save. Once the ticket is closed, whoever closed it, the next run that opens or refreshes the PR deletes the copies: the remote branch first, then the local ones, which stay when the remote one holds work this machine did not save, or cannot be read or deleted.
- **Review work**, what a review or another session about the whole branch could not finish, is saved in the local repo as `agent/<slug>.review-<k>`, named by the line `kept <whose> unfinished work as <branch>`. A later review that approves and leaves nothing over deletes it.

A copy someone has committed to or checked out is theirs: it is not deleted, and holds no PR back. The console names each branch that stays and why (`kept <branches>: <why>`), and each one deleted with its sha (`deleted <branch> (was <sha>)`), so `git branch <branch> <sha>` restores it until git prunes the commit.

## Known limits

- A PR comment posted while the reviewer works may go unread though the review approves, and `since=approved` then finds nothing new. A plain `review` reads it.
- A commit someone pushes to `agent/<slug>` seconds before the loop's own push leaves the two sides diverged, and launches refuse until you bring them level. No work is lost.
- Of two local ticket files with the same number, one hides the other, which is then never built.
- On `github`, a ticket that needs no change leaves nothing to commit, so it is tried three times, then left open. Close it by hand.
- A reviewer killed right after it approved may have left an edit outside its branch, on a detached HEAD. The next launch does not see that edit and hands the PR over without it. The approval still covers every commit on the PR.
- A reviewer session stopped for its permission mode after it posted an approval ends that run without a hand-over, but the next launch accepts the approval. To have the PR reviewed again, run `review` instead of relaunching.
- Deleting the local `agent/<slug>` also deletes the record of when the last review began. If that review ended without a verdict, an earlier approval of the same commit counts again. Run `review` after deleting the branch.
- A run killed while it moves `agent/<slug>` can leave a checkout of it detached with no `attention` line, and, killed later in the move, with the files the move adds staged there. Nothing is lost: the checkout is at a commit the branch already holds. Go back with `git -C <dir> switch --no-overwrite-ignore --ignore-other-worktrees agent/<slug>`.
- A merge in progress in a checkout of `agent/<slug>` when the loop moves the branch finishes on a detached HEAD: bring its commit onto the branch by hand.
- A rebase of `agent/<slug>` in progress when the loop moves the branch cannot follow, and `git rebase --abort` would move the branch back past the loop's work. Its `attention` line says so; bring the rebased commits onto the branch by hand.
- A checkout left stale by an earlier version of the skill stays stale (**The shared branch** in `SKILL.md`).
- Unsaved edits in an editor are outside git, so the loop cannot keep them; how the editor reacts to a file changed on disk is up to the editor.
