# Strict Local CLI Takeover with Cloud Sandbox Ban

For all operations inside a connected local workspace (read, write, edit, patch, search, shell execution, planning, todos, memory, verification), Gemini is required to route strictly through the harness CLI rather than Gemini's built-in file tools, and Gemini's disconnected cloud Linux sandbox is explicitly prohibited for local workspace work. Native Gemini capabilities remain enabled only for external/multimodal tasks (web search, image reading/generation, Google Workspace).

## Considered Options
- **Hybrid routing (native reads, CLI writes)**: Lower command overhead on simple reads, but breaks ZCode's read-before-edit freshness (`read_state`) guard and weakens compliance enforcement on a host whose native harness is inconsistent across sessions.

## Consequences
- Because every local tool call passes through our CLI, the CLI can enforce hard code-level invariants (stale-read rejection, destructive-command guard, rolling `undo` backups, dual output spillover, doom-loop warnings, and stateful reminders) despite Gemini Web lacking native runtime hooks.
- Generated images and multimodal assets must be explicitly saved into the connected workspace and verified on disk.
