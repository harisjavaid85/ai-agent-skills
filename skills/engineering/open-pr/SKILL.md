---
name: open-pr
description: Open or update the GitHub pull request of a branch, the current one by default, in a standard format, with optional spec-slug enrichment (proposes for approval by default, or opens automatically in auto mode). Use when the user wants to open, create, update, or refresh a PR, or when an agent needs to compose a PR in a standard format.
---

# Open PR

Push a branch, the current one by default, and open (or update) its GitHub pull request with a standard title and body. Idempotent: re-running pushes new commits and refreshes the PR. It opens a PR only, and never commits or merges.

## Modes

- **Review (default, plain `/open-pr`):** compose the title and body, emit the plan, and wait for approval. User approving the plan _is_ the go-ahead to push and create/update.
- **Auto (`/open-pr auto`):** emit the plan, then push and create/update best-effort without blocking. Where review mode would stop to ask, auto takes the safe default and keeps going. This is the path an agent invokes.

## Arguments

All optional, parsed loosely from the invocation:

- `auto`: Auto mode.
- `<slug>`: turn on lifecycle enrichment for the `spec:<slug>` queue (see **Slug enrichment**).
- `draft`: open PR as a draft instead of ready-for-review.
- `head=<branch>`: the branch the PR is for, the current branch by default. It need not be checked out here. Below, **the branch** is this one, `<branch>` its name, and `<head-sha>` its commit, `git rev-parse refs/heads/<branch>`.
- `base=<branch>`: override the base branch.
- `tracker=<github|local>` and `spec=<ref|none>`: the slug's tracker and parent spec as the caller already resolved them; when given, they replace the probes and the spec lookup in **Slug enrichment**.

Callers may also supply an **extra markdown block** (see **Caller extra block**).

## Workflow

1. **Preflight.** Confirm a GitHub remote exists and `gh` is authenticated (`git remote -v`, `gh auth status`). If either fails, report the blocker and stop, because a PR is impossible. Both modes.
2. **Check the branch.** Resolve the base (see **Base**). Then:
   - No local branch has that name → report it and stop.
   - The branch **is** the resolved base → refuse; a branch can't PR itself. Tell the user to branch first.
   - No commits ahead of base (`git log <base-sha>..<head-sha>` empty) → report "nothing to PR" and stop.
   - Working tree **dirty**, when the branch is the one checked out here → _Review:_ stop, "uncommitted changes; run `/commit` first" (approval is not a license to commit them). _Auto:_ push only committed work and report what was left uncommitted.
3. **Detect an existing PR:** the branch's PR (see **Base**) targeting `<base>`. Capture its number if one exists: this is the update path.
4. **Compose** the title and body per **Format**.
5. **Build the plan:** title, base, draft/ready, body preview, and any warnings (dirty tree, ambiguous tag, suspected non-default base). In Review, wait for approval; in Auto, print it as a trail and proceed.
6. **Push:** `git push -u origin <branch>` (sets upstream if unset). Pushing new commits refreshes the PR's diff on its own. Skip the push when the branch already matches `origin/<branch>`. A **Long-lived branch** with new commits to push stops the run, both modes.
7. **Create or update:**
   - **No PR exists:** `gh pr create --base <base> --head <branch> --title "<title>" --body-file <body>` (add `--draft` when `draft` is set). Write the body with the `Write` tool to `<tmpdir>/pr-body-<branch-slug>.md`, resolving `<tmpdir>` from `$TMPDIR` and falling back to `/tmp`, then pass it via `--body-file`. It lives outside the repo, so the working tree stays clean.
   - **PR exists:** `gh pr edit <number> --body-file <body>` (and `--title` if it changed). See **Re-run** for body handling. **Never** change the existing PR's draft/ready state.

## Re-run (existing PR)

Push per Workflow step 6. Then refresh the body:

- **Review:** compose the fresh body and compare it to the live PR body. If they diverge, show the diff and ask: keep / replace / merge. The diff surfaces any hand-edit before it's overwritten; there is no pre-set default.
- **Auto:** regenerate and overwrite unconditionally.

Draft/ready is set only at create time. A re-run never toggles it.

## Base

The **branch's PR** is an open PR whose head is this branch in the repository `origin` pushes to; a same-named branch in another repository is not it. List them with `gh pr list --head <branch> --json number,url,baseRefName,headRepository,headRepositoryOwner` and keep those whose `<headRepositoryOwner.login>/<headRepository.name>` is `gh repo view "$(git remote get-url --push origin)" --json nameWithOwner -q .nameWithOwner`.

