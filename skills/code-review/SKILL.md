---
name: code-review
description: Use when reviewing a branch, PR, or work-in-progress changes since a fixed git ref (Spec + Standards two-axis review), or when receiving and evaluating external/user code review feedback before applying changes.
descriptions:
  zh-Hans: 在评审分支、PR 或自指定提交以来的改动（需求规格 + 代码规范双轴评审），或接收并严谨评估代码评审意见前使用。
---

# Code Review

This skill covers both halves of rigorous code review in a single-session `gwh` workflow:
- **Part A — Conducting a Two-Axis Review** (Spec first, then Standards — kept strictly separate).
- **Part B — Receiving Review Feedback** (technical verification over performative agreement).

---

## Part A: Conducting a Two-Axis Review (Sequential Passes)

Run **two sequential, deliberately isolated passes** — **Spec Compliance first**, then **Code Standards & Smells** — so polishing style never masks a wrong requirement, and neither axis hides the other.

### 1. Pin the Fixed Point
Confirm the user's fixed point (SHA, branch, tag, `main`, `HEAD~5`; ask if unspecified) using PowerShell 5.1 via `gwh run`:
```powershell
git rev-parse <fixed-point>
git log <fixed-point>..HEAD --oneline
git diff --merge-base <fixed-point> --stat
git ls-files --others --exclude-standard
```
Fail fast if the ref does not resolve or the diff is empty. Inspect the full diff via `gwh run "git diff --merge-base <fixed-point>"` (or index large diffs with `gwh ctx index`).

### 2. Pass 1 — Spec Compliance (First)
Locate the originating spec in order:
1. Local spec or ticket path passed by the user, or under `.harness/working-memory/`, `docs/`, or `specs/`.
2. Issue references in commit messages (`#123`, `Closes #45`), fetched via `gwh run "gh issue view <num> --comments"` if GitHub CLI is available.
3. If none is found, ask the user; if no spec exists, record `"No spec available"` and move to Pass 2.

Audit the diff strictly against the spec and report (under 400 words):
- **(a) Missing or partial requirements** — quote the spec line
- **(b) Unrequested behavior / scope creep** — quote the diff hunk
- **(c) Incorrectly implemented requirements** — quote both spec line and offending code

Do not start polishing style until Spec gaps are recorded.

### 3. Pass 2 — Standards & Smell Baseline (Second)
Gather repo standards via `gwh glob` / `gwh read` (`GEMINI.md`, `AGENTS.md`, `GLOSSARY.md`, `docs/adr/*`, `CODING_STANDARDS.md`, `CONTRIBUTING.md`).

Layer the fixed **Fowler Smell Baseline** on top under two rules:
- **Repo standards override**: if documented conventions endorse a pattern, suppress the baseline smell.
- **Heuristics, not laws**: label baseline smells as judgment calls; skip anything already enforced by linter/formatter/typechecker.

Check the diff against these 12 smells:
- **Mysterious Name** -> rename so intent is clear
- **Duplicated Code** -> extract shared shape
- **Feature Envy** -> move logic onto the data it touches
- **Data Clumps** -> group recurring fields/params into a type
- **Primitive Obsession** -> wrap domain concept in a small type
- **Repeated Switches** -> unify via polymorphism or shared lookup map
- **Shotgun Surgery** -> co-locate what changes together
- **Divergent Change** -> split module edited for unrelated reasons
- **Speculative Generality** -> delete unused hooks/options/abstractions
- **Message Chains** -> hide deep `a.b().c().d()` traversal behind one method
- **Middle Man** -> remove pure pass-through wrappers
- **Refused Bequest** -> replace ignored inheritance with composition

Report per `file:line`: (a) hard breaches of documented repo standards (citing file + rule), and (b) labeled baseline smells (under 400 words).

### 4. Aggregate Without Merging Axes
Present findings under separate `## Spec` and `## Standards` headings. Do **not** merge or rerank across axes. End with a two-part summary: count and worst issue under **Spec**, and count and worst issue under **Standards**.

---

## Part B: Receiving Code Review Feedback

Code review requires technical rigor, never performative sycophancy.

### Response Protocol
1. **READ** the entire feedback before reacting.
2. **UNDERSTAND** — restate ambiguous items or stop and ask before implementing *any* item in a coupled batch.
3. **VERIFY** against actual workspace code via `gwh grep` / `gwh read`.
4. **EVALUATE** — Is it technically sound for this codebase, platform, and YAGNI scope? Does it break compatibility or contradict a documented ADR?
5. **RESPOND** — concise technical acknowledgment or evidence-backed pushback.
6. **IMPLEMENT** one item at a time (blockers -> simple fixes -> complex changes), testing each via `gwh checks`.

### Forbidden Performative Phrases
Never open with `"You're absolutely right!"`, `"Great point!"`, `"Excellent feedback!"`, or `"Thanks for catching that!"`.
Instead:
- When valid: fix it directly and state `"Fixed in <file:line>: <what changed>."`
- When wrong or YAGNI: push back calmly with concrete code/test/grep evidence (`gwh grep` showing zero callers, platform constraint, or ADR reference).
- When your pushback turns out wrong: state the factual correction in one sentence and apply the fix without over-apologizing.
- For GitHub inline PR comments, reply in-thread (`gwh run "gh api repos/{owner}/{repo}/pulls/{pr}/comments/{id}/replies ..."`).
