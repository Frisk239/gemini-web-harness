# GEMINI.md — Workspace Harness Router (`gwh` v2.1)

This **Connected Workspace** uses **Gemini Web Harness (`gwh` v2.1)** via its self-contained local engine:
`$g = ".\.harness\bin\gwh.mjs"; node --no-warnings=ExperimentalWarning $g <cmd>`

## Quick Entry
- First run `$g = "<workspace>\.harness\bin\gwh.mjs"; node --no-warnings=ExperimentalWarning $g boot` to load the PowerShell 5.1 guard, CLI syntax cheatsheet, Git/todo/jobs/memory snapshot, and local skill catalog.
- Use `node --no-warnings=ExperimentalWarning $g <cmd>` for files (`read`/`edit`/`patch`/`write`/`undo`/`stat`), code intelligence (`symbol`/`related`/`outline --mode skeleton`/`slices`/`search`/`pack`/`grep`/`glob`), multi-step `ptc`, background jobs (`run --bg`/`--soft-yield`, `job list|status|log|stop`), media inspection (`media info|check|sheet|thumb`), and state (`ctx`/`todo`/`memory`/`wm`/`handoff`).
- Avoid mixing native file tools (`write_to_file`/`list_dir`) with `run_command` in the same turn (prevents Gemini Web's `Unsupported any_proto_text` / `3p_tool_sybill_policy` error); if it ever occurs, stop retrying and ask the user to reply "继续" to reset the turn.
- When inspecting images/renders/screenshots, view **at most 2 images per turn** sequentially to avoid single-turn request payload aborts (optionally use `media check`, `media thumb`, or `media sheet`).
- Pass multi-line or UTF-8 JSON payloads via `--args-file <path>` (or UTF-8 `--stdin`).
- Load local guides on demand via `skills search` -> `skills inspect <name>` -> `skills read <name> <relpath>`; render templates via `workflows render <debug|review|verify|handoff>`.

## Workspace Pointers (Read On Demand)
- `AGENTS.md` — repository build/test/style overview (if present)
- `GLOSSARY.md` / `CONTEXT.md` — canonical domain vocabulary and `_Avoid_` aliases (if present)
- `.harness/config.json` — `verify.commands`, `doneChecks`, `exec`, and `ptc` settings
- `.harness/memory/MEMORY.md` — cross-session project facts (`memory list`)
- `.harness/working-memory/` — active task `spec.md` + `evidence.md` (`wm list`)

## Project Gates & Continuity
- Before finishing mutations, run `node --no-warnings=ExperimentalWarning $g verify` (auto-detects stack checks + machine `doneChecks` + open-todo/conflict gates) and `evidence` / `stat` on generated assets under `assets/generated/`.
- Before switching chats or on long sessions, run `node --no-warnings=ExperimentalWarning $g handoff` to save a 9-section resume pack under `.harness/state/`.