Resolve in order: `base=<branch>`; then the base of the branch's PR; then GitHub's default branch (`gh repo view --json defaultBranchRef -q .defaultBranchRef.name`). When the branch has more than one open PR and no `base=` is given, Review asks which; Auto stops and reports them. When resolution falls through to the default: in Review, if the branch's tracking info or merge-base points at a non-default base, surface it and ask; in Auto, use the default silently. Every git comparison runs against `<base-sha>`, the base as the PR's target repository (`gh repo view --json nameWithOwner,url`) holds it, never a local `<base>`, which can be stale or absent. Fetch it fresh, `git fetch <source> refs/heads/<base>`, and take `<base-sha>` from `git rev-parse FETCH_HEAD`. `<source>` is the git remote whose URL `gh repo view <url> --json nameWithOwner` resolves to that repository (usually `origin`), else the repository's `url`. A failed fetch stops the run, both modes. The change list derives from `git log <base-sha>..<head-sha>`, so the body stays consistent with the chosen base.

## Long-lived branch

A branch other branches merge into by PR. Treat a branch as long-lived when any of these holds:

1. It is the repo's default branch (`gh repo view --json defaultBranchRef`).
2. The target repo's agent instructions name it as long-lived.
3. GitHub protects it: `gh api repos/{owner}/{repo}/branches/<b> --jq .protected`, or `gh api repos/{owner}/{repo}/rules/branches/<b>` returns any rule. A lookup that errors (plans without rulesets answer 403 or 404) gives no signal either way.
4. It has been the base of a merged PR: `gh pr list --base <b> --state merged --limit 1` is non-empty.

Every other branch is short-lived. A long-lived branch never takes new commits by a direct push (they need their own branch and PR) and is never deleted.

## Slug enrichment

With a `<slug>`, add the **Spec** section when the slug has a spec, and **Tickets completed** when it has completed tickets (see **Format**). A slug's spec and tickets live either on the issue tracker or as files in the branch. Unless `tracker=` names it, resolve which with two slug-scoped probes, first answer wins:

1. **GitHub**: `gh issue list --label "spec:<slug>" --state all --json number --limit 1`, any issue carrying the label, spec or ticket
2. **Local**: `git cat-file -e <head-sha>:.scratch/<slug>`

Probe the branch, not the repo's tracker configuration: the tracker is a property of the slug, so a repo configured for GitHub can still carry a local queue for one feature. When both answer, GitHub wins: `Implements #n` and `Closes #n` carry linking and auto-close semantics that files cannot.

Then read the spec (the `spec=` value, when given) as its comments amend it, and every completed ticket, from whichever answered. When the spec has comments, first call the Skill tool with "implement" to read its step 1: it says how comments amend a source. Take only that rule, and run none of its workflow here. A slug with no spec, a queue of tickets alone, still gets **Tickets completed**.

- **GitHub**: the spec is the one result of `gh issue list --label "spec:<slug>" --label "kind:spec" --state open --json number --limit 100`, none means no spec, and several stop with a report rather than a guess; read it with `gh issue view <n> --json title,body,comments`; the tickets are `gh api --paginate "repos/{owner}/{repo}/issues?labels=spec:<slug>&state=closed&per_page=100" --jq '.[] | select(.pull_request == null) | select([.labels[].name] | index("kind:spec") | not) | {number, title}'`.
- **Local**: the spec is `.scratch/<slug>/spec.md` when `git cat-file -e <head-sha>:.scratch/<slug>/spec.md` succeeds, its comments under its `## Comments` heading; the tickets are `git ls-tree --name-only <head-sha> .scratch/<slug>/issues/`, then `git show <head-sha>:<path>` for each. A ticket counts as completed when its `Status:` line reads `closed`, bolding optional (`**Status:** closed`); its title is the file's first heading.

If neither probe answers, do **not** fail. Warn, skip enrichment, and open the standalone PR. Review notes it in the plan; Auto proceeds and reports.

## PR stack

A branch is a PR stack when every first-parent commit in `<base-sha>..<head-sha>` (`git log --first-parent`) is the commit GitHub recorded for merging a PR, whatever its subject: `gh api repos/{owner}/{repo}/commits/<sha>/pulls` returns a merged PR whose `merge_commit_sha` is that commit. Its PRs were already reviewed one by one, so the body lists them rather than their commits.

## Caller extra block

A caller may provide an extra markdown block: its own sections such as remaining issues, stuck branches, or a status note. Append it verbatim after the last standard section. `open-pr` stays ignorant of the caller's semantics.

## Failure handling

- **No remote / `gh` unauthenticated:** hard stop, both modes; report the blocker, do nothing partial.
- **Push succeeds but PR creation fails:** partial remote state: the branch is up, no PR. Report it and say _re-run to retry_; the re-run finds no PR and creates it, and the bare pushed branch needs no unwinding.

