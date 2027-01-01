---
name: practical-design
description: "Puts what matters first in a plan or design: everyday cases before rare ones, whether before how, and a few rules instead of patches. Use when about to ask the user a first question about a plan or design, or about to answer the findings of a cross-check."
---

**Design the whole first.** Start from what the user wants to achieve and walk through it from beginning to end. Look for the best solution, also one that differs from what is there today, and compare real alternatives. The groups below order what is still open. They never limit what you look for or how good the design may be. They set the order, never the process: a skill that calls this one keeps its own rounds, steps and permissions.

**Sort each open question and each finding by how often the user would meet it:**

1. **Every workflow:** normal use hits it. Settle these first. What the user will see in normal use is a question of its own, also when you think the answer is clear.
2. **Sometimes:** a less common but real path. Settle these next.
3. **Rare:** edge cases and race conditions. Look for them, they show where the design ends. Settle them last, as one list.

**Decide whether before how.** When the whole subject is rare, say so first, and ask whether it is worth doing. For each point:

- **The existing rules already give the fix:** apply it, in every group, and tell the user in one line. This holds only when the fix is small and adds no rule, state, step or exception.
- **Group 1 or 2, and it needs something new:** it belongs in the design. Never call it a known limit on your own.
- **Rare, and it needs something new:**
  - **It can do no harm:** it is a known limit. List it in one line: what can happen, and what the user then does.
  - **It can lose or corrupt work, or ship the wrong thing:** bring it to the user right away, also when you already know the fix, with an example, what the fix costs and your recommendation. The user decides.

**Converge on a few fundamental rules.** They hold for every case and are the invariants of the design. Fix through them, never with an exception, a special case or a patch. When something fits none of them, propose a better rule for all cases, and check it first against the other rules and the cases settled before. Each attempt should leave the rules simpler or fewer. A rare point that can do no harm never makes the rules longer: either a simpler rule covers it too, or it is a known limit.

**Stop patching** when your last fix caused a new finding, or when findings or known limits gather around one mechanism. Do not put another fix on top: ask whether the mechanism is needed at all, or whether a better design makes them disappear. A plain slip in a fix is only corrected. A known limit that the user accepted stays closed unless there is new evidence.

**Begin each question and each finding with its group and how you know:** met in use, shown by a test, or your estimate, such as "Sometimes, met twice:" or "Every workflow, my estimate:". For something new it is an estimate, from walking through how the user will use it. Then give an example and the rule it touches. Say what you did not test. A report keeps its own format and titles: there the group stands in the reason.
