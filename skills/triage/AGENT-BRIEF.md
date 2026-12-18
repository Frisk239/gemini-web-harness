# Writing Agent Briefs

An **Agent Brief** is the authoritative contract attached to a `ready-for-agent` issue, PR, or local ticket. Original threads are background context; the brief defines what the implementing agent must deliver.

For an issue, it specifies what to build. For a PR, it specifies what remains to finish or fix on the existing diff.

## Core Principles

1. **Durability over precision**: Issues may wait days or weeks while files move or refactor.
   - **Do** name public interfaces, types, command contracts, and config shapes.
   - **Do NOT** hardcode brittle file paths or line numbers.
2. **Behavioral, not procedural**: Describe **what** must happen, not step-by-step edits.
   - Good: *"The `SkillConfig` type accepts an optional `schedule` field."*
   - Bad: *"Open `src/types/skill.ts` line 42 and add a field."*
3. **Testable acceptance criteria**: Every checkbox must be objectively verifiable.
   - Good: *"`gwh skills validate` exits 0 with zero errors on valid fixtures and non-zero when `name` mismatches directory."*
   - Bad: *"Validation should work properly."*
4. **Explicit out-of-scope boundaries**: Prevent gold-plating and accidental scope creep.

## Template

```markdown
## Agent Brief

**Category:** bug / enhancement
**Summary:** One-line description of the required outcome

**Current behavior:**
What happens today (broken behavior for bugs, status quo for enhancements, current diff state for PRs).

**Desired behavior:**
Exact expected behavior including edge cases and error handling.

**Key interfaces:**
- `TypeOrCommand`: contract change and invariants
- Config / output shape expectations

**Acceptance criteria:**
- [ ] Independently verifiable criterion 1
- [ ] Independently verifiable criterion 2
- [ ] Independently verifiable criterion 3

**Out of scope:**
- Explicit non-goal 1
- Explicit non-goal 2
```

## Quality Check Before Posting
Verify your draft avoids:
- Missing category or vague summary ("fix the bug")
- Raw line numbers or internal file-path instructions
- Untestable criteria ("works cleanly")
- Missing edge cases or missing out-of-scope section
