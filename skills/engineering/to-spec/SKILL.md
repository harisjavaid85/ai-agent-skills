---
name: to-spec
description: "Turn the current conversation, or a plan doc or issue, into a spec and publish it to the project issue tracker, optionally grouped under a lifecycle slug: no interview, just synthesis of what was already settled."
disable-model-invocation: true
---

This skill turns its source and your codebase understanding into a spec. Do NOT interview the user; just synthesize what the source settled.

The issue tracker and triage label vocabulary should have been provided to you. If not, tell the user to run `/setup-repo-skills`.

## Arguments

Invoke as `/to-spec [source] [slug=<slug>]`.

- No source: use the current conversation.
- An issue number, URL, or path (a plan doc, say): use that artifact as the source, read in full: its body, its comments, and the issues it links as holding its decisions (a wayfinder map's tickets).
- One bare kebab-case token: when the tracker config defines **Spec lifecycle operations**, the lifecycle slug, with the current conversation as the source; otherwise a source path or reference.
- `slug=<slug>`: the lifecycle slug, with or without a source.

The slug identifies the spec's lifecycle where the tracker config defines **Spec lifecycle operations**. Without a slug, the parent remains an ungrouped spec; on a tracker without lifecycle operations, a slug has no effect.

## Process

1. Explore the repo to understand the current state of the codebase, if you haven't already. Use the project's domain glossary vocabulary throughout the spec, and respect any ADRs in the area you're touching.

2. Sketch out the seams at which you're going to test the feature. Existing seams should be preferred to new ones. Use the highest seam possible. If new seams are needed, propose them at the highest point you can. The fewer seams across the codebase, the better - the ideal number is one.

Check with the user that these seams match their expectations.

3. Write the spec using the template below; when the source has record changes, call the Skill tool with "domain-modeling" for its Records format first. Then publish it to the project issue tracker. If the tracker config defines **Spec lifecycle operations**, follow its commands:

   - Ensure the fixed parent marker exists.
   - When a slug is supplied, run the uniqueness check; if the slug is already in use, stop and report the existing parent: creating and updating specs are separate operations. Otherwise create the lifecycle label idempotently.
   - Publish the parent with the marker and, when supplied, the lifecycle label.

   On a tracker without lifecycle operations, publish the parent using its configured convention.

   Title a slugged parent `Spec: <slug>`. Title any other parent by this rule: A title names the outcome in plain words a reader who hasn't seen the code would follow, calling an existing domain concept by its glossary name when the repo keeps one. Code identifiers go in the body; ~50 characters is a soft limit.

<spec-template>

## Problem Statement

The problem that the user is facing, from the user's perspective.

## Solution

The solution to the problem, from the user's perspective.

## User Stories

A LONG, numbered list of user stories. Each user story should be in the format of:

1. As an <actor>, I want a <feature>, so that <benefit>

<user-story-example>
1. As a mobile bank customer, I want to see balance on my accounts, so that I can make better informed decisions about my spending
</user-story-example>

This list of user stories should be extremely extensive and cover all aspects of the feature.

## Implementation Decisions

A list of implementation decisions that were made. This can include:

- The modules that will be built/modified
- The interfaces of those modules that will be modified
- Technical clarifications from the developer
- Architectural decisions
- Schema changes
- API contracts
- Specific interactions

A detail that deliberately departs from the repo's standards states its reason; without one, the implementer follows the standard.

Do NOT include specific file paths or code snippets. They may end up being outdated very quickly.

Exception: if a prototype produced a snippet that encodes a decision more precisely than prose can (state machine, reducer, schema, type shape), inline it within the relevant decision and note briefly that it came from a prototype. Trim to the decision-rich parts, not a working demo, just the important bits.

## Records

The source's record changes, in domain-modeling's Records format.

Omit this section when the spec changes no record.

## Testing Decisions

A list of testing decisions that were made. Include:

- A description of what makes a good test (only test external behavior, not implementation details)
- Which modules will be tested
- Prior art for the tests (i.e. similar types of tests in the codebase)

## Out of Scope

A description of the things that are out of scope for this spec, including every point the source parked.

## Further Notes

Any further notes about the feature.

</spec-template>
