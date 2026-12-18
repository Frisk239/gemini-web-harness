# Environment Snapshot & Shell-Dialect Guard

Reference runtime profile for Gemini Web **Connected Workspace** on Windows 10/11 (aligned with ADR-0001 through ADR-0007).

## Runtime Facts
- **OS**: Windows 10/11 (PowerShell 5.1+), case-insensitive filesystem (`CaseSensitive=False`), symlinks disabled for non-admin (`Symlink=False`), UTF-8 supported (`UTF8=True`), hidden dirs supported (`.harness/`).
- **Local Sync**: Direct file edits and local PowerShell commands in the **Connected Workspace** take effect immediately on disk. **Cloud Sandbox** is prohibited for local workspace tasks (ADR-0003).
- **Primary Runtime**: `node` (Node.js >= 24 with built-in `node:sqlite` FTS5) — executes the self-contained zero-dependency CLI (`.harness/bin/gwh.mjs` inside Gemini Web Task Mode, or global `gwh` in local terminals).
- **Optional Local Tools**: `rg` (ripgrep), `git`, `python` (3.10+ for document/testcase skills), `soffice`, `pdftoppm`, `ffmpeg`.

## Shell-Dialect Guard (CRITICAL — Windows PowerShell 5.1)
1. **Self-Contained Invocation (ADR-0007)**: Inside Gemini Web Task Mode, set `$g = "<workspace>\.harness\bin\gwh.mjs"` and run `node --no-warnings=ExperimentalWarning $g <cmd>`. No Plan Mode exists; use `todo`, `wm`, and `handoff` for continuity.
2. **NO bash syntax**: Do NOT use `&&`, `||`, `<<'EOF'`, `rm -rf`, `head -n`, `tail -n`, `grep`, or `python3`.
   - Use `;` to chain PowerShell statements and check `$LASTEXITCODE`.
   - Pass multiline text or JSON payloads via `--args-file <path>` (preferred) or PowerShell `@'...'@ | node --no-warnings=ExperimentalWarning $g <cmd> --stdin`.
3. **BANNED shadowed commands**:
   - Do NOT call `bash` (broken WSL stub on many Windows hosts).
   - Do NOT call `find` (Windows `FIND.EXE`, not POSIX `find` — use `glob`).
   - Do NOT call `convert` (Windows disk utility, not ImageMagick).
   - Do NOT rely on symlinks (use real files).
4. **Encoding**: `gwh` automatically preserves UTF-8 / UTF-8-BOM / UTF-16LE / GB18030 and CRLF/LF on edit/write and handles UTF-8/GB18030 execution output decoding.
