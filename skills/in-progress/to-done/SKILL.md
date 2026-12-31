---
name: to-done
description: Drain a queue of agent-ready tickets to a reviewed draft PR, running each ticket unattended in a fresh agent session, on this machine or in a sandbox.
disable-model-invocation: true
---

# To Done

Drain a ticket queue to a draft PR, unattended.

Every ticket gets a **fresh context** (a new agent session, one ticket) so the last ticket is implemented as sharply as the first. Between tickets the loop re-plans against live tracker state, so a ticket that lands, stalls, or gets relabelled mid-run changes what comes next.

This skill runs a queue; it never fills one. Point it at a slug `to-tickets` has already published, with or without a parent spec. The queue is the slug's open tickets, except those left to a human (`ready-for-human`) or dropped (`wontfix`); it drains when none is left, and only `ready-for-agent` tickets are dispatched. These are role names: `docs/agents/triage-labels.md` gives the repo's own label for each.

## Arguments

`/to-done <slug> [phase] [since=approved] [base=<branch>] [runtime=host|sandbox] [skills=<ref>|worktree] [--force]`

- `<slug>`: a `spec:<slug>` label on the issue tracker, or a `.scratch/<slug>/` directory. The loop detects which. A slug is lowercase letters, digits and single hyphens.
- `[phase]`: run a single phase and stop, for inspection. Omit to run the whole loop.
- `since=approved`: with the `review` phase only, review only what is new since the last approval (**Reviewing only what is new** in [reference/after-a-run.md](reference/after-a-run.md)).
- `base=<branch>`: the branch the PR targets. See **The shared branch**.
- `runtime=`: where phase sessions run: `host` (this machine) or `sandbox` (the to-done image). See **Runtimes**.
- `skills=`: the skills the run uses: a ref of the local skills repo, or `worktree` for uncommitted edits, which a dirty `skills/` requires.
- `--force`: use the local queue though GitHub has open issues for the slug, or cannot be checked for them.

| Phase | Does |
| --- | --- |
| `auto` (default) | Plan → implement → commit → repeat until the queue drains, then open, review and hand over the PR |
| `plan` | Print what a launch would work on and do, then stop (§2) |
| `implement <ticket>` | Take one workable ticket from open to closed, and publish it. Also succeeds when an earlier run did the work and only the close was left |
| `pr` | Open or refresh the draft PR |
| `review` | Review the PR and hand it over, when nothing but the review is missing (**Handing over** in [reference/after-a-run.md](reference/after-a-run.md)) |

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

Fill in one value per group; the file explains each. Codex is the exception: the loop uses the host's own `codex login`, so that group stays empty unless you want metered billing with `CODEX_API_KEY`. The file must stay gitignored, and `.to-done/.gitignore` is where that rule belongs, so it travels with the directory. Nothing is written into the image.

A run reaches only the providers `secrets` declares (Anthropic, github.com, OpenAI): the loop removes every other variable of the agent tools from its environment. Every GitHub call, the loop's own pushes included, uses `GH_TOKEN`.

## Optional settings

| Variable | Effect |
| --- | --- |
| `TO_DONE_RUNTIME` | `host` or `sandbox`; default `host` |
| `TO_DONE_SKILLS` | A skills ref or `worktree`; default `HEAD` |
| `TO_DONE_IMAGE` | Sandbox image to run phases in. Defaults to `to-done:<repo>` |
| `TO_DONE_SETUP` | Shell command run in each implementer and reviewer session before the agent starts: the repo's dependency install, when a bare checkout is not enough to build and test from. The loop copies the host's `node_modules` into those sessions' worktrees when one exists, so a JavaScript repo usually needs none, unless it has native addons ([reference/runtimes.md](reference/runtimes.md)) |
| `TO_DONE_MODEL` | Model for every phase |
| `TO_DONE_MODEL_PLANNER`<br>`TO_DONE_MODEL_IMPLEMENTER`<br>`TO_DONE_MODEL_PR_COMPOSER`<br>`TO_DONE_MODEL_PR_REVIEWER` | Model for one phase; beats `TO_DONE_MODEL` |
| `TO_DONE_EFFORT` | Effort for every phase: `low`, `medium`, `high`, `xhigh`, or `max` |
| `TO_DONE_EFFORT_PLANNER`<br>`TO_DONE_EFFORT_IMPLEMENTER`<br>`TO_DONE_EFFORT_PR_COMPOSER`<br>`TO_DONE_EFFORT_PR_REVIEWER` | Effort for one phase; beats `TO_DONE_EFFORT` |

