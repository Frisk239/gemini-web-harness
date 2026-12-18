---
name: implement
description: Use when implementing a feature, change, or ticket from an agreed spec, working-memory ticket file, or issue tracker reference.
descriptions:
  zh-Hans: 在基于已确认的规格说明、本地工作记忆工单或 Issue 编号执行功能实现时使用。
---

# Implement

Implement the scoped work defined by the user's spec or ticket(s) with test-first discipline, frequent checks, and an independent review pass.

## Process

1. **Load the source ticket or spec**:
   - If the user passes a local path (e.g., `.harness/working-memory/<slug>/spec.md` or `tickets/<NN>-<slug>.md`), read it via `gwh read`.
   - If the user passes an issue number or URL and GitHub CLI is configured, fetch it via `gwh run "gh issue view <ref> --comments"`.
   - State the ticket/spec title and key acceptance criteria before writing code. If the reference is ambiguous, ask first.
   - Read `GLOSSARY.md` and relevant `docs/adr/` entries via `gwh read` so identifiers and architecture stay consistent.
   - Track active steps with `gwh todo`.

2. **Implement test-first at agreed seams**:
   - Load `gwh skills inspect tdd` and apply the Red-Green cycle at pre-agreed public seams wherever practical.
   - Make focused edits through `gwh edit` / `gwh patch` (never raw overwrites without reading first).

3. **Verify continuously**:
   - Run typechecking and targeted single-file tests regularly via `gwh checks` or `gwh run`.
   - Once implementation is complete, run the full verification suite and `gwh verify` (following `gwh skills inspect verification-before-completion`).

4. **Commit & review**:
   - Commit the verified work to the current branch with a clear message via `gwh run "git status --short"` and `gwh run "git commit ..."`.
   - Load `gwh skills inspect code-review` and run the two-axis Spec + Standards review against the branch base.
   - Fix confirmed findings, re-verify, and commit fixes on top.
