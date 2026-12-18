# Out-of-Scope Knowledge Base

`.out-of-scope/` stores durable records of **rejected enhancement requests** (one kebab-case file per concept, not per issue) to preserve institutional memory and prevent re-litigating settled "no" decisions.

```text
.out-of-scope/
├── dark-mode.md
├── plugin-system.md
└── graphql-api.md
```

## File Format

Write as a clear, concise mini design note (readable without digging through closed threads):

```markdown
# Dark Mode

This project does not support user-facing theming or dark mode.

## Why This Is Out of Scope

Explain durable architectural, product-scope, or strategic reasons (never temporary ones like "too busy right now"). Include a short type/interface excerpt if it clarifies the constraint.

## Prior Requests

- #42: "Add dark mode support"
- #87: "Night theme for accessibility"
```

## When to Check `.out-of-scope/`
During triage context gathering, list `.out-of-scope/*.md` via `gwh glob` and read matches via `gwh read`. Match by **concept similarity**, not literal keywords. If a match exists, surface it and ask the maintainer whether to:
- **Confirm**: append the new issue to `## Prior Requests` via `gwh edit` and close as `wontfix`.
- **Reconsider**: remove or revise the `.out-of-scope/` file and proceed with normal triage.
- **Disagree (distinct concept)**: continue normal triage.

## When to Write vs. Never Write
- **Write ONLY** when an **enhancement** (issue or PR) is genuinely **rejected** as `wontfix`.
- **NEVER write** for:
  - Bugs
  - Requests closed as `wontfix` because they are **already implemented** (recording built features here poisons deduplication; point to the existing implementation in the closing comment instead).

If the maintainer later reverses a rejection, delete the `.out-of-scope/<concept>.md` file and proceed with the new issue (no need to reopen old historical issues).
