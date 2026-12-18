---
name: diagnosing-bugs
description: Use when the user asks to diagnose or debug a bug, test failure, unexpected behavior, crash, or performance regression — before proposing or editing any fix.
descriptions:
  zh-Hans: 当用户要求排查或调试 Bug、测试失败、异常行为、崩溃或性能回退时使用，强制先构建复现反馈环并查明根因再动手修复。
---

# Diagnosing Bugs

**Rigid skill** — skip phases only when explicitly justified.

## The Iron Law

```text
NO FIXES WITHOUT ROOT CAUSE INVESTIGATION & REPRODUCTION FIRST
```

Symptom patches mask real failures and create new bugs. Read `GLOSSARY.md` and relevant `docs/adr/` entries via `gwh read` when orienting in the codebase.

## Secret Redaction Rule

Before showing commands, outputs, or captured artifacts, replace every secret/token/cookie with `<REDACTED>`. Reference credentials through environment variables (`$env:VAR_NAME`) rather than inline values, and quote only high-signal lines from captured headers or traces.

---

## Phase 1: Build a Tight Red-Capable Feedback Loop

Everything else is mechanical once you have a fast, deterministic command that goes **red** on *this exact bug*. Spend disproportionate effort here — do not jump into guessing fixes before this command exists.

Construct the loop in roughly this priority order:
1. **Failing test** at the seam that reaches the bug (unit, integration, E2E) run via `gwh run`.
2. **HTTP / REST probe** via PowerShell `Invoke-RestMethod` or `curl.exe` against a local dev server.
3. **CLI invocation** with fixture input, comparing stdout/stderr against known-good output.
4. **Headless browser script** driving the UI and asserting DOM/console/network errors.
5. **Trace replay** — persist a captured payload/event log under `$env:TEMP` and replay it in isolation.
6. **Throwaway harness** — minimal isolated script exercising the suspect code path directly.
7. **Property / fuzz loop** — run 100–1000 randomized inputs to surface intermittent wrong output.
8. **Bisection harness** — automate state check for `git bisect run`.
9. **Differential loop** — run identical input through old vs. new version/config and diff results.
10. **HITL PowerShell script (last resort)** — when a human must click/observe, adapt `scripts/hitl-loop.template.ps1` so observations still return structured `KEY=VALUE` output.

### Tighten & Stabilize
- Make it **fast** (seconds, not minutes), **sharp** (assert exact symptom), and **deterministic** (pin clock, seed RNG, isolate temp dirs).
- For **flaky / non-deterministic bugs**, amplify reproduction rate (repeat 100x, parallelize, stress timing windows) until reproduction is high enough to debug reliably.
- **If you genuinely cannot build a loop**: stop, list what you tried, and ask the user for environment access, a redacted artifact (log/HAR/dump), or permission to add temporary instrumentation. Never hypothesize blindly without a loop.

**Phase 1 Exit Gate**: One concrete command already executed via `gwh run`, showing redacted output that is red-capable, deterministic, fast, and repeatable.

---

## Phase 2: Reproduce, Trace & Minimize

1. **Read full errors & recent changes**: Read complete stack traces and check `gwh run "git log -n 10 --oneline"` / `git diff`.
2. **Confirm exact symptom**: Verify the loop reproduces the *user's* failure, not an unrelated nearby error.
3. **Trace data flow backward**: In multi-component systems, inspect inputs/outputs at each boundary to pinpoint which layer corrupts or drops the value. Find a working sibling example in the codebase via `gwh grep` and list every concrete difference.
4. **Minimize**: Strip inputs, callers, config, and steps one at a time, re-running after each cut until every remaining element is load-bearing.

---

## Phase 3: Hypothesize (3–5 Ranked Predictions)

Generate **3–5 falsifiable hypotheses** before testing any single one (avoids anchoring on the first idea):
> Format: *"If `<X>` is the cause, then changing `<Y>` will make the symptom disappear (or `<Z>` will make it worse)."*

Share the ranked list with the user before probing when interactive (proceed immediately if user is AFK).

---

## Phase 4: Instrument One Variable at a Time

- Map every probe to a specific Phase 3 prediction; change **one variable at a time**.
- Prefer debugger/REPL inspection or targeted boundary logs over shotgun logging.
- **Tag every temporary debug log** with a unique prefix such as `[DEBUG-a4f2]` so cleanup is a single `gwh grep "\[DEBUG-"` pass.
- **Performance branch**: Measure baseline first (profiler, `Measure-Command`, `performance.now()`, query plan), then bisect — never optimize from intuition.

---

## Phase 5: Fix, Regression Test & 3-Fix Architectural Escalation

1. **Write the regression test BEFORE applying the fix** at a true seam that exercises the real caller pattern (load `gwh skills inspect tdd`). If no proper seam exists, document that architectural finding explicitly.
2. **Apply ONE minimal root-cause fix** via `gwh edit` — no bundled refactors or "while I'm here" edits.
3. **Verify**: Watch the regression test go green AND re-run the un-minimized Phase 1 loop.
4. **3-Fix Architectural Escalation Rule**:
   - Count every failed fix attempt.
   - If `< 3` fixes failed: return to Phase 2/3 with the new evidence.
   - **If `>= 3` fixes failed**: **STOP immediately.** Do NOT attempt Fix #4. Repeated failures where each fix exposes new coupling or side effects signal an **architectural flaw**, not a missed typo. Present the evidence and discuss structural redesign with the user first.

---

## Phase 6: Cleanup & Verification Gate

Before declaring fixed (load `gwh skills inspect verification-before-completion`):
- [ ] Un-minimized Phase 1 repro passes cleanly
- [ ] Regression test passes (or missing-seam finding documented)
- [ ] Zero `[DEBUG-...]` instrumentation remains (`gwh grep "\[DEBUG-"`)
- [ ] Throwaway debug scripts deleted
- [ ] Confirmed root cause stated clearly in the final response / commit message

## Anti-Rationalization Red Flags

| Excuse | Reality |
| :--- | :--- |
| "I see the bug, let me quick-fix it first" | Seeing symptoms != knowing root cause. Build the loop first. |
| "Try two fixes together to save time" | You cannot isolate what worked and often mask a second bug. |
| "Skip the regression test, manual check passed" | Untested fixes regress silently. |
| "Just one more fix attempt" (after 2+ failures) | 3+ failures = architectural problem. Stop and escalate. |
