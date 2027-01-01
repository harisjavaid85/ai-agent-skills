# FORK.md: Intentional Divergences from Upstream

## Premises

The goal is to stay mergeable. Upstream moves fast, and this fork exists to follow it while keeping
the handful of things that do our work better. Every divergence is a standing cost: it conflicts on
every future sync, forever. So a divergence has to earn it.

Three things earn it:

1. **Correctness here.** A name, path, or link that would otherwise point at upstream's world instead
   of ours. A docs page linking `aihero.dev/skills-ask-matt` is wrong in a fork that ships
   `ask-author`. Fix these. Never let a link fail, and never let one fall back to upstream's page for
   a skill we have changed.
2. **Function we use.** A skill, or a behaviour inside one, that measurably improves our work.
   `commit`, `open-pr`, and the spec lifecycle are here on that basis.
3. **Identity.** Package name, repo URLs, plugin manifests.

Everything else follows upstream, including things we merely prefer. Prose, punctuation, structure,
section order, and file layout are upstream's call: taking their version costs nothing, and taking
ours costs a conflict on every future edit to that line. So a divergence changes only what its test
requires, and leaves every other upstream line as it was. When upstream deletes something, the
default is to follow.

Every divergence under **Divergences** survives one of the three tests. When one looks like it has
stopped earning its cost, raise it rather than acting on it. Deleting a divergence, or letting
upstream overwrite fork work, is the user's call and never the agent's: propose it, get
confirmation, then act. A deletion the user has confirmed waits under **Pending reverts** for the
next merge.

Each entry is tagged with the test that justifies it: *(correctness)*, *(function)*, *(identity)*.
An entry says what differs from upstream and what to keep at a conflict. It never describes how the
fork's version works: the file itself is the source of truth for that, and a restatement here goes
stale on its next edit. The merge table gives each path its action; the entry it points to says what
to keep.

## Merging with upstream

This fork (`harisjavaid85/ai-agent-skills`) tracks `mattpocock/skills` as the `upstream` remote.
Last synced at upstream `fe3b143` (merge `614b566`): this file describes the fork against that
commit, and `git diff fe3b143 main` is the fork's side of the next merge.

1. `git fetch upstream --tags`, then merge upstream's latest release tag
   (`git tag --merged upstream/main --sort=-v:refname | head -1`), never untagged `upstream/main`:
   a release has a CHANGELOG entry and a version the fork's `package.json` can match. Merge on a
   throwaway branch first. The conflict list is the survey; read it before resolving anything.
2. Resolve by the table below. Where it says take theirs, take the **whole file**, then re-apply the
   fork's names and links; `git checkout --theirs` discards fork edits living outside the conflict
   hunks, which is right for prose and wrong for a file we actively maintain.
3. Watch the clean merges, not just the conflicts. Upstream deleting a file we depend on produces no
   conflict marker at all, and rename detection can land an upstream edit on a fork file of another
   name.
4. Run the checks: `claude plugin validate . --strict`, `npm run check-plugin-version`,
   `npm run check-frontmatter`, `npx changeset status`, `bash tests/link-skills.sh`.
5. Update this file in the same pass, including the sync commit above, and carry out **Pending
   reverts**. A divergence that is not written down here is one the next sync resolves back toward
   upstream by accident.

Two house rules that are upstream's and ours: no em-dashes anywhere in prose, and skill descriptions
in `SKILL.md` frontmatter are quoted YAML scalars when they contain a colon.