By default `opus` implements and reviews, `sonnet` plans and composes. Claude Code resolves these aliases for your provider. Every phase runs at `medium` effort except the reviewer, which runs at `high` because it is the last gate before a human reads the PR.

Anything in this table can also live in the target repo's `.to-done/config`, as `KEY=value` lines. It is committed, so credentials never go there. A keyword argument beats the launching environment, which beats the file, which beats the default; startup's `Settings:` and `Agents:` lines show what the run uses.

## 1. Preflight the repo

The loop inherits whatever state it starts from, and it runs for hours without a human. Confirm, in the target repo:

- `origin/<base>` is the commit intended, and the verify tier from the repo's agent guide passes on it: a red baseline makes every ticket look broken. Every session works in a worktree of its own, cut from `agent/<slug>`, so uncommitted or unpushed host work is never in it; commit and push anything the tickets build on.
- For `runtime=sandbox` without `CODEX_API_KEY` in `secrets`: the Codex login sits where [reference/runtimes.md](reference/runtimes.md) says. If it does not, show the user the one-time move from that page and run it once they approve.

If the baseline is wrong or red, report it and stop: repairing it is not part of this skill. Startup checks the rest of the setup: it refuses, or warns when only the review needs it.

**Complete when:** the baseline is intended and green, and a sandbox run's Codex login is in place.

### The shared branch

The base is the open PR's; without one, what an earlier run in this clone worked against; then `base=`; then the branch checked out. So a detached HEAD needs `base=` only when no PR and no earlier run names the base, and a `base=` that disagrees with one of them is refused. The loop cuts `agent/<slug>` from `origin/<base>` if it does not exist, and uses whatever it finds otherwise.

Every launch but `plan` first brings the branch level with origin, and the loop does so again before it picks a ticket and before finished work lands: commits only one side has are pushed or fetched. When both sides have commits the other lacks, it stops and moves neither. When someone commits to the branch while a ticket is built, that attempt is saved and the ticket built again on top of the commit.

For a `.scratch/<slug>/` queue, nothing needs committing by hand. The loop copies the queue onto the branch itself, so the agents can read a ticket and record closing it. That seed is the handover: **before it, the working copy is the queue; after it, the branch is**, the local analogue of the GitHub tracker, where a closed ticket lands with its work. A ticket an implementer hands back is committed there as well, its file only, and pushed, however the attempt ended; its code stays in the saved copy.

So a queue edited after the run starts is ignored, and the next launch warns of it. To change the queue mid-run, commit to `agent/<slug>`, here or on origin; to start over, delete the branch locally and on origin, then relaunch. In this clone, edit and commit in your checkout of `agent/<slug>`, or, with none, in a temporary worktree (`git worktree add <dir> agent/<slug>`) removed afterwards.

Whenever the loop moves `agent/<slug>`, every checkout of it follows: its files update, and the edits and staged changes the move does not touch are kept. A checkout the loop cannot move without losing an edit, a staged change or a file, or one that changed meanwhile, keeps its files and index and is left detached at the commit it showed. Its `attention` line, keyed by its path, says why and gives the command to go back once that is settled; until then it no longer follows, and a commit made there stays off the branch until you bring it over. A checkout that went stale under an earlier version of this skill shows landed work as staged changes that undo it, and following keeps them: never commit there; make a new checkout instead.

## 2. Launch

Run from the target repo's root. Substitute this skill's base directory for `<skill-dir>`; Node 22.18 or newer runs the `.mts` file with no build step.

```sh
node <skill-dir>/scripts/loop.mts <slug> <every other argument the user gave, as given> --background
```

Pass exactly the arguments the user gave, unchanged and in order, plus `--background`, the launch's own flag, and add nothing else. `--background` starts the loop in a session of its own, so the run, which lasts hours, outlives the agent session that launched it, and prints the run's directory, `<run>` below, once the loop has started. A launch that prints no directory started nothing: report what it said and stop.

`<run>` holds the run: `console.log` is its narrative, whose first line names the directory and the driver's pid; `status.json` is its state as data (§3); `run.pid` holds that pid; the phase-session logs land under `logs/`. Report the directory. Stop a run with `kill <pid>`.

A launch first finishes what an earlier run left: it brings the branch level, completes the PR's labels and assignee, closes GitHub tickets whose work had landed, and saves unfinished work. What `auto` does next depends on the queue:

