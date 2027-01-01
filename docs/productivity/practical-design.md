## What it does

`practical-design` keeps a plan on what matters. It has the [agent](https://www.aihero.dev/ai-coding-dictionary/agent) design the whole first, and then sort each open question and each finding by how often you would meet it: in **every workflow**, **sometimes**, or **rarely**.

The groups decide what is settled first. The skill that calls this one keeps its own rounds, steps and permissions. The groups never limit what the agent looks for either, so edge cases are still hunted, and a rare one that can lose work or ship the wrong thing always comes to you.

## When to reach for it

Type `/practical-design`, or the agent reaches for it automatically when a task fits. You rarely type it: [grilling](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/productivity/grilling.md) calls it before its first round, and [cross-check](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/productivity/cross-check.md) before the agent answers the findings.

Reach for it yourself when a planning talk drifts into corner cases, or when one fix keeps causing the next finding. For the interview itself, use [grilling](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/productivity/grilling.md) instead.

## What happens to a point

| The point | What the agent does |
| --- | --- |
| The existing rules already give a small fix | applies it, and tells you in one line |
| You meet it in every workflow or sometimes, and it needs something new | makes it part of the design |
| It is rare, can do no harm, and it needs something new | lists it as a **known limit**: what can happen, and what you then do |
| It is rare, can lose work or ship the wrong thing, and it needs something new | brings it to you with an example, the cost of the fix and a recommendation |

The design converges on a few rules that hold for every case. When the last fix caused a new finding, the agent stops patching and asks whether the mechanism is needed at all.

## Common questions

**Does it make the agent look at fewer edge cases?**
No. It looks for them and settles them last, as one list. What changes is that a harmless one no longer adds a rule to the design.

**Does the Reviewer of a cross-check sort too?**
No, it is not asked to. Only the agent that answers the findings sorts them. A finding it sets aside goes back to the Reviewer with facts, and the Reviewer decides whether it still blocks.

## It's working if

- The first questions are about what you will see in normal use.
- Each question says which group it is in and how the agent knows, such as "Sometimes, met twice:".
- Rare cases come at the end as one short list, not one by one between the others.
- The rules of the plan get fewer or simpler from round to round.

## Where it fits

A shared reference underneath other skills, like [writing-findings](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/writing-findings.md), which says how a finding is reported where this one says what is done about it. [ask-author](https://github.com/harisjavaid85/ai-agent-skills/blob/main/docs/engineering/ask-author.md) routes the wider system.
