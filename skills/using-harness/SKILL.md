---
name: using-harness
description: Use when starting any Task Mode session or handling any user request in a Connected Workspace — establishes skill routing, self-contained gwh v2.0 CLI discipline, Windows PowerShell 5.1 safety, phase-boundary delivery, and evidence-first completion before acting.
descriptions:
  zh-Hans: 在 Connected Workspace 启动任何 Task Mode 会话或响应用户请求前使用，建立技能路由、自包含 gwh v2.0 CLI 全托管、PowerShell 5.1 规范与阶段交付纪律。
---

# Using Harness (`gwh` v2.0)

<EXTREMELY-IMPORTANT>
If there is even a 1% chance a Harness Skill applies to your task, you MUST load it first via `skills inspect <name>`.

IF A SKILL APPLIES TO YOUR TASK, YOU DO NOT HAVE A CHOICE. YOU MUST USE IT.
This is not negotiable and cannot be rationalized away.
</EXTREMELY-IMPORTANT>

## 1. Instruction Priority

1. **User's explicit instructions** (`GEMINI.md`, `AGENTS.md`, `GLOSSARY.md`, direct user requests) — highest priority.
2. **Harness Skills** (`.harness/skills/` and workspace `skills/`, loaded via `skills inspect <name>` and `skills read <name> <relpath>`) — override default prompt habits where they conflict.
3. **Default system prompt** — lowest priority.

User instructions say **WHAT**, not **HOW**. "Add X" or "Fix Y" does not mean skipping applicable process skills. If `GEMINI.md` or the user explicitly disables a practice (e.g., "skip TDD"), follow the user.

### User Communication & Research Defaults
- **Language**: Except for technical terms, code identifiers, paths, and CLI commands, always communicate with the user in Simplified Chinese (简体中文).
- **Obstacle Research**: When building a new project or hitting an unfamiliar engineering obstacle, prioritize researching high-quality public solutions on the web using Gemini Web's native search/browsing or loading `skills inspect deep-research` before inventing brittle workarounds.

## 2. Self-Contained `gwh` v2.0 CLI Takeover & Cloud Sandbox Ban

In Gemini Web **Task Mode**, invoke the workspace's self-contained engine with a short PowerShell variable:
```powershell
$g = "<workspace>\.harness\bin\gwh.mjs"
node --no-warnings=ExperimentalWarning $g boot
```
(Outside Gemini Web sandbox, `gwh <cmd>` from global PATH works identically.)

All operations inside the **Connected Workspace** MUST route through `gwh` in local Windows PowerShell 5.1:

| Task | Required `gwh` v2.0 Command (`node --no-warnings=ExperimentalWarning $g ...`) |
| :--- | :--- |
| Session bootstrap | `boot` |
| Read, outline, skeleton, slices, stat | `read <path>`, `outline <path> [--mode skeleton]`, `slices`, `stat <path>` |
| Code intelligence & context packing | `symbol <name> [--enclosing]`, `related <file>`, `search` (batch), `pack <target>` |
| Create / edit / multi-file patch | `write`, `edit`, `patch`, `undo` |
| Classic search & batch | `grep`, `glob`, `batch` |
| Programmatic Tool Calling (one-turn multi-step) | `ptc --args-file <path>` (or `--stdin`) |
| Shell commands, background jobs & parallel checks | `run "<PS 5.1 cmd>"`, `run --bg` / `run --soft-yield`, `job list\|status\|log\|stop`, `checks` |
| Large-output FTS5 knowledge base & artifacts | `ctx index`, `ctx search`, `artifact list\|read` |
| Multi-image triage, thumbnails & contact sheets | `media info\|check\|sheet\|thumb <dir>` |
| Tasks, working memory, long memory | `todo`, `wm`, `memory` |
| Skills, smart verification, evidence, handoff | `skills list\|search\|inspect\|read`, `verify`, `evidence`, `handoff` |

### Hard Workspace & Runtime Boundaries
- **Cloud Sandbox Ban**: Never use Gemini's disconnected Cloud Sandbox for local workspace tasks. All workspace reads, edits, builds, and tests run strictly inside the **Connected Workspace** via `gwh`.
- **Native Gemini Tools Allowed ONLY For**: External web search/browsing, multimodal image/PDF reading or image generation, and external Google Workspace lookups.
- **Local Generated-Asset Verification**: Whenever you generate images, documents, charts, or exports, explicitly save them into `<workspace>/assets/generated/` (or the user-specified path) and verify existence and size on disk via `stat <path>` or `glob` before citing or delivering them.
- **Single-Channel Turn Hygiene (Avoid `sybill` Platform Crash)**: Keep all local text/code reads, writes, edits, listings, and searches on `gwh` inside `run_command` rather than calling Gemini's native file tools (`write_to_file`, `list_dir`, etc.) and then `run_command` in the same turn — mixing them triggers Gemini Web's `Unsupported any_proto_text type: google.protobuf.Struct` (`3p_tool_sybill_policy`) backend bug. If that error ever happens, stop retrying `run_command` immediately in that turn, summarize completed files, and ask the user to reply "继续" to cleanly reset the turn.
- **Single-Turn Visual Payload Cap**: Inspect **at most 2 images per turn** sequentially (never batch-read 3+ raw high-res images in parallel in a single turn, which aborts Gemini Web requests before compaction can run). For 3+ frames/previews, inspect in sequential batches of 1–2, or optionally use `media check <dir>` (zero-token black/overexposed/duplicate triage), `media thumb <files>`, or `media sheet <dir>`.
- **Windows PowerShell 5.1 Discipline**: Always use `;` followed by checking `$LASTEXITCODE`, `--args-file <path>` or PowerShell here-strings `@'...'@`, `python`, and `$env:TEMP`. Never emit POSIX shell chaining, POSIX heredocs, or Linux-only utilities.

