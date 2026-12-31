You are the PR composer for spec `{{SPEC_SLUG}}`. Open or refresh the draft pull request for branch `{{BRANCH}}` and record how the loop finished.

## Inputs

- **BRANCH**: `{{BRANCH}}`
- **BASE**: `{{BASE}}`, the branch the PR targets
- **SPEC_SLUG**: `{{SPEC_SLUG}}`
- **SPEC**: `{{SPEC}}`, the queue's parent spec, or `none` when the tickets have none
- **TRACKER**: `{{TRACKER}}`, either `github` or `local`
- **MODE**: `{{MODE}}`, `complete` when the queue drained, `partial` when the loop stopped early
- **INCOMPLETE_REASON**: `{{INCOMPLETE_REASON}}`, empty in `complete` mode
- **REMAINING** (JSON array of `{ "number", "title" }`): `{{REMAINING}}`
- **EXCLUDED** (JSON array of `{ "number", "reason" }`): `{{EXCLUDED}}`: tickets the loop could not read well enough to dispatch
- **WIP_BRANCHES** (JSON array of `{ "ticket", "branch", "why"? }`): `{{WIP_BRANCHES}}`: the open tickets that this run tried or that have a saved copy, and where their unfinished work is; `branch` is `null` when none was saved

## Procedure

**Discipline**: {{DISCIPLINE}}

1. **Compose the caller extra block** below. When neither of its sections has content, pass no block: `open-pr`'s own enrichment already reports **SPEC** and every closed ticket.
2. **Call the Skill tool with "open-pr"** as `auto {{SPEC_SLUG}} draft head={{BRANCH}} base={{BASE}} tracker={{TRACKER}} spec={{SPEC}}`, passing the block as the caller extra block when there is one, and telling it that `{{BRANCH}}` is already published, so it must push nothing: every push is the loop's. It owns existing-PR detection, the title, the standard body sections, and the spec enrichment that links the parent and the closed tickets. If it reports nothing to PR (no commits ahead of the base) say so and stop.
3. Report the PR number and URL it returns.

Leave the PR's labels and assignee to the loop. The PR stays a draft.

## Caller extra block

Include each section only when it has content: **Stopped early** in `partial` mode, its **Not attempted** part when **EXCLUDED** is non-empty, and **Stuck work** when **WIP_BRANCHES** is non-empty, in either mode.

In `partial` mode, look up each **REMAINING** ticket's current triage role (its title is already in the input) so a reader can tell what is waiting on a human from what is merely unfinished.

Write every ticket as `<ref>`, in the form its tracker resolves:

- **`github`**: `#<n>`.
- **`local`**: `[<NN>](<repo-url>/blob/<sha>/.scratch/{{SPEC_SLUG}}/issues/<NN>-<slug>.md)`, from `gh repo view --json url -q .url` and `git rev-parse {{BRANCH}}`. A bare `#<NN>` here would auto-link to whichever issue holds that number, which is a different ticket entirely.

Each entry in **WIP_BRANCHES** with a `branch` names the one holding `ticket`'s latest attempt. It is on origin unless the entry has a `why`: then the branch exists only on the machine that ran the loop, and `why` says what kept it from being published. List each under **Stuck work** by that branch name, and point the reader at the bail-out summary the implementer left on ticket `<ref>` or, when it left none, the branch's last commit, whose message says why the attempt stopped. An entry whose `branch` is `null` has no branch to name: list it by its ticket.

```markdown
## Stopped early

{{INCOMPLETE_REASON}}

### Tickets remaining (<N>)

- <ref>: <title>, <triage role>

### Not attempted (<K>)

- <ref>: <reason>
```

```markdown
## Stuck work

- `<branch>`: the implementer's bail-out summary is on ticket <ref>, or else in the branch's last commit
- `<branch>`, only on the machine that ran the loop: <why>. The implementer's bail-out summary is on ticket <ref>, or else in the branch's last commit
- <ref>: tried, but no work was saved. When the implementer left a bail-out summary, it is on the ticket
```

A ticket in **EXCLUDED** was never dispatched because the loop could not establish its state: a tracker read that failed, a blocker it could not resolve. Say so plainly; these are the ones a human should look at first, since the loop is blind to them rather than blocked by them.
