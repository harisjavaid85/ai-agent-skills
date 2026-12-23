---
name: to-done
description: Drain a queue of agent-ready tickets to a reviewed draft PR, running each ticket unattended in a fresh agent session, on this machine or in a sandbox.
disable-model-invocation: true
---

# To Done

Drain a ticket queue to a draft PR, unattended.

Every ticket gets a **fresh context** (a new agent session, one ticket) so the last ticket is implemented as sharply as the first. Between tickets the loop re-plans against live tracker state, so a ticket that lands, stalls, or gets relabelled mid-run changes what comes next.

This skill runs a queue; it never fills one. Point it at a slug `to-tickets` has already published, with or without a parent spec. The queue is the slug's open tickets, except those left to a human (`ready-for-human`) or dropped (`wontfix`); it drains when none is left, and only `ready-for-agent` tickets are dispatched.

## Arguments

`/to-done <slug> [phase] [since=approved] [base=<branch>] [runtime=host|sandbox] [skills=<ref>|worktree] [--force]`

- `<slug>`: a `spec:<slug>` label on the issue tracker, or a `.scratch/<slug>/` directory. The loop detects which. A slug is lowercase letters, digits and single hyphens.
- `[phase]`: run a single phase and stop, for inspection. Omit to run the whole loop.
- `since=approved`: with the `review` phase only, cross-check only the commits made since the PR was last approved. See **Reviewing only what is new** (§3).
- `base=<branch>`: the branch the work lands on, required when HEAD is detached. See **The shared branch**.
- `runtime=`: where phase sessions run: `host` (this machine) or `sandbox` (the to-done image). See **Runtimes**.
- `skills=`: the skills the run uses: a ref of the local skills repo, or `worktree` for uncommitted edits, which a dirty `skills/` requires.

| Phase | Does |
| --- | --- |
| `auto` (default) | Plan → implement → commit → repeat until the queue drains, then open and review the PR |
| `plan` | Print the frontier and stop. Writes nothing to the tracker or the branches |
| `implement <ticket>` | Take one workable ticket from open to closed, and publish it. Also succeeds when an earlier run did the work and only the close was left |
| `pr` | Open or refresh the draft PR |
| `review` | Review the whole PR, or with `since=approved` only what is new, if it could be handed over afterwards (§3) |

## Runtimes

