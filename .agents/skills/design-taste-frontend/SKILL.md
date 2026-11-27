---
name: design-taste-frontend
description: "Repository-local anti-slop frontend craft skill for Exodus, aligned with DESIGN.md (Grove/Ember/Ocean light OKLCH + neutral pure-black dark mode, serene Space chrome, offline CJK typography, and zero marketing-page bloat)."
---

# Exodus Frontend Craft Skill (`design-taste-frontend`)

> **SPECIFICATION PRECEDENCE (MANDATORY):**
> [`.do-it/ui-ux/DESIGN.md`](../../../.do-it/ui-ux/DESIGN.md), [`.do-it/ui-ux/README.md`](../../../.do-it/ui-ux/README.md), and [`.do-it/ui-ux/space-architecture.md`](../../../.do-it/ui-ux/space-architecture.md) are the sole visual and architectural authorities for Exodus. If any supporting reference under `references/` (`motion.md`, `copy-voice.md`, `copy-tells.md`, `perf.md`) conflicts with `DESIGN.md`, **`DESIGN.md` always wins**.

## 1. Visual Identity & Core Palette

- **Single Color Authority:** Consume `packages/shared/src/appearance/themePalettes.ts` — Light themes `GROVE_THEME.colors` (default), `EMBER_THEME.colors` (warm paper), `OCEAN_THEME.colors` (cool mist), and the single neutral pure-black Dark mode (`T3_CODE_DARK_THEME_COLORS`, `#000000/#0a0a0a/#111111`; never tinted dark green/brown/navy), plus the thin Exodus extensions in `DESIGN.md §2` (`--ex-spine-*`, muted Diff tokens, dark-only `--ex-avatar-backdrop`). Never invent raw hex colors or per-page palettes in feature views.
- **Atmosphere:** Airy, calm, restrained personal digital space. Hierarchy comes from subtle surface elevation steps and `1px solid var(--border)` hairlines — **never** heavy drop shadows, neon glows, AI purple-blue gradients, `border-2`, or muddy frosted glass over textures.
- **Work Surfaces Stay Opaque & Quiet:** Message flow, Composer, code blocks, Diff, tables, and terminals are always clean opaque surfaces with zero brush texture, zero film grain, and zero background artwork behind text.
- **Zero-Project Purity:** Non-project conversations display zero coding chrome (no file/Diff/Git/terminal/branch controls).

## 2. Layout, Chrome & Component Craft

- **Top Chrome Emptiness:** The top bar holds only the top-left wordmark + compact Space dropdown (default Space marked with Home icon + label) and, on the top-right, **empty calm space when idle** — showing only the single warm `warning` dot + count when real user-blocked Pending items exist. Never pile settings, search, background work, automation, or utility icons into the top bar.
- **Bottom-Corner Utility Cluster & Right-Panel Hosting:** Background work, activity feed, automation/observation, secondary utility entries, and the single Settings gear live quietly in the **bottom corner of the left navigation rail**, collapsed to subtle thin-stroke icons that reveal labels and one-line summaries on hover, opening into right-panel tabs or temporary layers on click.
- **Left Rail & Conversation Header:** Contacts rail supports collapsing into a `52px` icon rail. The conversation header shows only the Bot/Room name (clicking it opens the lightweight `272px` Companion Card / Room Info Card; low-frequency edits, persona safety valve, grants, and lifecycle actions live in right-click menus or the card's `…` menu) plus an optional project pill. In-conversation search opens via `Cmd/Ctrl+F` or the left-edge spine rail.
- **Left-Edge Quiet Spine Rail (`18px`):** Borderless, backgroundless `1px` vertical line + proportional whole-history ticks + subtle chapter/segment/Fork dots (never Workers); hovers expand single-line previews or branch out Fork items; hides below `560px`.
- **Right Resource Panel (Open Vetta Pattern, No Code Copying):** Connected `32px` top tabs seamlessly joining a top-left `1px`-bordered card frame (`rounded-tl-xl`); narrow list default `360px`, auto-widening to `50–55%` (≥`520px`) for file/Diff/commit-graph reading while preserving ≥`380–420px` for conversation.
- **Radius Ladder:** `4px` (inline code/kbd/badges), `6px` (buttons/inputs/tree rows), `8px` (contact rows/tool gutters/menus), `12px` (cards/right panel/companion card), `16px` (user bubble/Composer). Never use marketing-site `rounded-[2rem]` double-bezel wrappers or pill button-in-button gimmicks.

## 3. Typography, Icons & Copy

- **Offline Font Stack (Zero CDN):** `"Inter Variable", "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", "Noto Sans CJK SC", sans-serif` + `"JetBrains Mono Variable"` for code and `tabular-nums` everywhere numbers appear; optional lazy `LXGW WenKai Lite` for quotes/long-form reading only (never UI chrome or headings; never Songti headings). Weights strictly `400 / 500 / 600`; no Chinese italics.
- **Icons:** Thin-stroke **Lucide** (`strokeWidth={1.6}`, `14–16px`). **Zero emojis** in UI chrome, labels, markup, or alt text.
- **Copy & Honest States:** Follow `references/copy-voice.md` and `references/copy-tells.md` — concise, concrete domain phrasing in Chinese/English via `gt-react`, zero AI marketing clichés ("Elevate", "Seamless", "Unleash"), zero fabricated counts or fake states. Every state combines icon/text, never color alone.

## 4. Technical Stack & Engineering Guardrails

- **Stack:** React 19 + React Compiler (**no manual `useMemo` / `useCallback`**, no hookless `use*`; stabilize callbacks only at proven virtualized-list/large-subtree boundaries), Tailwind v4, Base UI primitives in `apps/web/src/components/ui/`, TanStack Router, `@legendapp/list`, `@exodus/client-runtime/*` as sole domain state authority.
- **Primitive Discipline:** Never restyle `components/ui/` primitives with ad-hoc page `className` overrides; extend semantic variants cleanly in `components/ui/`.
- **Anti-Slop Forbidden Patterns:**
  - No Bento marketing grids, centered Hero sections, `py-24` landing-page padding, or Next.js RSC `'use client'` directives;
  - No perpetual/infinite decorative animations (`Pulse`/`Typewriter`/`Float`/`Carousel`), no GSAP/ThreeJS in normal workspace views;
  - No static-only "happy path" components — every component must implement **normal, loading (layout-matched skeleton), empty, error, and interactive** states and register them in the dev five-state gallery (`exodus/gallery/`).

## 5. Pre-Submission Check

- [ ] Uses only `DESIGN.md` semantic tokens (Light `Grove`/`Ember`/`Ocean` + pure-black Dark) and `components/ui/` variants (zero hardcoded hex/rgb in views).
- [ ] Top bar remains serene and empty when idle; no stray utility icons added to shell or conversation headers.
- [ ] Respects React 19 Compiler rules, `@exodus/client-runtime/*` state authority, and zero-wake browsing invariants.
- [ ] All five states (normal, loading, empty, error, interactive) verified in dev gallery across Light (`Grove`/`Ember`/`Ocean`) + pure-black Dark.
- [ ] Honors `prefers-reduced-motion`, keyboard focus order, Chinese IME composition safety, and zero emojis.