| Path | At a conflict | See |
| --- | --- | --- |
| `skills/engineering/{implement,code-review,tdd,to-tickets,resolving-merge-conflicts}/**`, `skills/productivity/{handoff,grilling}/**` | hand-merge | Behaviour changed on upstream skills; Fork-only skills |
| `skills/engineering/to-spec/SKILL.md` | hand-merge | Spec lifecycle; Records, titles and review precedence |
| `skills/engineering/domain-modeling/**`, `skills/engineering/setup-repo-skills/domain.md` | hand-merge | KNOWLEDGE.md; Records, titles and review precedence; Plan docs and record travel |
| `skills/engineering/{grill-with-context,triage,improve-codebase-architecture,implement-spec,wayfinder}/**` | hand-merge | Renamed skills; Plan docs and record travel |
| `skills/engineering/ask-author/**` | hand-merge | Renamed skills |
| `skills/engineering/setup-matt-pocock-skills/**`, wherever rename detection lands it | port by hand into `setup-repo-skills`, or drop | Fork-only skills |
| Fork-only paths: fork-only skills (except `setup-repo-skills/domain.md`) and their docs pages, fork ADRs (1003 onward), the fork's unreleased changesets, `.claude/settings.json`, `tests/**`, `FORK.md` | take ours | Fork-only skills; Repo furniture |
| `skills/**` (all other upstream skills) | take theirs | Renamed skills |
| `skills/*/README.md` | hand-merge | Repo furniture |
| `docs/**` (pages of skills whose behaviour diverges) | hand-merge | Repo furniture |
| `docs/**` (all other upstream pages) | take theirs | Repo furniture |
| `README.md`, `CLAUDE.md`, `GLOSSARY.md`, `.agents/writing-docs.md` | hand-merge | Repo furniture |
| Upstream's repo governance: `SCOPE.md`, `CONTRIBUTING.md`, `.github/ISSUE_TEMPLATE/*`, `.github/workflows/{needs-info,triage-label}.yml`, `docs/agents/triage-labels.md` | keep deleted | Repo furniture |
| Upstream's `.agents/adr/*`, `.out-of-scope/*`, `.agents/install-block.md`, and `.changeset/*.md` | take theirs | Repo furniture |
| `.claude-plugin/*.json`, `package.json`, `package-lock.json`, `.changeset/config.json` | hand-merge | Repo furniture |
| `scripts/link-skills.sh`, `scripts/collect-skills.sh`, `.gitignore` | take ours | Repo furniture |

## Divergences

### Renamed skills

Renames conflict on every upstream edit to the renamed file and on every cross-reference to it. At a
conflict anywhere, re-apply the fork names; imported `CHANGELOG.md` and `.changeset/` entries keep
the historical names.

- **`ask-author`** (upstream: `ask-matt`) *(identity)*. Author-neutral name for the router. Keep the
  fork's skills in its map, and its routes (see Plan docs and record travel).
- **`grill-with-context`** (upstream: `grill-with-docs`) *(identity)*. A naming preference, kept by
  choice at the `fe3b143` sync. Its body diverges too: see Plan docs and record travel.

### Behaviour changed on upstream skills

Upstream shipped each of these at the last sync. Keep the fork's behaviour at a hand-merge, and take
upstream's edits to the parts it does not touch.

- **`implement`** *(function)*. A full procedure where upstream has a short outline: one explicit
  work item, executed autonomously, leaving the reviewed changes uncommitted where upstream commits.
  It is **model-invoked** where upstream is user-invoked, because a user-invoked skill is unreachable
  from any orchestrating skill. Upstream's later commit-before-review (`fe3b143`) is left out:
  `to-done` relies on the uncommitted handoff to `/commit`. Its step 1 is the one home of how comments
  amend an issue or spec, a recorded user decision included; `resolving-merge-conflicts`,
  `open-pr` and `to-done`'s reviewer point to it. Also carries the Records work below.
- **`code-review`** *(function)*. Reviews the complete working tree since a fixed point, where
  upstream reviews the diff; a spec source the caller supplies wins over discovery. Reports each
  finding as a `writing-findings` item, numbered across both axes. Also carries the
  Records work below.
- **`tdd`** *(function)*. Treats a seam the work source or caller names as agreed, where upstream
  confirms every seam with the user; this is what lets `implement` run autonomously.
- **`to-tickets`** *(correctness)*. Writes **Blocked by** in the body only where the tracker has no
  native blocking link, where upstream always writes it. Also carries the spec lifecycle and the
  Records work below.
- **`resolving-merge-conflicts`** *(function)*. Upstream deleted it (`daa01d8`); the fork keeps the
  skill, its live docs page, and its README, `plugin.json`, and `ask-author` entries. `merge` depends
  on it. It reports in `writing-findings`' format, and takes its comment rules from `implement`'s
  step 1.
