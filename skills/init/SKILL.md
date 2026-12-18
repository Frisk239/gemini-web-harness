---
name: init
description: "Use when bootstrapping a coding repository for AI agents by generating or refreshing the root AGENTS.md (and optionally checking GEMINI.md / Workspace Overlay via gwh init) based on verified repo manifests and scripts."
descriptions:
  zh-Hans: "为代码仓库初始化 AI Agent 根说明文件 AGENTS.md（基于实际项目配置文件与脚本探测），并按需衔接 gwh init。"
---

# Init (`AGENTS.md` Bootstrap)

Generate an accurate, evidence-based root `AGENTS.md` (following the open `agents.md` convention) grounded strictly in the repository's actual manifests, CI configs, and layout — never guesses.

If the **Connected Workspace** is not a meaningful code repository, do **not** generate `AGENTS.md`; explain why.

## Bootstrap Procedure

### 1. Inspect the Workspace Shape & Ecosystem

Use `gwh glob` and `gwh read` to inspect top-level files and manifests (first match wins):

| Ecosystem | Manifest | Extract Commands From |
| :--- | :--- | :--- |
| Node.js / TS | `package.json` | `scripts.{dev,build,test,lint,typecheck}` + lockfile (`pnpm-lock.yaml` / `yarn.lock` / `package-lock.json`) |
| Python | `pyproject.toml` / `requirements.txt` | `[project.scripts]`, `pytest`, `ruff`, `mypy` configs |
| Rust | `Cargo.toml` | `cargo build`, `cargo test`, `cargo clippy`, `cargo fmt` |
| Go | `go.mod` | `go build ./...`, `go test ./...`, `go vet ./...` |

Also inspect:
- Top-level directories and their actual roles.
- CI workflows (`.github/workflows/`, `.gitlab-ci.yml`) for canonical test/build commands.
- Formatter/linter configs (`tsconfig.json`, `.eslintrc*`, `eslint.config.*`, `.prettierrc*`, `ruff.toml`).
- Default branch (PowerShell 5.1 safe):
  ```powershell
  gwh run "$b = git symbolic-ref --short refs/remotes/origin/HEAD 2>$null; if (-not $b) { $b = git config init.defaultBranch 2>$null }; if (-not $b) { $b = 'main' }; Write-Output $b"
  ```

### 2. Pre-Write Check on `<repo-root>/AGENTS.md`

Check with `gwh stat AGENTS.md`:
- **Does not exist** -> write the tailored template with `gwh write`.
- **Already exists** -> read it first (`gwh read AGENTS.md`) and **ask the user** to pick:
  1. **Skip** — keep existing `AGENTS.md` untouched (default if user declines).
  2. **Overwrite (with backup)** — save backup (or rely on `gwh write` rolling backup + explicit `.bak` copy if requested) and write fresh `AGENTS.md`.
  3. **Show diff** — display proposed changes so the user can merge selectively.

Pause until the user chooses before modifying an existing `AGENTS.md`.

### 3. Template (Keep Under 80 Lines)

Trim sections that do not apply to the repo. Keep commands verified against actual manifests:

```markdown
# AGENTS.md

<one-line project description from manifest or README>

## Setup & Commands
- Install: `<cmd>`
- Dev: `<cmd>`
- Build: `<cmd>`
- Test: `<cmd>`
- Lint / Typecheck: `<cmd>`

## Project Layout
- `<dir>/` — <purpose>

## Code Style & Conventions
- <3-5 concrete inferred conventions>

## Testing & Verification
- Unit / integration tests: `<cmd>`
- All checks must pass before finishing or opening a PR.

## Git & Security
- Branch from `<default-branch>`; avoid direct force-push.
- Never commit secrets (`.env`, tokens, credentials).
```

### 4. Optional `gwh` Workspace Overlay Check

If the user also wants the `gwh` **Workspace Overlay** (`GEMINI.md` + `.harness/`), tell them they can run `gwh init` (stealth `.git/info/exclude` by default, or `gwh init --commit` to share with a team). Do **not** inject `gwh`-specific clutter into `AGENTS.md` itself — `AGENTS.md` stays clean and universal for all coding agents.

### 5. Multi-Repo Workspace

If the workspace is a parent directory containing multiple independent git repos, create a concise root `AGENTS.md` explaining how the repos relate, and offer to bootstrap each sub-repo separately.

## Guardrails

- Base every command and path on files actually read via `gwh read` / `gwh glob`.
- Never run `git commit` automatically; let the user commit `AGENTS.md` when ready.
