---
name: env_windows_profile
description: Reference runtime capability profile for Gemini Web Connected Workspace on Windows 10/11
type: environment
---

**Fact:** Gemini Web's Connected Workspace runs locally on Windows (PowerShell 5.1) with Node.js >= 24 (built-in `node:sqlite` FTS5) and immediate local disk sync, while sandboxing filesystem access to the connected workspace folder.

**Why:** Knowing the exact runtime and sandbox path boundary avoids shell-dialect errors (broken `bash` stub, Windows `FIND.EXE`, GBK decoding crashes, PowerShell `&&` failures), avoids bare `gwh` policy blocks, and keeps work on local disk rather than the disconnected Cloud Sandbox.

**How to apply:** Initialize projects with `gwh init` (default self-contained `.harness/bin/gwh.mjs`), run via `$g = "<workspace>\.harness\bin\gwh.mjs"; node --no-warnings=ExperimentalWarning $g <cmd>`, pass multiline/UTF-8 payloads via `--args-file <path>`, and never rely on symlinks.