- **`handoff`** *(function)*. Writes to `.handoffs/` in the repo, where upstream writes to the OS temp
  directory, so a handoff survives a reboot.
- **`grilling`** *(function)*. Calls `practical-design` before the first round. Keep that one line, and
  take upstream's text for the rest.

### Fork-only skills

`commit`, `open-pr`, `merge`, `cross-check`, `setup-claude-code`, `write-a-skill`, `bootstrap-glossary`,
`setup-repo-skills`, `summarize`, `practical-design`, and `writing-findings` in the promoted buckets;
`to-done` and the `kb-*` family in `in-progress/`. Upstream has none of them, so they conflict only
where rename detection pairs one of their files with an upstream file; otherwise what can break is a
dependency on an upstream file:

- **`setup-repo-skills`** *(function)* supersedes upstream's `setup-matt-pocock-skills`, ported as of
  the last sync. Rename detection pairs some of upstream's files of that skill with
  `setup-repo-skills`' files (`agents/openai.yaml`, `issue-tracker-gitlab.md`,
  `issue-tracker-local.md`); the rest arrive as modify/delete conflicts. Port each upstream edit by
  hand, except these, left out on purpose:
  - the section that decides single- versus multi-context layout (`bootstrap-glossary` owns it, per
    ADR-1004);
  - `gh api --method POST` commands, which stay `gh issue` flags because `setup-claude-code`'s hook
    denies the former;
  - from the `fe3b143` sync: the offer to `git mv` a legacy `CONTEXT.md`, stopping setup when a
    GitHub or GitLab repo has no remote, and the REST listing of external PRs.
- **`write-a-skill`** *(function)* uses `writing-for-agents`' terms and defers to its two files. When
  upstream renames those terms or files, follow.
- **`bootstrap-glossary`** *(function)* links the formats in `domain-modeling/`. When upstream moves or
  renames them, repoint.
- **`writing-findings`** *(function)* is the report format `implement`, `code-review`, and
  `resolving-merge-conflicts` load through the Skill tool, as `cross-check`, `to-done`, and `merge` do.
  Upstream's `implement` and `code-review` do not, so a hand-merge keeps those calls and their
  findings groups.
- **`practical-design`** *(function)* is loaded through the Skill tool by `grilling`, an upstream skill,
  and by `cross-check`. A hand-merge of `grilling` keeps that call.
- **`to-done`** *(function)* depends on `implement`'s findings groups, `done` and `stopped` statuses, blocker kinds and comment rules
  (step 1), on `open-pr`'s `head=`, `base=`, `tracker=` and `spec=` arguments and on its skipping the
  push when the branch already matches `origin/<branch>`, on `cross-check`'s report header (its reviewer
  copies it, and its loop hands a PR over only on an approved verdict), on the runtime dependencies in
  `package.json`, on `setup-claude-code`'s `profiles.json` and hook script (its phase sessions'
  policy), and on `scripts/collect-skills.sh`.
- **`merge`** *(function)* depends on `resolving-merge-conflicts` and `writing-findings`.
- **`open-pr`** *(function)* keeps its own PR body format. Upstream's model-invoked `pr` is imported
  unchanged and may load alongside it; `open-pr`'s format governs the PRs it opens. It
  takes how comments amend the spec from `implement`'s step 1.

The in-progress skills ship no docs page and no manifest entry, so they appear only in
`skills/in-progress/README.md`.

### Spec lifecycle

Fork-only and cross-cutting, *(function)*. A lifecycle slug is the label `spec:<slug>`: it
groups a queue of tickets, under their parent spec (marked `kind:spec`) when one exists, and
`open-pr <slug>` finds the spec and the tickets by it. Keep at a conflict:

- `to-spec`: the source and slug arguments, and the publication step: the `kind:spec` marker in place of a
  triage-state label, the slug uniqueness check across open and closed parents, and label creation.
