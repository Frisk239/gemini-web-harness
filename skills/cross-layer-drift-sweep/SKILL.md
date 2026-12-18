---
name: cross-layer-drift-sweep
description: Use when a rename, type narrowing, default change, or contract evolution spans multiple layers (storage, runtime, adapters, CLI, UI, docs) and could leave stale fields, casts, fixtures, or wording behind.
descriptions:
  zh-Hans: 在完成跨层重命名、类型收窄、默认值或契约变更后使用，沿数据流排查存储、运行时、适配层、CLI、界面与文档中的残留漂移。
---

# Cross-Layer Drift Sweep

Type checking routinely misses manual mappings, serialized keys, string-based templates, and assertions hidden behind casts. Sweep the exact data flow affected by the change before reporting completion.

## 1. Establish the Change Axis & Flow

Record:
- **Change axis**: type narrowing, field rename, configuration default, contract evolution, or display wording
- **Tokens**: exact old expression(s) and new expression(s)
- **Data flow**: producer through every real consumer to the final observable surface, for example:

```text
storage -> runtime writer -> service -> CLI / adapter -> output / UI -> docs & tests
```

Include only layers that actually consume or serialize the changed value.

## 2. Paired Cross-Layer Sweep

Use `gwh batch` or paired `gwh grep` queries to search **both old and new expressions** across source, comments, tests, fixtures, snapshots, templates, and documentation. Paired searches immediately reveal layers that adopted only half of a change.

Check the typical failure modes for your axis:

| Axis | Common Drift Gaps |
| :--- | :--- |
| Type narrowing | Runtime writers, filesystem/JSON reads with casts, serializers, adapter mappings |
| Field rename | Schema, migrations, inline test DDL, fixtures, mappings, user-visible labels |
| Configuration default | Fallback defaults, thresholds, examples, status/boot output, documentation |
| Contract evolution | Protocol types, exported helpers, call sites, compatibility fixtures |
| Display wording | CLI stdout/stderr, reminders, logs, templates, exact-string assertions |

## 3. Fix & Verify at the Final Observable Layer

1. Fix mismatches within the changed data flow using `gwh edit` or `gwh patch`.
2. Leave deliberate backward-compatibility remnants only when required, and document each with a concise adjacent comment or regression test. Do not touch unrelated hits that happen to share a token.
3. Verify an assertion at the **final observable layer** (rendered text, serialized file, CLI output, or DB-backed read). Reuse an existing test if it already covers that boundary; add one if a regression gap exists.
4. Run affected checks via `gwh checks` and `gwh verify` (follow `gwh skills inspect verification-before-completion`).
5. If runtime inputs have alternate entry points, generated bundles, or caches, also run `gwh skills inspect verify-all-runtime-sinks`.

## 4. Evidence Output

Report:
- Change axis and data flow
- Old and new search terms run via `gwh grep`
- Layers checked and mismatches fixed
- Explicit explanation for every remaining old-token match
- Fresh verification command results (or explicit statement of any unexercised final consumer gap)
