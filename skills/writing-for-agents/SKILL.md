---
name: writing-for-agents
description: "Use when writing or editing documents consumed by AI agents, including Harness Skills (SKILL.md), GEMINI.md, AGENTS.md, CODING_STANDARDS.md, or reference docs reached by context pointers."
descriptions:
  zh-Hans: "编写或优化供 AI Agent 阅读的文档（SKILL.md、GEMINI.md、AGENTS.md、编码规范或引用文档）时使用。"
---

# Writing for Agents

Reference for writing any document an agent consumes: a **Harness Skill**, `GEMINI.md`, `AGENTS.md`, or a doc reached by a pointer. The packaging differs; the writing levers are identical: predictable process across runs.

When the document is a skill, also read [`SKILL-MECHANICS.md`](SKILL-MECHANICS.md) in `${GWH_SKILL_DIR}`.

## Context Pointers

A **context pointer** is a reference held in context that names out-of-context material and states the condition for reaching it. A skill's `description` is one; a routing line in `GEMINI.md` or `AGENTS.md` is the same object. The pointer's *wording*, not its target, decides when the agent reaches the material and how reliably. A must-have target behind a weak pointer is a variance bug: sharpen the wording first, and inline the material only if sharpening fails.

A pointer does two jobs: state what the material is, and list the **branches** that should trigger reaching it. Every word of an always-loaded pointer costs on every turn, so prune it harder than the body:

- **Front-load the leading word**: put the trigger where scanning starts (first 250 chars).
- **One trigger per branch**: collapse duplicate synonyms; keep distinct branches.
- **Cut identity the body already carries**: do not summarize the workflow in the pointer.

## The Two Loads

Every document and pointer spends one of two budgets:

- **Context load**: always-loaded tokens in the agent's window (`GEMINI.md`, `AGENTS.md`, skill catalog lines) paid on every turn whether or not they fire.
- **Cognitive load**: what the human must remember exists and when to reach for it. Spend cognitive load where human judgment matters; remove it where it does not.

Material reached through a pointer avoids heavy context load at the cost of one pointer line; material with no pointer rides entirely on human cognitive load.

## Information Hierarchy

Documents mix two content types: **steps** (ordered actions) and **reference** (rules, definitions, facts consulted on demand). Place each piece on the **information hierarchy**:

1. **In-file step** — primary tier: what the agent does in order.
2. **In-file reference** — consulted on demand (e.g. flat review rules).
3. **Disclosed reference** — pushed into a separate file behind a context pointer, loaded only when that branch fires.

**Progressive disclosure** moves branch-specific detail down the ladder so the top stays legible. Inline what every branch needs; push behind a pointer what only some branches reach. When in-file reference buries steps, attending to those steps becomes a coin flip.

**Co-location** is the within-file companion: keep a concept's definition, rules, and caveats under one heading rather than scattered across the file.

**Sprawl** happens when a document is simply too long even when every line is true. Cure sprawl by disclosing reference files behind pointers and splitting by branch or sequence.

## Steps and Completion Criteria

Every step ends on a **completion criterion** that separates done from not-done:

- **Clarity**: a vague bound ("understanding reached") invites **premature completion** because later visible steps pull the agent forward. Sharpen the bound into an observable state first; if the task is still rushed, split across a fresh session boundary (`gwh handoff`).
- **Demand**: how much legwork it forces. "Every modified module accounted for" drives thorough verification where "list changes" does not.

The strongest criteria are both checkable and exhaustive.

## When to Split

- **By sequence**: split a run of steps when visible downstream steps tempt the agent to rush the current step.
- **By invocation** (skill-specific): see [`SKILL-MECHANICS.md`](SKILL-MECHANICS.md).

## Leading Words

A **leading word** is a compact concept already strong in the model's priors (*tight*, *red*, *fog of war*, *tracer bullets*). Repeated as a token rather than a paragraph, it anchors a whole pattern of behavior in minimal tokens.

- Replace repeated explanations with one crisp token ("fast, deterministic, low-overhead" -> *tight*; "a check that proves the bug" -> *red*).
- **Avoid negation-only steering**: saying "don't think of X" activates X. State the positive target behavior first; pair any hard ban with the exact replacement command or behavior.

## Pruning

- **Single source of truth**: keep each meaning in one place; duplicated rules drift and waste tokens.
- **Let the environment stay the source of truth**: do not cache `package.json` scripts, directory trees, or `--help` flags in `GEMINI.md` or `AGENTS.md` when `gwh read` or `gwh run` checks them live. Document only unwritten conventions, rationale, and gotchas.
- **Fight sediment**: check every line for live relevance. Shorter documents stay accurate.
- **Delete no-ops sentence by sentence**: an instruction the model already obeys by default pays context load to say nothing. When a sentence fails that test, delete the entire sentence rather than trimming words.