- `to-tickets`: resolving the slug, then the parent spec, then the source (a parent spec is the
  source, and any other source argument stops), label creation at publication, the labels on
  each ticket, the story-coverage check, and the acceptance-criteria rules.

The `gh` commands live in the **Spec lifecycle operations** section of
`setup-repo-skills/issue-tracker-github.md`, so `to-spec` and `to-tickets` stay tracker-agnostic.

### KNOWLEDGE.md

Upstream has no knowledge-base file. This fork's `KNOWLEDGE.md` holds durable learned facts, apart
from the glossary and ADRs. *(function)*. Keep at a conflict:

- `domain-modeling/SKILL.md`: the four `KNOWLEDGE.md` lines in the tree diagrams.
- `domain-modeling/GLOSSARY-FORMAT.md`: the "Domain language only" rule, and the root `GLOSSARY.md`
  line in the multi-context section.
- `setup-repo-skills/domain.md`: the `## What goes where` section. It is built around the fork's
  arrival-site test, so a hand-merge rebuilds the section rather than lifting a block out of it. It
  tells the kinds apart and leaves their homes to the agent guide's **Where things go** table in
  `setup-repo-skills/SKILL.md`, so don't list homes here again.

### Records, titles and review precedence

Fork-only and cross-cutting, *(function)*. Agents wrote implementation detail into ADRs, code
identifiers into titles, and declined review findings because a ticket named an incidental detail.
Keep at a conflict:

- `domain-modeling/ADR-FORMAT.md`: `## What belongs`, `## Editing an ADR`, no Status field, the
  reversal test in Consequences, and `## Numbering`'s rule that a deleted ADR's number is never
  reused. Upstream's `## When a decision changes` (`8755a4c`) lets the code drive a new ADR and
  contradicts `## Editing an ADR`, so it is left out.
- `setup-repo-skills/domain.md`: the records definition, the cache test scoped to descriptions, and
  the identifier rule under `## Glossary`.
- `domain-modeling/RECORDS-FORMAT.md`: the entry format every `## Records` section uses, including
  the base commit an amending or removing entry names.
- `to-spec`: the `## Records` section, the reason line in Implementation Decisions, and the title
  line.
- `to-tickets`: `## Records` in both templates and its assignment rule, the title line, and the
  reason line in the acceptance-criteria rules.
- `implement`: filing Records and the base-commit check, `## Precedence and stopping`, the prose re-read, and the report's
  findings groups from `writing-findings`.
- `code-review`: the per-kind standards, loaded through the Skill tool, and the Spec axis's records and
  departures checks.

The title line, one sentence starting "A title names the outcome", is byte-identical in `commit`,
`open-pr`, `to-spec`, and `to-tickets`. An edit to it is an edit to all four.

### Plan docs and record travel

Fork-only and cross-cutting, *(function)*. Every planning output is durable, and record changes land
with the code that implements them, never uncommitted in the checkout a session ran in. Keep at a
conflict:

- `grill-with-context`: its whole body: the slug argument (derived from the topic when absent), and the
  plan doc, written every round and resumed from.
- `domain-modeling/SKILL.md`: "Record each change as it settles" (the Records of the output the caller
  names, else a plan doc; only a session whose output is the record writes it directly), in place of
  upstream's inline `GLOSSARY.md` updates. `domain-modeling/PLAN-FORMAT.md`, the plan doc's directory
  and format, is fork-only.
- `to-spec`: reading an issue source with its comments and the issues it links as holding decisions, and
  carrying the source's parked points into Out of Scope.
- `wayfinder`: the resolution comment as the session's output, with its `## Records`.
- `implement-spec`: implementers run `implement`, where upstream's run `tdd`, and commit only on `done`;
  a `stopped` ticket ends the run (step 4).
- `ask-author`: the artifact handoff that lets a session end between grill, spec, and tickets; the
  plan doc to `/to-tickets` route; `implement-spec` running `implement`.
- `triage`: record changes going to the agent brief's `## Records` (step 4 and `AGENT-BRIEF.md`).
- `improve-codebase-architecture`: the plan doc as the grilling loop's output, and "Record the term".

### Repo furniture

