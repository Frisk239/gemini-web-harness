---
name: domain-modeling
description: Use when discussing or sharpening codebase terminology, resolving naming conflicts, writing or editing GLOSSARY.md / GLOSSARY-MAP.md, or recording, updating, or retiring an ADR in docs/adr/.
descriptions:
  zh-Hans: 在讨论与统一领域术语、编写或修订 GLOSSARY.md / GLOSSARY-MAP.md，或记录、更新与废弃 docs/adr/ 中的架构决策记录（ADR）时使用。
---

# Domain Modeling

Actively build and sharpen the project's domain model as you design. This is the *active* discipline: challenging fuzzy terms, inventing edge-case scenarios, cross-checking code against language, and writing glossary entries and ADRs the moment decisions crystallize. (Merely reading `GLOSSARY.md` for vocabulary is a baseline habit, not this skill.)

## File Structure

Most repos have a single bounded context:

```text
/
├── GLOSSARY.md
├── docs/
│   └── adr/
│       ├── 0001-event-sourced-orders.md
│       └── 0002-postgres-for-write-model.md
└── src/
```

If a `GLOSSARY-MAP.md` exists at the root, the repo has multiple bounded contexts and the map points to each context's `GLOSSARY.md` and `docs/adr/`.

Create files lazily via `gwh write`: only when you have something concrete to write. If no `GLOSSARY.md` exists, create one when the first term is resolved. If no `docs/adr/` exists, create it when the first ADR is needed.

## During the Session

### Challenge Against the Glossary
Check `GLOSSARY.md` via `gwh read`. Whenever the user uses a term that conflicts with existing language, call it out immediately: *"Your glossary defines 'cancellation' as X, but you seem to mean Y. Which is it?"*

### Sharpen Fuzzy Language
When vague or overloaded terms appear, propose a precise canonical term: *"You're saying 'account' — do you mean Customer or User? Those are different concepts."*

### Discuss Concrete Scenarios
Stress-test domain relationships with specific edge-case scenarios that force precision about concept boundaries.

### Cross-Reference With Code
When the user states how something works, verify against the codebase using `gwh grep` and `gwh read`. Surface contradictions immediately: *"The code cancels entire Orders, but you just described partial cancellation. Which should win?"*

### Update `GLOSSARY.md` Inline
When a term is resolved, update `GLOSSARY.md` right away via `gwh edit` or `gwh write` instead of batching until the end. Follow [GLOSSARY-FORMAT.md](./GLOSSARY-FORMAT.md).

Keep `GLOSSARY.md` completely free of implementation details, scratch notes, or specs. It is a vocabulary reference and nothing else.

### Offer ADRs Sparingly
Only offer to create an ADR when **all three** hold:
1. **Hard to reverse**: meaningful cost to change later.
2. **Surprising without context**: a future reader will wonder *"why did they do it this way?"*
3. **Result of a real trade-off**: genuine alternatives existed and one was chosen for concrete reasons.

If any criterion is missing, skip the ADR. When all three hold, follow [ADR-FORMAT.md](./ADR-FORMAT.md) and scan `docs/adr/` with `gwh glob` to pick the next sequential number.
