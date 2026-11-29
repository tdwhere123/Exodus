---
name: redesign-skill
description: "Repository-local Exodus UI visual QA, real-screenshot audit, and detail polish skill, used by visual reviewers (Opus 5.5 / Neon) during visual north star and final polish passes against DESIGN.md (Ember default / Grove / Ocean light + pure-black Sage dark)."
---

# Exodus UI Visual Audit & Detail Polish Skill (`redesign-skill`)

> **MANDATORY AUDIT PROTOCOL:**
> Never judge frontend craft from code diffs alone. Every UI card review and polish pass MUST inspect real rendered browser screenshots across themes and widths against [`.do-it/ui-ux/DESIGN.md`](../../../.do-it/ui-ux/DESIGN.md), [`.do-it/ui-ux/README.md`](../../../.do-it/ui-ux/README.md), and [`.do-it/ui-ux/space-architecture.md`](../../../.do-it/ui-ux/space-architecture.md).

## 0. Reference-First Multi-Pass Polish Protocol (Mandatory Standard)

Never polish UI "by vibes". Every component polish pass and every integrated page review MUST follow this three-stage measurable standard:

1. **Stage 0 — Reference Deconstruction (Establish the Rubric First):**
   Before critiquing our implementation, inspect the named reference target(s) (T3 Code Composer & Settings, Open Vetta Right Panel & Git `Changes | Graph` + `CommitDetail`, Cursor Diff, Grok Bot Automations, ChatGPT Personal Center, Google Canvas AI-edit veil) and explicitly break down **why the reference succeeds** across 6 observable dimensions:
   - **Hierarchy & Density:** typographic scale/weight/opacity steps, items per row, which low-frequency noise is intentionally hidden (e.g., hiding common `M` in diffs/git).
   - **Optics & Color Restraint:** surface layering, hairline contrast, frosted glass refraction vs opaque reading surfaces, muted semantic tints.
   - **Typography & Icon Optical Alignment:** CJK+Latin baseline/leading harmony, `tabular-nums`, uniform Phosphor `regular` stroke alignment with text.
   - **Boundaries, Spacing & Rhythm:** padding/gap cadence, hairline dividers instead of nested cards, smart truncation (start-truncated paths keeping filename intact).
   - **Interactive States & Micro-Motion:** rest/hover/focus/active/empty/error clarity, hover-revealed secondary actions, restrained easing, zero layout jitter.
   - **Anti-Slop Guard:** zero fake preview boxes, zero negative/spec-explaining copy, zero decorative loops or emoji clutter.
2. **Stage 1 — Per-Component Polish + Code Quality Audit:**
   Compare each standalone component against its Stage 0 rubric to produce a concrete numbered optimization punch-list. Pair visual refinement (**Neon** aesthetic critique ↔ **GPT-6.2 Astra** high-fidelity reference restoration ↔ **GPT-6.2 Sol** precision fixes & code audit) with **full backend-grade frontend code quality**: pure-props boundaries, `<500` line files, `<50` line functions, zero hardcoded colors outside `tokens.css`, zero `!important` hacks, zero `useMemo`/`useCallback`, zero native `title`, `gt-react` i18n, and unit/browser tests.
3. **Stage 2 — Integrated Assembly Multi-Pass Cross-Model Review:**
   Mount all polished production components together on real isolated routes, capture native `@2x` (`--force-device-scale-factor=2`) screenshots across all 4 themes × wide/narrow viewports × interactive states, audit cross-component seams and whole-page harmony, and run 2–3 cross-model refinement passes until ZERO P0/P1 visual or code-quality defects remain.

## 1. Visual QA Capture Matrix

Before approving or polishing any frontend slice, capture real rendered screenshots in the isolated app (`test-exodus-app`) and the dev five-state gallery (`gallery/`):

1. **Theme Matrix:** **`Ember` Light (default)** + `Grove` Light + `Ocean` Light + **pure-black neutral Dark with Sage 松绿 accent** (verify zero leftover T3 electric blue `#346bf1` or plum text, plus live Theme Editor override roundtrip).
2. **Viewport Matrix:** **Wide high-res desktop (`1920×1080`)** + standard desktop (`1440×900`) + narrow desktop / split state (`760×900`) — verifying wide-screen typographic comfort & readable measure (never tiny/sparse at `1920px`), conversation retaining ≥`380–420px`, branch rail hiding below `560px`, Companion Card degrading cleanly from docked float to anchored Popover, and right panel degrading cleanly to Sheet.
3. **State & Interactive Overlay Matrix:** Normal, loading skeleton, empty (Option C centered airy `half-body` + all 12 neighbor chips loaded with zero broken `<img>` and spring selection ring visible), error, and key interactive states:
   - **Overlay Zero-Clipping Check:** Click right-panel `+` add-view menu, topbar `SpaceSwitcher`, Room member right-click context menu, and Model Picker to confirm **100% Portaled visibility with zero `overflow: hidden` clipping or piercing**;
   - **Optics & Craft Check:** Long scrollable conversation passing behind frosted-glass Composer (`backdrop-filter` visibly refracting prose), Open Vetta concave-arc tab seam unbroken even while focused, perceptible Google Canvas `ActiveWriterVeil`, `ContactsRail` `ExpandableSearch` & full-head `38–40px` portraits (zero trailing `contact-inspect` button), breathable `WorkLog` & `HoverScatterStack` Worker stack, and interactive Settings (adapted T3 Theme Editor, expandable Provider model accordions, App-Store style Spaces & Views).

