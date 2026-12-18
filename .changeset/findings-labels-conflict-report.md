---
"ai-agent-skills": patch
---

`/writing-findings` groups now open with a bold label (`**Needs your decision (1):**`) in place of a `#` heading, so they survive in a commit message, where git drops `#` lines whenever an editor opens. `/implement`'s report gains a `### Findings` heading above them.

`/resolving-merge-conflicts` now reports in the `/writing-findings` format, and so do its commit records and `/merge`'s conflict report on the PR. A conflict nothing decides is a decision item with two options, keeping base or taking head's side, the one the intents favour recommended. One a statement settled, or one that kept both sides, is Fixed, and so is a conflict you approved or overrode, "per your decision". A conflict's title is its identity across runs. Tools that parse the old conflict-report labels (`Chosen by a governing statement:`, `Combined:`, the `Decided` suffix) need updating.
