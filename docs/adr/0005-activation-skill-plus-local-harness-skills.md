# Single Stable Activation Skill with Local Harness Skills

We will upload only one small, rarely changing **Activation Skill** (`gwh`) into Gemini Web's native Skills menu (`Customize -> Skills`), while keeping all evolving **Harness Skills** (instructions, references, scripts, assets) locally in **Global Home** and each **Connected Workspace**, loaded on demand via `gwh skills`. An explicit `gwh skills export-zip` command allows optionally exporting documentation-only skills for native upload.

## Considered Options
- **Upload all skills directly into Gemini Web's native Skills menu**: Gives `/` autocomplete for every skill, but Gemini Web rejects code/script files inside skill ZIPs, forces manual re-upload on every edit, and cannot integrate with local workspace skill roots or `gwh` state gating.
- **No native Gemini Skill (manual paste per chat)**: Zero setup, but causes inconsistent session activation in **Task Mode** and invites silent fallback to **Cloud Sandbox**.

## Consequences
- The **Activation Skill** stays minimal and cache-friendly so users almost never need to re-upload it; behavioral refinements and new skills ship immediately via local files.
