# Skill Mechanics (`gwh`)

The skill-specific branch of [`writing-for-agents`](SKILL.md): frontmatter, discovery vs explicit invocation, and router skills in `gwh`.

## Discovery vs Explicit Invocation

Two patterns balance **context load** against **cognitive load**:

- **Auto-discoverable Harness Skill**: keeps a crisp, trigger-only `description` ("Use when...") front-loaded in the first 250 chars so `gwh boot` and `gwh skills search` surface it automatically when relevant, and other skills can cross-reference it by name (`gwh skills inspect <name>`).
- **Explicit / manual Harness Skill**: used only when the human explicitly asks for it (e.g. `ask-matt`, `retro`, `teach`). Keep its `description` ultra-short (one line) so it stays cheap in `gwh boot`'s budgeted catalog while still searchable.

Use `gwh skills validate` after editing any `SKILL.md` to verify kebab-case `name`, trigger clarity, size cap (<100KB), and zero legacy tool leakage.

## Splitting a Skill

Split off a separate skill only when:
- It has a genuinely distinct trigger condition that fires independently, OR
- Multiple other skills need to invoke it as a shared reference/primitive (like `grilling`, `domain-modeling`, or `codebase-design`).

If a reference is only ever needed inside one skill, keep it as a sibling file under `references/` and link it from `SKILL.md` instead of inflating the global skill catalog.

## Router Skills

When a workspace or **Global Home** grows to dozens of skills, a **router skill** (such as `ask-matt`) absorbs human cognitive load by mapping situations to the right flow and skill names. A router skill stays an index: always run `gwh skills inspect <name>` on the chosen skill before following or skipping any step.
