---
name: wayfinder
description: "Use when facing a huge, foggy initiative too large for one session — charting a shared map of decision tickets and resolving them one at a time until the route to the destination is clear."
descriptions:
  zh-Hans: "面对超出单次会话容量、方向尚未明朗的大型复杂构想时，建立决策地图与决策票逐个破雾，直到路线清晰可进规格阶段。"
---

# Wayfinder

When a large, ambiguous initiative arrives wrapped in fog, do **not** charge into implementation. Chart a **shared map** of **decision tickets** (questions whose resolution is a *decision*, not a build slice) and resolve them one at a time until the way to the **destination** is clear.

## Core Principles

- **Decide, don't build yet**: each ticket resolves one concrete decision. When the urge to just build arrives, you have usually reached the edge of the map — hand off to `to-spec` (`gwh skills inspect to-spec`).
- **Refer by name**: refer to maps and tickets by their human-readable title, never bare IDs like `#12, #13`.
- **Where the map lives**:
  - **Default (local workspace)**: store the map at `.harness/working-memory/wayfinder-<slug>/map.md` and each decision ticket at `.harness/working-memory/wayfinder-<slug>/tickets/001-<slug>.md` using `gwh write` / `gwh edit`.
  - **GitHub Issues (optional)**: if the user asks to track on GitHub and `gh` CLI is authenticated (`gwh run "gh auth status"`), create a map issue labelled `wayfinder:map` and child issues labelled `wayfinder:<type>`.

## The Map Structure

Keep the map low-resolution — it is an **index**, not a duplicate store:

```markdown
# Wayfinder Map: <Title>

## Destination
<1–2 lines: what reaching the end of this map produces — a spec, an architecture lock, or a migration decision.>

## Notes
<domain, standing preferences, relevant Harness Skills to inspect each session>

## Decisions So Far
- [<Closed Ticket Title>](tickets/001-slug.md): <one-line gist of the decision>

## Open Tickets & Frontier
- [ ] [002 <Title>](tickets/002-slug.md) (`grilling`, unblocked)
- [ ] [003 <Title>](tickets/003-slug.md) (`prototype`, blocked-by: 002)

## Not Yet Specified (Fog of War)
- <in-scope foggy areas not yet sharp enough to phrase as a ticket>

## Out of Scope
- <work consciously ruled beyond the destination; never graduates>
```

## Ticket Types (HITL vs AFK)

Never stand in for the human on a HITL (human-in-the-loop) ticket:
- **`grilling` (HITL, default)**: run `gwh skills inspect grilling` and `gwh skills inspect domain-modeling` to interview the user until the decision locks.
- **`prototype` (HITL)**: run `gwh skills inspect prototype` to answer a runnable UI/state question with throwaway code, then link the result.
- **`research` (AFK)**: run `gwh skills inspect research` to verify primary sources (official docs, source code, Gemini Web native search) and link the cited findings file.
- **`task` (HITL or AFK)**: prerequisite manual/mechanical action required *before* a decision can be made (e.g. provisioning access, inspecting a data export).

## Fog of War vs Out of Scope

- **Ticket** when the question is sharp enough to state clearly now (even if blocked).
- **Not Yet Specified (Fog of War)** when the area is in scope but still too blurry to phrase as one question. As earlier tickets resolve, graduate newly sharpened questions into tickets and clear them from Fog of War.
- **Out of Scope** when a topic sits past the destination. If an existing ticket turns out out-of-scope, close it and add one line under `## Out of Scope` (not `## Decisions So Far`).

## Two Modes

Never resolve more than **one HITL decision ticket per session** (multiple quick `research` tickets are fine).

### Mode 1: Chart the Map (New Loose Idea)

1. **Name the destination**: load `grilling` + `domain-modeling` (`gwh skills inspect`) to lock the destination and scope boundary first.
2. **Map the frontier breadth-first**: fan out across the problem space to list open decisions and immediate takeable tickets. If there is no real fog (everything fits one session), stop and recommend `grill-with-docs` instead.
3. **Write the map & initial tickets** via `gwh write` (in `.harness/working-memory/wayfinder-<slug>/` or via `gh`), wiring explicit `blocked-by` links once IDs exist.
4. **Stop charting**: optionally resolve 1–2 quick `research` tickets or hand off cleanly (`gwh handoff`) so each decision ticket gets fresh reasoning.

### Mode 2: Work Through the Map (Existing Map)

1. **Read the map** with `gwh read` (do not bulk-read every closed ticket; zoom in on demand).
2. **Pick the next frontier ticket** (unblocked, open; or the ticket named by the user).
3. **Resolve it** according to its type (`grilling` / `prototype` / `research` / `task`) and any skills listed in `## Notes`.
4. **Record resolution**: write the decision & rationale into the ticket file, mark it closed, append a one-line pointer to `## Decisions So Far`, graduate any newly sharpened fog into fresh tickets, and prune invalidated/out-of-scope tickets.
5. **When no open tickets and no fog remain**: recommend transitioning into `to-spec` (`gwh skills inspect to-spec`) to collapse the linked decisions into a buildable specification.
