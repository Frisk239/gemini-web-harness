---
name: testcase-design
description: "Use when authoring, reviewing, or calibrating manual functional test cases — generating 14-column role-split V1.x Excel workbooks with full branch coverage, >=30% negative cases, anti-vague lint, and zero DB-schema leakage."
descriptions:
  zh-Hans: "编写、评审或校准手工功能测试用例（按角色分 Sheet 标准 14 列 Excel、全分支穷举、≥30% 独立反向用例及自动化门控）时使用。"
---

# 测试用例编写与评审（`testcase-design`）

本技能面向测试负责人与测试团队，产出**可直接评审、可直接按角色分派、可直接导入测试工具**的高质量手工测试用例，杜绝「漏分支、缺反向、预期含糊、纯需求混入库表字段、非标准表头」五类高频返工。

## 模式路由（先定模式，默认 Mode A）

| 用户场景 | 模式 | 核心动作 |
| :--- | :--- | :--- |
| 给需求文档 / PRD / 原型，要求编写新用例（**默认**） | **Mode A：纯需求版 V1.x** | 两段式：先输出「全分支穷举 + 角色分表 + 疑点」确认 → 再生成标准 Excel 并跑自检 |
| 给已有 Excel / Markdown 用例，要求评审、查漏、提质 | **Mode B：用例评审与 Lint** | 跑自检脚本 + 对照分支/8 维反向/模糊词/去重规则，输出缺陷清单与补齐方案 |
| 环境已就绪，需按真实页面/接口/缺陷升级 V1.x | **Mode C：实测校准版 V2.x** | 读 `references/quality-lint-and-dedup.md` §4，分离校准真实菜单/账号/冲突裁决与已知缺陷 |

---

## 不可违背的 5 条硬红线

1. **两阶段严格隔离**：Mode A（纯需求 V1.x）**100% 纯业务语言**，严禁出现数据库表名、字段名、类型定义或数字状态码（如 `TB*`、`AuditStatus=-2`、`NUMBER(18,6)`、`is_deleted=1`）。
2. **全分支穷举前置**：写用例前必须先抽取需求中全部对称/多态分支（线上 vs 线下、企业 vs 个人、专票 vs 普票、通过 vs 驳回 vs 撤销等）并逐一建表核对，严禁只写默认主路径。
3. **独立且显性的反向用例（占比 ≥ 30%）**：严禁把“顺便输入非法值”塞进正向用例充数。每条用例标题**必须**以 `[正向] ` 或 `[反向] ` 开头；反向用例独立成条、淡红底高亮，系统排查 8 大反向维度。
4. **可观测预期，禁止模糊词**：步骤与预期必须可由第二个人独立判定通过/失败。禁止「正常显示」「功能正常」「没问题」「提示错误」「等待一会儿」等空话——必须写清具体数据、状态变化、拦截表现或有界等待。
5. **标准 14 列 + 按角色分 Sheet**：公司标准 14 列逐字对齐；按真实业务角色拆分独立工作表，末页附 `字段说明`（不生成冗余总览 Sheet）；交付前必须通过 `scripts/lint_testcase_xlsx.py` 校验。

---

## Mode A 执行流程（两段式，默认）

### 阶段 1：需求拆解与短对齐（先确认，再出表）

1. **提取与分类**：用 `gwh read` / `gwh ctx` 通读需求材料（文档/原型/老系统对照），列出涉及的**业务角色**、**核心功能模块**与**状态流转**。把「需求明确事实」「基于 QA 经验推断的规则」「需求模糊/冲突待确认项」严格分开，不凭空编造未提供的阈值或错误码。
2. **建立全分支穷举矩阵**：读取 `${GWH_SKILL_DIR}/references/branch-and-negative-checklist.md`，穷举本需求中所有对称/多态分支，标出归属角色。
3. **向用户输出确认摘要**（便于 30 秒拍板）：
   - **角色分表方案**（预计拆哪几个角色 Sheet 及各自覆盖模块）；
   - **全分支穷举对照表**（防漏隐性路径）；
   - **需求疑点 / 待澄清清单**（最多列关键项，说明当前默认假设）。
   - *例外*：若用户明确指示“不用确认直接出表”，则跳过等待直进阶段 2，但仍在交付说明中附上上述摘要。

### 阶段 2：编写、生成与自动化门控