## Format

The body is read by people who have only the repository and this PR: the branch diff, the commit history, and any linked GitHub issues. Every term and reference must resolve from those. Name only what such a reader can open: a file committed on the branch, a GitHub issue, a checked-in doc. Uncommitted and gitignored files, internal work-block or task slugs, conversation-only codenames, and any "the plan"/"the doc" resolve for nobody else. When one is load-bearing, restate its substance in plain terms or link something public instead.

### Title

`[Tag] summary`, the summary in imperative mood with no trailing period. The summary is a title: A title names the outcome in plain words a reader who hasn't seen the code would follow, calling an existing domain concept by its glossary name when the repo keeps one. Code identifiers go in the body; ~50 characters is a soft limit.

Pick the **dominant** tag across the branch's commits. Tag source, in order:

1. If `docs/agents/commit-tags.md` is present → use its vocabulary and subject template.
2. Otherwise:
   - Infer from the branch's own commit subjects (`git log <base-sha>..<head-sha>`); mirror their style (bracketed `[Feature]`, Conventional `feat:`, etc.).
   - If commits carry no recognizable tags → no bracket; the title is the summary alone. Never fabricate a tag.

Review asks when the commits' tags are genuinely mixed or ambiguous; Auto picks the dominant silently.

A **PR stack** takes the `Merge` tag, resolved through the same tag source, and the summary `Merge <head> branch into <base>`: `[Merge] Merge <head> branch into <base>` under the default template, or the summary alone when the repo has no tags.

### Body

Compose the sections in the following order, with these conditions:

- **AI disclosure**: Auto mode prepends `Generated by an AI agent.`; Review mode omits it. Do **not** append any tool-generated or default trailer or a `Co-Authored-By:` line.
- **Spec** and **Tickets completed** sections appear only with a `<slug>`, each when it has content (see **Slug enrichment**).
- **Changes** appears when the branch has more than one logical change; omit it when a single clean commit makes the Summary sufficient.
- **Testing** appears only when real verification was performed: state what was run, never an aspirational plan; omit otherwise.
- **Notes** appears only when there's a genuine callout: out-of-scope / follow-ups, a known limitation or risk, a deliberate deviation from a reader-visible plan or spec as its comments amend it, so a change a comment already settled is not one (describe the deviation itself; never name a local plan file), a migration/deploy caveat, a pointer to where a reviewer should start or the riskiest part to scrutinize, or, for UI changes, a reminder to attach before/after screenshots. Terse bullets; omit the section otherwise.
- **Records** joins the Notes whenever the branch adds, amends, or removes an ADR or a glossary term, and is reason enough for Notes to appear. Derive it from the branch diff (`git diff --name-status <base-sha>...<head-sha>` for ADR files, and the diff of each `GLOSSARY.md` for its terms), one numbered entry per change: `Added ADR <path>: <title>`, `Amended ADR <path>: <title>`, `Removed ADR <path>: <title>`, or `Glossary terms added | updated | removed (<path>): <terms>`.

Those two sections reference their tickets in the form the answering probe resolves:

| Probe | `<spec ref>` | `<ticket ref>` |
| --- | --- | --- |
| **GitHub** | `Implements #<parent>.` | `Closes #<n>` |
| **Local** | `[Spec: <slug>](<permalink>)` | `[<NN>](<permalink>)` |

A local permalink pins the commit (`<repo-url>/blob/<head-sha>/<path>` for the file the probe found, with the URL from `gh repo view --json url -q .url`) so it resolves during review, while those files exist only on the branch, and stays good after the branch is deleted. A bare `#<NN>` there would auto-link to whichever issue holds that number.

```markdown
<AI disclosure>

## Summary

<2-3 sentences: what changed and why, drawn from the diff and commits or from PRs of a PR stack, not from local planning context>

## Spec

<spec ref>

## Changes

<Commits: 3-6 thematic bullets grouped by logical change, not one per commit. Derive from `git log <base-sha>..<head-sha>` and the diff, but curate: merge WIP/fixup commits into the change they serve.
PR stack: one bullet per PR, oldest first, as `#<n> <PR title>` (title from `gh pr view <n> --json title`).>

- <change>
- ...

## Testing

<what was actually run to verify: commands, suites, or manual steps a reviewer can reproduce.>

- <what was run → result>
- ...

## Tickets completed (<N>)

- <ticket ref>: <title>
- ...

## Notes

- <note>
- Records:
  1. <record change>
- ...

<caller extra block, if any>
```
