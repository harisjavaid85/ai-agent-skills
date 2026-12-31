---
"ai-agent-skills": minor
---

Reports say how they ended in one form: a heading with the skill's name, then `Status:` with one of a few fixed words and nothing behind them. Tools that match the old headings and words need updating.

| Skill | Heading | `Status:` |
| --- | --- | --- |
| `implement` | `## Implement report` | `done`, `stopped (<reason>)` |
| `merge` | `## Merge report` | `done`, `stopped (<step>: <reason>)` |
| `resolving-merge-conflicts` | `## Conflict resolution` | `done`, `stopped (<reason>)` |
| `cross-check` | `## Cross-check report` | `approved`, `not approved (<reason>)`, `unavailable (<reason>)` |

- When work goes on after a stopped report, it ends with a new report, so the last one is always true. An answer after a cross-check that started no new round has neither the heading nor a status.
- `merge` puts a run that the merge started and that stays failed under **Needs your decision**.
- `to-done`'s verdict comment takes the same form, and the loop finds its lines by name. A verdict in the old form is no approval, so a PR that has only such a one needs a full `review`.
