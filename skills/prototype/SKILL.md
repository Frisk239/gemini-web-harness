---
name: prototype
description: Use when building a throwaway prototype to answer a concrete design question — either sanity-checking a state model/business logic via an interactive demo or comparing radically different UI layouts.
descriptions:
  zh-Hans: 当需要构建一次性原型来验证具体设计问题（用可交互单页 HTML 检验状态机/业务逻辑，或对比多套截然不同的 UI 布局方案）时使用。
---

# Prototype

A prototype is **throwaway code built to answer one specific design question**. The question determines the shape.

## Pick a Branch First

Identify which question you are answering (ask if unclear; if AFK, match surrounding code and state the assumption at the top):
- **"Does this logic / state model feel right?"** -> read [LOGIC.md](./LOGIC.md) via `gwh read`.
- **"What should this UI look like?"** -> read [UI.md](./UI.md) via `gwh read`.

## Universal Prototype Rules

1. **Clearly marked throwaway from day one**: Keep it near the module/route it explores for realistic context, but name it unmistakably as a prototype (`prototype` in filename/route) so nobody mistakes it for production code.
2. **Trivial to run**: A UI prototype launches via one standard command (`gwh run` with the project's runner or `python`). A logic prototype is a single self-contained HTML file opened directly in a browser (`Start-Process` on Windows) — verify it exists on disk via `gwh stat` before handing over.
3. **In-memory state by default**: Do not wire production databases or real destructive mutations. If testing persistence itself, use an isolated scratch file under `$env:TEMP` or clearly marked throwaway storage.
4. **Skip production polish**: No tests, no premature abstractions, minimal error handling — optimize purely for fast learning.
5. **Surface full state**: Show the entire relevant state after every action (logic) or variant switch (UI) so changes are immediately visible.
6. **Capture & clean up when answered**: Fold only the validated decision cleanly into real production code. Preserve the throwaway prototype on a separate throwaway git branch (never merged into main) and record the settled verdict in the spec, ADR, or working memory (`gwh wm`).
