---
name: wait-what
description: "Use when the user stops mid-conversation because the previous explanation was confusing, jargon-heavy, or skipped context, and wants it re-pitched clearly using GLOSSARY.md terms."
descriptions:
  zh-Hans: "当用户对上一条解释没听懂、觉得术语过密或缺少上下文时，立即停下并用清晰直白的语言与 GLOSSARY.md 术语重新讲解。"
---

# Wait, What?

Stop moving forward. Your last message did not land for the user.

1. Check if `GLOSSARY.md` (or `CONTEXT.md`) exists via `gwh stat` / `gwh read` so you use the workspace's canonical vocabulary and avoid forbidden aliases.
2. Re-pitch the previous point cleanly in plain, concrete language (short sentences, active verbs, one idea per sentence, following the user's language — Simplified Chinese by default unless asked otherwise).
3. Supply the missing background context first (what problem we are solving right now, where we are in the task, and why this step matters) before stating the conclusion or question.
4. Keep it brief and confirm the user is aligned before resuming work.
