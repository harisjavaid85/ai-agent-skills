---
name: grill-with-context
description: A relentless interview that sharpens a plan or design against the repo's domain model, keeping its decisions and record changes in a plan doc a later session can resume.
disable-model-invocation: true
---

Invoke as `/grill-with-context [slug=<slug>] <topic>`. The slug names the plan doc, and is the slug `to-spec` and `to-tickets` take, so one name runs through plan doc, lifecycle label, and branch.

## Steps

1. **Load the interview.** Call the Skill tool twice, for "grilling" and "domain-modeling". They run the interview, and its output is a plan doc in domain-modeling's plan doc format (`PLAN-FORMAT.md`). Show each question's options with a concrete example (sample values, a before/after line), so the user can answer without recalling the code.

   **Complete when:** both skills are loaded.

2. **Open the plan doc.** Without a slug, derive one from the topic. If the plan doc exists, read it first: its Decisions are settled, and the interview continues from its Open list. A derived slug whose doc covers another topic gets a different name. Otherwise create the doc. Name its path in round 1.

   **Complete when:** the plan doc exists, round 1 names its path, and each round's questions come from its Open list.

3. **Record every round.** Update the plan doc as its format says.

   **Complete when:** the plan doc holds every answer given so far.

4. **Close.** The session is done when Open is empty and the user confirms a shared understanding. Point the user to `/to-spec <path> slug=<slug>`, or `/to-tickets <path> slug=<slug>` for work too small for a spec, with the plan doc's path filled in.

   **Complete when:** Open is empty and the user has confirmed.
