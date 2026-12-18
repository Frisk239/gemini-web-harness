# Project Context & Ubiquitous Language

A short, living glossary for this repository. Use the bolded canonical terms in code, docs, specs, and reviews; avoid the listed aliases to prevent concept drift across sessions.

## Language

**<Canonical Term 1>**:
One-to-two sentence precise definition of what this term means in this repository and where its boundary sits.
_Avoid_: <fuzzy alias 1>, <overloaded alias 2>

**<Canonical Term 2>**:
One-to-two sentence precise definition distinguishing this concept from neighboring terms.
_Avoid_: <legacy name>, <informal synonym>

## Domain Boundaries & Conventions

- Keep entries short and concrete; add a term only when ambiguity has caused (or could cause) confusion.
- Record hard-to-reverse architectural choices in `docs/adr/NNNN-<slug>.md` instead of burying them here.
