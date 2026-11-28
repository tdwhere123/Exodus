---
name: design-taste-frontend
description: "Repository-local anti-slop frontend craft skill for Exodus, aligned with DESIGN.md (Ember warm-paper default / Grove / Ocean + pure-black Sage dark mode, Phosphor Icons, T3 frosted-glass floating Composer & Companion Card, kokonut:ai-branches smart rail, Open Vetta concave-arc right panel, offline CJK typography)."
---

# Exodus Frontend Craft Skill (`design-taste-frontend`)

> **SPECIFICATION PRECEDENCE (MANDATORY):**
> [`.do-it/ui-ux/DESIGN.md`](../../../.do-it/ui-ux/DESIGN.md), [`.do-it/ui-ux/README.md`](../../../.do-it/ui-ux/README.md), and [`.do-it/ui-ux/space-architecture.md`](../../../.do-it/ui-ux/space-architecture.md) are the sole visual and architectural authorities for Exodus. If any supporting reference under `references/` (`motion.md`, `copy-voice.md`, `copy-tells.md`, `perf.md`) conflicts with `DESIGN.md`, **`DESIGN.md` always wins**.

## 1. Visual Identity & Core Palette

- **Independent Exodus Brand (Zero T3 Visual Baggage):** Consume `apps/web/src/exodus/ui/exodus.css` tokens under `[data-exodus-shell]` — Light themes **`Ember` (warm archival paper, default)**, `Grove` (botanical sage paper), `Ocean` (coastal mist paper), and the single neutral pure-black Dark mode (`#000000` rail / `#090909` canvas / `#0f0f0f` surface + **warm off-white ink `#eceae4`** + **Sage 松绿 `#82ba9c` accent** — never T3's `#346bf1` electric blue or plum `hue 329` text). Never invent raw hex colors in feature views.
- **Atmosphere — Study → Precision Workbench:** Daily non-project chat feels like a serene, tactile editorial study; entering a Project and opening the Right Resource Panel smoothly transitions the right surface into a crisp precision workbench while preserving ≥`380–420px` conversation width.
- **Clean Opaque Reading Surfaces + Crisp Frosted-Glass Floating Layers:**
  - Prose, code blocks, Diff, tables, and terminals stay 100% clean opaque surfaces with zero noise grain or background artwork bleed;
  - Floating interactive surfaces (**floating Composer**, **floating `280px` Companion Card**, **branch-rail preview popover**, menus/dialogs) use crisp `exodus.css` frosted-glass utilities (`ex-surface-glass` / `ex-dropdown-glass`: `backdrop-filter: blur(12–16px) saturate(1.14)`, translucent elevated surface, dark-mode `inset 0 1px` subtle top rim highlight, `ex-scroll-fade` scroll mask).
- **Zero-Project Purity:** Non-project conversations display zero coding chrome (no file/Diff/Git/terminal/branch controls).

## 2. Layout, Chrome & Four Signature Pieces

- **Top Chrome Emptiness:** The top bar holds only the top-left Exodus wordmark + compact Space dropdown (default Space marked with Phosphor `House` duotone icon + label) and, on the top-right, **empty calm space when idle** — showing only the single warm `warning` dot + count when real user-blocked Pending items exist. Never pile settings, search, background work, automation, or utility icons into the top bar.
- **Bottom-Corner Utility Cluster & Right-Panel Hosting:** Background work, activity feed, automation/observation, secondary utility entries, and the single Settings gear live quietly in the **bottom corner of the left navigation rail**, collapsed to subtle icons that reveal labels and one-line summaries on hover, opening into right-panel tabs or temporary layers on click.
- **① Frosted-Glass Floating Composer:** Floats above scrolling messages (`ComposerSurface` + `ComposerBanner` optics), minimal in non-project mode (attach/mention + model/effort capsule + optional voice + send/stop), flush top-lip paused-queue drawer when stopped.
- **② Evolved Smart Branch Rail (`kokonut:ai-branches` + fisheye/gradient):** Metro-line SVG cubic-Bézier branch tree (active path lit, sibling Fork branches curved cleanly, hollow user / filled assistant micro-nodes, zero Workers) enhanced with top/bottom edge fade, pointer-proximity magnification & luminance gradient, and floating `ex-dropdown-glass` live preview card; hides below `560px`.
- **③ Floating Glass Companion Card (T3 `ThreadDetailsCard` grammar):** Clicking the Bot/Room name in the minimal conversation header toggles a `280px` floating `ex-dropdown-glass rounded-2xl` card that **hugs content height (`height: auto`)**, docks cleanly in upper-right negative space on wide screens and degrades to an anchored Popover on narrow widths, using resting-borderless `32px` tactile rows (`:active scale(0.97)`). Zero forms, zero destructive buttons; low-frequency edits & persona safety valve live in right-click / `…`.
- **④ Open Vetta Concave-Arc Connected Right Panel (Pattern Only, No Code Copying):** Top `32px` connected tabs with exact SVG outer concave join arcs (`8px` top convex + `8px` outward concave bottom fillet, `1px` overlap onto the `rounded-tl-xl border-l border-t` panel frame below, `20px` left gutter) sliding smoothly via `motion/react` `layoutId` (layout animation paused during resize), hosting real `@pierre/diffs`, `ChangedFilesTree`, and 3-section Git; degrades to bottom Sheet on narrow viewports.
- **Empty State (Option C):** Centered airy `half-body` neighbor portrait (`~148–160px`) above centered concise greeting & subtitle, floating glass Composer below.
- **Radius Ladder:** `4px` (inline code/kbd/badges), `6px` (buttons/inputs/tree rows), `8px` (contact rows/companion rows/tool gutters/menus), `12px` (cards/right panel `rounded-tl-xl`), `16px` (user bubble/Composer/Companion Card `rounded-2xl`). Never use marketing-site `rounded-[2rem]` double-bezel wrappers.

## 3. Typography, Icons & Copy

- **Offline Font Stack (Zero CDN):** `"Inter Variable", "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", "Noto Sans CJK SC", sans-serif` + `"JetBrains Mono Variable"` for code and `tabular-nums` everywhere numbers appear; optional lazy `LXGW WenKai Lite` for quotes/long-form reading only (never UI chrome or headings). Weights strictly `400 / 500 / 600`; no Chinese italics.
- **Icons:** Unified **`@phosphor-icons/react`** via `exodus/ui/icons.tsx` (`regular` resting, `duotone` soft active/space accents, `fill` active/checked/send, `light` subtle metadata; file-type icons stay on `WorkspaceEntryIcon`/`@pierre/trees`). **Zero emojis** in UI chrome, labels, markup, or alt text.
- **Copy & Honest States:** Follow `references/copy-voice.md` and `references/copy-tells.md` — concise, concrete domain phrasing in Chinese/English via `gt-react`, zero AI marketing clichés, zero fabricated counts or fake states. Every state combines icon/text, never color alone.

## 4. Technical Stack & Engineering Guardrails

- **Stack:** React 19 + React Compiler (**no manual `useMemo` / `useCallback`**, no hookless `use*`; stabilize callbacks only at proven virtualized-list/large-subtree boundaries), Tailwind v4, isolated **`apps/web/src/exodus/ui/`** (wrapping `@base-ui/react`, `motion/react`, `@phosphor-icons/react`), TanStack Router, `@legendapp/list`, `@pierre/{diffs,trees}`, `@exodus/client-runtime/*` as sole domain state authority.
- **Strict Legacy Boundary:** Never import legacy `apps/web/src/components/ui/`, `index.css`, `ChatView`, `ChatComposer`, `Sidebar`, `composerDraftStore`, or `rightPanelStore` from `apps/web/src/exodus/**`.
- **Anti-Slop Forbidden Patterns:**
  - No Bento marketing grids, centered Hero sections, `py-24` landing-page padding, or Next.js `'use client'` directives;
  - No perpetual/infinite decorative animations (`Pulse`/`Typewriter`/`Float`/`Carousel`), no GSAP/ThreeJS;
  - No static-only "happy path" components — every component must implement **normal, loading (layout-matched skeleton), empty, error, and interactive** states and register them in the dev five-state gallery (`exodus/gallery/`).

## 5. Pre-Submission Check

- [ ] Uses only `DESIGN.md` semantic tokens (`Ember` default / `Grove` / `Ocean` + pure-black Sage) and `exodus/ui/` primitives (zero hardcoded hex/rgb in views, zero legacy `components/ui/` imports).
- [ ] Top bar remains serene and empty when idle; no stray utility icons added to shell or conversation headers.
- [ ] Floating glass layers (Composer, Companion Card, rail preview) remain crisp and legible; reading surfaces stay opaque and calm.
- [ ] Respects React 19 Compiler rules, `@exodus/client-runtime/*` state authority, `<MotionConfig reducedMotion="user">`, and zero-wake browsing invariants.
- [ ] All five states verified in dev gallery across `Ember` / `Grove` / `Ocean` + pure-black Sage, with Phosphor icons and zero emojis.