- **Bucket `README.md`s** *(identity, function)*. Keep the fork-only entries, the fork names, the
  descriptions of skills whose behaviour diverges, and `in-progress/`'s install line pointing at this
  fork.
- **Docs pages** *(correctness)*. Sibling and router links point at this repo's GitHub URLs instead
  of `aihero.dev/skills-<name>`. Rules and template in `.agents/writing-docs.md`. Three kinds:
  - **Fork-only skills' pages** *(function)*. Upstream has none; keep ours.
  - **Pages of skills whose behaviour diverges** *(function)*: `ask-author`, `implement`,
    `code-review`, `tdd`, `to-spec`, `to-tickets`, `resolving-merge-conflicts`, `handoff`,
    `domain-modeling`, `grill-with-context`, `triage`, `improve-codebase-architecture`,
    `implement-spec`, `wayfinder`, and the `grill-me`, `grilling`, and `wait-what` pages' lines on
    `grill-with-context`, and the `grilling` page's lines on `practical-design`. Keep what documents
    the fork's behaviour, and take upstream's page for the rest.
  - **Every other page** is upstream's. Take theirs, then repoint links and names.
- **`.agents/writing-docs.md`** *(correctness)*. Keep the link rule targeting this repo and the
  examples naming fork skills.
- **`CLAUDE.md`** *(correctness, function)*. Keep the `ask-author` route, the dropped `aihero.dev`
  published-URL sentence, the fork's install sentence, and the two rules appended at its end.
  Upstream's `## Agent skills` section is left out.
- **`GLOSSARY.md`** *(function)*. Keep the fork's terms the skills rely on.
- **`README.md`** *(identity, function)*. Keep the fork's identity and its install and setup
  sections; upstream's managed-install routes (Codex, Copilot, VS Code, Gemini) are not adopted.
- **Upstream's repo governance** *(correctness)*. `SCOPE.md`, `CONTRIBUTING.md`, the issue forms,
  and the `needs-info` and `triage-label` workflows send readers to upstream's tracker and would act
  on this fork's issues, so they stay deleted. `.github/workflows/check.yml` is kept.
- **Fork metadata** *(identity)*. `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`,
  `package.json`, and `.changeset/config.json`'s changelog repo carry the name `ai-agent-skills` and
  this repo's URL; the release version tracks upstream's numbering. Keep those, and `to-done`'s
  runtime dependencies in `package.json` and its lockfile *(function)*.
- **`.changeset/*.md`** *(identity)*. Rename the package key on every incoming changeset from
  `mattpocock-skills` to `ai-agent-skills`, or `changeset status` fails. Follow upstream's delete of
  a released changeset.
- **`.agents/adr/` and `.out-of-scope/`** *(correctness)*. Re-apply the fork's skill names in ADR 0001
  and the out-of-scope notes, and point `new-skills.md`'s `SCOPE.md` link at upstream's copy. ADRs
  from 1003 up are fork-only, so upstream's never clash; 1003 to 1006 were 0003 to 0006 until the
  `fe3b143` sync, so older commits, PRs, and changesets cite the old numbers.
- **`scripts/link-skills.sh`** *(function)*. Upstream's base, including its `misc/` exclusion, with
  fork enhancements that sit outside the conflict hunks, so taking theirs drops them silently. Tested by `tests/link-skills.sh`. It collects skills through the fork-only `scripts/collect-skills.sh`, which `to-done`'s snapshot shares.
- **`.gitignore`** *(function)*. A superset of upstream's; each line that goes missing starts
  committing generated files silently.
- **`.claude/settings.json`** and **`tests/`** *(function)*. Fork-only; upstream has neither.

Two upstream files are kept as upstream has them, though they do not describe this fork:
`.agents/install-block.md` (upstream's marketplace and install route; install wording lives in
`README.md`, so rewrite or delete it before citing it) and `CHANGELOG.md` (released versions, most
of them upstream's).

## Pending reverts

Divergences that fail the premises: they cost a conflict and earn nothing. Carry each out at the
next merge by taking upstream's version (re-applying fork names and links), then delete its line.

None.
