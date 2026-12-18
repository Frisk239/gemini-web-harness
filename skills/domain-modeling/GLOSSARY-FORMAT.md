# GLOSSARY.md Format

## Structure

```md
# {Context Name}

{One or two sentence description of what this context is and why it exists.}

## Language

**Order**:
{A one or two sentence description of the term.}
_Avoid_: Purchase, transaction

**Invoice**:
A request for payment for an **Order**, sent to its **Customer** after delivery.
_Avoid_: Bill, payment request

**Customer**:
A person or organization that places an **Order**.
_Avoid_: Client, buyer, account
```

## Rules

- **Be opinionated**: When multiple words exist for the same concept, pick one canonical term and put the rest under `_Avoid_`.
- **Keep definitions tight**: One or two sentences max. Define what the concept *is*, not every method on it.
- **Bold cross-referenced glossary terms**: Write `**Order**` inside another definition and let the prose describe the relationship.
- **Project-specific terms only**: Exclude generic programming concepts (timeouts, error types, helpers) unless they carry a distinct domain meaning here.
- **Group under subheadings** only when natural clusters emerge; otherwise keep a flat list.

## Single vs. Multi-Context Repos

- **Single context (most repos)**: One `GLOSSARY.md` at the repo root.
- **Multiple contexts**: A `GLOSSARY-MAP.md` at the repo root listing each context's glossary path and cross-context relationships:

```md
# Glossary Map

## Contexts

- [Ordering](./src/ordering/GLOSSARY.md): receives and tracks customer orders
- [Billing](./src/billing/GLOSSARY.md): generates invoices and processes payments

## Relationships

- **Ordering -> Billing**: Ordering emits `OrderPlaced` events; Billing generates invoices
```

Infer structure via `gwh glob "*GLOSSARY*"`:
1. If `GLOSSARY-MAP.md` exists, read it to find the active context.
2. If only root `GLOSSARY.md` exists, use single-context mode.
3. If neither exists, create root `GLOSSARY.md` lazily when the first term is resolved.
