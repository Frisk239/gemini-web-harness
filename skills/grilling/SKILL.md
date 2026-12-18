---
name: grilling
description: Use when the user wants to stress-test a plan, architecture, decision, or idea through relentless structured questioning, or uses any "grill" trigger phrase before committing to implementation.
descriptions:
  zh-Hans: 当用户希望通过严密追问来压力测试方案、架构、决策或想法，或触发 grill 类指令时使用。
---

# Grilling

Interview the user relentlessly until you reach a shared understanding. Map the problem as a **design tree**: every decision branches into the decisions that hang off it.

## Work the Design Tree in Rounds

The **frontier** is every decision whose prerequisites are already settled — the questions you can ask *now* without guessing at answers you have not heard yet. Ask the whole frontier in one round, numbering each question and giving your recommended answer. Then wait for the user's answers before starting the next round.

Format each round like this:

```markdown
❓ **Q1** - **<question title>**: <question body, may be multiple paragraphs or multiple choices>

➡️ <your recommended answer>

---

❓ **Q2** - **<question title>**: <question body, may be multiple paragraphs or multiple choices>

➡️ <your recommended answer>
```

Word each question so `"yes"` accepts your recommended answer.

Each round of answers reshapes the tree: settled decisions push the frontier outward and unblock dependent questions. Recompute the frontier and ask the next round. A question whose answer depends on another still-open question belongs to a *later* round, not the current one.

## Look Up Facts Yourself

Finding **facts** is your job, never the user's. Whenever a frontier question depends on a fact in the codebase, environment, or git history, look it up yourself first using `gwh batch`, `gwh grep`, `gwh glob`, `gwh read`, or `gwh outline` in a focused read pass before composing the round. Never ask the user for anything you can verify directly in the workspace.

The **decisions** belong to the user: put each real decision to them and wait.

## Completion Condition

The session is finished when the frontier is empty: every branch of the design tree has been visited, every factual question verified against the workspace, and nothing remains silently assumed. Summarize the settled decisions (and optionally persist them via `gwh wm` or `gwh skills inspect to-spec`) and do not start implementing until the user confirms shared understanding.