## 2. Six-Point Aesthetic & Ergonomic Audit

Inspect every screenshot and rendered DOM tree against these concrete checks:

1. **Top-Bar Logic & Visual Quiet:**
   - Top-left balances `[SidebarSimple collapse] [exodus L2 lowercase Latin wordmark] [SpaceSwitcher]` with no wasted empty rail header row below; left rail bottom corner holds **only Settings**.
   - Top-right groups ALL right-side surface toggles cohesively in one cluster: **`[Companion Card] [InboxAnchor] [Workbench (project/resources only)]`** `|` **`[DesktopWindowControls — □ ×]`**, with Inbox hover expanding leftward without collision.
   - Conversation headers (`Main` and `Room`) stay serene and icon-free on the right (name/stacked avatars + optional project pill only), with zero vertical height jump when switching conversations.
2. **Materiality, Glass Optics & Reference Craft Patterns:**
   - Reading surfaces (prose, code, Diff, terminal) stay clean opaque while floating layers (Composer, `280–320px` content-hugging Companion/Inbox Card, branch-rail preview, and ALL creation/config dialogs including Automation/Subscription/Project) render crisp frosted glass (`ex-dropdown-glass rounded-2xl`, zero raw HTML `<input>`/`<select>`/`<checkbox>`/`<details>` wireframes).
   - **T3 Code `WorkLog` Tool Traces:** Bare borderless `24px` typographic summary & step lines with muted icons + `1px` left gutter details — **zero boxed tool-call cards and zero `"Completed"` pill spam on finished steps**.
   - **T3 Code Stacked Parallel Workers:** ≥2 Workers in a turn collapse into one borderless row with overlapping `WorkerAvatar` badges (`-space-x-1.5`), aggregated status & elapsed time, clicking to expand sleek flat hover rows — never bulky stacked boxes.
   - **Google Canvas `ActiveWriterVeil`:** Open files actively edited by a Bot/Worker show the top-crisp → bottom-dissolving luminous mist animation (strictly paused under `prefers-reduced-motion`).
   - Open Vetta connected right panel renders seamless SVG outer concave join arcs fusing cleanly into `rounded-tl-xl` without double borders or resize jitter; Git presents `Main workspace` vs `Isolated copy` (worktree path in tooltip only); SmartBranchRail renders cubic-Bézier curves + chapter/segment ticks + zero Workers.
3. **Chinese / Mixed Typography, Icons & Alignment:**
   - Clean `Inter Variable` + `Noto Sans SC` + `JetBrains Mono` hierarchy (`11 / 12 / 13 / 14.5 / 16 / 20px`), `400/500/600` weights only, zero Chinese italics, `tabular-nums` on all timestamps/counts/metrics.
   - Unified `@phosphor-icons/react` weights (`regular` / `duotone` / `fill` / `light`), zero emojis, crisp 12-neighbor transparent WebP edges with soft dark radial backdrop (zero 1px paper fringe on pure black).
4. **Honest Status & Accessibility:**
   - Check contrast on all 4 themes (body ≥`10:1`, muted text ≥`4.5:1`).
   - Verify no status relies solely on color; Activity/background completions never show red dots; Bot avatars never get recolored to express errors or activity.
5. **Anti-Slop & Anti-Mediocrity Check:**
   - Flag both marketing slop (oversized radii, Bento grids, emoji icons, perpetual loops) AND flat/generic "HTML wireframe" mediocrity (missing glass depth, stretched full-height sidebars masquerading as Companion Cards, flat rectangular tabs instead of concave-arc connected tabs).
6. **Functional Contract & Legacy Isolation Preservation:**
   - Polishing must never break `@exodus/client-runtime/*` single authority, `apps/web/src/{ui,shell,space,domains,gallery}/` ↔ legacy isolation, keyboard navigation, Chinese IME composition, `keepAlive` state preservation, zero-wake browsing, or `prefers-reduced-motion`.

## 3. Severity Bar for Visual Review Findings

- **P0 / P1 (Blocking):** Unreadable contrast, clipped/overlapping interactive controls, broken layout under narrow width or dark theme, top-bar chrome bloat violating `DESIGN.md`, hardcoded non-token colors, legacy `components/ui/` or `index.css` bleed into `apps/web/src/{ui,shell,space,domains,gallery}/`, broken concave-arc tab seam, fake/misleading state cues, or broken IME/keyboard access.
- **P2 (Non-blocking polish note):** Minor `2–4px` spacing rhythm refinements, subtle hover transition smoothing, or optional density tuning (fix opportunistically or track for final polish).
