---
name: debug
description: "Systematic root-cause debugging workflow with a tight red reproduction loop and verified regression test."
argument-hint: "<bug description, failing command, or error trace>"
skills:
  - diagnosing-bugs
  - verification-before-completion
---

# Workflow: Systematic Debug

Target issue: `$ARGUMENTS`

1. **Load discipline**: run `gwh skills inspect diagnosing-bugs` before editing any code.
2. **Establish a tight RED loop first**:
   - Inspect relevant files with `gwh grep`, `gwh outline`, and `gwh read`.
   - Build or run a single deterministic command via `gwh run` that reproduces the failure right now. Do **not** speculate or patch before observing the red failure.
3. **Trace root cause (not symptoms)**:
   - Narrow to the exact failing boundary using minimal diagnostic evidence (use `gwh ctx index` / `gwh ctx search` if logs are large).
   - If 3 consecutive fix attempts fail, stop patching symptoms and escalate to architectural root-cause analysis.
4. **Fix & lock with a regression test**:
   - Apply the minimal fix via `gwh edit` or `gwh patch`.
   - Add or update a regression test that fails without the fix and passes with it.
5. **Verify before reporting**:
   - Run `gwh skills inspect verification-before-completion`.
   - Run the reproduction command and `gwh verify` fresh after the last edit.
   - Report root cause, changed files, exact command outputs, and `VERDICT: PASS | FAIL | PARTIAL`.
