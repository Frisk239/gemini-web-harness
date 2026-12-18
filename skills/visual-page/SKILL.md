---
name: visual-page
description: "Use when creating a standalone visual HTML page, architecture diagram, chart comparison, timeline, interactive explainer, or HTML slide deck — or when the user asks to visualize, draw a diagram, or build a local preview page."
descriptions:
  zh-Hans: "在需要创建独立可视化 HTML 页面、架构图、数据对比图、时间线、交互演示或 HTML 演示稿时主动使用。"
---

# Visual Page (Standalone Zero-Dependency HTML)

Create a self-contained, publication-grade local HTML page inside the **Connected Workspace** that opens directly from `file://` in any browser with zero broken assets.

## Delivery Workflow (`gwh`)

1. **Choose output path**:
   - Use the user-specified path if given.
   - Otherwise save to a descriptive `.html` path in the **Connected Workspace** (e.g. `prototypes/<slug>.html` or `./<slug>.html`).
   - When revising an existing page, edit it in place with `gwh edit` so existing paths stay valid.
2. **Stand-alone `file://` contract (from ZCode `design`)**:
   - Write one complete HTML document with inline `<style>` and classic inline `<script>` (**no `type="module"`**, **no `fetch`/`XHR` of local files**, **no external CSS/JS/font requests required for core rendering** so the page works offline under `file://`).
   - Put tunable design tokens (palette, accent, font stack, radius, spacing) on `:root` CSS custom properties.
   - If the page embeds generated/local images, store them beside the HTML or in `assets/generated/` using clean relative paths (never `../`, `file://`, or absolute OS paths) — or inline as `data:` URIs when a single portable file is requested.
   - Match `html lang` and page copy to the user's language (Simplified Chinese by default).
3. **Write & verify on disk**:
   - Write the file via `gwh write` (or `gwh edit` on updates).
   - Verify the file exists and is non-empty via `gwh stat <path>`.
   - Verify no literal escaped `\n` or `\"` corruption and no syntax errors in inline JS (optional check via `gwh run "node --check ..."` if extracting script).
   - Report the verified workspace path clearly so the user can double-click / open it in a browser.

## Design Philosophy

- **Aesthetics is functional, not decoration**: the reader judges layout hierarchy in 2 seconds.
- **Visual-first, text annotates**: start every section by asking "what diagram, chart, or visual pattern explains this?" If a section has 3+ dense paragraphs without a visual, replace most prose with a diagram, comparison bar, timeline, or structured grid.
- **Less is more**: one `<h1>`, one clear thesis within the first viewport, F-pattern scanning, generous whitespace. Zero filler cards or fake KPI badges.

## Visual Rules

### 1. Pick Page Mode First

| Mode | Use For | Surface | Typography |
| :--- | :--- | :--- | :--- |
| **Data UI** | Dashboards, benchmarks, metrics | `#fafafa` / crisp white cards | Clean sans stack + `tabular-nums` |
| **Long-read / Report** | Research, architecture, design docs | Warm paper `#f7f5f0` + `#e9e3d6` borders | Sans body + serif display headlines |
| **Terminal / Tech** | Code walkthroughs, logs, pipelines | Deep slate `#161822` (never pure `#000`) | Monospace prominent |

### 2. Color & Contrast

- **Banned**: pure `#000000`, generic AI purple/blue neon glows, oversaturated rainbow badges.
- **Pick ONE primary accent per page**:
  - Data UI: `#0f766e` / `#2563eb` / `#d97706` / `#e11d48` / `#4f46e5`
  - Report: `#2f6f5e` / `#c97b3f` / `#9f4a54`
- Use accent at 6–10% opacity for soft tints, 100% for active marks/headers. Keep WCAG AA text contrast everywhere.

### 3. Typography & CJK Density

- **Offline-safe font stacks** (zero broken Google Fonts under `file://`):
  - Sans (CJK + Latin): `"PingFang SC", "Microsoft YaHei UI", "Segoe UI", "Outfit", sans-serif`
  - Report Display Serif: `"Songti SC", "Noto Serif SC", Georgia, serif`
  - Mono: `"Cascadia Code", "JetBrains Mono", Consolas, monospace`
