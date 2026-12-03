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
Last synced at upstream `885e2ca` (merge `b85fa61`): this file describes the fork against that
commit, and `git diff 885e2ca main` is the fork's side of the next merge.

1. `git fetch upstream`, then merge `upstream/main` on a throwaway branch first. The conflict list is
   the survey; read it before resolving anything.
2. Resolve by the table below. Where it says take theirs, take the **whole file**, then re-apply the
   fork's names and links; `git checkout --theirs` discards fork edits living outside the conflict
   hunks, which is right for prose and wrong for a file we actively maintain.
3. Watch the clean merges, not just the conflicts. Upstream deleting a file we depend on produces no
   conflict marker at all, and rename detection can land an upstream edit on a fork file of another
   name.
4. Run the checks: `claude plugin validate . --strict`, `npm run check-plugin-version`,
   `npx changeset status`, `bash tests/link-skills.sh`.
5. Update this file in the same pass, including the sync commit above, and carry out **Pending
   reverts**. A divergence that is not written down here is one the next sync resolves back toward
   upstream by accident.

Two house rules that are upstream's and ours: no em-dashes anywhere in prose, and skill descriptions
in `SKILL.md` frontmatter are quoted YAML scalars when they contain a colon.

| Path | At a conflict | See |
| --- | --- | --- |
| `skills/engineering/{implement,code-review,tdd,to-tickets,resolving-merge-conflicts}/**`, `skills/productivity/handoff/**` | hand-merge | Behaviour changed on upstream skills |
| `skills/engineering/to-spec/SKILL.md` | hand-merge | Spec lifecycle; Records, titles and review precedence |
| `skills/engineering/domain-modeling/**`, `skills/engineering/setup-repo-skills/domain.md` | hand-merge | KNOWLEDGE.md; Records, titles and review precedence |
| `skills/engineering/ask-author/**` | hand-merge | Renamed skills |
| `skills/engineering/setup-matt-pocock-skills/**`, wherever rename detection lands it | port by hand into `setup-repo-skills`, or drop | Fork-only skills |
| Fork-only paths: fork-only skills (except `setup-repo-skills/domain.md`) and their docs pages, fork ADRs (1003 onward), the fork's unreleased changesets, `.claude/settings.json`, `tests/**`, `FORK.md` | take ours | Fork-only skills; Repo furniture |
| `skills/**` (all other upstream skills) | take theirs | Renamed skills |
| `skills/*/README.md` | hand-merge | Repo furniture |
| `docs/**` (pages of skills whose behaviour diverges) | hand-merge | Repo furniture |
| `docs/**` (all other upstream pages) | take theirs | Repo furniture |
| `README.md`, `CLAUDE.md`, `CONTEXT.md`, `.agents/writing-docs.md` | hand-merge | Repo furniture |
| Upstream's `.agents/adr/*`, `.out-of-scope/*`, `.agents/install-block.md`, and `.changeset/*.md` | take theirs | Repo furniture |
| `.claude-plugin/*.json`, `package.json`, `package-lock.json`, `.changeset/config.json` | hand-merge | Repo furniture |
| `scripts/link-skills.sh`, `.gitignore` | take ours | Repo furniture |

## Divergences

### Renamed skills

Renames conflict on every upstream edit to the renamed file and on every cross-reference to it. At a
conflict anywhere, re-apply the fork names; imported `CHANGELOG.md` and `.changeset/` entries keep
the historical names.

- **`ask-author`** (upstream: `ask-matt`) *(identity)*. Author-neutral name for the router. Keep the
  fork's skills in its map.
- **`grill-with-context`** (upstream: `grill-with-docs`) *(identity)*. The body is upstream's. A
  naming preference rather than a necessity, so the weaker of the two renames.

### Behaviour changed on upstream skills

Upstream shipped each of these at the last sync. Keep the fork's behaviour at a hand-merge, and take
upstream's edits to the parts it does not touch.

- **`implement`** *(function)*. A full procedure where upstream has a short outline: one explicit
  work item, executed autonomously, leaving the reviewed changes uncommitted where upstream commits.
  It is **model-invoked** where upstream is user-invoked, because a user-invoked skill is unreachable
  from any orchestrating skill. Also carries the Records work below.
- **`code-review`** *(function)*. Reviews the complete working tree since a fixed point, where
  upstream reviews the diff; a spec source the caller supplies wins over discovery. Also carries the
  Records work below.
