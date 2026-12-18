# Gemini Web Harness (`gwh` v2.1)

面向 **Gemini 网页版 Task Mode（连接本地文件夹模式）** 的零运行期依赖 TypeScript + Node 24 工程治理与代码智能底座。

它深度融合并高保真移植了 [`zai-org/ZCode`](https://github.com/zai-org/ZCode)（Apache-2.0）、[`MiniMax-AI/minimax-code`](https://github.com/MiniMax-AI/minimax-code)（MIT）与 [`INK-Q/agy-fast`](https://github.com/INK-Q/agy-fast)（MIT）的核心工程能力，通过**自包含工作区叠加层（`.harness/bin/gwh.mjs` + `.harness/skills/` + `.harness/workflows/`）**在 Gemini 网页版官方本地沙盒内 100% 合规闭环运行，一次上传极简原生 **Activation Skill**（`/gwh`），把网页版 Gemini 升级为接近桌面 Coding Agent 的全能工作台。

---

## 核心特性（v2.0）

- **自包含工作区 + 隐身 Git 接入（ADR-0004 / ADR-0007）**：
  - `gwh init` 默认将单文件引擎（`.harness/bin/gwh.mjs`）、38 个轻量技能与 4 个工作流写入目标项目 `.harness/`，并自动加入 `.git/info/exclude`，**不污染团队仓库 `git status`**。
  - 在 Gemini Web 沙盒中直接用官方放行的 `node` 运行工作区内部文件；即使沙盒默认 `cwd` 不在项目目录，引擎也能自动反推并锚定回工作区根目录。
- **单轮编程式工具调用（`ptc`，移植自 MiniMax Code）**：
  - Node 24 `node:vm` 隔离沙盒 + 16 并发读 / 互斥写调度器 + 事务性 `store`/`load` + 5 阶段结构化返回裁剪与缩进溢盘，让 Gemini 用一段短脚本在 **1 轮调用**内完成并行调研、过滤与协同修改。
- **多语言代码智能（`symbol` / `related` / `outline --mode skeleton` / `slices` / `search` / `pack`，移植自 `agy-fast` & ZCode）**：
  - 25+ 语言精确符号提取、纯签名骨架模式、4 桶定义优先符号检索（支持 `--enclosing`）、4 路关联发现（Imports / Imported by / Tests / Git co-change）、按符号/行段切片读取、20 合 1 异构批搜与有界上下文打包。
- **后台长任务托管与进程树清理（`run --bg` / `--soft-yield` + `job`，移植自 ZCode & MiniMax Code）**：
  - 独立看门狗进程管理长命令，支持零重跑软让出、增量偏移日志读取、防紧轮询提醒与 Windows `taskkill /PID <pid> /T /F` 彻底清理进程树。
- **确定性文件安全阀与事件驱动 `<harness-reminder>`**：
  - 先读后改（`sourceTool` 精准去重 + Windows 设备名/二进制预检 + CJK Token-Cap 自适应截断）、ZCode 8 级保守编辑匹配链、两阶段原子 `patch`、50 步滚动 `undo`、高危命令拦截清单与双轨输出卫生。
- **智能验证门禁与溯源证据简报（`verify` + `evidence`）**：
  - 未配置 `verify.commands` 时自动探测 Node/TS、Python、Go、Rust 技术栈；支持 `doneChecks` 机器断言、自动提取 `spec.md` 断言、未闭环待办与合并冲突扫描、`reviewTier` 分级，以及 ≤14 KB 溯源证据简报。
- **零依赖 SQLite FTS5 知识库（`ctx`）与 9 段式交接（`handoff`）**：
  - 直接复用 Node 24 内置 `node:sqlite` FTS5 索引大日志与长文档（支持中英文与 `C++` 等符号检索），并提供 9 段式自动脱敏无损换窗交接包。
- **防多图单轮撑爆护栏与本地视觉工具箱（`media` / `sheet`）**：
  - 针对 Gemini Web 单轮并发读取多张高清大图导致回合中断的痛点，在 `glob` 与 `run` 检测到 ≥3 张图片时自动触发 `<harness-reminder event="image-batch-guard">`，强制限定**每轮最多查看 2 张图**；并可选提供零视觉 Token 体检（`media check`：抓全黑/过曝/纯色/分辨率不一致/重复帧）、轻量化单帧缩放（`media thumb`）与带编号网格总览图（`media sheet`，每张硬控 ≤480 KB）。

---

## 环境准备（Prerequisites）

| 依赖 | 要求 | 说明 |
| :--- | :--- | :--- |
| **Node.js** | **>= 24.0.0**（必需） | 提供原生 `node:sqlite` FTS5 支持与 ESM 单文件执行 |
| **操作系统** | Windows 10 / 11（PowerShell 5.1+） | 针对 Gemini Web Windows Task Mode 深度适配（也兼容跨平台 Node 24） |
| **Gemini 网页版** | 支持 **Task Mode（连接本地文件夹）** 与 **Skills** | 用于挂载本地项目并触发 `/gwh` |
| **可选增强工具** | `git`、`rg`（ripgrep）、`python`（3.10+） | `rg` 加速代码搜索（无则自动回退纯 Node）；`python` 用于测试用例与 Office 技能 |

确认你的 Node 版本与全局 npm 目录已在 `PATH` 中：

```powershell
node --version        # 应为 v24.x.x 或更高
npm prefix -g         # 确保该路径已加入系统环境变量 PATH
```

---

## 完整安装与使用教程（约 3 分钟）

### 第 1 步：克隆仓库并安装到本机

仓库已附带预构建的零依赖单文件产物（`dist/gwh.mjs` 与 `dist/gwh-activation-skill.zip`），**可直接免编译安装**：

```powershell
# 1. 克隆仓库
git clone https://github.com/Frisk239/gemini-web-harness.git
cd gemini-web-harness

# 2. 一键安装到本机 Global Home（%USERPROFILE%\.gwh\）并注册全局 gwh 命令
node dist/gwh.mjs install

# 3. 验证全局命令安装成功
gwh --version
# 预期输出：gwh 2.1.1
```

> **可选：从源码重新构建（开发或自定义修改后）**
> ```powershell
> npm install
> npm run build
> node dist/gwh.mjs install
> ```
>
> **可选：导入你自己的 Skills 或本地 Office 技能**
> - 如果你本机 `%USERPROFILE%\.gemini\config\skills\` 中已有 `docx` / `xlsx` / `pdf` / `ppt-master` 技能包，可用 `node dist/gwh.mjs install --sync-office` 一键同步。
> - 任意第三方 `SKILL.md` 目录都可用 `gwh skills import <目录路径>` 导入并自动转换为 `gwh` 适配格式。

---

### 第 2 步：上传 Activation Skill 到 Gemini 网页版（仅需操作一次）

1. 打开 Gemini 网页版，进入左侧菜单 **自定义（Customize）→ 技能（Skills）→ 上传技能（Upload skill）**。
2. 选择本仓库目录下的压缩包：
   ```text
   dist/gwh-activation-skill.zip
   ```
   *(压缩包仅包含 1 个极简温和的纯 Markdown `SKILL.md`，约 1.9 KB，可直接通过 Gemini 安全扫描；安装后技能名为 `gwh`。)*
3. 以后本机升级 `gwh` 时，只需要 `git pull` → `node dist/gwh.mjs install` → 在目标项目重跑 `gwh init --force`，**无需反复重新上传 ZIP**。

---

### 第 3 步：初始化任意你想让 Gemini 协作的项目目录

进入你的任意本地项目（无论是空白目录还是公司/团队 Git 仓库），运行一次：

```powershell
cd D:\path\to\your-project
gwh init
```

常用参数说明：

| 命令 | 效果 | 适用场景 |
| :--- | :--- | :--- |
| `gwh init`（推荐默认） | 写入 `.harness/`（含单文件引擎、38 个技能、4 个工作流）与 `GEMINI.md`，并写入 `.git/info/exclude` 保持 `git status` 完全干净 | 个人项目与公司/团队仓库（零 Git 污染） |
| `gwh init --with-office` | 同上，额外把本机已同步的 `docx`/`xlsx`/`pdf`/`ppt-master` 拷入工作区 | 需要在该目录处理 Word/Excel/PDF/PPT |
| `gwh init --commit` | 将 `.harness/state/` 写入 `.gitignore`，允许把配置和 `GEMINI.md` 提交给团队共享 | 团队共建仓库 |
| `gwh init --force` | 刷新已初始化项目中的 `.harness/bin/gwh.mjs` 与技能到最新版 | 升级 `gwh` 后刷新旧项目 |
| `gwh init --thin` | 轻量模式，不拷贝引擎与技能目录 | 仅宿主机终端直接使用全局 `gwh` |

---

### 第 4 步：在 Gemini 网页版 Task Mode 中开干

1. 打开 Gemini 网页版，切换到 **Task Mode（任务模式）** 并点击连接本地文件夹，选中第 3 步初始化过的项目目录。
2. 首轮直接输入 `/gwh` 加你的任务，例如：

```text
/gwh 先执行工作区检查，然后用 pack 和 symbol 梳理本项目的核心模块架构
```

```text
/gwh 帮我给 src/auth.ts 补全异常校验，改完后运行 verify 给出完整测试证据
```

```text
/gwh 用 ptc 一次性扫描仓库里所有 TODO 和未处理错误，汇总到 .harness/working-memory/audit/spec.md
```

Gemini 会在本地 PowerShell 中自动设定快捷变量 `$g = "<workspace>\.harness\bin\gwh.mjs"` 并执行 `node --no-warnings=ExperimentalWarning $g boot`，随后全程在你的本地磁盘中完成读写、代码智能、PTC 批处理、后台作业与验证闭环。

---

## 常用 CLI 命令速查

在 Gemini Web Task Mode 中统一使用 `node --no-warnings=ExperimentalWarning $g <cmd>`（本机终端可直接 `gwh <cmd>`）：

| 类别 | 命令 | 用途 |
| :--- | :--- | :--- |
| **启动与初始化** | `install` / `init` / `boot` | 安装模板源、初始化自包含叠加层、首轮会话快照 |
| **文件与编辑** | `read` / `write` / `edit` / `patch` / `undo` / `stat` | 读前校验、8 级安全编辑、两阶段原子补丁、50 步回滚、落盘核验 |
| **代码智能** | `symbol` / `related` / `outline [--mode skeleton]` / `slices` / `search` / `pack` | 4 桶符号检索、4 路关联、多语言骨架、切片读取、多路批搜、上下文打包 |
| **经典检索** | `grep` / `glob` / `batch` | `rg` 加速检索、mtime 文件列举、单次多操作批执行 |
| **单轮编排 (PTC)** | `ptc [--args-file <path> \| --stdin]` | Node 24 隔离脚本并行调研/过滤/协同修改与结构化溢盘 |
| **执行与后台作业** | `run [--bg \| --soft-yield]` / `job list\|status\|log\|stop\|clean` / `checks` / `artifact` | PowerShell 安全执行、后台作业看门狗、进程树清理、并发检查、溢盘读取 |
| **智能验证与证据** | `verify [--assert ...]` / `evidence [--claim ...]` | 自动栈探测 + `doneChecks` 机器断言 + 待办/冲突门禁 + ≤14 KB 证据简报 |
| **视觉防爆与媒体** | `media info\|check\|sheet\|thumb <dir>`（别名 `sheet`） | 零 Token 坏帧体检、单帧压缩与 ≤480 KB 网格总览，配合每轮 ≤2 图护栏防崩溃 |
| **上下文与延续** | `ctx` / `todo` / `memory` / `wm` / `handoff` | Node 24 FTS5 检索、单 `in_progress` 待办、跨会话记忆、工作记忆、9 段交接 |
| **技能与工作流** | `skills list\|search\|inspect\|read\|validate\|import\|export-zip` / `workflows list\|render` | 本地技能发现、按需加载、引用读取、规范校验与标准化工作流渲染 |

---

## 常见问题（FAQ）

1. **`gwh --version` 提示“无法将 gwh 识别为 cmdlet”？**
   运行 `npm prefix -g` 查看全局 npm 目录（通常为 `%APPDATA%\npm`），确认它已加入 Windows 环境变量 `PATH`，然后重开终端；或者直接用 `node "<仓库路径>\dist\gwh.mjs" init <目标目录>`。
2. **为什么在 Gemini 网页版里用 `node ... .harness\bin\gwh.mjs` 而不是直接敲 `gwh`？**
   Gemini 网页版的 Windows 沙盒策略会拦截未列白的全局垫片，且只放行当前已连接目录内的文件。使用 `gwh init` 生成的自包含 `.harness/bin/gwh.mjs` + 官方放行的 `node` 可 100% 稳定穿透且自动锚定工作区。
3. **遇到 `Unsupported any_proto_text type: google.protobuf.Struct` / `3p_tool_sybill_policy` 报错怎么办？**
   这是 Gemini 网页版后端在**同一轮内混用原生文件工具（如 `write_to_file`/`list_dir`）与 `run_command`** 时的平台序列化 Bug。`gwh` v2.1.1 已通过两层机制规避：① 全程经由 `gwh` 单通道完成文本读写，不混用原生文件工具；② 万一命中该报错立刻停止同轮无效重试，用户回复“继续”开启下一轮即可立即恢复。
4. **升级或卸载怎么操作？**
   - **升级**：在本仓库执行 `git pull; node dist/gwh.mjs install`（如改过源码先 `npm run build`），然后在已有项目执行 `gwh init --force`。
   - **从某个项目移除**：直接删除项目根目录的 `.harness/` 与 `GEMINI.md`（若为隐身安装，可顺手清理 `.git/info/exclude` 中对应两行）。

---

## 开发校验与测试

```powershell
npm run typecheck
npm run build
npm test
node dist/gwh.mjs skills validate
node dist/gwh.mjs verify
```

更多架构决策、领域术语与第三方开源许可声明请查阅 [GLOSSARY.md](GLOSSARY.md)、[docs/HARNESS_BLUEPRINT.md](docs/HARNESS_BLUEPRINT.md)、[docs/adr/](docs/adr/) 及 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
