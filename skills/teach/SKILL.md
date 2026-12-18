---
name: teach
description: "Use when the user asks to learn a new skill or concept across multiple sessions using the Connected Workspace as a stateful learning workspace with missions, resources, lessons, and learning records."
descriptions:
  zh-Hans: "当用户希望把当前工作区作为多会话学习空间来系统掌握一项新技能或概念（含学习目标、资料库、微课程与学习记录）时使用。"
---

# Teach (Stateful Multi-Session Learning Workspace)

Use the **Connected Workspace** as a persistent learning workspace across multiple sessions. Workspace files (`./lessons/`, `MISSION.md`, etc.) live in the workspace root; format guides (`*-FORMAT.md`) live in `${GWH_SKILL_DIR}`. Read and write all files via `gwh read` / `gwh write` / `gwh edit`.

## Workspace Layout

- `MISSION.md` — why the user is learning this topic and what observable success looks like. Format: [`MISSION-FORMAT.md`](MISSION-FORMAT.md).
- `RESOURCES.md` — curated high-trust primary sources (Knowledge) and communities (Wisdom). Format: [`RESOURCES-FORMAT.md`](RESOURCES-FORMAT.md).
- `learning-records/0001-<slug>.md` — decision-grade records of demonstrated mastery, prior knowledge, and corrected misconceptions (used to gauge the zone of proximal development). Format: [`LEARNING-RECORD-FORMAT.md`](LEARNING-RECORD-FORMAT.md).
- `lessons/0001-<slug>.html` — short, self-contained HTML micro-lessons, each delivering one tangible win tied to the mission.
- `reference/*.html` — compressed cheat sheets, syntax cards, algorithms, and glossaries designed for quick lookup.
- `assets/*` — shared stylesheets, quiz widgets, and interactive helpers reused across lessons (always check `gwh glob assets/*` before creating a new lesson).
- `NOTES.md` — user learning preferences and working notes.

## Core Learning Philosophy

Deep mastery requires three pillars:
1. **Knowledge** — grounded in verified high-trust primary sources (`RESOURCES.md` + Gemini Web native search), never parametric guesswork.
2. **Skills** — built through short interactive lessons with immediate feedback loops.
3. **Wisdom** — real-world practice and high-signal practitioner communities (respect if the user opts out).

### Fluency vs Storage Strength

- **Fluency** (immediate recall while reading) creates an illusion of mastery.
- **Storage strength** (durable retention) requires **desirable difficulty**: retrieval practice (active recall), spacing over time, and interleaving related skills.

## Session Flow

1. **Orient from disk**: inspect `MISSION.md`, `RESOURCES.md`, `NOTES.md`, and `gwh glob learning-records/*.md` first.
2. **Lock the Mission**: if `MISSION.md` is missing or vague, interview the user on their concrete real-world goal before teaching. Confirm before revising an existing mission.
3. **Populate high-trust sources**: before authoring lessons, gather and verify primary sources in `RESOURCES.md` (use Gemini Web native search where helpful) and cite them inside lessons.
4. **Target the Zone of Proximal Development (ZPD)**: pick the next single micro-skill that challenges the user just enough based on `learning-records/` and `MISSION.md`.
5. **Author one crisp HTML lesson**:
   - Save to `lessons/NNNN-<slug>.html` via `gwh write` and verify with `gwh stat`.
   - Reuse shared components from `assets/` (create a shared clean Tufte-inspired stylesheet in `assets/` on the first lesson so every lesson looks cohesive).
   - Keep it short and completable in minutes, opening directly via `file://` in a local browser.
   - Link to related lessons and `reference/*.html`, cite primary sources, include an interactive quiz or concrete practice checklist with immediate feedback, and remind the user to ask follow-up questions in chat.
   - **Quiz fairness**: make answer options equal in length and vary the correct option's position so formatting never leaks the answer.
6. **Update Reference Docs & Learning Records**: extract reusable facts/glossaries into `reference/*.html`, and write a `learning-records/NNNN-<slug>.md` entry only when the user *demonstrates* understanding, discloses prior knowledge, or corrects a misconception (coverage alone is not learning).
