# Stealth Workspace Installation via .git/info/exclude by Default

Initializing the harness in an existing Git repository will add generated harness files (`GEMINI.md`, `.harness/`) to `.git/info/exclude` by default rather than modifying `.gitignore` or tracking them in Git. Users can opt into tracked team sharing with an explicit `--commit` flag.

## Considered Options
- **Modify `.gitignore` and track `GEMINI.md` + `.harness/config.json`**: Convenient for personal repos, but pollutes `git status` and risks accidental commits in company or team repositories.