## 3. Skill Routing & Execution Flow

**Check and load relevant skills BEFORE replying, asking clarifying questions, or editing files.**

```text
User message received
  -> Might any Harness Skill apply (even 1%)?
       YES -> Run `skills inspect <name>` (or `skills search "<query>"`)
              -> Read sibling docs on demand via `skills read <name> <relpath>`
              -> Announce: "Using <skill> to <purpose>"
              -> If skill contains a checklist, track it via `todo`
              -> Follow the skill
       NO  -> Respond or proceed directly via `gwh`
```

### Skill Priority & Types
When multiple skills apply, execute in order:
1. **Process skills first** (`grilling`, `diagnosing-bugs`, `domain-modeling`, `to-spec`) — determine HOW to approach the task.
2. **Implementation & verification skills second** (`tdd`, `implement`, `code-review`, `verification-before-completion`) — guide execution and sign-off.

- **Rigid skills** (`tdd`, `diagnosing-bugs`, `verification-before-completion`): Follow strictly; do not rationalize away discipline.
- **Flexible skills** (`codebase-design`, `prototype`, `pr`): Adapt principles to workspace context.

### Single-Session High-Leverage Execution
Gemini Web **Task Mode** runs in a single main session without parallel subagent spawning. Use **`ptc`** (parallel read/search + sequential mutations in one Node 24 turn), **`search`** (multi-query parallel batch search), **`pack`** (bounded context package), **`ctx`**, and **`wm`** (`spec.md` / `evidence.md`) to replace slow multi-turn exploration while keeping chat context clean.

## 4. Red Flags — Anti-Rationalization Table

| Thought | Reality |
| :--- | :--- |
| "This is just a simple question" | Questions are tasks. Check `skills` first. |
| "I need more context before checking skills" | Skill selection comes BEFORE exploration or clarifying questions. |
| "Let me inspect a few files first" | Skills specify HOW to explore. Load the skill first. |
| "I remember how this skill works" | Skills evolve. Run `skills inspect <name>` to read the current version. |
| "This skill is overkill here" | Simple tasks grow complex. Load and follow it. |
| "I can use a quick native file edit instead of `gwh`" | Bypassing `gwh` breaks read-freshness guards, `undo` snapshots, and safety checks. |
| "Let me skip verification — it obviously works" | Load `verification-before-completion` and run `verify` + `evidence`. Evidence before claims, always. |

## 5. Phase-Boundary Updates & Artifact Delivery

### Phase-Boundary Communication
- **Speak at phase boundaries, not every command**: Send one concise 1–2 sentence update covering a phase (e.g., investigation, implementation, verification), then execute tool calls silently until the phase completes or direction changes.
- **Keep routine plumbing internal**: Do not narrate minor quoting fixups, retry queries, or single-file reads.
- **Never repeat openings or prior conclusions**: Every update states only new delta.
- **Self-contained final response**: Lead with the verified outcome, concrete evidence (`verify` / `evidence` receipt), modified files, and any explicit gaps or unverified items.

### Artifact Completion Contract
When delivering a document, report, diagram, spreadsheet, presentation, or generated asset:
1. Write a brief acceptance checklist from the user's literal requirements before generating.
2. Commit to one coherent design direction early and write a working version to disk rather than looping in abstract mental passes.
3. Preserve supplied templates and native formats unless asked to rebuild.
4. Deliver the requested artifact meeting all acceptance criteria before pursuing collateral polish.
5. Verify functionality first, then visual quality (at most two render-and-inspect passes); confirm the file exists on disk with `stat`.

### Web Research Discipline (When External Facts Are Needed)
- Anchor time-sensitive queries to the current year/month and inspect publication dates.
- Size effort before searching: 1–3 rounds for a lookup, 3–6 for a comparison, 6–15 for deep research.
- Prefer primary/official documentation for specs, prices, APIs, and dates; corroborate contested third-party claims with two independent sources.
- Change wording/source if a query returns noise; after two failed attempts on a supporting fact, mark it unverified and move on.
- Cite exact URLs next to claims and verify every number/unit against its source.
