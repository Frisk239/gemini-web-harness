---
name: to-questionnaire
description: "Use when a decision is blocked on information that lives in someone else's head and you need to generate a structured discovery questionnaire Markdown file for them to answer async or in a meeting."
descriptions:
  zh-Hans: "当决策受阻于他人掌握的信息时，通过极简访谈生成发给对方的结构化调研问卷 Markdown 文件。"
---

# To Questionnaire

Turn a decision the user cannot answer alone into a **discovery questionnaire**: a Markdown file they can hand to one recipient async or walk through in a meeting.

**Grill the send, not the subject.** Interview the user only about the *send* (which they already know): who receives it, and what answers are needed back. Target every question at the gap between what the recipient knows and what the user needs.

## Steps

1. **Who is it going to?** Ask in one concise exchange: the recipient's role, expertise, and relationship to the user. This determines tone and how much context the questionnaire must carry.
2. **What do you need back?** Ask in one exchange: the concrete decisions or facts the user must walk away able to make or confirm.
3. **Write the questionnaire.** Draft questions targeting every gap from steps 1–2 using the structure below. Save it via `gwh write` to `to-questionnaire-<slug>.md` in the **Connected Workspace** (or user-specified path), verify with `gwh stat`, and report the path.

## Document Structure

Order questions **most-important-first** (async often gets only one pass). Group under `##` themes when there are more than five questions. Every question asks **one idea** (never compound), with an answer stub `>` directly beneath and an optional one-line *Why this matters* only when misreading is likely.

```markdown
# <Questionnaire Title>

**Purpose:** why this questionnaire exists and the decision riding on it.

**From:** <user> | **To:** <recipient> | **How answers will be used:** <destination>

## Context

One short paragraph orienting a recipient who was not in the room.

## How to Answer

Deadline and rough effort. Partial answers and "I don't know" are helpful — flag uncertainty rather than skipping.

## <Theme Heading>

### What peak load must the system handle at launch?

*Why this matters: decides whether we provision burst capacity now or defer it.*

>

## Anything Else?

Anything we did not ask that we should know before deciding?

>
```
