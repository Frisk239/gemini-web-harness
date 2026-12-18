---
name: verification-before-completion
description: Use when about to claim work is complete, fixed, or passing, before committing, handoff, or creating PRs — requires fresh verification command output and a formal PASS/FAIL/PARTIAL verdict before making any success assertion.
descriptions:
  zh-Hans: 在宣称任务完成、修复成功、测试通过，或提交代码、交接与创建 PR 前使用，强制要求先运行全新验证命令并基于实测证据给出 PASS/FAIL/PARTIAL 结论。
---

# Verification Before Completion

**Rigid skill** — follow strictly without shortcuts.

Claiming work is complete without fresh verification is dishonesty, not efficiency.
**Core principle:** Evidence before assertions, always. Violating the letter of this rule violates its spirit.

## The Iron Law

```text
NO COMPLETION CLAIMS WITHOUT FRESH VERIFICATION EVIDENCE
```

If you have not executed the verification command **after your final edit** in this turn, you cannot claim it passes.

## The 5-Step Gate Function

```text
BEFORE claiming any status, expressing satisfaction, or delivering a final answer:

1. IDENTIFY: Which exact command(s) prove this claim? (e.g., `gwh verify`, `gwh checks`, test/build/typecheck commands)
2. RUN:      Execute the FULL command fresh via `gwh run` / `gwh checks` / `gwh verify`
3. READ:     Inspect the full output, exit code (`$LASTEXITCODE`), and failure/warning counts
4. VERIFY:   Does observed output actually prove the claim?
             - If NO:  Report actual status with exact failing evidence
             - If YES: State the claim WITH the observed command and result
5. VERDICT:  Emit an explicit `VERDICT: PASS | FAIL | PARTIAL`
```

Skipping any step is guessing, not verifying.

## Claim-vs-Proof Matrix

| Claim | Required Proof | Not Sufficient |
| :--- | :--- | :--- |
| Tests pass | Fresh test command output showing 0 failures and exit 0 | Previous run, filtered subset, "should pass" |
| Linter / typecheck clean | Fresh linter/typecheck command output with 0 errors | Partial check or extrapolation from another file |
| Build succeeds | Fresh build command exiting 0 and expected artifact verified via `gwh stat` | Linter passing or no syntax errors seen |
| Bug fixed | Original failing reproduction re-run and now passing | Code changed and assumed fixed |
| Regression test works | Verified Red-Green cycle (fails without fix, passes with fix) | Test passing once with fix already applied |
| Generated artifact ready | `gwh stat` confirms file exists, non-empty, and content spot-checked | Tool reported "generated" without disk check |
| Requirements met | Line-by-line check against every requirement / acceptance criterion | Tests passing alone |

## Independent Verifier Posture

Act skeptically and try to disprove your own result before accepting it:
- Inspect the actual artifact on disk (`gwh read`, `gwh stat`, `gwh run "git diff --stat"`), never trust memory or an earlier summary.
- Exercise at least one failure path or boundary condition when practical.
- Distinguish **product failure** from **environment/tooling boundary** (missing dependency, offline network, restricted permission).
- For every actionable issue found, cite the triggering condition, observed impact, and exact `file:line` or command output. Separate confirmed failures from hypotheses.

## Red Flags — STOP

Stop immediately if you catch yourself:
- Using hedge words: "should", "probably", "seems to", "looks good"
- Celebrating before running checks: "Done!", "Fixed!", "Perfect!"
- Committing, creating a PR, or running `gwh handoff` without fresh verification
- Relying on a check executed *before* the last file edit
- Relying on a narrow filter (`-k` / `-t`) while claiming the whole suite passed
- Rationalizing "just this once" because the change looks trivial

## Rationalization Prevention

| Excuse | Reality |
| :--- | :--- |
| "It's a one-line change, it should work" | One-line changes break builds. Run the check. |
| "I ran tests two edits ago" | Stale evidence is not evidence. Re-run after the last edit. |
| "Linter passed so build is fine" | Linter is not a compiler or runtime test. |
| "The partial test file passed" | Partial passes prove only that subset; state the exact scope or run the full suite. |
| "I'm confident it's right" | Confidence is not evidence. |
| "Different phrasing means the rule doesn't apply" | Any implication of success requires proof. |

## Required Verification Report Format

When concluding verification, report concisely with:
- **Checks performed**: Exact commands run via `gwh run` / `gwh checks` / `gwh verify`
- **Evidence & observed results**: Exit codes, pass/fail counts, key output lines, verified artifact paths
- **Findings (by severity)**: Confirmed defects with `file:line` evidence (or `None`)
- **Unverified gaps**: Anything skipped or blocked by environment/access boundaries
- **`VERDICT: PASS | FAIL | PARTIAL`**

Use `PARTIAL` **only** when a concrete environment, access, or tooling boundary prevents a required check, and explicitly list what remains unverified.
