# Gemini Web Harness 架构蓝图（基于 `zai-org/ZCode` 深度拆解）

> 本文档汇总自对 `reference/ZCode`（v4.2.0）核心源码与设计规范的系统拆解，并融合了本机 Antigravity 生态中适合“脱壳 CLI 化”的核心能力（`agy-fast`、`context-mode`、`agent-memory` 及精选 Skills）。
>
> **核心范式：Workspace-as-a-Harness（以工作区为 Harness）** —— 在不控制模型 Runtime、不越过官方沙盒、不存敏感凭证的前提下，通过 **Gem 系统指令 + 工作区路由协议 + 零依赖自包含 CLI + 渐进式 Skills + 落盘状态/记忆**，把 Gemini 网页版的裸沙盒升级成接近 ZCode 体验的工程级工作台。

---

## 一、设计原则与硬边界

1. **合规与隔离边界**：
   - 所有工具严格在当前挂载工作区及官方沙盒内闭环执行，不做任何宿主机桥接/守护进程/沙盒探测。
   - 路径强约束：所有文件读写、状态保存与 Skill 扫描均限制在工作区根目录内，拒绝 `..` 越界与软链接逃逸（沿用 ZCode `followSymbolicLinks: false` 策略）。
   - 零凭证原则：`.harness/config.json`、`skills/`、`tools/` 严禁存放任何 API Key、Cookie 或内网密码；运行时临时状态（`.harness/state/`）默认 `.gitignore`。
2. **双运行时策略（由沙盒探针决定默认引擎）**：
   - **主实现（Python 3 纯标准库）**：`tools/h.py`（加 `tools/h` 壳），零第三方包依赖，跨 Linux/Windows 沙盒通用。
   - **可选加速层**：若探针确认沙盒内置 `node >= 20`，可额外接入 MIT 协议、零依赖单文件 ESM 的 `agy-fast` CLI 模式（批量搜索/多语言骨架/原子多文件编辑）；若存在 `rg`，`h.py grep` 自动透明加速，否则无缝回退纯 Python 实现。
3. **LLM 友好优先（源自 ZCode 实证经验）**：
   - 内部结构化状态与返回给模型的文本解耦（输出极简、无冗长 JSON 包装、无原始栈追踪）。
   - 多行文本输入一律支持 `--stdin`（JSON 或 Patch heredoc），彻底消灭 Bash 引号转义失败。
   - 全部核心操作具备确定性输出上限与防循环/防覆盖护栏。

---

## 二、从 `zai-org/ZCode` 提炼的核心工程精华

