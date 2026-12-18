---
name: grill-with-docs
description: Use when the user wants a relentless design interview that simultaneously sharpens domain terminology and records GLOSSARY.md entries and ADRs as decisions crystallize.
descriptions:
  zh-Hans: 当用户希望通过严密追问打磨方案，并在决策成型时同步更新 GLOSSARY.md 与 ADR 文档时使用。
---

# Grill With Docs

Load and combine both foundational skills before asking your first question:

1. Run `gwh skills inspect grilling`
2. Run `gwh skills inspect domain-modeling`

Follow **grilling** to drive the frontier-by-frontier design interview (looking up codebase facts yourself via `gwh grep`/`gwh read` before each round), and follow **domain-modeling** in parallel to challenge fuzzy terms, update `GLOSSARY.md` inline as terms settle, and offer ADRs in `docs/adr/` whenever a decision satisfies all three ADR criteria.
