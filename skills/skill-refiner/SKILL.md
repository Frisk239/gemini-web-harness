---
name: skill-refiner
description: "Use when an existing Harness Skill has a concrete, evidence-backed defect such as wrong instructions, outdated commands, or a missing edge case — not for creating new skills or ungrounded style rewrites."
descriptions:
  zh-Hans: "已有 Harness Skill 出现有证据支撑的错误说明、过期命令或缺失边界时，用最小补丁精准修正。"
---

# Skill Refiner

Apply the smallest evidence-backed surgical patch to fix a concrete problem in an existing **Harness Skill**.

## When NOT to Use

- Creating a brand-new skill -> load `skill-creator` (`gwh skills inspect skill-creator`).
- No concrete failure trace or user correction -> stop and do nothing.
- The agent ignored correct instructions -> agent execution error, not a skill defect.

## Procedure

1. **Collect evidence.** Pin down the exact failure:
   - User feedback in the session ("this skill told me to run X, but the real command is Y"), or
   - A concrete failure trace where following the skill produced wrong output or a broken command.
   If the only claim is "could be clearer" with no specific defect, stop.

2. **Read the current skill.**
   ```powershell
   gwh skills inspect <name>
   ```
   Locate the skill's `SKILL.md` path and read the exact file with `gwh read` before editing.

3. **Attribute the root cause.**

   | Situation | Action |
   | :--- | :--- |
   | Skill text is factually wrong or references a removed command | Patch the skill |
   | Agent skipped or misread correct instructions | Do NOT change the skill |
   | CLI, flag, or environment changed | Update the skill to match reality |
   | Common case works, real edge case failed | Add the specific edge case |
   | Pure stylistic preference with no functional defect | Do NOT change |

   If the defect is not in the skill itself, explain why and stop.

4. **Draft a minimal surgical patch.** Record:
   ```text
   Problem:   <what is broken>
   Evidence:  <exact error trace, diff, or user quote>
   Rationale: <why this minimal edit fixes it without regressions>
   ```

5. **Self-check before editing.**
   - Does the edit directly fix the evidenced defect (not a vague nearby symptom)?
   - Could it break existing valid workflows?
   - Am I avoiding generic filler ("always be careful...")?
   - Is this a self-referential edit (`skill-refiner` editing itself)? Forbidden unless the user explicitly targets `skill-refiner`.

6. **Apply the edit safely.**
   - Use `gwh edit` on the workspace skill (`skills/<name>/SKILL.md` or `.harness/skills/<name>/SKILL.md`).
   - If the skill lives in read-only **Global Home** (`~/.gwh/skills/<name>/`), either create a workspace override in `.harness/skills/<name>/SKILL.md` or edit the source repository skill and re-run `gwh install` if the user owns the harness repo.

7. **Verify post-patch.**
   ```powershell
   gwh skills validate
   gwh skills inspect <name>
   ```
   Confirm frontmatter (`name`, `description`) is intact, size stays under 100KB, zero validation warnings were introduced, and the patched section reads cleanly.

## Hard Constraints

- **No secrets**: never store tokens, passwords, or private credentials in any skill.
- **Frontmatter sacred**: keep valid kebab-case `name` and trigger-only `description`.
- **Surgical scope**: one fix per patch; never rewrite an entire skill when a 3-line edit solves the defect.
- **Evidence mandatory**: if the evidence is ambiguous, report the ambiguity and stop rather than guessing.
