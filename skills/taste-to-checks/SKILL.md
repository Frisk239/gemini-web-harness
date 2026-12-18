---
name: taste-to-checks
description: "Use when you keep correcting the same recurring mistake on agent output (naming, forbidden API, import order, missing test, review repeat) and want to convert that taste into an automated test, lint rule, verify command, or check."
descriptions:
  zh-Hans: "当评审中反复纠正同一类问题（禁用 API、命名、缺失测试、格式规则等）时，将人工品味沉淀为自动运行的检查、lint 或验证门禁。"
---

# Taste to Checks

If you correct the same mistake twice, the second time is a missing check. Taste that lives only in human memory or prose does not scale across sessions — encode it where code enforces it automatically.

## 1. Catch the Repeat

Signs a correction should become a check:
- The same review comment appeared on two changes or PRs.
- The same mistake recurred after a fresh session / `gwh handoff`.
- `evidence-first-review` or `code-review` caught a miss that a mechanical check could detect.

Leave one-off quirks alone. Encode only what repeated or caused real damage.

## 2. Write the Rule as One Testable Sentence

- Bad: "keep the code clean."
- Good: "no new `any` in `src/`", "every skill in `skills/` passes `gwh skills validate` with zero errors", "every bug fix adds a regression test that fails before the fix."

If the rule cannot be phrased as a deterministic check, it is a judgment call — keep it in `CODING_STANDARDS.md` for `code-review` instead.

## 3. Pick the Strongest Enforcement Layer

| Rule Shape | Strongest Home |
| :--- | :--- |
| Forbidden code pattern / syntax / import shape | Linter rule, custom script, or CI / `gwh verify` check with an error message naming the fix |
| Behavior invariant that must hold | Automated unit/integration test written to fail on the bad version first |
| Must gate every completion in this workspace | Add command to `.harness/config.json` `verify.commands` (run by `gwh verify`) |
| Must gate every commit / PR | Pre-commit hook or CI workflow step |
| Genuine context-dependent judgment (last resort) | `CODING_STANDARDS.md`, `GEMINI.md` / `AGENTS.md`, or a **Harness Skill** |

Prefer the top of the table. Prose in `AGENTS.md` can be overlooked; a failing `gwh verify` exit code cannot.

## 4. Prove the Check Works (Red -> Green)

1. Run the new check against the past mistake (reapply the bad pattern or test fixture) using `gwh run` and confirm it **fails** with a clear, actionable message.
2. Restore the clean code and confirm the check **passes** (and `gwh verify` stays green).

A check that has never been observed failing is unproven.

## 5. Ship It Small

Deliver one focused rule per change, citing the incident or review comment that motivated it.

## Output

Report:
1. The one-sentence testable rule.
2. Where the check was installed (file path + config/CI wiring).
3. Exact command evidence showing it failing on the bad input and passing on the current codebase.
