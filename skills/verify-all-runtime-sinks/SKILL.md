---
name: verify-all-runtime-sinks
description: Use when runtime validation covers schema, prompt, identity, adapter, cache, or rename changes where alternate entry points, generated bundles, or persisted state could still retain stale behavior.
descriptions:
  zh-Hans: 在验证涉及 schema、提示词、标识、适配层、缓存或重命名的运行时变更前使用，确保所有入口、构建产物与持久化接收端均已同步生效。
---

# Verify All Runtime Sinks

Trace where a changed value is **finally consumed**, well beyond its first parser or happy-path unit test. Pair with `gwh skills inspect verification-before-completion` for command execution and verdict discipline.

## Procedure

1. **Define the contract & stale failure mode**:
   Name the changed contract, field, prompt, identity, or adapter behavior. Identify the producer, every final runtime consumer, and the exact stale behavior a partial rollout would leave behind.

2. **Map every consumer dimension** — mark each `covered`, `not applicable`, or `unknown` with a concrete reason:
   - **Parser to runtime**: normalized objects, managers, launch options, serialization boundaries, and service inputs.
   - **Alternate entry points**: CLI subcommands, batch/exec modes, session boot/init paths, built-in vs. project overrides, and historical importers.
   - **Generated or cached values**: bundled outputs (`dist/`), compiled config, static templates/prompts, persisted state (`.harness/state/`), and memoized objects.
   - **Fixtures and artifacts**: tests, snapshots, sample skills/templates, and packaged distribution assets.
   - **String remnants**: old property names, env/config keys, log labels, and docs consumed by generators or tests.

3. **Search beyond tracked source files**:
   Use `gwh grep` for source/tests/docs AND `gwh glob` / `gwh read` (or `gwh run` PowerShell `Select-String`) to inspect ignored build outputs or generated bundles explicitly, since ordinary repo search skips ignored files. Inspect raw serialized shapes where casts hide drift.

4. **Exercise each final consumer path**:
   Run targeted checks via `gwh checks` / `gwh run` through each adapter or entry point that could bypass the unit-tested path. Shared helper code is evidence only after tracing how every entry point actually calls it.
   - Regenerate or inspect caches inside an **isolated temp directory** (`$env:TEMP`) — never wipe a user's live sessions or personal configuration to test.

5. **Record complete evidence**:
   Capture exact commands, observed results, remaining old-token hits, and why any intentional compatibility hit remains.

## Completion Bar

Do **not** declare complete runtime coverage while any relevant consumer is `unknown` or an unexplained old value remains. Parser-only tests never prove propagation through build, launch, execution, and final presentation.

Example evidence summary:
```text
Parser to service:   covered by integration test (exit 0)
Alternate CLI paths: covered by CLI black-box tests; interactive web session: not run
Generated bundle:    rebuilt dist/ and verified with Select-String (0 stale hits)
Old field:           retained only in migration fixture (documented)
VERDICT: PARTIAL (interactive session acceptance unverified)
```
