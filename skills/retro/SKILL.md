---
name: retro
description: "Use when conducting a retrospective on a completed coding session, extracting evidence-backed lessons from failures or retries, or proposing improvements to GEMINI.md, AGENTS.md, checks, coding standards, or Harness Skills."
descriptions:
  zh-Hans: "在开发任务结束后做会话复盘，提炼有证据的经验教训，并改进项目护栏、检查脚本、规范文档或 Harness Skill。"
---

# Session Retrospective

Turn concrete failures, retries, wasted tool calls, and workflow gaps from a coding session into a small set of high-leverage improvements to the agent's **environment** (not one-off preferences).

## Steps

1. **Load steering reference**: run `gwh skills inspect writing-for-agents` so any proposed doc or skill edit follows single-source-of-truth and anti-no-op rules.
2. **Gather primary evidence**: review the current session (or specified handoff/log files in `.harness/state/` and `git log`). For each candidate lesson, record:
   - **Event**: what happened (concrete file, command, error, or commit).
   - **Cause**: demonstrated root cause, separated from hypotheses.
   - **Lesson**: what should change to prevent recurrence.
   - **Impact**: safety/data, correctness, efficiency, or preference.
   Skip unsupported opinions and one-off quirks. Redact any credentials or private data.
3. **Audit improvement categories**:
   - **Automated checks (highest priority)**: could a lint rule, typecheck, unit test, or `.harness/config.json` `verify.commands` entry have caught the mistake deterministically? Inspect `package.json` / CI / `.harness/config.json` first — an unwired or missing guardrail is a top finding. For recurring review corrections, load `taste-to-checks` (`gwh skills inspect taste-to-checks`).
   - **Coding standards**: classify violations first. Mechanical patterns (banned API, import shape, file placement) belong in deterministic checks, not prose. Reserve `CODING_STANDARDS.md` (read during `code-review`) for genuine judgment calls.
   - **Navigation pointers**: did the agent struggle to locate files or miss hidden dependencies? Add one crisp navigation pointer to `GEMINI.md` / `AGENTS.md` or a doc index.
   - **Steering file bloat & no-ops**: is `GEMINI.md` / `AGENTS.md` oversized (>80 lines) or carrying instructions the model already follows by default? Prune or push details into disclosed docs or skills.
   - **Tool & context economy**: did expensive reads or noisy commands bloat context where `gwh grep`, `gwh outline`, `gwh ctx`, or `gwh batch` should have been used?
   - **Harness Skills**: did a skill have an outdated step or missing edge case? Propose a surgical fix via `skill-refiner` (`gwh skills inspect skill-refiner`).
   - **Information access**: was a crucial read-only log, command, or schema unavailable to the agent?
4. **Find the right home** (read existing guidance before proposing additions):

   | Lesson Type | Best Destination |
   | :--- | :--- |
   | Mechanical mistake | Deterministic test, lint rule, or `.harness/config.json` `verify.commands` |
   | Repo-wide navigation / hard constraint | `GEMINI.md` or `AGENTS.md` (keep <80 lines) |
   | Review-only judgment rule | `CODING_STANDARDS.md` |
   | Reusable multi-step workflow | Relevant **Harness Skill** under `skills/` or `~/.gwh/skills/` |
   | Durable project/user fact (only if user asks) | `gwh memory write` |

   Prefer correcting an existing rule over adding a parallel document.
5. **Present findings in severity order**: report each lesson with its evidence, proposed destination, and minimal change. Do **not** modify memory, commit, or open issues unless the user explicitly asks you to apply the changes.

## Implementation vs Review Separation

Implementation turns carry the heaviest context pressure (exploration, editing, debugging). Review turns (`code-review` / `evidence-first-review`) inspect a bounded diff with minimal noise. Therefore, keep `GEMINI.md` / `AGENTS.md` lean for implementation and place review-time judgment standards in `CODING_STANDARDS.md` — while promoting mechanical rules into `gwh verify` checks that run automatically.
