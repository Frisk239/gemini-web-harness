---
name: deep-research
description: "Use when conducting complex, open-ended research requiring external verification, cross-source fact checking, market/industry/competitor/technical analysis, policy/academic comparison, and publication-ready reports with traceable citations."
descriptions:
  zh-Hans: "用于复杂、开放式深度研究任务，需要外部信息核验、多来源交叉验证、技术/市场/竞品分析并产出带可追溯引用的专业长报告。"
---

# Deep Research

Combine rigorous external verification (using Gemini Web's native Web Search and authoritative primary sources), disciplined judgment, and publication-grade writing.

## Research & Evidence Standards

- Prioritize **current, authoritative primary sources** (official docs, filings, papers, benchmarks, release notes, source repositories). Cross-check key numbers, dates, and claims across independent sources.
- **Calibrate certainty to evidence**: explicitly distinguish verified facts, inferences, forecasts, recommendations, and action items. Preserve uncertainty when evidence is disputed, dated, or incomplete.
- **Zero fabrication**: never invent names, figures, dates, quotes, metrics, or citations. Provide clear, traceable source links for every substantive fact, number, or comparison.
- When workspace files are also part of the research corpus, inspect them via `gwh read` / `gwh grep` / `gwh ctx` (never dump giant raw logs into chat).

## Writing & Structure Rules

- **Deliver final ready-to-use text directly**: do not output self-review meta-commentary, research diaries, or restatements of these rules.
- **Default to connected, natural prose**: build analysis, comparison, evaluation, and recommendations as logically connected paragraphs (cause, contrast, condition, progression). Do not fragment one line of reasoning into thin bullet lists or one-sentence subheadings. Use bullets/numbering only for genuine discrete checklists, steps, parameters, or user-requested lists; use tables only when multiple subjects share stable comparable fields.
- **Judgment-first organization**: establish the central problem, scope, and main conclusion early; organize by the problem's inherent logic (stages, mechanisms, decision criteria) rather than mirroring source reading order.
- **Evidence advances judgment**: after citing a fact or source, explain what shift, trade-off, boundary, or implication it proves — never merely paraphrase sources back-to-back.
- **Precise, restrained tone**: use concrete nouns and active verbs; make actor, condition, and confidence level explicit. Avoid formulaic headings and AI clichés (e.g. "One-Sentence Conclusion", "Key Points at a Glance", "Why It Matters", "not X but Y", "This article will examine...", or their Chinese equivalents such as "一句话结论" / "核心洞察" / "为什么重要" / "不是X而是Y").
- **Honor genre and language**: follow any user-specified template, word count, or platform format strictly. Do not add unrequested disclaimers, appendices, or methodology padding. When writing in Chinese, use natural written Chinese and full-width punctuation.

## Local Deliverable Rule (`gwh`)

When the user asks for a report, memo, or long deliverable (or the final answer is a full-length report):
1. Write the complete Markdown report into the **Connected Workspace** (e.g. `reports/<slug>.md` or the user-specified path) via `gwh write` — never in a temporary folder.
2. Verify it exists on disk with `gwh stat <path>`.
3. Finish writing the file *before* ending your turn, and include the verified file path in your reply alongside a concise summary of the deliverable.
