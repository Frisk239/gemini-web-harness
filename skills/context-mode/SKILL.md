---
name: context-mode
description: "Use when processing large logs, build or test output, long docs, API responses, CSV/JSON datasets, git history, or any command output that could exceed 20 lines and bloat the conversation window."
descriptions:
  zh-Hans: "处理大日志、构建测试输出、长文档、大型 JSON/CSV 或长 git 历史时使用，通过 gwh run 溢盘与 gwh ctx FTS5 索引控制上下文膨胀。"
---

# Context Mode (`gwh run` + `gwh ctx`)

Keep large raw outputs out of the conversation window. In Gemini Web **Task Mode**, every kilobyte of raw log or JSON dumped into chat degrades reasoning across the rest of the session. Route large reads and commands through `gwh run` (dual-track output hygiene) and `gwh ctx` (Node 24 SQLite FTS5 knowledge base).

## Decision Tree

```text
About to inspect a large file, command output, or dataset?
├── File you plan to EDIT?
│   └── Use `gwh read` (required by read-before-edit freshness guard)
├── Short command (<20 lines, e.g. git status, node -v)?
│   └── Use `gwh run "<cmd>"` directly
├── Large command output (tests, builds, git log, API responses, CLI dumps)?
│   ├── Run once and inspect summary?
│   │   └── `gwh run "<cmd>"` (auto-spills >30KB success to `.harness/state/artifacts/`
│   │       with a 2KB preview; failures keep head 5KB + tail 5KB)
│   └── Need multiple follow-up queries over the output?
│       └── Capture to file -> `gwh ctx index <path> --source <tag>` -> `gwh ctx search ...`
└── Large local file to analyze (logs, CSV, JSON, long specs, changelogs)?
    ├── Multi-query lookup across headings/sections -> `gwh ctx index <path> --source <tag>` -> `gwh ctx search`
    └── Aggregation / filtering / stats -> `gwh run "python ..."` or `gwh run "node ..."` printing only findings
```

## Core `gwh` Commands

### 1. Dual-Track Execution Hygiene (`gwh run` & `gwh artifact`)

`gwh run` automatically protects your context window:
- **Success > 30KB**: spills full stdout to `.harness/state/artifacts/<id>.txt` and returns a `<persisted-output>` block with a 2KB preview and artifact ID.
- **Failure (non-zero exit)**: preserves **head 5KB + tail 5KB** (so stack traces at the bottom survive) with middle truncation.
- **Empty output**: prints `(completed with no output)`.

Inspect a spilled artifact on demand without loading all of it:
```powershell
gwh artifact list
gwh artifact read <id> --offset 1 --limit 80
```
Or index the spilled artifact into FTS5 for targeted multi-query search:
```powershell
gwh ctx index ".harness/state/artifacts/<id>.txt" --source "test-run"
gwh ctx search "TypeError" "ECONNREFUSED" --source "test-run"
```

### 2. Local FTS5 Knowledge Base (`gwh ctx`)

Index any large workspace file (logs, specs, API dumps, changelogs, docs) into `.harness/state/kb.sqlite` and query with BM25 ranking:

```powershell
# Index a file with a clear source label
gwh ctx index "docs/large-spec.md" --source "spec"

# Batch multiple focused queries in ONE call (preferred over separate calls)
gwh ctx search "authentication token refresh" "rate limit retry" --source "spec" --limit 8

# Check indexed sources and chunk counts
gwh ctx stats

# Permanently wipe the index when starting a different investigation
gwh ctx purge --confirm
```

### 3. One-Shot Local Script Analysis (`python` / `node`)

When you need counts, grouping, diffs, or schema stats from a large JSON/CSV/log file, run a short local script via `gwh run` that computes in-process and prints only concise findings (never dump the raw file).

```powershell
gwh run "node -e `"const fs=require('fs'); const d=JSON.parse(fs.readFileSync('data/report.json','utf8')); console.log('records:', d.length, 'errors:', d.filter(x=>x.status==='error').length);`""
```

For multi-line PowerShell/Python/Node analysis scripts, write a scratch script under `.harness/tmp/` via `gwh write` and execute it with `gwh run "python .harness/tmp/analyze.py"` — never fight PowerShell quoting or use bash heredocs.

## Search Query Strategy

- **Use 2–4 specific technical terms per query** — BM25 ranks chunks matching more terms higher.
- **Always pass `--source`** when multiple documents are indexed to avoid cross-source noise.
- **Batch all questions in one `gwh ctx search` call** instead of issuing 5 separate commands.
- **Capture full, filter downstream**: let `gwh run` or file capture record the complete output, then query via `gwh ctx search` or `gwh grep` instead of truncating with `Select-Object -First 20` before knowing where the error is.

## Critical Rules

1. **Always print findings to stdout** when running analysis scripts — silent scripts waste a turn.
2. **Analyze, do not dump** — print exact IDs, file:line locations, counts, and anomalies instead of raw payloads.
3. **Use `gwh read` for files you will edit** — `gwh edit` and `gwh write` require a fresh `gwh read` record.
4. **Never re-index text already in context** — if the output is already short and visible, use it directly.
5. **Windows PowerShell 5.1 only** — use `python` (not bare Unix Python names), `$env:TEMP`, `;`, and `$LASTEXITCODE`.

## Reference Files

Read only the reference matching your task (paths relative to `${GWH_SKILL_DIR}`):
- [`references/anti-patterns.md`](references/anti-patterns.md) — common mistakes that bloat context or lose errors
- [`references/patterns-javascript.md`](references/patterns-javascript.md) — Node.js 24 recipes for JSON, API, and package analysis
- [`references/patterns-python.md`](references/patterns-python.md) — Python stdlib recipes for CSV, logs, and diffs
- [`references/patterns-powershell.md`](references/patterns-powershell.md) — PowerShell 5.1 recipes for build, test, and git summaries