| 维度 | ZCode 原生设计（参考位置） | 本项目转译方案 |
| :--- | :--- | :--- |
| **缓存稳定的提示词分层** | `system-prompt-contract.md`, `dynamic-sections.ts`, `AGENTS.md` | `GEMINI_GEM_PROMPT.md` 保持极简且稳定（身份、Harness 纪律、`# Finishing work` 反早停规则、真实汇报、证据优先）；项目结构/命令/路由表放进工作区 `GEMINI.md`（~80 行路由器）+ `CONTEXT.md`（术语表 + `_Avoid_` 禁用词）。 |
| **Shell 方言显式宣告** | `meta-user-context.md`（ZCode 实测将错误 Shell 指令幻觉从 36–42% 降至 0.3–1.3%） | `h.py boot` 读取 `.harness/env.md`（由探针生成），明确宣告沙盒 OS、Shell 方言、可用运行时与禁用写法。 |
| **读前校验 + 8 级安全编辑** | `01-read.md`, `03-edit.md`, `edit-matchers.ts`, `17-read-file-state-resume.md` | `h.py read` 记录 `{mtimeMs, size, sha256, isPartialView}`（仅存 hash 防状态膨胀）并对重复无变更读取返回 1 行去重提示；`h.py edit` 强制先读后改 + mtime 漂移时的 sha256 回退校验 + **8 级保守匹配链**（exact → 智能引号 → 误带行号前缀剥离 → 转义符 → unicode 转义 → 行去首尾空白 → 公共缩进灵活匹配 → ≥3 行块锚点且中间行相似度 ≥0.8）+ 原子临时文件替换 + 保留原编码（UTF-8/UTF-16LE/GB18030）与 CRLF/LF。 |
| **两阶段全有或全无补丁** | `14-apply-patch.md`, `patch-apply.ts` | `h.py patch` 实现 `*** Begin Patch` / `Add` / `Update` / `Move to` / `Delete` / `@@` / `*** End of File`；Phase 1 在内存中校验全部文件/Hunk，100% 通过后再 Phase 2 落盘，返回精简 `M/A/D <path>`。 |
| **双轨输出卫生（防上下文腐烂）** | `04-bash.md`, `result-persistence-format.ts`, `bash-semantics.ts` | `h.py run` 区分成功与失败：**成功 >30KB** 自动溢盘到 `.harness/state/artifacts/`，只回传 `<persisted-output>` 2KB 头部预览 + 路径；**失败**则保留 **头部 5KB + 尾部 5KB**（错误栈总在尾部），中间压缩为 `... [K characters truncated] ...`。语义化退出码（`grep`/`rg`/`diff`/`test`/`find` 返回 1 不算错）+ 空输出哨兵 `(completed with no output)`。 |
| **结果感知的防死循环与脏读提醒** | `model-anomaly-fallbacks.md`, `bash-read-file-state.ts` | `h.py run` 记录最近 10 次 `(cmd, output_sha256)`，同一命令+同一输出出现 2 次即附加 `[HARNESS WARNING: identical command + identical output — change approach]`；命令结束后自动 `stat` 已读文件，若被格式化/构建命令改动则追加 `[Modified N previously read files...]` 提示。 |
| **证据优先完成核验（反代理信号）** | `contracts/src/tools/target.ts`, `verification-before-completion/SKILL.md` | 把 ZCode 的 **Prompt-to-Artifact 检查清单** + **Anti-Proxy-Signal 铁律**（禁止拿“写完了计划/勾完了 todo/看起来合理”冒充完成）写入 Gem 提示词，并配套 `h.py verify` 确定性门禁（“模型负责生成，代码负责门禁”）。 |
| **单一 `in_progress` 待办 + 计划落盘** | `10-todo.md`, `plan-mode-plan-file-compact-continuity.md` | `h.py todo` 全量替换写入 `.harness/state/todos.json` 并硬校验最多 1 项 `in_progress`；`h.py plan` 维护 `.harness/plans/active.md`，跨刷新/新会话无缝接续。 |
| **9 段式上下文压缩交接协议** | `compact/prompt.ts`, `compact-post-reminders.ts` | 弥补网页版无法编程触发压缩的短板：`h.py handoff` 输出 ZCode 9 段式交接模板（含原样保留的用户约束、错误与修复、待办、下一步原话）+ 自动附带最近修改的 5 个文件清单，开新对话 10 秒零漂移续作。 |
| **双层工作记忆 + 跨会话长期记忆** | `memory/README.md`, `docs/working-memory/.../design-v2/README.md` | 长期记忆：`.harness/memory/MEMORY.md`（≤200 行单行指针索引）+ 单事实 `.md` 文件（`user/feedback/project/reference` 含 `Why:` / `How to apply:`）；复杂长任务工作记忆：`.harness/working-memory/<task>/` 严格拆分为 `spec.md`（唯一当前真相）与 `evidence.md`（踩坑/反证/待决项）。 |
| **三层渐进式 Skill 与延迟工具搜索** | `skill.md`, `19-tool-search.md`, `skills/scan.ts` | 预算制目录（`boot` 仅输出名称+短描述+路径，超预算自动降级为名称+路径）；`h.py skills search/inspect` 支持 `select:a,b`、`+required` 加权匹配、Levenshtein 拼写纠错、`${HARNESS_SKILL_DIR}` 展开与 `validate` 校验。 |

---

## 三、Antigravity MCP 与 Skills 移植矩阵

### 1. MCP 脱壳 CLI 化清单

