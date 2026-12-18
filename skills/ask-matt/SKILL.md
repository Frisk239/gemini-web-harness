---
name: ask-matt
description: "Use when the user asks which Harness Skill or engineering workflow fits their current situation, how skills chain together from idea to ship, or how to manage phase boundaries."
descriptions:
  zh-Hans: "不确定当前任务该用哪个 Harness Skill 或工程流（从构思、拆票、TDD 实施到复盘）时，作为技能路由索引使用。"
---

# Ask Matt (Engineering Flow Router)

You do not need to memorize all 38 **Harness Skills** — use this map to pick the right flow, then load the chosen skill via `gwh skills inspect <name>` before acting or skipping any step. Summaries here are for orientation only.

## Main Flow: Idea -> Ship

1. **`grill-with-docs`**: sharpen an idea through a structured interview while persisting what you learn in `GLOSSARY.md` and `docs/adr/`. (If you just want a stateless interview with no repo docs, use **`grilling`** directly.)
2. **Detour (when paper answers are not enough)**: if a UI, state model, or tricky algorithm must be felt in runnable code, run **`prototype`** to answer the one design question with throwaway code, then bring the conclusion back into the main thread.
3. **Multi-session build vs single-session build**:
   - **Multi-session**: run **`to-spec`** (collapse decisions into a spec), then **`to-tickets`** (slice into tracer-bullet tickets with blocking order in `.harness/working-memory/` or GitHub Issues). Execute one ticket per clean session with **`implement`**, using **`gwh handoff`** between sessions when needed.
   - **Single-session**: run **`implement`** directly in the current session.
   - Both paths drive **`tdd`** (red-green-refactor per vertical slice) and close out with **`code-review`** (Standards + Spec two-axis review), **`evidence-first-review`**, and **`verification-before-completion`** (`gwh verify`).
   - When finishing a branch or opening a PR, use **`finishing-a-development-branch`** and **`pr`**.
4. **`retro`**: close the loop after a build (especially one that struggled). Extract evidence-backed environment improvements; convert repeated review corrections into automated checks with **`taste-to-checks`**.

## On-Ramps (Specialized Starting Points)

- **Incoming bugs / raw requests** -> **`triage`**: turn raw reports into agent-ready tickets for **`implement`** (do not triage tickets already produced by `to-tickets`).
- **Hard bug, intermittent flake, or regression** -> **`diagnosing-bugs`** (or workflow `gwh workflows render debug`): build a tight red feedback loop before editing, fix with a regression test, then optionally run **`retro`**.
- **Huge, foggy multi-session initiative** -> **`wayfinder`**: chart a map of *decision tickets* (not build slices) until the fog clears, then merge onto **`to-spec`**.
- **Codebase health & refactoring** -> **`improve-codebase-architecture`**: discover deepening opportunities, then feed chosen candidates into **`grill-with-docs`** and **`codebase-design`**.
- **Cross-layer / runtime verification** -> **`cross-layer-drift-sweep`** (check contract drift across layers) and **`verify-all-runtime-sinks`** (trace outputs end-to-end).

## Underlying Vocabulary & Harness Core

- **`using-harness`**: master behavioral discipline, priority rules, and `gwh` CLI takeover rules.
- **`domain-modeling`**: ubiquitous language (`GLOSSARY.md`) and ADRs (`docs/adr/`).
- **`codebase-design`**: deep modules, seams, and pre-code boundary tests.
- **`context-mode`**: output hygiene via `gwh run` spillover and `gwh ctx` FTS5 indexing.

## Phase Boundaries (Continue vs Fresh Chat vs `gwh handoff`)

Between major phases (e.g. grilling -> spec -> ticket implementation -> review), choose deliberately instead of drifting in a bloated session. Read [`PHASE-BOUNDARIES.md`](PHASE-BOUNDARIES.md) in `${GWH_SKILL_DIR}` for the ordered decision tree adapted to Gemini Web **Task Mode**.

## Standalone & Specialist Skills

- **`to-questionnaire`**: draft an async discovery questionnaire when the missing facts live in someone else's head.
- **`wait-what`**: stop and re-pitch the previous explanation in plain language using `GLOSSARY.md` terms.
- **`research`** / **`deep-research`**: primary-source investigation (`research` for concise cited repo notes; `deep-research` for publication-ready long-form reports).
- **`visual-page`** / **`design-taste-frontend`**: standalone interactive HTML visualizers/reports (`visual-page`) or anti-slop landing pages and redesigns (`design-taste-frontend`).
- **`testcase-design`**: manual QA test cases (full branch coverage, >=30% negative cases, 14-column Excel + automated lint).
- **`graphify`**: build or query a structural AST knowledge graph (`graphify-out/`) for large unfamiliar repos.
- **`teach`**: stateful multi-session learning workspace (`MISSION.md`, `RESOURCES.md`, lessons, learning records).
- **`init`**: bootstrap a repo's root `AGENTS.md`.
- **`skill-creator`** / **`skill-refiner`** / **`writing-for-agents`**: author, patch, and sharpen skills and agent docs.
- **Synced Office Skills** (when installed via `gwh install --sync-office`): **`docx`**, **`xlsx`**, **`pdf`**, **`ppt-master`**.
