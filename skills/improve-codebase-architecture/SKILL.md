---
name: improve-codebase-architecture
description: Use when auditing a codebase for architectural friction and shallow modules, generating a visual HTML deepening report, and grilling through a chosen refactor candidate.
descriptions:
  zh-Hans: 在扫描代码库架构摩擦与浅模块、生成可视化 HTML 深化建议报告并逐项深入探讨重构方案时使用。
---

# Improve Codebase Architecture

Surface real architectural friction and propose **deepening opportunities** that consolidate shallow modules into deep ones for stronger testability and AI-navigability.

Load `gwh skills inspect codebase-design` first and use its exact vocabulary (**module**, **interface**, **depth**, **seam**, **adapter**, **leverage**, **locality**) without drifting into "component", "service", "API", or "boundary". Respect `GLOSSARY.md` domain terms and existing `docs/adr/` decisions.

## Process

### 1. Scope & Explore (YAGNI-Weighted)
Focus on areas where future changes actually pay off:
- If the user named a subsystem or pain point, scope directly there.
- Otherwise inspect recent churn via `gwh run "git log --oneline -n 40"` and `gwh run "git log --name-only --pretty=format: -n 40"` to locate hot spots first.
- Read `GLOSSARY.md` and relevant `docs/adr/` files via `gwh read`.

Walk the scoped area systematically using `gwh glob`, `gwh outline`, `gwh grep`, and `gwh read`, looking for:
- Concepts requiring bouncing across many tiny modules to understand
- **Shallow** modules whose interface is nearly as complex as their implementation
- Pure helpers extracted solely for testability while real bugs hide in call-site coordination (poor **locality**)
- Tightly coupled modules leaking details across their **seam**
- Hard-to-test or untested critical paths

Apply the **deletion test**: would deleting a module concentrate complexity or merely relocate it? Keep only candidates where deepening concentrates complexity cleanly.

### 2. Generate Visual HTML Report
Write a self-contained HTML report inside the **Connected Workspace** artifact area (gitignored/excluded):
`.harness/state/artifacts/architecture-review-<YYYYMMDD-HHMMSS>.html` via `gwh write`, verify it exists via `gwh stat`, and offer/open it on Windows with `gwh run "Start-Process '<abs-path>'"` while also providing the absolute path.

Follow [HTML-REPORT.md](./HTML-REPORT.md) for layout, Tailwind + Mermaid CDN scaffold, and custom before/after diagrams. Each candidate card includes:
- **Files** involved
- **Problem** (one sentence) and **Solution** (one sentence)
- **Benefits** phrased in **locality**, **leverage**, and testability terms
- **Side-by-side Before / After diagram** (mix Mermaid graphs with custom CSS/SVG mass or cross-section diagrams)
- **Recommendation strength** badge (`Strong`, `Worth exploring`, `Speculative`) + dependency category tag
- **ADR conflict callout** only when friction truly justifies revisiting an ADR

End with a **Top recommendation** card. Do **not** propose detailed interfaces yet; ask: *"Which candidate would you like to explore?"*

### 3. Grilling & Design Loop
Once the user picks a candidate, load `gwh skills inspect grilling` and `gwh skills inspect domain-modeling` and walk the decision tree round by round:
- Update `GLOSSARY.md` inline whenever new or sharper domain concepts emerge.
- If the user rejects a candidate for a durable architectural reason, offer to record an ADR in `docs/adr/` so future reviews do not re-suggest it.
- To compare alternative interfaces for the chosen candidate, follow `gwh skills inspect codebase-design` and its [DESIGN-IT-TWICE.md](../codebase-design/DESIGN-IT-TWICE.md) sequential design passes.
