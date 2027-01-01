## What it does

`grill-with-context` interviews you about a plan or design until you and the [agent](https://www.aihero.dev/ai-coding-dictionary/agent) share one understanding of it, and writes every answer into a plan doc in your repo while it does. It is the same interview [grill-me](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/productivity/grill-me.md) runs (a round of questions, then wait, then the next round), pointed at a codebase.

It is **[stateful](https://www.aihero.dev/ai-coding-dictionary/stateful)**. Every other grilling skill leaves the [session](https://www.aihero.dev/ai-coding-dictionary/session) in your head; this one leaves a **plan doc**, `.plans/<slug>.md` in your repo, updated after every round of answers, before the next round is asked. Nothing you settle lives only in the conversation, and a later session resumes from the doc. It never edits `GLOSSARY.md` or the ADRs: their changes wait in the plan doc, written out in full, until [implement](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/implement.md) files them with the code they govern.

## When to reach for it

You invoke this by typing `/grill-with-context`, and the agent won't reach for it on its own.

Reach for it at the start of a change, in a repo, when the plan is still fuzzy and the words for the thing are not settled yet. It is the single-session tool. Which grilling skill you want depends on what is in front of you:

| What you have | Reach for |
| --- | --- |
| You aren't working in a working directory at all | [grill-me](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/productivity/grill-me.md) |
| A repo, and a change you can settle in one session | `grill-with-context` |
| An effort too big to hold in one session (a greenfield build, a large feature) | [wayfinder](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/wayfinder.md) |
| A repo with no domain docs at all, and no particular feature in mind | [bootstrap-glossary](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/bootstrap-glossary.md) for the glossary; `grill-with-context`, aimed at the repo, for the rest |
| A decision blocked on knowledge in someone else's head | [to-questionnaire](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/productivity/to-questionnaire.md) |

The wayfinder split comes down to session count: `/grill-with-context` for single-session planning, `/wayfinder` for multi-session planning.

## Prerequisites

The skill writes one file into your repo: the plan doc. It goes in `.plans/` at the repo root. Pass the slug as `/grill-with-context slug=<slug> <topic>`, or leave it out and the skill derives one from the topic; the first round names the doc's path. The same slug later names the lifecycle label and branch, through [to-spec](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/to-spec.md) and [to-tickets](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/to-tickets.md). It reads `GLOSSARY.md` (or the per-context glossaries a `GLOSSARY-MAP.md` points at) and `docs/adr/` where they exist, and needs neither.

It also needs three other skills present, because its own `SKILL.md` only opens or resumes the plan doc and delegates the rest. [grilling](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/productivity/grilling.md) supplies the interview, [practical-design](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/productivity/practical-design.md) the order of its questions, and [domain-modeling](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/domain-modeling.md) supplies the term-challenging, the records, and the plan doc's format. Installing `grill-with-context` alone gets you a skill that does not work.

## The paper trail

Every answer lands in one of the plan doc's sections.

| What resolved | Where it lands |
| --- | --- |
| A decision, stated precisely enough to build from | **Decisions** |
| A term (the project's own word for a thing), or a decision that is hard to reverse, surprising without context, and a real trade-off | **Records**: the glossary entry or ADR, written out in full |
| A point raised and deliberately left out of this plan | **Parked**, with why; to-spec carries it into the spec's Out of Scope |
| Anything still phrased with "e.g.", "or" or "TBD" | **Open**, the next round's questions |

The session is done when Open is empty and you confirm a shared understanding. Stop earlier and a later `/grill-with-context slug=<slug>` reads the doc, treats its Decisions as settled, and picks up from Open.

A glossary entry is only a glossary entry: no implementation details, no [spec](https://www.aihero.dev/ai-coding-dictionary/spec), no scratch notes. An ADR needs all three conditions at once, so most decisions do not qualify and most sessions record none. Nothing is lost by that: Decisions holds everything else you agreed.

The glossary is the lasting output. This skill builds domain language: the project's own words, agreed once, so you, the agent and your colleagues do not have to work them out again. Not everyone agrees that this improves agent performance. The strongest objection is that a term and its plain-English expansion get the same result from the [model](https://www.aihero.dev/ai-coding-dictionary/model), and that the vocabulary mainly shortens communication between the humans who share it. On that view the glossary is still valuable, but the value goes to the humans.

## Common questions

**Should I use this or `/wayfinder`?**
Scope decides it. Use this for anything you can settle in one session; use [wayfinder](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/wayfinder.md) when the effort is too big to hold in one, and it charts the work as a map of decision [tickets](https://www.aihero.dev/ai-coding-dictionary/ticket) first. Wayfinder is slower and denser, and reaching for it on a well-scoped feature is the common mistake. It does not replace this skill, and it can start a grilling session for the parts of the map that suit one.

**It ran, but no `GLOSSARY.md` and no ADRs appeared.**
That is by design: a record never describes code that does not exist yet, so each change waits in the plan doc's Records for [implement](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/implement.md) to file with the code. An empty Records section has its own cause: ADRs need all three gates, and a change with no new vocabulary has no term to record. One thing still worth checking: when the skill runs inside another orchestration layer (a spec-driven-development wrapper, a multi-agent framework, a rule that invokes it as a step in someone else's pipeline), users have reported the file-writing half silently not happening while the interview still runs. If you are in that setup, check that the plan doc grows each round.

**It asked everything at once, with no recommendations, and never mentioned `GLOSSARY.md`.**
That is the skill failing to load the skills it depends on. The interview itself lives in them, so an agent that does not pick up [grilling](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/productivity/grilling.md) and [domain-modeling](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/domain-modeling.md) guesses at what grilling means, and you get every question at once with no structure. Partial loading is more confusing. `grilling` loads, `domain-modeling` does not, and you get a good interview that never challenges a term and records nothing. How often it happens depends on the model and the [effort](https://www.aihero.dev/ai-coding-dictionary/effort) level, and it is the most reported problem with this skill. If you suspect it, ask the agent directly which skills it loaded.

**Where did all my other decisions go?**
Into the plan doc's Decisions, round by round. This used to be the most serious complaint about the skill: answers that earned neither a glossary entry nor an ADR lived only in the conversation, and later steps softened precise answers (ordering guarantees, negative requirements, numeric defaults) into weaker prose. A decision now has to be precise enough to build from before it leaves Open, and [to-spec](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/to-spec.md) builds from the doc, not from memory. Still re-read the spec against the plan doc rather than assuming it captured everything.

**Can I point it at an existing repo that has no docs at all?**
Yes. For the glossary alone, [bootstrap-glossary](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/bootstrap-glossary.md) is the dedicated pass and writes `GLOSSARY.md` directly. For a codebase with no ADRs, no domain language and no design principles, invoke this skill and say "help me document my repo": its records wait in the plan doc like any others, and `/implement <path>` files them. Users often pair it with [improve-codebase-architecture](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/improve-codebase-architecture.md) for building or repairing a `GLOSSARY.md`. Expect to steer it. It reads code and asks you about what it finds, and you decide which of the words already in the codebase are the right ones.

**What should I do when the session ends?**
The skill closes by pointing you on. In the main flow the answer is `/to-spec <path> slug=<slug>` with the plan doc's path, in this conversation or a fresh one, since the doc carries everything. For work too small for a spec, `/to-tickets <path> slug=<slug>` cuts tickets straight from it. If the change is small enough to build immediately, `/implement <path>` instead.

**Why is it called that?**
Nobody is happy with the name. There is an open suggestion to rename it `grill-domain-model`, which describes the behaviour more accurately. Nothing has moved on it. If a rename ever lands, the docs page moves with it and the URL changes.

## It's working if

- The plan doc changes after every round: Decisions grow, and Open is replaced by the next questions.
- A new session with the same slug starts at the first open question, not at the beginning.
- An answer you hedged ("e.g.", "or", "TBD") stays in Open instead of becoming a decision.
- Glossary entries in Records read as pure vocabulary (your project's words with tight definitions), with no implementation detail or spec-like prose.
- `GLOSSARY.md` and `docs/adr/` stay untouched until the records are filed with the code.
- Questions the codebase can answer get answered by reading the codebase, not asked of you.
- You get few or no ADR records, and the ones you get are decisions you would be annoyed to have to argue again.
- It challenges a word you used because your existing glossary defines it differently.

## Where it fits

`grill-with-context` is the head of the main build chain:

```txt
grill-with-context → to-spec → to-tickets → implement → code-review → retro
```

It comes before anything is written down as a spec. Its plan doc is the source [to-spec](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/to-spec.md) then synthesises without interviewing you again. Its close neighbours are [grill-me](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/productivity/grill-me.md), the same interview with no repo and no files, and [domain-modeling](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/domain-modeling.md), the glossary-and-ADR discipline it drives; both use the [grilling](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/productivity/grilling.md) primitive for the interview. Upstream of it, [wayfinder](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/wayfinder.md) charts efforts too large for one session and can hand parts of the map back down to it. When you're unsure which skill or flow fits, [ask-author](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/ask-author.md) routes you.
