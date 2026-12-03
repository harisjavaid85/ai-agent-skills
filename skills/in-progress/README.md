# In Progress

Beta. These skills are public on purpose: try them and tell me what breaks. They're excluded from the plugin and the top-level README until they graduate to a stable bucket, they get no docs pages, and they can change or disappear without warning.

The plugin won't give you these. Install one directly:

```bash
npx skills@latest add harisjavaid85/ai-agent-skills --skill=<name>
```

- **[loop-me](./loop-me/SKILL.md)**: Grill yourself into implementable workflow specs over multiple sessions, using the current directory as a stateful workspace. User-invoked.
- **[writing-beats](./writing-beats/SKILL.md)**: Shape an article as a journey of beats, choose-your-own-adventure style. Pick a starting beat, write only that beat, then pivot to the next, until the article reaches a natural end.
- **[writing-fragments](./writing-fragments/SKILL.md)**: Grilling session that mines you for fragments (heterogeneous nuggets of writing) and appends them to a single document as raw material for a future article.
- **[writing-shape](./writing-shape/SKILL.md)**: Take a markdown file of raw material and shape it into an article paragraph by paragraph, arguing format choices at each step.
- **[claude-handoff](./claude-handoff/SKILL.md)**: Hand the current conversation off to a fresh background agent that picks up the work immediately, seeded with a handoff summary via `claude --bg`. User-invoked.
- **[setup-ts-deep-modules](./setup-ts-deep-modules/SKILL.md)**: Wire dependency-cruiser into a TypeScript repo so each package is a deep module: implementation hidden in subfolders, reachable only through its entry-point files, tests exercising it through those. User-invoked.
- **[to-done](./to-done/SKILL.md)**: Drain a spec's agent-ready tickets to a reviewed draft PR, implementing one ticket per fresh sandboxed container until the queue empties. User-invoked.
- **[merge](./merge/SKILL.md)**: Land a branch on a named base through its GitHub pull request: keep the head level with the base, resolving conflicts by intent and pausing for the ones that need your decision, wait for CI, merge with a merge commit, follow the runs the merge triggers, and delete the head when it is short-lived.
- **[kb-builder](./kb-builder/SKILL.md)**: Build or update a file-based knowledge base from named sources in one pass, producing cited topic notes, a grounding audit, and a repair of open markers. User-invoked.
- **[kb-ingest](./kb-ingest/SKILL.md)**: Ingest sources into a named file-based knowledge base: normalize each to Markdown and register it under a stable key.
- **[kb-integrate](./kb-integrate/SKILL.md)**: Fold a registered source's insights into a named file-based knowledge base as cited claims in its topic notes, and repair its open markers.
- **[kb-verify](./kb-verify/SKILL.md)**: Audit a named file-based knowledge base for grounding and reference integrity, marking gaps inline and recording the pass.
- **[kb-expert](./kb-expert/SKILL.md)**: Answer a question from a file-based knowledge base with cited claims, or summarize one of its registered sources.
- **[software-factory](./software-factory/SKILL.md)**: Shared language for designing a software factory: the tasks it runs and the services it plugs into. Call it alongside a grilling session. User-invoked.
- **[chief-of-staff](./chief-of-staff/SKILL.md)**: Delegate the work to fresh subagents and remember what it taught you in a dated wiki, so the next session picks up the thread. User-invoked.
- **[perfect-docs](./perfect-docs/SKILL.md)**: The target state for a library's docs site: quick starts, Learn, Guides and Reference, one home per fact, concepts in learning-graph order, every code example checked against the source, every export covered, rigorous cross-links and redirects.
