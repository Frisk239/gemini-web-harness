# Code-Level Safety Valves and Stdout-Injected Harness Reminders

Because Gemini Web **Task Mode** provides no programmable `PreToolUse`/`PostToolUse`/`Stop` runtime hooks and executes local PowerShell commands with low confirmation friction, `gwh` will enforce key invariants in code (destructive-command blocklist, rolling 50-step `undo` snapshots, read-before-edit freshness) and emulate ZCode's dynamic `<system-reminder>` channel by appending event-driven single-line `<harness-reminder>` tags to CLI stdout.

## Considered Options
- **Prompt-only discipline**: Simpler CLI, but fails reliably after 10–15 turns of attention decay and leaves the user's live local filesystem exposed to unconfirmed destructive commands or uncommitted overwrites.
- **Adding a read-only Plan Mode write lock**: Deliberately omitted per user preference to avoid unnecessary workflow friction; task continuity is handled by `todo`, `wm` (`spec.md` + `evidence.md`), and `handoff` instead.

## Consequences
- Every mutating CLI operation participates in shared workspace state (`.harness/state/`), keeping safety guarantees deterministic and testable independent of model compliance.