- **`tdd`** *(function)*. Treats a seam the work source or caller names as agreed, where upstream
  confirms every seam with the user; this is what lets `implement` run autonomously.
- **`to-tickets`** *(correctness)*. Writes **Blocked by** in the body only where the tracker has no
  native blocking link, where upstream always writes it. Also carries the spec lifecycle and the
  Records work below.
- **`resolving-merge-conflicts`** *(function)*. A full procedure where upstream has a five-step
  outline. `merge` depends on it.
- **`handoff`** *(function)*. Writes to `.handoffs/` in the repo, where upstream writes to the OS temp
  directory, so a handoff survives a reboot.

### Fork-only skills

`commit`, `open-pr`, `cross-check`, `setup-claude-code`, `write-a-skill`, `bootstrap-glossary`,
`setup-repo-skills`, and `summarize` in the promoted buckets; `to-done`, `merge`, and the `kb-*`
family in `in-progress/`. Upstream has none of them, so they conflict only where rename detection
pairs one of their files with an upstream file; otherwise what can break is a dependency on an
upstream file:

- **`setup-repo-skills`** *(function)* supersedes upstream's `setup-matt-pocock-skills`, ported as of
  the last sync. Rename detection pairs upstream's files of that skill with fork files: its
  `agents/openai.yaml`, `issue-tracker-gitlab.md`, and `issue-tracker-local.md` with
  `setup-repo-skills`' files, and its `SKILL.md`, `domain.md`, and `triage-labels.md` with the
  deprecated copy. Wherever an upstream edit lands, port it to `setup-repo-skills` by hand, except two: its section that
  decides single- versus multi-context layout (`bootstrap-glossary` owns that, per ADR-1004), and its
  `gh api --method POST` wayfinding commands, which stay `gh issue` flags because `setup-claude-code`'s
  hook denies the former.
- **`write-a-skill`** *(function)* uses `writing-for-agents`' terms and defers to its two files. When
  upstream renames those terms or files, follow.
- **`bootstrap-glossary`** *(function)* links the formats in `domain-modeling/`. When upstream moves or
  renames them, repoint.
- **`to-done`** *(function)* depends on `implement`'s report sections and `BLOCKED` kinds, and on the
  runtime dependencies in `package.json`.
- **`merge`** *(function)* depends on `resolving-merge-conflicts`.

The in-progress skills ship no docs page and no manifest entry, so they appear only in
`skills/in-progress/README.md`.

### Spec lifecycle

Fork-only and cross-cutting, *(function)*. A parent spec carries `kind:spec` and an optional
lifecycle slug as the label `spec:<slug>`; tickets inherit the slug, and `open-pr <slug>` finds the
spec and its tickets by it. Keep at a conflict:

- `to-spec`: the slug argument, and the publication step: the `kind:spec` marker in place of a
  triage-state label, the slug uniqueness check across open and closed parents, and label creation.
- `to-tickets`: slug inheritance, the labels on each ticket, the story-coverage check, and the
  acceptance-criteria rules.

The `gh` commands live in the **Spec lifecycle operations** section of
`setup-repo-skills/issue-tracker-github.md`, so `to-spec` and `to-tickets` stay tracker-agnostic.

### KNOWLEDGE.md

Upstream has no knowledge-base file. This fork's `KNOWLEDGE.md` holds durable learned facts, apart
from the glossary and ADRs. *(function)*. Keep at a conflict:

- `domain-modeling/SKILL.md`: the four `KNOWLEDGE.md` lines in the tree diagrams.
- `domain-modeling/CONTEXT-FORMAT.md`: the "Domain language only" rule, and the root `CONTEXT.md`
  line in the multi-context section.
- `setup-repo-skills/domain.md`: the `## What goes where` section. It is built around the fork's
  arrival-site test, so a hand-merge rebuilds the section rather than lifting a block out of it.

### Records, titles and review precedence

Fork-only and cross-cutting, *(function)*. Agents wrote implementation detail into ADRs, code
identifiers into titles, and declined review findings because a ticket named an incidental detail.
Keep at a conflict:

