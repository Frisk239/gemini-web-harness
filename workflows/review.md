---
name: review
description: "Two-axis Standards + Spec code review with strict evidence-first verification."
argument-hint: "[base-ref, PR, or scope to review (default: HEAD / uncommitted diff)]"
skills:
  - code-review
  - evidence-first-review
---

# Workflow: Two-Axis Code Review

Review target: `$ARGUMENTS`

1. **Load review skills**: run `gwh skills inspect code-review` and `gwh skills inspect evidence-first-review`.
2. **Collect the exact diff & context**:
   - Run `gwh run "git status --short"` and `gwh run "git diff --stat"` (or diff against `$ARGUMENTS` if a ref/branch was specified).
   - Read changed files in full context via `gwh read` (never judge from truncated hunks alone).
   - If `CODING_STANDARDS.md`, `GLOSSARY.md`, or a spec exists, read them via `gwh read`.
3. **Pass 1 — Spec & Correctness**:
   - Check every requirement, edge case, boundary condition, and unintended behavior change.
   - Verify claims against actual code and runnable checks (`gwh run` / `gwh verify`) — zero guesswork.
4. **Pass 2 — Standards & Maintainability**:
   - Check module boundaries, error handling, naming/glossary alignment, test coverage, and security hygiene.
5. **Report clearly**:
   - Present findings side by side (**Spec** vs **Standards**), ordered by severity (`Blocker` / `Important` / `Minor`), with exact `path:line` citations and concrete fixes.
   - End with an explicit `VERDICT: PASS | FAIL | PARTIAL` grounded in observed evidence.