| 原 Antigravity 插件 / MCP | 移植策略 | 落地形式 |
| :--- | :--- | :--- |
| **`agy-fast`**（搜索/大纲/切片/多文件编辑/并发检查） | **核心移植（高优先级）** | 吸收其多语言符号大纲（`outline`）、批量搜索/并发检查（`checks`）与 ≤8.8KB 紧凑内联哲学进 `tools/h.py`；若沙盒支持 Node ≥20，可直接提供零依赖单文件加速选项。 |
| **`context-mode`**（FTS5 本地知识索引 + 大输出隔离） | **核心移植（高优先级）** | 若探针确认 Python `sqlite3` 支持 FTS5，直接内置 `h.py ctx index <path> --source <tag>` + `h.py ctx search <queries...>`，用 ~150 行纯标准库复刻大日志/大文档/长文本 99% 上下文压缩能力。 |
| **`agent-memory`**（按项目 Markdown 长期记忆） | **完全移植（高优先级）** | 与 ZCode Memory 体系天然同构，统一落地为 `.harness/memory/MEMORY.md` + `h.py memory` 子命令。 |
| `chrome-devtools` / `kimi-cu` / `chandao` / `stitch` / `exa-web-search` | **不移植（保留在 Antigravity）** | 依赖宿主机桌面/浏览器进程、内网认证或外部 API Key；在 Gemini 网页版中，通用检索直接使用网页版自带搜索与多模态能力。 |

### 2. Skills 分级移植清单（精选融合 ZCode Superpowers + 本机 Antigravity）

- **Tier 1：通用元协议与过程护栏（首批必装，纯 Markdown，100% 适配）**
  - `using-harness`（融合 ZCode `using-superpowers` + Gemini 工具映射表 + 反合理化 Red Flags）
  - `writing-plans`（2–5 分钟细粒度 `- [ ]` 计划 + 零占位符自检）
  - `executing-plans`（单 Agent 逐批执行 + 遇阻硬停纪律）
  - `verification-before-completion`（鲜活证据验证铁律）
  - `systematic-debugging`（结合本机 `diagnosing-bugs` 与 ZCode 系统化排障）
  - `code-review`（规范 + 需求双轴审查）
  - `skill-creator`（在工作区内持续自建/迭代新 Skill 的元流程）
- **Tier 2：高频工程与设计方法论（按需移植，零外部依赖）**
  - `codebase-design`、`domain-modeling`、`grilling` / `grill-me`、`tdd`、`testcase-design`、`writing-for-agents`、`visual-page`（单文件 HTML 可视化输出）
- **Tier 3：文档/表格/演示文稿处理（依探针 Python 依赖结果自适应剪裁）**
  - `docx`、`xlsx`、`pdf`、`ppt-master`（仅移植沙盒已装库支持的脚本与规范，并在 `SKILL.md` 中写明沙盒降级路径）
- **明确排除（宿主机专属）**
  - `blender`、`artcraft`、`kimi-cu`、`playwright-cli`、`unlimited-svg`、`swarm_*`、`conversations`、`resume-codex`、`agent-reach`（登录态/宿主机工具链依赖重）

---

## 四、目标仓库目录结构

```text
e:\code\gemini-web-harness\
├── GEMINI_GEM_PROMPT.md          # 贴入 Gemini 网页版 Gem 的系统指令（缓存稳定、极简高效）
├── GEMINI.md                     # 工作区主入口路由器（<90 行：启动命令、优先级、按需路由表）
├── AGENTS.md                     # 跨工具入口指针（指向 GEMINI.md，单一真相源）
├── CONTEXT.md                    # 工作区术语表与 _Avoid_ 禁用词规范
├── PROBE_PROMPT.md               # 沙盒探针运行提示词（已就绪）
├── docs/
│   └── HARNESS_BLUEPRINT.md      # 本架构蓝图
├── tools/
│   ├── probe_env.py              # 沙盒环境探针（已就绪）
│   ├── probe_env.sh              # Shell 兜底探针（已就绪）
│   ├── h.py                      # 统一零依赖 Python CLI 入口
│   ├── h                         # POSIX 薄封装入口
│   └── harness_lib/              # 模块化纯标准库实现（fs/edit/patch/search/run/ctx/state/skills/handoff）
├── skills/                       # 渐进式披露技能包（ZCode / Antigravity 兼容格式）
├── workflows/                    # 可复用任务模板（plan / execute / debug / review / verify / handoff）
├── .harness/
│   ├── config.json               # 跟踪的非敏感配置（预算、门禁命令、启用的技能）
│   ├── env.md                    # 由探针生成的沙盒环境画像与 Shell 方言护栏
│   ├── plans/                    # active.md + YYYY-MM-DD-<slug>.md
│   ├── working-memory/           # 复杂任务的 spec.md + evidence.md
│   ├── memory/                   # MEMORY.md 索引 + 单事实 .md 记忆文件
│   └── state/                    # (.gitignore) todos.json / read_state.json / journal.jsonl / artifacts/ / kb.sqlite
├── tests/                        # tools/h.py 全套本地自动化单元测试（确保零 Bug 上线）
└── reference/                    # (.gitignore) ZCode 只读参考仓库
```

