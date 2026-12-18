# Design It Twice

Your first interface idea is rarely the best. When exploring alternative interfaces for a deepening candidate, run **3+ sequential, clean-slate design passes** under radically different constraints before comparing and recommending one.

Uses the vocabulary from [SKILL.md](./SKILL.md): **module**, **interface**, **seam**, **adapter**, **leverage**, **locality**.

## Process

### 1. Frame the Problem Space
Inspect coupling and dependencies via `gwh grep`, `gwh outline`, and `gwh read`, then write a concise problem framing:
- Constraints any candidate interface must satisfy (including `GLOSSARY.md` terms and existing `docs/adr/` decisions)
- Dependencies classified by category from [DEEPENING.md](./DEEPENING.md)
- A rough illustrative sketch showing the current friction (not a proposal yet)

### 2. Draft 3+ Radically Different Designs (Sequential Passes)
Produce at least three genuinely distinct interface designs — each optimizing a different constraint rather than tweaking the first draft:
- **Design A (Minimal surface)**: At most 1–3 entry points; maximize **leverage** per method.
- **Design B (Maximum flexibility)**: Support composition and extension across diverse callers.
- **Design C (Default-caller ergonomic)**: Make the 80% common call site trivial while keeping edge cases explicit.
- **Design D (Ports & Adapters, when cross-process/I/O applies)**: Center the seam around injected adapters.

For every design, spell out:
1. **Interface**: types, methods, parameters, invariants, ordering rules, and error modes
2. **Caller usage example**: realistic call site code
3. **Hidden implementation**: what complexity disappears behind the seam
4. **Dependency & adapter strategy**: per [DEEPENING.md](./DEEPENING.md)
5. **Trade-offs**: where leverage is high and where it is thin

### 3. Compare & Recommend
Present each design clearly, then compare them across **depth** (leverage at the interface), **locality** (where changes concentrate), and **seam placement**.

End with a strong, opinionated recommendation — or a concrete hybrid combining the strongest parts — and explain why. Do not hand the user an unranked menu.
