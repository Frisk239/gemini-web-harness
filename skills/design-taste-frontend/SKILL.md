---
name: design-taste-frontend
description: "Use when building or redesigning marketing landing pages, portfolios, brand sites, or editorial web frontends that must avoid generic AI-slop templates, apply deliberate typography/color/motion dials, and pass a strict visual pre-flight audit."
descriptions:
  zh-Hans: "构建或改版官网着陆页、作品集、品牌页或专题前端时使用，避免通用 AI 模板味，按三旋钮与严格预检清单交付高质感界面。"
---

# Design Taste Frontend (Anti-Slop Frontend Skill)

> Scope: landing pages, portfolios, brand sites, and redesigns. **Not** dense dashboards, admin tables, or multi-step enterprise forms (for those, point explicitly to Fluent, Carbon, Polaris, Atlaskit, or TanStack Table).
> Every rule below is contextual — read the brief first, then pull only what fits.

## 0. Brief Inference (Read the Room First)

Before writing code, read these signals:
1. **Page kind**: SaaS/consumer/agency/event landing, dev/designer portfolio, editorial, or redesign (preserve vs overhaul).
2. **Vibe & audience**: technical B2B buyers, design-conscious consumers, hiring managers, or regulated/public-sector users (accessibility & trust override aesthetic preference).
3. **Existing brand assets**: logo, palette, typography, photography (mandatory starting point on redesigns).

**Output a one-line Design Read before coding:**
> *"Reading this as: \<page kind\> for \<audience\>, with a \<vibe\> language, leaning toward \<design system or aesthetic family\>."*

If genuinely ambiguous, ask **one** focused question; otherwise state the Design Read and proceed.

## 1. The Three Dials

Set explicit values from the brief (default baseline `8 / 6 / 4` when unspecified):
- `DESIGN_VARIANCE` (1 = strict symmetry, 10 = asymmetric editorial/artsy)
- `MOTION_INTENSITY` (1 = static, 10 = choreographed scroll/physics)
- `VISUAL_DENSITY` (1 = airy art gallery, 10 = dense cockpit)

| Signal | VARIANCE | MOTION | DENSITY |
| :--- | :---: | :---: | :---: |
| Minimalist / calm / Linear-style / editorial | 5–6 | 3–4 | 2–3 |
| Premium consumer / luxury / brand | 7–8 | 5–7 | 3–4 |
| Playful / Awwwards / experimental / agency | 9–10 | 8–10 | 3–4 |
| Default marketing landing / portfolio | 7–9 | 6–8 | 3–5 |
| Trust-first / public-sector / regulated | 3–4 | 2–3 | 4–5 |
| Redesign (preserve / overhaul) | match / +2 | +1 / +2 | match |

## 2. Design System vs Aesthetic Direction

- **Use the official package** when the brief calls for a real design system (Fluent UI, Material 3, Carbon, Polaris, Atlaskit, Primer, GOV.UK, USWDS, Radix Themes, shadcn/ui, Tailwind v4). One design system per project; never mix two systems or hand-fake a system's tokens. See [`references/design-systems-appendix.md`](references/design-systems-appendix.md) for install commands and canonical docs.
- **Honest aesthetic approximations**: glassmorphism, bento grids, brutalism, editorial, dark tech, and Apple-style frosted glass have no single official web CSS library — implement honestly with native CSS / Tailwind and provide `prefers-reduced-transparency` fallbacks.
- **Verify dependencies first**: inspect `package.json` via `gwh read` before importing any package.

## 3. Core Architecture & Engineering Rules

- **Stack**: React / Next.js (Server Components default; isolate interactive Motion/GSAP leaves with `'use client'`) or clean static HTML/Tailwind as the project dictates.
- **No `useState` for continuous input** (mouse coordinates, scroll progress, magnetic hover) — use Motion `useMotionValue` / `useTransform` / `useScroll`, CSS `animation-timeline`, or GSAP `ScrollTrigger` with `ctx.revert()` cleanup. **`window.addEventListener('scroll', ...)` is strictly banned.**
- **Icons**: prefer `@phosphor-icons/react`, `hugeicons-react`, `@radix-ui/react-icons`, or `@tabler/icons-react` (one family per project, consistent `strokeWidth`). No hand-rolled icon paths, no emoji as UI icons unless explicitly playful/chat-native.
- **Viewport & layout**: always `min-h-[100dvh]` (never `h-screen`), CSS Grid over fragile flex percentage math, explicit `< 768px` mobile collapse per section.
- **Accessibility & performance**: animate only `transform` and `opacity`; wrap all `MOTION_INTENSITY > 3` animations with `prefers-reduced-motion`; support light + dark mode unless print-editorial; WCAG AA contrast (4.5:1 body, 3:1 large text) on every button and form control; label above input (never placeholder-as-label).

## 4. High-Impact Anti-Slop Rules

### Typography & Color
- Avoid `Inter` as an unthinking default (pick `Geist`, `Outfit`, `Cabinet Grotesk`, `Satoshi`, or project brand fonts; `Inter` is fine when neutral/public-sector is requested).
- **Serif discipline**: default to sans-serif display; never default-reach for `Fraunces` or `Instrument_Serif`, and never mix random italic serif words inside sans headlines. Always give italic display text with descenders (`y g j p q`) `leading-[1.1]` + `pb-1`.
- **Single locked theme & accent**: one theme across the whole page (no random light section sandwiched in a dark page), one locked accent color, no pure `#000000` / `#ffffff`, no default AI-purple neon glows.
- **Premium-consumer palette ban**: do not default-reach for warm beige/cream (`#f5f1ea`) + brass/oxblood (`#b08947`) + espresso (`#1a1714`) on every artisan/DTC/luxury brief unless the brand explicitly requests it. Rotate palettes deliberately (cold luxury, forest + amber, cobalt + cream, black + tan, monochrome + single pop).

