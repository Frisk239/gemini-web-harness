---
name: tdd
description: Use when implementing any new feature, bugfix, or behavior change test-first, or when the user mentions TDD, "red-green-refactor", or integration tests — before writing production code.
descriptions:
  zh-Hans: 在以测试驱动方式开发新功能、修复缺陷或变更行为前使用，强制执行先红后绿、公共接缝测试与最小实现循环。
---

# Test-Driven Development (TDD)

**Rigid skill** — follow strictly; do not rationalize away test-first discipline.

When exploring the codebase, read `GLOSSARY.md` (if present) via `gwh read` so test names and public APIs match canonical domain vocabulary, and respect relevant ADRs in `docs/adr/`.

## The Iron Law

```text
NO PRODUCTION CODE WITHOUT A FAILING TEST FIRST
```

Wrote production code before writing a failing test? **Delete it and start over.**
- Do not keep it "as reference"
- Do not "adapt" it while writing tests
- Do not peek at it — **delete means delete**

Exceptions require explicit user approval (e.g., throwaway prototypes, generated files, pure configuration).

## Seams: Where Tests Live

A **seam** is the public boundary where you observe behavior without reaching inside internals.
- **Test only at pre-agreed seams**: Before writing the first test, propose the public seams under test (with one line on what each catches and misses) and confirm them with the user.
- If the interface shape or module depth is unclear, consult `gwh skills inspect codebase-design`.
- See [tests.md](./tests.md) for good vs. bad test examples and [mocking.md](./mocking.md) for system-boundary mocking rules.

## The Vertical Red-Green Cycle

Work in **vertical tracer-bullet slices**: one seam, one failing test, one minimal implementation, then repeat. Never write all tests up front horizontally before implementing.

### 1. RED — Write One Minimal Failing Test
- Test one observable behavior through the public interface.
- Expected values must come from an independent source of truth (known literal, worked example, spec) — never recomputed with the same formula as the implementation.

### 2. Verify RED — Watch It Fail for the Right Reason (MANDATORY)
Run the targeted test via `gwh run` or `gwh checks` and confirm:
- The test actually **fails** (not a syntax/import/setup crash).
- The failure message matches the missing behavior (not a typo).
- If it passes immediately, you are testing existing behavior or a tautology — fix the test before writing production code.

### 3. GREEN — Minimal Code Only
Write the simplest code via `gwh edit` / `gwh write` to make the failing test pass. Do not add speculative options, extra branches, or unrequested abstractions.

### 4. Verify GREEN — Watch All Tests Pass (MANDATORY)
Run the test file (and affected suite) via `gwh run` / `gwh checks` and confirm:
- The new test passes.
- Existing tests stay green with clean output (no new warnings or errors).
- If a test fails, fix the production code, not the assertion (unless the spec itself changed).

### 5. REFACTOR — Clean Up While Green
Only after GREEN: remove duplication, clarify names, or extract internal helpers while keeping every test green. Larger structural cleanup belongs to the review stage (`gwh skills inspect code-review`).

## Anti-Patterns to Reject

- **Implementation-coupled tests**: Mocking internal collaborators, calling private methods, asserting call counts/order, or bypassing the public interface to query internal storage directly.
- **Tautological tests**: Recomputing the expected output with the same logic as the production code so the test can never disagree.
- **Horizontal slicing**: Writing an entire suite of speculative tests before building the first vertical slice.
- **Test-only hooks in production code**: Adding flags or methods solely to let tests poke internals.

## Rationalization Prevention

| Excuse | Reality |
| :--- | :--- |
| "Too simple to test first" | Simple code breaks; a failing test takes 30 seconds. |
| "I'll write tests right after" | Tests written after pass immediately and never prove they can catch a failure. |
| "I already tested it manually" | Ad-hoc manual checks aren't repeatable and miss edge cases on future edits. |
| "Deleting this draft code is wasteful" | Sunk cost fallacy. Keeping untested code is debt. Delete means delete. |
| "Keep it as reference while writing tests" | You will adapt it — that is test-after. Delete it cleanly. |
| "Hard to test means skip TDD" | Hard to test means the interface is coupled. Simplify the design. |

## Verification Checklist Before Done

- [ ] Every new behavior/bugfix has a test at an agreed public seam
- [ ] Watched each test fail first for the expected missing-feature reason
- [ ] Wrote minimal code to pass each test
- [ ] Full relevant test suite passes cleanly via `gwh checks` / `gwh verify`
- [ ] Mocks used only at true external system boundaries