Every phase session gets private config for `claude`, `git`, `gh` and `codex`, credentials only from `secrets`, a fixed permission policy, and the run's skills snapshot, in either runtime. `host` runs agents unattended on this machine under the host policy; use `sandbox` to confine agents' processes and writes to the container (it still shares the repo's `.git`, the run directory, the Codex login directory and the network). Before the first run in a runtime, and whenever startup refuses at preflight, read [reference/runtimes.md](reference/runtimes.md).

## Credentials

`.to-done/secrets` in the repository's main worktree, and nowhere else: a launch from a linked worktree reads that one. The loop reads no credentials from the environment, because an agent launching this skill cannot see the human's exported variables. Set it up once:

```sh
main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
mkdir -p "$main/.to-done"
cp <skill-dir>/secrets.example "$main/.to-done/secrets"
chmod 600 "$main/.to-done/secrets"
```

Fill in one value per group; the file explains each. Codex is the exception: the loop uses the host's own `codex login`, so that group stays empty unless you want metered billing with `CODEX_API_KEY`. It must stay gitignored, and `.to-done/.gitignore` is where that rule belongs, so it travels with the directory. Nothing is written into the image. The loop startup reports what each provider resolved to.

A run reaches only the providers `secrets` declares (Anthropic, github.com, OpenAI): the loop removes every other variable of the agent tools from its environment. Startup warns about any key it does not read.


## Optional settings

| Variable | Effect |
| --- | --- |
| `TO_DONE_RUNTIME` | `host` or `sandbox`; default `host` |
| `TO_DONE_SKILLS` | A skills ref or `worktree`; default `HEAD` |
| `TO_DONE_IMAGE` | Sandbox image to run phases in. Defaults to `to-done:<repo>` |
| `TO_DONE_SETUP` | Shell command run once per phase session before the agent starts: the repo's dependency install, when a bare checkout is not enough to build and test from. The loop copies a host `node_modules` into each worktree when one exists, so a JavaScript repo usually needs none, until a native addon does not match the image's Node ([reference/runtimes.md](reference/runtimes.md)) |
| `TO_DONE_MODEL` | Model for every phase |
| `TO_DONE_MODEL_PLANNER`<br>`TO_DONE_MODEL_IMPLEMENTER`<br>`TO_DONE_MODEL_PR_COMPOSER`<br>`TO_DONE_MODEL_PR_REVIEWER` | Model for one phase; beats `TO_DONE_MODEL` |
| `TO_DONE_EFFORT` | Effort for every phase: `low`, `medium`, `high`, `xhigh`, or `max` |
| `TO_DONE_EFFORT_PLANNER`<br>`TO_DONE_EFFORT_IMPLEMENTER`<br>`TO_DONE_EFFORT_PR_COMPOSER`<br>`TO_DONE_EFFORT_PR_REVIEWER` | Effort for one phase; beats `TO_DONE_EFFORT` |

By default `opus` implements and reviews, `sonnet` plans and composes. Claude Code resolves these aliases for your provider. Every phase runs at `medium` effort except the reviewer, which runs at `high` because it is the last gate before a human reads the PR. An effort outside the five levels stops the loop at startup. Startup logs each phase's configured model and effort in the console log's `Agents:` line.

Anything in this table can also live in the target repo's `.to-done/config`, as `KEY=value` lines; a keyword argument beats the launching environment, which beats the file, which beats the default; startup's `Settings:` line names every value not at its default and where it came from. `config` is committed, so credentials never go there; they go in the main worktree's gitignored `.to-done/secrets`.

## 1. Preflight the repo

The loop inherits whatever state it starts from, and it runs for hours without a human. Confirm, in the target repo:

- `origin/<base>` is the commit intended, and the verify tier from the repo's agent guide passes on it. Every phase runs in a worktree of `agent/<slug>`, so uncommitted or unpushed host work is never in a phase session's worktree; commit and push anything the tickets build on. A red baseline makes every ticket look broken.
- Every GitHub call of the run, the loop's pushes included, uses `GH_TOKEN` from `secrets`; startup refuses when `gh` in the runtime presents another token.
- `docs/agents/triage-labels.md` exists and maps `ready-for-agent`, `needs-info`, `ready-for-human`, and `wontfix`. The loop reads this repo's actual label strings from it and refuses to start without it, rather than guessing and finding an empty queue.
- `.sandcastle/worktrees/` is gitignored (the loop writes worktrees there; `.sandcastle/` in the root `.gitignore` covers it) and `.to-done/.gitignore` covers `runs/` and `secrets`.
- For `runtime=sandbox` without `CODEX_API_KEY` in `secrets`: the Codex login sits in a directory of its own ([reference/runtimes.md](reference/runtimes.md)). If it is still in `~/.codex`, show the user the one-time move from that page and run it once they approve.

Report any failure and stop. Do not repair the baseline as part of this skill.

**Complete when:** the baseline is intended and green, `secrets` holds `GH_TOKEN`, the triage-label map is present, and a sandbox run's Codex login sits in its own directory.

### The shared branch

The first launch sets the base, `base=` or else the branch checked out; later runs keep it, and an open PR's base wins. The loop cuts `agent/<slug>` from `origin/<base>` if it does not exist, and uses whatever it finds otherwise. The PR targets the base. Another machine takes `base=`, or else its checked-out branch, until a PR names the base.

Every launch but `plan` first brings the branch level with origin, and the loop does so again before it picks a ticket and before finished work lands: commits only one side has are pushed or fetched. When both sides have commits the other lacks, it stops and moves neither. When someone commits to the branch while a ticket is built, that attempt is saved and the ticket built again on top of the commit.

For a `.scratch/<slug>/` queue, nothing needs committing by hand. The loop copies the queue onto the branch itself, so the agents can read a ticket and record closing it. That seed is the handover: **before it, the working copy is the queue; after it, the branch is**, which is what the implementers write to, and the local analogue of the GitHub remote. A ticket an implementer hands back is committed there as well, its file only, and pushed, however the attempt ended; its code stays in the saved copy (§3).

So a queue edited after the run starts is ignored, and the loop warns when it spots that. To change the queue mid-run, commit to `agent/<slug>`, here or on origin; to start over, delete the branch locally and on origin, then relaunch. Do not check the branch out and leave it checked out. The loop moves the ref without touching a working tree, which would show as a phantom diff in yours.

## 2. Launch

Run from the target repo's root. Substitute this skill's base directory for `<skill-dir>`; Node 22.18 or newer runs the `.mts` file with no build step.

```sh
mkdir -p .to-done/runs
run=".to-done/runs/<slug>-$(date -u +%Y%m%dT%H%M%SZ)-$$"
if (umask 077 && mkdir "$run"); then
  setsid node <skill-dir>/scripts/loop.mts <slug> <every other argument the user gave, as given> "run=$run" \
    > "$run/console.log" 2>&1 < /dev/null &
  echo "$run"
else
  echo "could not create $run" >&2
fi
```

Pass every argument the user gave, unchanged and in order, except `--force` (below). The directory is created before anything starts, so a launch that prints `could not create` started nothing: report it and stop.

`setsid` is load-bearing. The run lasts hours, and a plain background job is killed with the shell that started it, so a run launched from an agent session dies mid-ticket the moment that session ends. A new session detaches it from that. Nothing is then watching stdout, hence the redirect. `$run` is the run's directory: `console.log` is its narrative, whose first line names the directory and the driver's pid; `status.json` is its state as data (§3); `run.pid` holds that pid; the phase-session logs land under `logs/`. Report the directory. Stop a run with `kill <pid>`.

A launch finishes what an earlier run left: it brings the branch level, completes the PR's labels and assignee, closes GitHub tickets whose work had landed, and saves unfinished attempts. It **refuses to start** only when going on would build on something wrong, or when it cannot go on:

- the branch and origin have diverged, or origin cannot be read;
- a PR of the branch was squash- or rebase-merged, so a new one would hold the same commits again. The refusal names the branches to delete, and any later commits to keep first;
- the base is ambiguous, or the branch is about to be cut while the local base has commits `origin/<base>` lacks;
- a `.scratch/<slug>/` queue not yet on the branch sits beside open GitHub issues of the slug, or GitHub cannot be read to check;
- the branch has more than one open PR;
- the slug names no queue: on GitHub no open spec and no ticket, open or closed, carries it; locally `.scratch/<slug>/` holds no ticket;
- nothing is open and there is nothing to hand over: the branch has no work, or its PR is ready and its approval still current (§3).

With no open ticket but something left to review, `auto` goes straight to the PR and its full review: work not yet handed over, or a PR comment posted since the approval. With open tickets but none workable, it refreshes the partial PR, when the branch has work, and exits `1`. A ticket that cannot be read, or a PR label that cannot be set, is reported and the run goes on.

If it refuses, report the reason and stop. Do not pass `--force` on the user's behalf: it means one thing, use the local queue though GitHub has open issues for the slug, and that is a human's call.

In the sandbox runtime it also refuses when the image is missing or was built from other Dockerfiles, naming `scripts/build-image.sh`. Run that from the target repo's root, let it finish, then retry.

To inspect without launching, run `node <skill-dir>/scripts/loop.mts <slug> plan [base=<branch>]` in the foreground instead of the block above. It prints the `base`, `workable`, `remaining`, `excluded`, and `warnings`, which say what a launch would push, fetch, close, save or refuse. It reads the queue at the commit a launch would work from, writes nothing to the tracker or the branches, and leaves only a `status.json` in a run directory of its own.

If your harness allows, watch `$run/console.log` for milestone lines (`→ ticket`, `✓ ticket`, `did not close`, `is missing`, `Stopped early`, `Handed PR`) and the pid in `run.pid` ending. Give the user a one-line status on each, plus anything they asked you to watch for. Never act on what you see. Re-arm quietly when the watch expires, resuming at the last line read. When the process ends, do §3.

**Complete when:** the loop is running detached, the user has the run directory, and the run is being watched if your harness allows.

## 3. Report the outcome

The loop exits `0` when the queue drained, `1` when it stopped early, a launch with no workable ticket included, and `2` on a refusal, a crash, or a single phase that failed. Unless it refused, it tries to open or refresh a draft PR, which needs a branch with commits `origin/<base>` lacks; it runs the review only when the queue drained, so a run that stopped early leaves the PR stalled for a human instead.

The PR's labels say which of the two it is, and the loop verifies both states rather than assuming them:

| Labels | Means |
| --- | --- |
| `spec:<slug>` + `needs-info` | The loop stopped early, refused to review, or the review did not approve the PR's head. If it stopped early, unstick it and relaunch; do not review yet. Otherwise settle what the `Not reviewing` line or the latest verdict names, then re-run the `review` phase |
| `spec:<slug>` + `ready-for-human` | Drained, and the cross-check approved the head it was handed over at. Yours to look at |

Before every reviewer attempt, retries included, the loop checks that the PR could be handed over afterwards: open on the base, its head and the local `agent/<slug>` both at the commit the review starts from, the `spec:<slug>` label, the assignee, and a drained queue. If anything is missing it starts no reviewer session, leaves an open PR stalled, and says what: `Not reviewing: PR #119 is missing a drained queue (1 ticket remains)`. `--force` does not skip this. The same check, at the commit the review kept, runs again before the ready label is set and once it is.

The third line of the review's verdict comment, `Reviewed: <start>..<end>`, names the commits it covers, after `<start>` up to `<end>`. An approval is current only while `<end>` is the PR's head and no PR comment but a verdict was posted after it: anything since is unreviewed, so re-run the `review` phase, with `since=approved` when the change is small.

**Reviewing only what is new.** `review` is a full review, and so is the one at the end of a run. `review since=approved` is a partial one: it cross-checks only the commits after the approved commit, its own fixes for PR comments included, and still reads the PR comments, the ticket notes, the PR's title and body and the commit subjects for the whole branch. Either kind corrects what the PR body gets wrong by then, and leaves the rest of it as it is. The approved commit is where approved verdicts lead, joined end to start from the point where the branch left its base. After a partial review the console names the command that repeats it. The loop starts no reviewer session, posts no verdict, leaves the labels as they are, and names the full `review` command when:

- there is no approved commit: nothing approved yet, a later full review ended `not approved`, history was rewritten, the base was merged in, the PR was retargeted, or the verdict has no `Reviewed:` line;
- there is nothing to do: no commit after the approved commit, and no PR comment after its verdict (`nothing new since the approval at <sha>`).

To ask for changes on a reviewed PR, leave a top-level comment (inline diff comments are not read), then run `review since=approved`, or `review` for a full one. A plain relaunch works too: it builds what is open, then runs the full review. For more work than a comment holds, publish another ticket with the slug's label and relaunch: the run keeps the branch and the PR, and builds only what is open. A ticket comment counts only if it is there when that ticket is dispatched: on `github`, on the ticket; on `local`, committed and pushed to the shared branch `agent/<slug>`.

It is assigned to the token owner whenever the loop can resolve that login.

**A published ticket that is still open.** On `github` a ticket can be open though its work is on the published `agent/<slug>`: closing it failed, or the run was killed just before. Relaunch on the machine that built it, which closes it without building it again, or close it by hand.

**A handed-back ticket** carries the `needs-info` label and a note with the question, and is not dispatched again until someone answers and sets it back to `ready-for-agent`. Answering is the user's. On `github`, they answer in a comment and swap the labels. On `local`, they do both in the ticket's file on `agent/<slug>`: open the branch in a temporary worktree (`git worktree add <dir> agent/<slug>`), answer under `## Comments`, set the `Status:` line to the repo's `ready-for-agent` label, commit, push, and remove the worktree. Then relaunch.

When a run leaves unfinished tickets, the PR's **Stuck work** section names each stuck ticket and the branch that holds its latest attempt: `agent/<slug>.wip-<N>` on origin, or the local copy when it could not be published, with the reason. The loop never overwrites work on that remote branch that this machine did not save. Every attempt's work is saved in the local repo as `agent/<slug>.wip-<N>-<k>`, the highest `<k>` being the latest, and work a review could not finish as `agent/<slug>.review-<k>`, named by the console line `kept the review's unfinished work as <slot>`. None of it is merged: take what is useful by hand before it is deleted.

**Deleted copies.** Handing the PR over deletes the review copies. When a run opens or refreshes the PR, it deletes the copies of every closed ticket, whoever closed it: the remote branch first, then the local ones. The local ones stay when the remote branch holds work this machine did not save, or cannot be read or deleted, and so does a copy someone has committed to or checked out. The console names each branch that stays and why (`kept <branches>: <why>`), and each one deleted with its sha (`deleted <branch> (was <sha>)`), so `git branch <branch> <sha>` restores it until git prunes the commit.

Read the outcome from `$run/status.json`, which the loop rewrites at every milestone and at exit:

- `outcome`: `result` is `finished` (exit `0`), `stopped`, or `refused` (it ended before any phase session started), with `exitCode` and `reason`: why the run ended, or why the PR was not handed over.
- `attention`: what else needs a person, one line each, never repeating the reason: a ticket left to a human and why, a published ticket whose close failed, a saved copy that stays and why, work that could not be saved, a PR label or assignee that is missing, every `Warning:`. Empty when there is nothing, and not always empty after a success.
- `tickets`: `closed`, `remaining` (empty when the queue drained, `null` before the loop first read it), and `stuck`, each ticket with unfinished work and the `branch` that holds its latest attempt: on origin once it is published there, else in the local repo.
- `pr`, and `handed`: true when this run handed the PR over.
- While it runs: `phase`, and `current`, the ticket and attempt in flight.

Report whether the queue drained, the PR, whether it was handed over, and `outcome.reason` when it was not. Then relay every `attention` line, after a successful run too. A `status.json` with no `outcome` once the pid has ended means the driver was killed: report the console's last lines as they stand, not a conclusion about the PR. Leave the PR in draft; promoting it to ready is the user's call.

**Complete when:** the user has the outcome, the PR, the reason whenever the PR was not handed over, and every `attention` line.
