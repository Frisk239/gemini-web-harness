---
name: evidence-first-review
description: Use when reviewing finished work from a prior session, handoff, or pull request before merging, accepting changes, or acting on an analysis — inspects raw command evidence before summaries and actively tries to falsify claims.
descriptions:
  zh-Hans: 在验收前序会话、交接产物、PR 或分析报告前使用，强制先核查原始命令证据与隐含决策，并尝试证伪结论后再决定是否接受。
---

# Evidence-First Review

"All tests pass, ready to merge" is a claim, not evidence. Inspect what was actually executed and changed before reading the producer's narrative summary. The bar for acceptance: you could defend the change to its future maintainer and state plainly what the checks would still miss.

Pair with `gwh skills inspect code-review` for a standards-and-spec pass over the diff itself.

## 1. Evidence Before Summary

Inspect raw artifacts first via `gwh read`, `gwh run "git diff --stat"`, `gwh wm`, or `.harness/state/` logs before trusting any written summary.

For every command cited as proof of "done", verify:
- Did it run **after** the final edit?
- Did it exit `0` (`$LASTEXITCODE -eq 0`), and does the raw output match the summary?
- Typical gaps to catch:
  - Tests executed before the last edit
  - Narrow filters (`-t`, `-k`, single file) hiding failures in the real suite
  - "Fixed" claimed without a failing reproduction beforehand
  - Build/check passing only because a step or rule was skipped

If fresh output is missing or stale, re-run the decisive commands directly via `gwh checks` or `gwh verify`.

## 2. Name What Each Green Check Proves — and Misses

Build a quick table for the key checks:

| Check | Proves | Does Not Prove |
| :--- | :--- | :--- |
| New unit test passes | Function returns X for synthetic input | Real callers pass that input, or test lacks the same wrong assumption |
| Typecheck passes | Static types align | Runtime behavior, I/O contracts, or edge-case data |
| Mocked E2E passes | Control flow wires together | Behavior against real dependencies or production payloads |

If you cannot fill the right column, you do not yet understand what the check covers.

## 3. Extract Silent Decisions

Audit the diff and working memory (`gwh wm`) for unannounced choices:
- Which defaults or fallback values were silently chosen?
- What was dropped or left out of scope?
- Where were conflicting requirements silently reinterpreted?

List each silent decision explicitly and mark whether to **accept**, **change**, or **send back**.

## 4. Try to Falsify the Result

Ask: *"What would have to be true for this change or conclusion to be wrong?"* Then test that exact hypothesis:
- For code: probe one boundary case, error path, or downstream caller via `gwh grep` and `gwh run`.
- For analyses/docs: open at least two cited source files/URLs and recompute one decisive figure or claim independently.

## 5. Verify True Comprehension

Before signing off:
- Pick 2–3 non-trivial hunks from `gwh run "git diff"` at random and trace their exact runtime behavior without relying on the author's summary.
- Run a clean adversarial pass in your own head (or write a counter-argument list in `gwh wm`): *"If I had to reject this change, what is the strongest concrete objection? What did I miss?"*

## 6. Decision & Output

Choose one outcome:
- **Accept (`VERDICT: PASS`)**: Evidence matches the final code, silent decisions are reviewed, and remaining check gaps are explicitly named.
- **Request changes / more evidence (`VERDICT: FAIL`)**: Missing proof, failing falsification probe, or unacceptable silent decision.
- **Escalate for human review (`VERDICT: PARTIAL`)**: High-stakes impact where available checks cannot cover a critical failure mode.

Lead your final report with the observed evidence (commands + exit codes + results), followed by: what was verified, what remains uncovered, silent decisions audited, and the verdict.
