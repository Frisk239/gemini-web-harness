---
name: graphify
description: "Use when answering structural questions about a large codebase (architecture, callers/callees, import chains, god nodes, communities) — especially when graphify-out/graph.json already exists — or when building/updating an AST knowledge graph via graphify CLI."
descriptions:
  zh-Hans: "当需要理解大型代码库架构、调用链、依赖关系与社区聚类（特别是已存在 graphify-out/graph.json 时），或用 graphify CLI 构建/增量更新 AST 知识图谱时使用。"
---

# Graphify (AST Knowledge Graph CLI via `gwh run`)

Turn a code repository into a persistent structural knowledge graph (`graphify-out/graph.json`, `graphify-out/GRAPH_REPORT.md`, `graphify-out/graph.html`) using the local `graphify` AST CLI through `gwh run` on Windows PowerShell 5.1.

## When to Use vs Plain `gwh grep` / `gwh outline`

- **If `graphify-out/graph.json` already exists**: query it FIRST before scanning raw files.
- **If no graph exists yet**: for a single lookup ("where is `foo` defined?"), `gwh grep` / `gwh outline` is faster. Build a graph when the repo is large/unfamiliar, you expect many cross-file architectural questions, or you need call chains, communities, and god nodes.

## Fast Path — Query an Existing Graph

Check existence with `gwh stat graphify-out/graph.json`. If present and the user is asking a codebase question (not requesting a rebuild), jump straight to CLI queries via `gwh run`:

### Precise Structural Lookups (Low Token Cost)

```powershell
gwh run "graphify def <Name>"                # definition file:line (supports Class.method or FILE:NAME)
gwh run "graphify callers <Name>"            # incoming call sites (includes rg cross-check)
gwh run "graphify callees <Name>"            # outgoing calls
gwh run "graphify callers <Name> --depth 3"  # multi-hop blast radius
gwh run "graphify chain <From> <To>"         # call path hop-by-hop with file:line
gwh run "graphify importers <ModuleOrFile>"  # files importing target
gwh run "graphify tests <Name>"              # test files exercising target
gwh run "graphify outline <File>"            # symbol outline with line numbers
```

### Broad Architectural Traversal (`query` / `path` / `explain`)

```powershell
gwh run "graphify query `"<keywords>`" --budget 2000"          # BFS broad neighborhood
gwh run "graphify query `"<keywords>`" --dfs --budget 2000"    # DFS trace specific chain
gwh run "graphify path `"<NodeA>`" `"<NodeB>`""                # shortest path between concepts
gwh run "graphify explain `"<NodeName>`""                      # single node and all connections
```

**Tip**: `graphify query` matches case-folded substrings (no stemming/synonyms). If a query returns zero hits, inspect node labels or check `references/query.md` for vocabulary expansion, then cite `source_location` from the graph output and verify details with `gwh read`.

## Build or Update the AST Graph (No Subagents, No MCP)

In Gemini Web **Task Mode**, run **deterministic AST-only extraction** via the `graphify` CLI (fast, zero API keys required).

### Step 1: Verify `graphify` CLI Availability

```powershell
gwh run "Get-Command graphify -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source"
```

If `graphify` is not installed, ask the user before installing (`uv tool install graphifyy` or `python -m pip install graphifyy`) — never hang or ask for an API key.

### Step 2: Run AST Build or Incremental Update

```powershell
# Full AST build on current workspace (or specific subfolder like src/)
gwh run "graphify build . --no-semantic"

# Incremental update after code edits
gwh run "graphify update"

# Optional HTML visualization (skip if graph > 5,000 nodes without warning user)
gwh run "graphify export html"
```

If your installed version of `graphify` uses subcommand flags slightly differently, inspect `gwh run "graphify --help"` first and run the exact supported AST build flag.

### Step 3: Verify Outputs & Summarize

1. Verify artifacts exist on disk:
   ```powershell
   gwh stat graphify-out/graph.json
   gwh stat graphify-out/GRAPH_REPORT.md
   ```
2. Read the top sections of `graphify-out/GRAPH_REPORT.md` via `gwh read` (or index it via `gwh ctx index graphify-out/GRAPH_REPORT.md --source graphify`) and report:
   - Graph counts (nodes, edges, communities)
   - **God Nodes**
   - **Surprising Connections**
   - **Suggested Questions** (pick the most illuminating bridge question and offer to trace it)
3. Note if `graphify-out/` is untracked in Git (`git status --short`) so the user can add it to `.git/info/exclude` or `.gitignore`.

## Honesty Rules

- Never invent an edge or call relationship not returned by `graphify` or verified via `gwh read` / `gwh grep`.
- Always quote `source_location` when citing graph facts.
- Never silently generate an HTML viz over 5,000 nodes without warning the user.
- Do **not** launch external MCP stdio servers or assume parallel subagent extraction inside Gemini Web **Task Mode**.

## Reference Files (Load on Demand)

Located under `${GWH_SKILL_DIR}/references/`:
- [`references/query.md`](references/query.md) — vocabulary expansion, BFS/DFS traversal, NetworkX fallback, path/explain recipes
- [`references/update.md`](references/update.md) — incremental `--update` and `--cluster-only` flows
- [`references/exports.md`](references/exports.md) — HTML, SVG, GraphML, Wiki, Obsidian export options
- [`references/github-and-merge.md`](references/github-and-merge.md) — cloning external repos and multi-path merges
