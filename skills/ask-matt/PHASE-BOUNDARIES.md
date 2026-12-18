# Phase Boundaries in Gemini Web Task Mode

A **phase** is a coherent chunk of work: grilling, writing a spec, implementing one ticket, debugging, or reviewing. Decide whether to switch sessions **at a phase boundary**, never mid-edit.

## The Four Options in `gwh`

| Option | How in Gemini Web Task Mode | Trade-off |
| :--- | :--- | :--- |
| **Continue** | Stay in the current chat | Full primary-source reasoning; gradually fills context window |
| **Fresh chat (clean slate)** | Open a new **Task Mode** chat + `/gwh` | Zero prior noise; loses implicit reasoning not written to disk |
| **Structured handoff** | Run `gwh handoff`, paste/reference `.harness/state/handoff-<ts>.md` in a new **Task Mode** chat + `/gwh` | Portable 9-section snapshot + open todos + dirty files; slight summary lossiness |
| **Offload to Working Memory** | Persist truth in `gwh wm update <task> --file spec\|evidence`, then continue or hand off | Survives refreshes and multi-session splits cleanly |

## Ordered Decision Tree (First "Yes" Wins)

1. **Can you safely continue in this chat?**
   Yes when the next phase needs this phase's verbatim reasoning (e.g. `grill-with-docs` -> `to-spec` -> `to-tickets`) AND the chat has not hit degradation or repeated `gwh handoff` reminders. Continue costs nothing and loses nothing — rule it out first.
2. **Is the current chat context irrelevant to the next task?**
   If all exploration and dead ends are disposable (e.g. finished ticket A and ticket B already has its own spec and ticket file), start a **fresh Task Mode chat** and run `/gwh` (`gwh boot`).
3. **Do you need continuity across a fresh chat, a different directory, or a colleague?**
   Run **`gwh handoff`** (or `gwh workflows render handoff`). It saves a 9-section structured handoff pack under `.harness/state/` with git state, top-5 recently edited files, open todos, and working-memory pointers. Open a fresh chat, run `/gwh`, and load that handoff file.
4. **Is the session long (>25 tool calls) with important unfinished work?**
   Update `gwh wm` (`spec.md` + `evidence.md`) and `gwh todo`, run `gwh handoff`, and resume cleanly in a fresh chat rather than pushing on with degraded attention.

## Primary vs Secondary Sources

Continuing preserves the **primary source** (full context, higher noise, less room). Starting fresh with `gwh handoff` creates a **secondary source** (lossy summary, low noise, full room). Pay the lossiness only when staying costs more than it saves — and keep hard facts in disk files (`spec.md`, `GLOSSARY.md`, `docs/adr/`, `gwh todo`) so nothing critical lives only in chat history.