### Layout, Hero & Navigation
- **Hero fits the first viewport**: headline <= 2 lines, subtext <= 20 words (<= 4 lines), primary CTA visible above the fold, max `pt-24` top padding, max 4 text elements (optional eyebrow, headline, subtext, CTAs — no tiny taglines or trust strips jammed under CTAs).
- **Single-line desktop nav** (<= 80px height). Logo wall belongs *under* the hero, logo-only (no industry captions underneath, use real SVG marks / Simple Icons, never plain-text company names).
- **No layout repetition**: no 3-equal-feature-cards default, max 2 consecutive image+text zigzag splits, bento grids must have exact cell count (`N` items -> `N` cells) with visual diversity across tiles.
- **Eyebrow restraint (mechanical)**: max `ceil(sectionCount / 3)` uppercase tracking eyebrows across the entire page (hero counts as 1). No section-number eyebrows (`001 · Capabilities`).
- **No split-headers** (giant left H2 + floating top-right mini-paragraph); stack vertically (`max-w-[65ch]`).
- **CTA discipline**: single-line desktop buttons (<= 3 words) and zero duplicate CTA intent ("Get in touch" + "Let's talk" on the same page fails).
- **Shape consistency lock**: one corner-radius system across the whole page.

### Visual Assets (`gwh` + Gemini Web Native Image Generation)
- Landing pages require real visuals — **div-based fake screenshots / fake terminals are strictly banned**.
- **Priority**:
  1. Generate bespoke section assets with Gemini Web's native image generation, save them into `<Connected Workspace>/assets/generated/`, and verify every file on disk with `gwh stat` before referencing it.
  2. Otherwise use verified brand/project images or deterministic photography (`https://picsum.photos/seed/<descriptive-seed>/<w>/<h>`).
  3. If neither is available, leave explicit HTML placeholder slots (`<!-- TODO: hero image 1600x1200 -->`) and list the needed assets in your reply.

### Production AI-Tell Bans
- **ZERO em-dashes (`—`) or separator en-dashes (`–`) anywhere in visible UI copy** (headlines, body, quotes, captions, buttons, alt text). Use periods, commas, colons, or regular hyphens `-`.
- **Zero filler copy & fake data**: no "Elevate / Seamless / Unleash / Next-Gen", no "John Doe / Acme / Nexus", no "Quietly trusted by", no "Field notes / Stage 01" clichés, no decorative status dots, no scroll cues (`↓ scroll`), no version footers (`v1.4.2`) or city/weather strips on marketing pages, no pills overlaid on photos.
- **Long lists (> 5 items)** and spec sheets: use 2-col cards, grouped clusters, tabs/accordions, or scroll-snap pills — never a 10-row `divide-y` list with hairlines under every row.
- **Quotes <= 3 lines** with full attribution (`Name, Role, Company`).
- **Motion**: every animation needs a 1-sentence functional justification; max 1 horizontal marquee per page; if `MOTION_INTENSITY > 4`, real motion must actually be implemented.

## 5. Redesign Protocol

1. Classify first: **Greenfield** vs **Redesign - Preserve** vs **Redesign - Overhaul** (ask once if ambiguous).
2. Audit before editing (`gwh read` / `gwh grep`): record brand tokens, IA/routes, copy voice, accessibility wins, SEO baseline, and analytics hooks.
3. Never silently alter URL slugs, primary nav labels, form field names/order, brand logos, or legal copy.
4. Apply modernisation levers in order: typography -> spacing rhythm -> color recalibration -> motion layer -> hero/section recomposition -> block replacement.

## 6. Mandatory Pre-Flight Audit (Before Finishing)

Verify every item against actual files via `gwh read` / `gwh grep` / `gwh stat` before declaring done:
- [ ] One-line Design Read + explicit `VARIANCE / MOTION / DENSITY` dials declared.
- [ ] Zero em-dashes (`—`) in visible UI copy (check via `gwh grep "—"`).
- [ ] Single locked theme, single locked accent, consistent radii, WCAG AA contrast on all CTAs and forms.
- [ ] Hero fits viewport (`<= pt-24`, `<= 2` headline lines, `<= 20` subtext words, `<= 4` text elements), single-line nav (`<= 80px`).
- [ ] Eyebrow count `<= ceil(sectionCount / 3)`, no split-headers, no 3-equal-cards cliché, no 3+ consecutive zigzags, no duplicate CTA intent.
- [ ] Real visuals verified on disk (`gwh stat`) or explicit placeholders — zero div-based fake screenshots, zero photo overlays, zero scroll cues/status-dot spam.
- [ ] Copy self-audit passed (zero awkward AI phrases, zero fake-precise stats, quotes `<= 3` lines).
- [ ] No `window.addEventListener('scroll')`, `prefers-reduced-motion` honored, `min-h-[100dvh]`, explicit `< 768px` collapse, loading/empty/error states included, build/typecheck verified via `gwh verify` / `gwh run`.
