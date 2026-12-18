# HTML Report Format

Render the architectural review as a single self-contained HTML file at `.harness/state/artifacts/architecture-review-<timestamp>.html` (using Tailwind CDN + Mermaid ESM CDN). Mix Mermaid graphs with hand-crafted HTML/CSS/SVG visuals so diagrams match each structural pattern rather than looking uniform.

## Scaffold

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Architecture review for {{repo name}}</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <script type="module">
      import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs";
      mermaid.initialize({ startOnLoad: true, theme: "neutral", securityLevel: "loose" });
    </script>
    <style>
      .seam { stroke-dasharray: 4 4; }
      .leak { stroke: #dc2626; }
      .deep { background: linear-gradient(135deg, #0f172a, #1e293b); }
    </style>
  </head>
  <body class="bg-stone-50 text-slate-900 font-sans">
    <main class="max-w-5xl mx-auto px-6 py-12 space-y-12">
      <header>...</header>
      <section id="candidates" class="space-y-10">...</section>
      <section id="top-recommendation">...</section>
    </main>
  </body>
</html>
```

## Structure & Card Anatomy

- **Header**: Repo name, date, and compact legend (`solid box = module`, `dashed line = seam`, `red arrow = leakage`, `thick dark box = deep module`). No prose intro.
- **Candidate `<article>`**:
  - **Title**: concise deepening action (e.g., *"Collapse the Order intake pipeline"*).
  - **Badges**: strength (`Strong` emerald, `Worth exploring` amber, `Speculative` slate) + dependency category (`in-process`, `local-substitutable`, `ports & adapters`, `mock`).
  - **Files**: `font-mono text-sm`.
  - **Before / After diagram**: two side-by-side columns (~320px tall) carrying the main explanation.
  - **Problem** (1 sentence) & **Solution** (1 sentence).
  - **Wins**: bullets <= 6 words each using `codebase-design` vocabulary.
  - **ADR callout** (only if relevant): one line in an amber box.
- **Top Recommendation**: one larger card naming the top candidate, one-sentence rationale, and anchor link.

## Diagram Patterns (Mix & Match)

1. **Mermaid `flowchart` / `sequenceDiagram`**: Best for call chains, leakage edges (`classDef leak stroke:#dc2626,stroke-width:2px`), or round-trip collapse.
2. **Hand-built boxes + inline SVG arrows**: Best when showing one thick-bordered deep module absorbing greyed-out internal parts.
3. **Layered cross-section**: Stacked horizontal bands (`h-12 border-l-4`) contrasting 6 thin pass-through layers vs. 1 consolidated band.
4. **Mass diagram**: Interface rectangle vs. implementation rectangle — shallow (tall interface, short impl) vs. deep (short interface, tall impl).
5. **Call-graph collapse**: Nested call tree collapsed into one solid module with faded internals.

## Tone & Vocabulary Discipline

- Use exact `codebase-design` terms: **module, interface, implementation, depth, deep, shallow, seam, adapter, leverage, locality**.
- Never substitute generic buzzwords ("cleaner code", "easier to maintain", "component", "service", "API", "boundary").
- If a diagram requires a paragraph to explain, redraw the diagram.
- Static page only — no custom app JS beyond Mermaid initialization.
