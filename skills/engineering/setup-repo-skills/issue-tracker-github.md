# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Use the `gh` CLI for all operations.

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view <number> --json title,body,labels,comments`, with `--jq` to pull out the fields you need.
- **List issues**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh issue create --parent <parent> ...`, or `gh issue edit <parent> --add-sub-issue <child>` afterwards. Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Count open blockers**: `gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by` (open blockers only; 0 means startable).
- **Comment on an issue**: `gh issue comment <number> --body "..."`
- **Apply / remove labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **Close**: post the explanation with `gh issue comment <number> --body "..."`, then `gh issue close <number>`. On an already-closed issue, `gh issue close --comment` drops the comment and still exits 0.

Infer the repo from `git remote -v`; `gh` does this automatically when run inside a clone.

File issues only into the user's own repo. In a fork, `gh` can default to the upstream parent, so before the first `gh issue create` of a session, check the target with `gh repo view --json nameWithOwner` and confirm it with the user if it is not their repo.

The sub-issue and dependency flags used here (`--parent`, `--add-sub-issue`, `--blocked-by`, `--add-blocked-by`) are recent; verified on `gh` 2.96.0. If one is rejected, check `gh issue edit --help` and upgrade `gh`. Do not fall back to `gh api --method POST` on the sub-issues or dependencies endpoints: agent guardrails commonly deny mutating REST verbs through `gh api`, so that route stalls the run rather than failing cleanly.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `gh pr` equivalents:

- **Read a PR**: `gh pr view <number> --json title,body,labels,comments` and `gh pr diff <number>` for the diff.
- **List external PRs for triage**: `gh pr list --state open --json number,title,body,labels,author,authorAssociation,comments` then keep only `authorAssociation` of `CONTRIBUTOR`, `FIRST_TIME_CONTRIBUTOR`, or `NONE` (drop `OWNER`/`MEMBER`/`COLLABORATOR`).
- **Comment / label / close**: `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`.

GitHub shares one number space across issues and PRs, so a bare `#42` may be either: resolve with `gh pr view 42 --json number` and fall back to `gh issue view 42 --json number`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Run `gh issue view <number> --json title,body,labels,comments`.

## Spec lifecycle operations

A **parent spec** is an issue carrying the fixed marker `kind:spec` and no triage-state label; an optional lifecycle slug adds the label `spec:<slug>`, shared by the parent and every implementation ticket produced from it.

- **Ensure the parent marker**: exact-name lookup via `gh label list --json name`; only when missing, `gh label create "kind:spec" --description "Identifies parent spec issues" --color "EDEDED"`. Preserve any existing color and description.
- **Check slug uniqueness**: `gh issue list --state all --label "kind:spec" --label "spec:<slug>" --json number,title,url --limit 100`; any result means the lifecycle identifier is already in use.
- **Create a lifecycle label** (idempotent): `gh label create "spec:<slug>" --description "Spec lifecycle: <slug>" --force`.
- **Resolve a parent spec by slug**: `gh issue list --state open --label "kind:spec" --label "spec:<slug>" --json number,title,body,labels,url --limit 100`.
- **Read a source issue's lifecycle labels**: the `spec:*` entries in its `labels` field.
- **Validate an existing lifecycle label**: exact match against `gh label list --json name`.
- **Apply a lifecycle label to a ticket**: `--label "spec:<slug>"` on `gh issue create`.
- **Blocking edges between tickets**: the same native dependency links described under **Blocking** in Wayfinding operations. Publishing in dependency order means `gh issue create --blocked-by <n>,<n>` carries a ticket's edges in the call that creates it.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue: `gh issue create --parent <map>`, or `gh issue edit <child> --parent <map>` for one that already exists. Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `gh issue create --blocked-by <n>,<n>` when the child is created, or `gh issue edit <child> --add-blocked-by <blocker>` afterwards; both take the `#number` or the issue URL. GitHub reports `issue_dependencies_summary.blocked_by` (open blockers only, the live gate). Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Frontier query**: list the map's open sub-issues with no assignee and no open blocker, in map order; the first wins. `gh api --paginate repos/{owner}/{repo}/issues/<map>/sub_issues --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'`. Without sub-issues, read the children from the map's task list instead, and drop any with an assignee or an open issue in its `Blocked by` line.
- **Claim**: `gh issue edit <n> --add-assignee @me`, the session's first write.
- **Resolve**: `gh issue comment <n> --body "<answer>"`, then `gh issue close <n>`, then append a context pointer (gist + link) to the map's Decisions-so-far.