---

## 五、统一 CLI 工具面规划（`python3 tools/h.py <cmd>`）

| 子命令 | 核心能力 | 对应来源 |
| :--- | :--- | :--- |
| `boot` | 一键生成 `≤6KB` 会话启动快照（环境画像、Git 摘要、Active Plan、Open Todos、Memory 索引、预算制 Skill 目录） | ZCode `SessionStart` + `agy-fast` |
| `read` | 行号读取、自适应 25k token 分页横幅、编码自动识别、去重防浪费、Levenshtein 文件名建议、写前状态登记 | ZCode `Read` |
| `edit` | 先读后改 + 脏读拦截、8 级保守匹配、严格唯一性、原子写入保编码与换行、支持 `--stdin` JSON | ZCode `Edit` |
| `write` | 原子写/覆盖文件，存在文件强制先读防误覆，保留编码与换行 | ZCode `Write` |
| `patch` | 两阶段全有或全无多文件补丁（`Add`/`Update`/`Move to`/`Delete`），支持 `--dry-run` / `--diff` | ZCode `ApplyPatch` |
| `grep` / `glob` / `outline` | 默认 `files_with_matches` + 分页 + `.gitignore`/二进制过滤；mtime 排序列文件；多语言符号骨架提取 | ZCode `Grep`/`Glob` + `agy-fast` |
| `run` | 语义化退出码、双轨输出卫生（成功溢盘 2KB 预览 / 失败头 5KB+尾 5KB）、脏读提醒、防死循环提醒 | ZCode `Bash` + 异常兜底 |
| `ctx` | 本地 SQLite FTS5 索引大文件/日志并批量关键词检索（`index` / `search` / `stats` / `purge`） | `context-mode` |
| `todo` / `plan` / `memory` / `handoff` | 单 `in_progress` 待办、计划持久化、跨会话事实记忆、9 段式新会话交接包 | ZCode `Todo`/`Plan`/`Memory`/`Compact` |
| `skills` / `workflows` / `verify` | Skill 目录/加权搜索/加载/校验；工作流模板渲染；确定性复合验证门禁（支持 `--changed` 棘轮） | ZCode `Skill`/`ToolSearch`/`DynamicWorkflow` |

---

## 六、分阶段实施计划

1. **Phase 0（当前等待）**：你在 Gemini 网页版打开本目录运行 `PROBE_PROMPT.md`，回传 `.harness/probe_result.json` 与 Gemini 自带工具说明。
2. **Phase 1（核心底座）**：根据探针画像落地 `tools/h.py` + `tools/harness_lib/` + 完整单元测试，以及 `GEMINI_GEM_PROMPT.md`、`GEMINI.md`、`AGENTS.md`、`CONTEXT.md`、`.harness/` 骨架。
3. **Phase 2（核心 Skills & Workflows）**：移植 Tier 1 过程与工程 Skills + 6 个核心工作流模板，并用 `h.py skills validate` 全量校验。
4. **Phase 3（领域扩展 + 实机调优）**：按探针已装库情况补齐文档/测试/可视化类 Skills，你在 Gemini 网页版跑 2–3 个真实任务，我们按实测反馈迭代打磨。
