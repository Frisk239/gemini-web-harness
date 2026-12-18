---
name: codebase-design
description: Use when designing or improving a module's interface, checking pre-code architectural boundaries, finding deepening opportunities, deciding where a seam belongs, or making code more testable and AI-navigable.
descriptions:
  zh-Hans: 在设计或优化模块接口、编码前校验架构边界、寻找模块深化机会、决定测试接缝位置或提升代码可测试性与 AI 可导航性时使用。
---

# Codebase Design

Design **deep modules**: substantial behavior behind a small, clear interface placed at a clean seam and tested directly through that interface. Aim for **leverage** for callers, **locality** for maintainers, and natural **testability**.

## Shared Architecture Vocabulary

Use these terms consistently — do not drift into vague substitutes like "component", "service", "API", or "boundary":

- **Module**: Anything with an interface and an implementation (function, class, file, package, or vertical slice). *Avoid*: unit, component, service.
- **Interface**: Everything a caller must know to use the module safely — types, invariants, ordering constraints, error modes, configuration, and performance traits. *Avoid*: API, signature.
- **Implementation**: The internal body of a module. Use **Adapter** when talking about the role filling a seam; **Implementation** otherwise.
- **Depth**: Leverage at the interface — how much behavior callers and tests exercise per unit of interface they must learn. **Deep** = lots of hidden complexity behind a small interface; **Shallow** = interface nearly as complex as the implementation.
- **Seam**: The *location* where a module's interface lives so behavior can vary without editing callers. *Avoid*: boundary (reserved for DDD bounded contexts).
- **Adapter**: A concrete implementation satisfying an interface at a seam (e.g., production HTTP adapter vs. in-memory test adapter).
- **Leverage**: Caller benefit of depth — one interface pays back across many call sites and tests.
- **Locality**: Maintainer benefit of depth — changes, bugs, and verification concentrate in one place.

## Deep vs. Shallow

```text
DEEP MODULE (good):               SHALLOW MODULE (avoid):
+-------------------+             +-----------------------------+
|  Small Interface  |             |       Large Interface       |
+-------------------+             +-----------------------------+
|                   |             |     Thin Pass-Through       |
|   Rich, Hidden    |             +-----------------------------+
|  Implementation   |
+-------------------+
```

When shaping an interface, ask:
1. Can I reduce the number of entry points?
2. Can I simplify the parameters and invariants?
3. Can I pull more coordination or complexity inside the implementation?

## Core Principles

- **Depth is a property of the interface, not the implementation**: Internals may be composed of clean internal seams without leaking them publicly.
- **The deletion test**: Imagine deleting the module. If complexity disappears, it was a shallow pass-through. If complexity explodes across callers, it earns its keep.
- **The interface is the test surface**: Callers and tests cross the same seam. If tests must poke past the interface, the module shape is wrong.
- **One adapter = hypothetical seam; two adapters = real seam**: Do not introduce a port/abstraction until at least two real adapters exist (e.g., production + test fake).

## Four Pre-Code Boundary Tests

Before writing code for stateful, asynchronous, or cross-module changes, answer all four explicitly:

1. **One owner**: Name the single module that owns each piece of mutable state. Other modules read through its interface and send commands; they never maintain a shadow queue, duplicate cache, or competing derived truth.
2. **One path**: Reuse an existing command, helper, adapter, or contract when it already expresses the behavior. Never invent a parallel code path for the same responsibility.
3. **Explicit boundaries**: Assign every new file to a clear layer (`contract < domain < app < adapters < ui`), importing only from the same or lower layers through public interfaces. Quick checks:
   - Needs `await` or side effects? Not `domain`.
   - Knows about SQLite, filesystem paths, HTTP, or timers? `adapters`.
4. **Explicit time**: For asynchronous, streaming, or remote work, specify event ordering, owner/lease, idempotency key, stale-result handling, and replay/resume rules before coding.

```text
input -> single owner -> command admission -> state transition -> contract/event
                     \-> persistence / projection derived strictly from owner
```

## Designing for Testability

1. **Accept dependencies; do not instantiate them internally** (dependency injection at true seams).
2. **Return computed results instead of mutating hidden external state.**
3. **Keep surface area small**: fewer methods and parameters yield fewer, stronger tests.

## Going Deeper

- **Deepening a cluster by dependency category**: read [DEEPENING.md](./DEEPENING.md) via `gwh read`.
- **Exploring radically different interfaces ("Design It Twice")**: read [DESIGN-IT-TWICE.md](./DESIGN-IT-TWICE.md) via `gwh read`.