1. **结构化编写用例 JSON**：读取 `${GWH_SKILL_DIR}/references/json-schema-and-template.md` 组织用例 JSON，并用 `gwh write` 落盘到工作区（如 `.harness/tmp/testcases.json`）。编写时同步对照：
   - `${GWH_SKILL_DIR}/references/branch-and-negative-checklist.md`（8 大反向维度与边界等价类）；
   - `${GWH_SKILL_DIR}/references/quality-lint-and-dedup.md`（去重合并原则、反模糊步骤、风险驱动「高/中/低」优先级）。
2. **一键生成公司标准 Excel**：
   ```powershell
   gwh run "python `"${GWH_SKILL_DIR}\scripts\build_testcase_xlsx.py`" `"<input.json>`" --out `"<output.xlsx>`""
   ```
   脚本自动生成：各角色独立 Sheet（固定 14 列、`[反向]` 浅红高亮、自动列宽换行与冻结首行）+ 末页标准 `字段说明`（不生成总览 Sheet）。
3. **运行交付前自动化自检门控（必跑，不可跳过）**：
   ```powershell
   gwh run "python `"${GWH_SKILL_DIR}\scripts\lint_testcase_xlsx.py`" `"<output.xlsx>`" --mode pure"
   ```
   自检覆盖：
   - 14 列固定表头逐字核验、必填列非空、序号连续、优先级（`高/中/低`）与测试结果（`OK/NO/空`）枚举合规；
   - `[正向]` / `[反向]` 前缀覆盖率与反向占比达标核验（默认门槛 ≥ 30%）；
   - 纯需求模式（`--mode pure`）库表名 / 字段名 / 状态数字码正则零泄漏拦截；
   - 模糊预期词与空泛动作词自动扫描告警；
   - 若工作簿含自定义公式，自动检测公式错误码为 0（加 `--recalc` 可选触发 LibreOffice 重算）。
4. **修复闭环与交付**：若有 `ERROR` 项必须修正 JSON → 重新生成 → 重跑自检直到 `passed: true`；对 `WARNING` 逐项复核确认。最终用 `gwh stat "<output.xlsx>"` 核验落盘文件，并向用户交付 `.xlsx` 路径、分角色统计摘要、自检通过结论及待澄清项。

---

## Mode B：已有用例评审与 Lint 流程

1. 若输入为 `.xlsx`，先跑自检脚本定位硬伤：
   ```powershell
   gwh run "python `"${GWH_SKILL_DIR}\scripts\lint_testcase_xlsx.py`" `"<existing.xlsx>`" --mode pure"
   ```
2. 对照 `${GWH_SKILL_DIR}/references/branch-and-negative-checklist.md` 与 `${GWH_SKILL_DIR}/references/quality-lint-and-dedup.md` 做四维人工复核：**全分支漏测、8 维反向缺口、同构重复用例、模糊预期/步骤**。
3. 输出结构化评审报告：**硬伤拦截项（必改） / 漏测分支与反向补齐清单 / 模糊用例重写示例 / 去重合并建议**，经用户确认后可一键重生成升级版 Excel。

---

## Mode C：实测校准版 V2.x 升级

当测试环境已部署、需要基于实测校准 V1.x 时，先读取 `${GWH_SKILL_DIR}/references/quality-lint-and-dedup.md` §4。核心原则：**保留 V1.x 纯需求底稿不覆盖**，另存 V2.x 并在自检时切换 `--mode calibrated`（放行必要的接口/菜单实测校准信息，但仍强制校验 14 列、公式 0 错误、反向占比与模糊词）。

---

## 按需加载资源（Progressive Disclosure）

- [`references/branch-and-negative-checklist.md`](references/branch-and-negative-checklist.md) — 全分支穷举矩阵模板、8 大反向维度与边界值检查清单
- [`references/quality-lint-and-dedup.md`](references/quality-lint-and-dedup.md) — 去重合并规则、反模糊步骤 Lint 表、风险分级规则与 V2.x 实测校准规范
- [`references/json-schema-and-template.md`](references/json-schema-and-template.md) — 14 列固定表头口径与 `build_testcase_xlsx.py` 的 JSON 输入规范
- [`scripts/build_testcase_xlsx.py`](scripts/build_testcase_xlsx.py) — JSON → 公司标准 14 列按角色分 Sheet Excel 生成器
- [`scripts/lint_testcase_xlsx.py`](scripts/lint_testcase_xlsx.py) — 自动化门控自检校验器
