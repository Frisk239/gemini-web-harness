# Gemini Web Harness

A workspace-level governance and tooling layer that equips Gemini Web's local folder workflow with deterministic editing, state continuity, verification gates, and progressive skills.

## Language

**Connected Workspace**:
The local project directory explicitly mounted into Gemini Web's **Task Mode**, within which all file mutations, searches, and runtime state are strictly confined.
_Avoid_: 沙盒, 本地沙盒, 根目录, sandbox

**Cloud Sandbox**:
Gemini's isolated remote Linux execution container that does not sync directly with the **Connected Workspace** and is prohibited during local workspace tasks.
_Avoid_: 沙盒, 远程容器, linux sandbox

**Task Mode**:
The Gemini Web session mode capable of attaching a **Connected Workspace** and executing local PowerShell commands against it.
_Avoid_: 网页模式, 对话模式, 本地模式

**Harness**:
The combined governance layer consisting of the `gwh` CLI, behavioral contract, persistent state guards, and progressive skills that directs and constrains the agent inside a **Connected Workspace**.
_Avoid_: 插件, 外挂, 脚本集

**Global Home**:
The user-scoped read-only asset and engine installation directory hosting the `gwh` CLI, shared skills, workflows, and default templates across projects.
_Avoid_: 全局配置, 主目录

**Workspace Overlay**:
The lightweight per-project integration layer injected into a **Connected Workspace** by `gwh init` (`.harness/` and root router).
_Avoid_: 模板拷贝, 项目配置

**Activation Skill**:
The single minimal, stable `SKILL.md` uploaded to Gemini Web's native Skills menu (`/gwh`) that bootstraps the **Harness** inside **Task Mode** and enforces local CLI takeover.
_Avoid_: Gem, 提示词模板, 全局技能

**Harness Skill**:
A local progressive-disclosure skill bundle (`SKILL.md` plus optional `references/`, `scripts/`, and `assets/`) stored in **Global Home** or a **Connected Workspace** and loaded on demand through `gwh skills`.
_Avoid_: 原生技能, 插件包

**Harness Reminder**:
A concise single-line `<harness-reminder>` annotation appended to `gwh` stdout on state-driven events to emulate runtime hooks and prevent drift across long **Task Mode** sessions.
_Avoid_: Hook, 报错信息, 日志提示