- **CJK density calibration** (Chinese characters carry higher visual mass than Latin):
  - Body `14–15px`, `line-height: 1.55–1.65`; H1 `28–34px`; H2 `21–25px`; section gaps `36–52px`; card padding `16–22px`.
  - Ensure the first screen communicates the core conclusion instead of hero + empty space.

### 4. Layout & Surfaces

- **Banned**: 3 identical equal-height filler cards in a row, centered-everything hero templates, `border-l-4` cliché callouts, `height: 100vh` (use `min-height: 100dvh`).
- Use responsive CSS Grid (`max-width: 1080px; margin: 0 auto; padding: 24px`) collapsing cleanly to single column below `768px` with zero horizontal overflow.
- Subtle borders (`1px solid rgba(15,23,42,0.08)`), soft diffusion shadows (`0 2px 10px rgba(0,0,0,0.04)`), smooth transitions honoring `@media (prefers-reduced-motion: reduce)`.

### 5. Icons & Diagrams — Strict Inline SVG Only

- **ZERO emoji** as icons, avatars, bullets, or status markers.
- **ZERO ASCII art** (`┌─┐ ├─`) inside visual HTML pages.
- Draw crisp minimal **inline `<svg>`** icons (`viewBox="0 0 24 24"`, `stroke="currentColor"`, `stroke-width="1.8"`, `fill="none"`) and hand-crafted inline SVG diagrams/charts with responsive `viewBox`, clear labels (`>= 12px`), and accessible `<title>`/`aria-label`.

### 6. Right Visual Pattern for the Data

| Need | Zero-Dep Implementation |
| :--- | :--- |
| Architecture / flow / sequence | Hand-crafted inline `<svg>` with clean boxes, orthogonal/curved arrows, semantic fills |
| Numeric comparison (2–12 items) | CSS bench bars (`.bench` grid with `tabular-nums`) or inline SVG bar/line chart |
| Timeline / phases | Vertical rail `<ol class="timeline">` with milestone markers |
| Structured comparison | Clean border-separated `<table>` with `overflow-x: auto` wrapper |
| Interactive explainer / slides | Vanilla JS tabs, sliders, filters, or keyboard-navigable (`ArrowLeft`/`ArrowRight`) slide sections |

## Minimal Reusable Scaffolds

```css
/* Bench bar */
.bench { display: grid; grid-template-columns: 140px 1fr 64px; gap: 12px; align-items: center; padding: 6px 0; }
.bench-track { height: 14px; background: var(--line-soft); border-radius: 6px; overflow: hidden; }
.bench-fill { height: 100%; background: var(--accent); border-radius: 6px; }
.bench-val { text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; }

/* Vertical timeline */
.timeline { list-style: none; padding: 0; margin: 0; position: relative; }
.timeline::before { content: ""; position: absolute; left: 8px; top: 6px; bottom: 6px; width: 2px; background: var(--accent); opacity: .3; }
.timeline li { position: relative; padding: 0 0 20px 30px; }
.timeline li::before { content: ""; position: absolute; left: 2px; top: 4px; width: 14px; height: 14px; border-radius: 50%; background: var(--surface); border: 2px solid var(--accent); }
```

## Pre-Delivery Anti-Slop Checklist

- [ ] Opens standalone from `file://` with zero external CDN dependencies and zero console errors.
- [ ] Verified on disk via `gwh stat <path>`.
- [ ] First viewport conveys the core conclusion clearly (no sparse bloat).
- [ ] Every substantive section uses a visual (SVG diagram, chart, bench bar, timeline, or table).
- [ ] Zero emoji icons, zero ASCII diagrams, zero pure `#000`, zero AI purple-glow defaults.
- [ ] Responsive below `768px`, no horizontal overflow, honors `prefers-reduced-motion`.
- [ ] All numbers and labels are real (or explicitly labeled `Demo` / `示例数据`).
