# Self-Contained Workspace Overlay by Default

We will make `gwh init` copy a self-contained **Workspace Overlay** into every initialized project (`.harness/bin/gwh.mjs`, `.harness/skills/`, and `.harness/workflows/`, hidden from `git status` via `.git/info/exclude` per ADR-0004) and invoke it via `node --no-warnings=ExperimentalWarning .\.harness\bin\gwh.mjs <cmd>`, while keeping **Global Home** (`~/.gwh`) strictly as the host-side installation and template source for `gwh init`. When `--cwd` is omitted and `process.cwd()` does not contain `.harness/config.json`, `gwh.mjs` automatically infers the workspace root from its own `<root>/.harness/bin/gwh.mjs` location.

Live A/B testing in Gemini Web **Task Mode** empirically proved two host constraints that make global-runtime execution impossible inside Gemini Web's Windows filesystem sandbox:
1. Bare `gwh` shim invocation is blocked at the platform policy layer, whereas `node` (`v24.14.1`) executes cleanly (`exit=0`).
2. Gemini's Windows filesystem sandbox defaults `cwd` to `C:\Users\<user>\.gemini\users\user1` and restricts filesystem visibility strictly to the **Connected Workspace**, blocking access to `C:\Users\<user>\.gwh\dist\gwh.mjs` (`MODULE_NOT_FOUND`) and `~/.gwh/skills/`.

## Considered Options
- **Global-runtime execution with thin per-workspace init (replaced ADR-0002)**: Eliminates per-repo copies of `gwh.mjs` and skills, but fails completely inside Gemini Web's sandboxed PowerShell because neither the global `gwh` PATH shim nor `~/.gwh/` is accessible from **Task Mode**.
- **Opt-in `--standalone` flag only**: Leaves the default `gwh init` broken in Gemini Web unless users remember an extra flag on every project.

## Consequences
- Every **Connected Workspace** initialized with `gwh init` works out-of-the-box inside Gemini Web **Task Mode** with zero external path dependencies, even when invoked before `Set-Location`.
- `--thin` remains available for users who want a minimal overlay outside Gemini Web, and `--with-office` opts into copying heavier local Office skills (`docx`, `xlsx`, `pdf`, `ppt-master`) into `.harness/skills/`.
- All file mutations, searches, edits, patches, and state operations remain strictly confined to the resolved workspace root (`cwd`), rejecting `..` and symlink traversal outside it.