- `domain-modeling/ADR-FORMAT.md`: `## What belongs`, `## Editing an ADR`, no Status field, the
  reversal test in Consequences, and `## Numbering`'s rule that a deleted ADR's number is never
  reused. Upstream's later `## When a decision changes` (8755a4c) lets the
  code drive a new ADR: keep the fork's section and take upstream's edits around it.
- `setup-repo-skills/domain.md`: the records definition, the cache test scoped to descriptions, and
  the identifier rule under `## Glossary`.
- `to-spec`: the `## Records` section, the reason line in Implementation Decisions, and the title
  line.
- `to-tickets`: `## Records` in both templates and its assignment rule, the title line, and the
  reason line in the acceptance-criteria rules.
- `implement`: filing Records, `## Precedence and stopping`, the prose re-read, and the report's
  **Routes set aside** and **Open questions for a human**.
- `code-review`: the per-kind standards and the Spec axis's records and departures checks.

The title line, one sentence starting "A title names the outcome", is byte-identical in `commit`,
`open-pr`, `to-spec`, and `to-tickets`. An edit to it is an edit to all four.

### Repo furniture

- **Bucket `README.md`s** *(identity, function)*. Keep the fork-only entries, the fork names, the
  descriptions of skills whose behaviour diverges, and `in-progress/`'s install line pointing at this
  fork.
- **Docs pages** *(correctness)*. Sibling and router links point at this repo's GitHub URLs instead
  of `aihero.dev/skills-<name>`. Rules and template in `.agents/writing-docs.md`. Three kinds:
  - **Fork-only skills' pages** *(function)*. Upstream has none; keep ours.
  - **Pages of skills whose behaviour diverges** *(function)*: `ask-author`, `implement`,
    `code-review`, `tdd`, `to-spec`, `to-tickets`, `resolving-merge-conflicts`, `handoff`, and
    `domain-modeling`. Keep what documents the fork's behaviour, and take upstream's page for the
    rest.
  - **Every other page** is upstream's. Take theirs, then repoint links and names.
- **`.agents/writing-docs.md`** *(correctness)*. Keep the link rule targeting this repo and the
  examples naming fork skills.
- **`CLAUDE.md`** *(correctness, function)*. Keep the `ask-author` route, the dropped `aihero.dev`
  published-URL sentence, and the two rules appended at its end.
- **`CONTEXT.md`** *(function)*. Keep the fork's terms the skills rely on.
- **`README.md`** *(identity, function)*. Keep the fork's identity and setup sections.
- **Fork metadata** *(identity)*. `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`,
  `package.json`, and `.changeset/config.json`'s changelog repo carry the name `ai-agent-skills` and
  this repo's URL; the release version tracks upstream's numbering. Keep those, and `to-done`'s
  runtime dependencies in `package.json` and its lockfile *(function)*.
- **`.changeset/*.md`** *(identity)*. Rename the package key on every incoming changeset from
  `mattpocock-skills` to `ai-agent-skills`, or `changeset status` fails. Follow upstream's delete of
  a released changeset.
- **`.agents/adr/` and `.out-of-scope/`** *(correctness)*. Re-apply `setup-repo-skills` in ADR 0001 and
  two out-of-scope notes. ADRs 1003 to 1006 are fork-only. They were 0003 to 0006 until the `fe3b143` sync; older commits, PRs, and changesets cite the old numbers. Fork ADRs number from 1003 up, so upstream's never clash.
- **`scripts/link-skills.sh`** *(function)*. Upstream's base with fork enhancements that sit outside
  the conflict hunks, so taking theirs drops them silently. Tested by `tests/link-skills.sh`.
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

- `docs/engineering/triage.md`, `docs/engineering/wayfinder.md`, and
  `docs/engineering/grill-with-context.md` (upstream's `grill-with-docs.md` under the fork name):
  fork-authored pages for skills whose behaviour does not diverge.
- `README.md`: the "Installation" heading renamed "Quickstart".
- `skills/engineering/README.md`: entries reordered, and reworded for skills whose behaviour does
  not diverge.
- `skills/productivity/README.md`: "The reusable loop behind…" added to the `grilling` line.
- The `handoff` and `grill-with-context` descriptions in `SKILL.md` frontmatter.
- `code-review`'s per-axis summary sentence, a punctuation-only rewrite.
- `skills/deprecated/setup-matt-pocock-skills/`: port any upstream edit that landed on it, then
  delete it (git keeps it) and take upstream's `skills/deprecated/README.md`.
