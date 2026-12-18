---
name: handoff
description: "Generate a lossless 9-section structured handoff pack for resuming work in a fresh Gemini Web Task Mode chat."
argument-hint: "[optional next-session focus or task slug]"
skills:
  - using-harness
---

# Workflow: Structured Session Handoff

Next-session focus: `$ARGUMENTS`

1. **Sync persistent state first**:
   - Review open tasks with `gwh todo read` and update via `gwh todo write` if any status changed.
   - If working on a multi-step task in Working Memory, update accepted truth (`spec`) and open issues/contradictions (`evidence`) via `gwh wm update`.
2. **Generate the 9-section handoff snapshot**:
   - Run `gwh handoff`.
   - Verify the saved `.harness/state/handoff-<ts>.md` file via `gwh stat`.
3. **Audit & redact before delivering**:
   - Confirm the handoff explicitly preserves: verbatim user constraints, exact failing/passing command evidence, top recently modified files, open todos, active working-memory pointers, and the exact next concrete step for `$ARGUMENTS`.
   - Confirm **zero** secrets, tokens, or credentials appear in the handoff file.
4. **Provide resume instructions**:
   - Give the user the saved handoff file path and a 1-line prompt they can paste into a fresh Gemini Web **Task Mode** chat right after `/gwh`:
     `"继续上次交接：请用 gwh read 读取 <handoff-path> 并从 Next Step 继续。"`
