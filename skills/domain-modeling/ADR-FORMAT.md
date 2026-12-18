# ADR Format

ADRs live in `docs/adr/` and use sequential numbering: `0001-slug.md`, `0002-slug.md`, etc.

Create `docs/adr/` lazily via `gwh write` only when the first ADR is needed.

## Template

```md
# {Short title of the decision}

{1-3 sentences: what is the context, what did we decide, and why.}
```

An ADR can be a single tight paragraph. Its value is recording *that* a decision was made and *why*, not filling boilerplate headings.

## Optional Sections

Include these only when they add genuine value:

- **Considered Options**: when rejected alternatives are worth remembering so nobody proposes them again.
- **Consequences**: when non-obvious downstream effects or constraints need to be called out.

## When a Decision Changes

The code is the source of truth for *what* the system does; an ADR explains *why*. When code moves on from an ADR:
1. Write a new ADR for the new decision and list the previous approach under **Considered Options** (why it was dropped).
2. Remove the obsolete ADR (Git history preserves it). Also remove any ADR that no longer meets the 3-part bar below.

## Numbering

List existing files in `docs/adr/` via `gwh glob "docs/adr/*.md"`, find the highest 4-digit prefix, and increment by one.

## When to Offer an ADR

All three criteria must be true:

1. **Hard to reverse**: meaningful cost to change your mind later.
2. **Surprising without context**: a future reader will ask *"why on earth did they do it this way?"*
3. **The result of a real trade-off**: genuine alternatives existed and one was chosen for specific reasons.

### What Qualifies
- **Architectural shape** (monorepo vs. multi-repo, single-file CLI vs. daemon).
- **Integration patterns between contexts** (domain events vs. synchronous RPC).
- **Technology choices with lock-in** (database, storage format, auth provider, deployment target).
- **Boundary and scope decisions** (explicit ownership and explicit "no" decisions).
- **Deliberate deviations from the obvious path** (so future engineers do not "fix" an intentional design).
- **Constraints invisible in code** (compliance, host platform limits, external SLA contracts).
- **Non-obvious rejected alternatives** worth documenting to prevent circular debates later.
