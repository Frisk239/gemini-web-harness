---
name: skill-creator
description: "Use when creating a new Harness Skill from scratch, turning a repeated workflow into a reusable skill, restructuring a bloated skill, or validating and exporting a skill package."
descriptions:
  zh-Hans: "从零创建新 Harness Skill、将高频流程沉淀为技能、重构冗长技能或校验导出技能包时使用。"
---

# Skill Creator

Author, test, validate, and iterate **Harness Skills** for `gwh` using an evidence-driven RED-GREEN-REFACTOR discipline.

## Where Skills Live (`gwh` Priority Order)

1. `<Connected Workspace>/.harness/skills/<name>/SKILL.md` — project-private override (highest priority)
2. `<Connected Workspace>/skills/<name>/SKILL.md` — project-tracked skill
3. `~/.gwh/skills/<name>/SKILL.md` — **Global Home** personal skill shared across all projects

Pick `<Connected Workspace>` for repo-specific workflows; pick **Global Home** for cross-project skills.

## Core Loop

1. **Capture intent** — extract the workflow from the current session first (tools used, corrections made, output format). Confirm only real gaps: what the skill enables, exact trigger contexts, expected output, and concrete examples.
2. **Baseline test (RED)** — before drafting a discipline or technique skill, run 1–2 realistic pressure/application prompts without the skill (or inspect a real failure trace from the session). Record exact failure modes and rationalizations.
3. **Draft minimal `SKILL.md` (GREEN)** — address those concrete failures without filler or speculative edge cases.
4. **Validate mechanically** — run `gwh skills validate` and fix every error/warning.
5. **Test & refine (REFACTOR)** — try 2–3 realistic prompts with `gwh skills inspect <name>`, inspect both the output and tool trace, close loopholes, cut busywork, and repeat until clean.

## Directory Layout & Progressive Disclosure

```text
<skill-name>/
├── SKILL.md            # Required: metadata + core workflow (target <300-500 lines)
└── (optional, loaded on demand)
    ├── references/     # Heavy docs, schemas, checklists (>100 lines)
    ├── scripts/        # Reusable Python/Node helpers invoked via `gwh run`
    └── assets/         # Static templates or fixtures
```

Three-layer loading in `gwh`:
1. **Catalog metadata** (`name` + `description`) is shown by `gwh boot` and searched by `gwh skills search`.
2. **`SKILL.md` body** loads only when `gwh skills inspect <name>` runs (capped at 100KB; `${GWH_SKILL_DIR}` expands to the skill's directory).
3. **Bundled files** under `references/` / `scripts/` / `assets/` are read or executed only when a branch needs them.

## Frontmatter & CSO (Search Optimization) Rules

```yaml
---
name: kebab-case-skill-name
description: "Use when [specific triggering conditions, symptoms, and contexts — NEVER summarize the workflow]."
descriptions:
  zh-Hans: "简明中文触发条件（可选）。"
---
```

**CRITICAL CSO RULE — Description = Triggers ONLY, NOT Workflow Summary:**
- Start with `"Use when ..."` and front-load concrete triggers, symptoms, file types, or user intents within the **first 250 characters** (total <= 600 chars, hard max 1024).
- **Never summarize the skill's steps in `description`.** Testing proves that when a description summarizes the workflow, models shortcut by following the description and skip reading the full skill body.
- Write in third person. Include synonyms and exact tool/error keywords users or agents search for.
- `name` must be lowercase kebab-case (`a-z`, `0-9`, `-`), 1–64 chars, and match the directory name exactly.

```yaml
# BAD: summarizes workflow (model may skip the skill body)
description: "Use for TDD - write test first, watch it fail, write minimal code, refactor."

# GOOD: triggering conditions only
description: "Use when implementing any feature or bugfix, before writing production code."
```

## Authoring Standards for `gwh` + Windows PowerShell 5.1

- **Use `gwh` commands** (`gwh read/write/edit/patch/grep/glob/outline/run/checks/verify/ctx/todo/memory/wm/handoff/skills inspect`), never legacy MCP names or host-specific hooks.
- **No read-only plan locks** — keep workflows direct using `gwh todo`, `gwh wm`, and `gwh handoff`.
- **Windows PowerShell 5.1 safe** — use `python`, `$env:TEMP`, `;`, `$LASTEXITCODE`, `@'...'@`, or `--args-file` / `--stdin`. Never emit POSIX shell chaining or Unix-only commands.
- **Explain *why* over shouting** — imperative instructions with clear rationale outperform walls of ALL-CAPS bans. For discipline-enforcing skills, include a concise **Rationalization Table** and **Red Flags** list from real failures.
- **One great runnable example** beats five mediocre multi-language snippets.
- **No narrative one-offs** — capture reusable techniques, patterns, or references, not a story about one bug.
- **Check `writing-for-agents`** (`gwh skills inspect writing-for-agents`) for deeper guidance on context pointers, leading words, and pruning no-ops.

## Mechanical Validation & Optional Gemini Web Export

Always validate before finishing:
```powershell
gwh skills validate
```
Verify:
- Zero errors and zero legacy tool / forbidden-mode leaks.
- `gwh skills search "<trigger phrase>"` ranks the new skill in the top results.
- `gwh skills inspect <name>` expands `${GWH_SKILL_DIR}` cleanly.

If the user explicitly wants a standalone documentation-only skill uploaded directly to Gemini Web's native Skills menu:
```powershell
gwh skills export-zip <name> --out dist/<name>.zip
```
Note: Gemini Web native skill ZIPs exclude unsupported code files and have a 100-file cap; executable skills with scripts belong in **Global Home** (`~/.gwh/skills/`) and load via `gwh skills inspect`.

## Updating an Existing Skill

- For small evidence-backed fixes to an existing skill, use `gwh skills inspect skill-refiner` instead of rewriting from scratch.
- Always preserve the original `name` and directory name (never create `<name>-v2`).
