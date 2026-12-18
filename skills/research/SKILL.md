---
name: research
description: "Use when investigating a focused technical question, API contract, library behavior, or architecture fact against primary sources and saving cited findings as a concise Markdown note in the Connected Workspace."
descriptions:
  zh-Hans: "针对特定技术问题、API 契约或源码事实，查阅一手资料并在工作区落盘带引用的精简调研笔记时使用。"
---

# Research (Primary-Source Technical Note)

Investigate a focused question against **high-trust primary sources** and capture the verified findings in a single concise Markdown file inside the **Connected Workspace**.

## Procedure

1. **Follow every claim to the primary source**:
   - External facts: use Gemini Web's native Web Search to reach official documentation, specifications, RFCs, release notes, or upstream source code — not secondary blog summaries.
   - Local codebase facts: use `gwh grep`, `gwh outline`, `gwh read`, and `gwh ctx` (index large docs/logs before querying so context stays clean).
2. **Distinguish verified facts from gaps**:
   - Cite exact URLs, versions/dates, or `path:line` anchors for every claim.
   - If a primary source does not confirm a behavior or is inaccessible, state the gap explicitly rather than extrapolating.
3. **Save the note in the workspace**:
   - Match the repo's existing convention (e.g. `docs/research/<slug>.md` or `.harness/working-memory/research-<slug>.md`). If none exists, default to `docs/research/<slug>.md` (or `.harness/working-memory/` if the user wants stealth-only notes).
   - Write via `gwh write` and verify on disk with `gwh stat`.
4. **Report concisely**: return the verified file path, a tight synthesis of the verified answer, and any open uncertainties that feed into the next step (e.g. `grill-with-docs` or `implement`).
