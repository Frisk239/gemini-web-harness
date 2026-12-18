---
name: pr
description: Use when writing a pull request body or summarizing a branch diff for reviewers with crisp visual summaries, before/after evidence, and merge risk analysis.
descriptions:
  zh-Hans: 在撰写 Pull Request 正文或面向评审者汇总分支改动（含结构化图解、前后证据与合并风险评估）时使用。
---

# Pull Request Body

Write concise, scannable PR descriptions using canonical `GLOSSARY.md` vocabulary. Skip preambles and lead with visuals and concrete evidence.

## Template

```markdown
## Summary

<diagram, diff-sketch, call tree, or file tree>

## Evidence

- **Before:** <screenshot / command output / failing test>
- **After:** <screenshot / command output / passing test>

## Merge Danger

**Door:** <one-way or two-way>

<optional: rollback note>

**Blast Radius:** <one-word scope>

<optional: concrete potential impact>
```

## Section Guidelines

### 1. Summary — Pick the Smallest Clear Visual
Choose only the 1–2 views that make the change immediately obvious (never dump every format):
- **Pseudocode**: for algorithms or state/cache logic
- **Call tree**: for runtime control flow changes
- **Component tree**: for UI hierarchy, state hooks, and module edges
- **Shallow file tree**: for refactors or new file responsibilities
- **Mermaid `sequenceDiagram` / `flowchart`**: for cross-module or async interactions
- **`diff` sketch** (on a component tree, file tree, call tree, or pseudocode): when the surrounding shape exists and only the delta matters
- **Full short code block**: when most of the shape is new and order/ownership matters

Place each visual directly beside the brief sentence it supports.

### 2. Evidence — Fresh Before/After Proof
Gather verified command results via `gwh verify` / `gwh checks` before drafting:
- **Visual changes**: before/after screenshots (verified on disk via `gwh stat` if generated locally).
- **Code/CLI changes**: exact test/build commands and observed before/after outputs (never fabricate or extrapolate).

### 3. Merge Danger — Reversibility & Impact
- **Door**: **Two-way** (cheap, clean rollback) vs. **One-way** (migrations, schema changes, destructive deletes, external contract breaks).
- **Blast Radius**: one-word scope (`isolated`, `module`, `workspace`, `public-api`, `global`) plus any concrete downstream risks.

### Publishing via PowerShell 5.1
When creating the PR via `gwh run`, write the body to `$env:TEMP` with a PowerShell here-string (`@'...'@`) and pass `--body-file` to avoid shell quoting issues:
```powershell
$prBody = Join-Path $env:TEMP "gwh-pr-body.md"
@'
...
'@ | Set-Content -Path $prBody -Encoding UTF8
gh pr create --title "<title>" --body-file $prBody
Remove-Item $prBody -ErrorAction SilentlyContinue
```

See [CREDITS.md](./CREDITS.md) for visual-menu attribution.
