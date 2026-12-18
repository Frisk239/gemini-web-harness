---
name: gwh
description: "Use when working inside a connected local project folder in Task Mode to use the workspace's self-contained .harness/bin/gwh.mjs CLI for safe edits, code intelligence, programmatic tool calling, background jobs, and verification checks."
---

# Local Project Workflow with `.harness/bin/gwh.mjs`

This guide helps you collaborate with the user inside a connected local project folder using Node.js and the workspace's self-contained `gwh` v2.1 CLI in Gemini Web Task Mode.

## 1. Workspace Check & Shortcut

- At the start of a local-folder session, set a short variable in local PowerShell and run `boot`:
  `$g = "<workspace>\.harness\bin\gwh.mjs"; node --no-warnings=ExperimentalWarning $g boot`
- If local PowerShell is unavailable in this chat, politely inform the user in Simplified Chinese:
  > 请切换到 Gemini 网页版的 Task Mode 并挂载本地项目目录，然后重试 `/gwh`。
- If `.harness\bin\gwh.mjs` is not present in the connected folder yet, politely let the user know they can initialize the folder on their machine with `gwh init` and try again.

## 2. Local File, Code Intelligence & Command Workflow

- Keep all local text file reads, writes, edits, directory listings, searches, and commands on `node --no-warnings=ExperimentalWarning $g <cmd>` inside the same PowerShell channel rather than mixing native file tools (`write_to_file`, `list_dir`, etc.) with `run_command` in one turn—mixing them can trigger a platform `Unsupported any_proto_text type: google.protobuf.Struct` (`3p_tool_sybill_policy`) error on subsequent commands:
  - **Files**: `read`, `edit`, `patch`, `write`, `undo`, `stat`
  - **Code intelligence**: `symbol`, `related`, `outline --mode skeleton`, `slices`, `search`, `pack`, `grep`, `glob`
  - **Programmatic Tool Calling (PTC)**: use `ptc --args-file <path>` (or `--stdin`) to batch multi-step investigation, filtering, or coordinated refactors in a single turn with structured return shortening
  - **Execution & jobs**: `run`, `run --bg` / `run --soft-yield`, `job list|status|log|stop`, `checks`, `artifact`
  - **Visual & media helpers**: `media info|check|sheet|thumb` (objective frame triage, optional contact sheets, and lightweight thumbnails)
  - **State & context**: `ctx`, `todo`, `memory`, `wm`, `handoff`
- **Fast recovery on platform serialization errors**: if `run_command` fails with `Unsupported any_proto_text` or `3p_tool_sybill_policy`, do not retry `run_command` in the same turn (retries repeat the same error); summarize saved files and ask the user to reply "继续" so the next turn starts cleanly.
- In Windows PowerShell 5.1, pass multi-line text or UTF-8 JSON payloads via `--args-file <path>` (or UTF-8 piped `--stdin`), following the PowerShell syntax notes from `boot`.
- Review any status notices or warnings returned by the CLI (such as externally modified files, repeated failing commands, or unverified edits) and address them cleanly.

## 3. Web Search, Assets & Local Guides

- Continue using Gemini's built-in web search and image tools normally; save generated images, HTML pages, or deliverables into `<workspace>/assets/generated/` (or the user-requested path) and confirm existence via `node --no-warnings=ExperimentalWarning $g stat <path>` before reporting saved (explain honestly if only an in-chat preview is available).
- **Safe multi-image inspection**: to avoid hitting Gemini Web's single-turn request payload limit, inspect **at most 2 images per turn** sequentially (avoid loading 3+ high-resolution images in parallel in one turn). When checking many frames or screenshots, you may inspect 1–2 per turn, run `media check <dir>` for fast pixel/black-frame/duplicate triage, or optionally build compact thumbnails (`media thumb`) or overview grids (`media sheet`).
- Discover specialized local guides via `skills search "<keywords>"`, open one with `skills inspect <name>`, read supporting references via `skills read <name> <relpath>`, and render workflows via `workflows render <debug|review|verify|handoff> --args "..."`.

## 4. Communication & Verification

- Respond in concise Simplified Chinese by default (English for code, commands, paths, and technical terms), sharing brief updates at clear milestones.
- Complete all requested steps cleanly, pausing only when user input or a genuine blocker requires a decision.
- After the final edit, run `node --no-warnings=ExperimentalWarning $g verify` (and `evidence` / `stat` for deliverables), cite the observed outputs and verified paths, and state any untested or failing items honestly.
