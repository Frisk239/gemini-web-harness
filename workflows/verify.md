---
name: verify
description: "Deterministic pre-completion verification gate combining gwh verify and fresh command evidence."
argument-hint: "[optional extra checks or deliverable paths to verify]"
skills:
  - verification-before-completion
---

# Workflow: Pre-Completion Verification Gate

Verification scope: `$ARGUMENTS`

1. **Load verification iron law**: run `gwh skills inspect verification-before-completion`.
2. **Inspect workspace state**:
   - Run `gwh run "git status --short"` and `gwh todo read`.
   - Confirm no required work items or user-requested deliverables remain incomplete.
3. **Run deterministic verification**:
   - Run `gwh verify` to execute all configured project gates in `.harness/config.json`.
   - Run any additional targeted checks or `gwh stat <path>` checks for generated files/assets mentioned in `$ARGUMENTS`.
4. **Audit evidence (Zero Proxy Signals)**:
   - Every completion claim must cite fresh command output observed *after* the final file edit.
   - Never treat passing earlier runs, checked todos, or "looks right" as proof.
5. **Emit final verdict**:
   - Summarize commands run, exit codes, verified artifact paths, any remaining gaps, and end with `VERDICT: PASS | FAIL | PARTIAL`.