- **A workable ticket**: it builds, and reviews the PR once the queue drains.
- **Open tickets, none workable**: it refreshes the partial PR, when the branch has work, and exits `1`.
- **No open ticket**: it hands over a PR that needs no new review (**Handing over** in [reference/after-a-run.md](reference/after-a-run.md)), and otherwise goes straight to the PR and its full review. With the PR already handed over and nothing new on it, or no work on the branch, it refuses.

A launch **refuses to start** when going on would build on something wrong, or when it cannot go on, and says why. For example: the branch and origin have diverged; a PR of the branch was squash- or rebase-merged, so a new one would hold the same commits again; the branch has more than one open PR; the base is unknown, or has unpushed commits when the branch is to be cut; a local queue not yet on the branch sits beside open GitHub issues; the slug names no queue; another run of the slug is going. Whatever the reason, listed here or not, report it and stop. When it names an argument that would get past it, such as `--force`, adding that is the user's call.

One refusal is yours to fix: a sandbox image that is missing or was built from other Dockerfiles. Run the `scripts/build-image.sh` command it names from the target repo's root, let it finish, then launch again.

To inspect without launching, run `node <skill-dir>/scripts/loop.mts <slug> plan [base=<branch>]` in the foreground instead of the launch above. It prints the `base`, `workable`, `remaining`, `excluded`, and `warnings`, which say what a launch would push, fetch, close, save, hand over or refuse. It reads the queue at the commit a launch would work from, changes nothing on the tracker or on any existing branch, and leaves a run directory of its own.

If your harness allows, watch `<run>/console.log` for milestone lines (`→ ticket`, `✓ ticket`, `did not close`, `is missing`, `Stopped early`, `Handed PR`) and the pid in `run.pid` ending. Give the user a one-line status on each, plus anything they asked you to watch for. Never act on what you see. Re-arm quietly when the watch expires, resuming at the last line read. When the process ends, do §3.

**Complete when:** the loop is running in the background, the user has the run directory, and the run is being watched if your harness allows.

## 3. Report the outcome

Read the outcome from `<run>/status.json`, which the loop rewrites at every milestone and at exit:

- `outcome`: `result` is `finished` (exit `0`), `stopped`, or `refused` (it ended before any phase session started), with `exitCode` and `reason`: why the run ended, or why the PR was not handed over.
- `attention`: what else needs a person, one line each, never repeating the reason. Not always empty after a success.
- `tickets`: `closed`, `remaining` (empty when the queue drained, `null` before the loop first read it), and `stuck`, each open ticket that this run tried or that has a saved copy, with the `branch` that holds its latest saved attempt: on origin once it is published there, else in the local repo, and `null` when no work of it was saved. A ticket whose work landed is not in it.
- `pr`, and `handed`: true when this run handed the PR over.
- While it runs: `phase`, and `current`, the ticket and attempt in flight.

Report whether the queue drained, the PR, whether it was handed over, and `outcome.reason` when it was not. Then relay every `attention` line, after a successful run too. A `status.json` with no `outcome` once the pid has ended means the driver was killed outright (`SIGKILL`): report the console's last lines as they stand, not a conclusion about the PR. Leave the PR in draft; promoting it to ready is the user's call.

| Exit | Means |
| --- | --- |
| `0` | The run got to its end. For `auto`, the queue drained, whether or not the PR was handed over |
| `1` | It stopped early, in any phase: open tickets but none workable, a run limit with tickets left, `agent/<slug>` and origin diverged, or a service it needs at its usage limit, unreachable or refusing its credential |
| `2` | A refusal, a crash, a push origin rejected, a review whose tools are unusable, or a single phase that failed, `review` without a hand-over included |
| `143` | Stopped with `kill` |

`auto` opens or refreshes the draft PR also when it stops early, as long as the branch has commits `origin/<base>` lacks. The PR's labels say how it stands:

| Labels | Means |
| --- | --- |
| `spec:<slug>` + `needs-info` | Stalled. When the run stopped early, unstick it and relaunch; do not review yet. Otherwise settle what `outcome.reason` or the latest verdict names, then re-run the `review` phase |
| `spec:<slug>` + `ready-for-human` | Drained, and the cross-check approved the head it was handed over at. Yours to look at |

The PR is assigned to the token owner whenever the loop can resolve that login.

For anything after the report, read [reference/after-a-run.md](reference/after-a-run.md): a run that stopped early, a PR that was not handed over, changes wanted on a reviewed PR, `review since=approved`, a ticket handed back, skipped or still open, saved copies, known limits.

**Complete when:** the user has the outcome, the PR, the reason whenever the PR was not handed over, and every `attention` line.
