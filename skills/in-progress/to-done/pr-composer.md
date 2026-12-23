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
- **WIP_BRANCHES** (JSON array of `{ "ticket", "branch", "why"? }`): `{{WIP_BRANCHES}}`: the tickets with unfinished work and where it is

## Procedure

**Discipline**: {{DISCIPLINE}}

1. **Compose the caller extra block** below whenever the loop stopped early (`partial` mode) or there is stuck work (**WIP_BRANCHES** is non-empty). In `complete` mode with no stuck work, pass no block: `open-pr`'s own enrichment already reports **SPEC** (no spec section when `none`) and every closed ticket, and there is nothing unfinished to describe.
2. **Call the Skill tool with "open-pr"** as `auto {{SPEC_SLUG}} draft head={{BRANCH}} base={{BASE}} tracker={{TRACKER}} spec={{SPEC}}`, passing the block as the caller extra block when there is one, and telling it that `{{BRANCH}}` is already published, so it must push nothing: every push is the loop's. It owns existing-PR detection, the title, the standard body sections, and the spec enrichment that links the parent and the closed tickets. If it reports nothing to PR (no commits ahead of the base) say so and stop.
3. Report the PR number and URL it returns.

Leave the PR's labels and assignee to the loop. The PR stays a draft.

## Caller extra block

The block has two independent parts. Include **Stopped early** only in `partial` mode. Include **Stuck work** whenever **WIP_BRANCHES** is non-empty, in either mode; omit it when **WIP_BRANCHES** is empty. In `complete` mode this leaves the block as the **Stuck work** section alone.

In `partial` mode, look up each **REMAINING** ticket's current triage role (its title is already in the input) so a reader can tell what is waiting on a human from what is merely unfinished.

Write every ticket as `<ref>`, in the form its tracker resolves:

- **`github`**: `#<n>`.
- **`local`**: `[<NN>](<repo-url>/blob/<sha>/.scratch/{{SPEC_SLUG}}/issues/<NN>-<slug>.md)`, from `gh repo view --json url -q .url` and `git rev-parse {{BRANCH}}`. A bare `#<NN>` here would auto-link to whichever issue holds that number, which is a different ticket entirely.

Each entry in **WIP_BRANCHES** names the `branch` holding `ticket`'s latest attempt. It is on origin unless the entry has a `why`: then the branch exists only on the machine that ran the loop, and `why` says what kept it from being published. List each under **Stuck work** by that branch name, and point the reader at the bail-out summary the implementer left on ticket `<ref>` or, when it left none, the branch's last commit, whose message says why the attempt stopped.

```markdown
## Stopped early

{{INCOMPLETE_REASON}}

### Tickets remaining (<N>)

- <ref>: <title>, <triage role>

### Not attempted (<K>)

- <ref>: <reason>

<omit the "Not attempted" section entirely when EXCLUDED is empty>
```

```markdown
## Stuck work

- `<branch>`: the implementer's bail-out summary is on ticket <ref>, or else in the branch's last commit
- `<branch>`, only on the machine that ran the loop: <why>. The implementer's bail-out summary is on ticket <ref>, or else in the branch's last commit
```

A ticket in **EXCLUDED** was never dispatched because the loop could not establish its state: a tracker read that failed, a blocker it could not resolve. Say so plainly; these are the ones a human should look at first, since the loop is blind to them rather than blocked by them.
