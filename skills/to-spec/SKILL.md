---
name: to-spec
description: Use when turning an already-discussed conversation and codebase understanding into a formal specification (saved to working memory or a GitHub issue) without conducting another interview.
descriptions:
  zh-Hans: 在已有充分讨论与代码库理解的基础上，无需再次访谈，直接将当前上下文提炼为正式规格说明（落盘到工作记忆或发布到 GitHub Issue）时使用。
---

# To Spec

Synthesize the current conversation context and codebase understanding into a complete specification. Do **not** re-interview the user; capture what has already been decided and surface only seam alignment before writing.

## Storage & Publishing Target

Default cleanly to local workspace storage with zero external setup required:
- **Default (local)**: Write to `.harness/working-memory/<feature-slug>/spec.md` via `gwh wm` or `gwh write` (or `docs/specs/<feature-slug>.md` if the user asks for a tracked doc).
- **Optional GitHub issue**: If the user asks to publish to GitHub and a GitHub remote is configured (`gwh run "gh auth status"` succeeds), create the issue via `gwh run "gh issue create ..."` and apply `ready-for-agent` if that label exists.

## Process

1. **Explore the codebase** (if not already inspected): Use `gwh glob`, `gwh grep`, and `gwh read` to verify current structure. Read `GLOSSARY.md` and relevant `docs/adr/` files so the spec uses canonical domain vocabulary and respects existing ADRs.
2. **Propose test seams**: Sketch the seams where the feature will be verified. Prefer existing seams over new ones, and pick the highest seam possible (ideally one seam across the codebase). Confirm with the user that these seams match their expectations.
3. **Write & persist the spec** using the template below.

```markdown
## Problem Statement

The problem the user is facing, from the user's perspective.

## Solution

The solution to the problem, from the user's perspective.

## User Stories

A thorough, numbered list of user stories covering every aspect of the feature:

1. As an <actor>, I want <feature>, so that <benefit>.

## Implementation Decisions

Decisions already agreed upon:
- Modules to build or modify and their public interfaces
- Technical clarifications and architectural choices
- Schema changes, API contracts, and key interactions

Avoid brittle file paths or full code snippets that go stale quickly.
Exception: if a prototype produced a compact decision-encoding artifact (state machine, reducer, schema, or type shape), inline only the decision-rich excerpt and note that it came from a prototype.

## Testing Decisions

- What makes a good test for this feature (test external behavior, not implementation details)
- Which modules and seams will be tested
- Prior art (similar tests already in the codebase)

## Out of Scope

Explicit boundaries of what this spec does not cover.

## Further Notes

Constraints, risks, or references.
```
