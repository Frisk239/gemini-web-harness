---
name: to-tickets
description: Use when breaking a spec, design, or conversation into vertical tracer-bullet tickets with explicit blocking dependencies (saved locally in working memory or published as GitHub issues).
descriptions:
  zh-Hans: 在将规格说明、设计或讨论拆解为带阻塞依赖关系的垂直切片工单（落盘至本地工作记忆或发布为 GitHub Issues）时使用。
---

# To Tickets

Break a spec, design, or conversation into **tracer-bullet vertical slice tickets**, each explicitly declaring which tickets block it.

## Process

### 1. Gather Context
Work from the current conversation and any referenced spec (`gwh read <spec-path>` or `gwh run "gh issue view <num>"`).

### 2. Inspect Codebase & Prefactoring Opportunities
If not already inspected, check current structure via `gwh glob` / `gwh grep` / `gwh read`. Use canonical `GLOSSARY.md` vocabulary and respect `docs/adr/` decisions. Identify prefactoring opportunities that make the real change easy first.

### 3. Draft Vertical Slices
Follow these vertical slice rules:
- Each slice cuts a narrow but **complete** path across every required layer (schema, logic, CLI/API, UI, tests) — vertical, not horizontal layer-by-layer.
- Each completed slice is independently verifiable or demoable.
- Each slice fits cleanly inside one focused execution session.
- Put any prerequisite prefactoring ticket first.
- Declare explicit **Blocked by** edges; tickets with no blockers form the runnable frontier.

**Wide-refactor exception**: For a mechanical cross-codebase change (e.g., renaming a widely used symbol or column) where one edit breaks hundreds of call sites, use **expand-contract** instead of forcing a vertical slice:
1. **Expand**: Add the new form alongside the old so CI stays green.
2. **Migrate**: Move call sites in blast-radius batches (each blocked by Expand).
3. **Contract**: Delete the old form once zero callers remain (blocked by all Migrate batches).

### 4. Quiz the User Before Writing
Present the numbered breakdown with **Title**, **Blocked by**, and **What it delivers** for each ticket. Ask:
- Is the granularity right (too coarse / too fine)?
- Are blocking edges minimal and accurate?
- Should any tickets be merged or split?

Iterate until approved.

### 5. Persist Tickets
- **Default (local workspace)**: Write one file per ticket via `gwh write` under `.harness/working-memory/<feature-slug>/tickets/<NN>-<slug>.md`, numbered from `01` in dependency order (blockers first). Never lump all tickets into one file. Optionally seed the immediate frontier into `gwh todo`.
- **Optional GitHub tracker**: If the user requests GitHub issues and `gwh run "gh auth status"` succeeds, create one issue per ticket in dependency order via `gwh run "gh issue create ..."` so blocking references point to real issue numbers. Do not close or modify any parent issue.

```markdown
# <NN>: <Ticket title>

**What to build:** End-to-end behavior this ticket makes work from the user's perspective.

**Blocked by:** Ticket numbers/titles that gate this one, or "None (can start immediately)".

**Status:** ready-for-agent

## Acceptance Criteria
- [ ] Criterion 1
- [ ] Criterion 2
```

Avoid brittle file paths or raw code dumps; inline only compact decision-encoding excerpts (schema, state machine, type contract) if derived from a prototype.
