---
name: design-taste-frontend
description: "Repository-local anti-slop frontend craft skill for Exodus, aligned with DESIGN.md (Ember warm-paper default / Grove / Ocean + pure-black Sage dark mode, lowercase L2 Latin wordmark, unified top-right surface cluster, Phosphor Icons, T3 WorkLog & stacked Workers, frosted-glass Composer/Companion/Dialogs, Google Canvas AI-edit veil, kokonut:ai-branches smart rail, Open Vetta concave-arc right panel, offline CJK typography)."
---

# Exodus Frontend Craft Skill (`design-taste-frontend`)

> **SPECIFICATION PRECEDENCE (MANDATORY):**
> [`.do-it/ui-ux/DESIGN.md`](../../../.do-it/ui-ux/DESIGN.md), [`.do-it/ui-ux/README.md`](../../../.do-it/ui-ux/README.md), and [`.do-it/ui-ux/space-architecture.md`](../../../.do-it/ui-ux/space-architecture.md) are the sole visual and architectural authorities for Exodus. If any supporting reference under `references/` (`motion.md`, `copy-voice.md`, `copy-tells.md`, `perf.md`) conflicts with `DESIGN.md`, **`DESIGN.md` always wins**.

## 1. Visual Identity & Core Palette

- **Independent Exodus Brand (Zero T3 Visual Baggage):** Consume `apps/web/src/ui/tokens.css` tokens under `[data-exodus-shell]` — Light themes **`Ember` (warm archival paper, default)**, `Grove` (botanical sage paper), `Ocean` (coastal mist paper), and the single neutral pure-black Dark mode (`#000000` rail / `#090909` canvas / `#0f0f0f` surface + **warm off-white ink `#eceae4`** + **Sage 松绿 `#82ba9c` accent** — never T3's `#346bf1` electric blue or plum `hue 329` text). Never invent raw hex colors in feature views.
- **Canonical Wordmark:** Lowercase flowing Latin calligraphic **`exodus` (`L2 · Cursiva`)** filled-outline SVG via `ui/brand/ExodusWordmark.tsx` (`fill="currentColor"`, `17px` compact topbar / `36px` display, zero font dependency).
- **Atmosphere — Study → Precision Workbench:** Daily non-project chat feels like a serene, tactile editorial study; entering a Project and opening the Right Resource Panel smoothly transitions the right surface into a crisp precision workbench while preserving ≥`420px` conversation width.
- **Clean Opaque Reading Surfaces + Crisp Frosted-Glass Floating Layers:**
  - Prose, code blocks, Diff, tables, and terminals stay 100% clean opaque surfaces with zero noise grain or background artwork bleed;
  - Floating interactive surfaces (**floating Composer**, **floating `280–320px` Companion / Inbox Card**, **branch-rail preview popover**, menus, and **all creation/config dialogs**) use crisp `ui/tokens.css` frosted-glass utilities (`ex-surface-glass` / `ex-dropdown-glass`: `backdrop-filter: blur(12–16px) saturate(1.14)`, translucent elevated surface, dark-mode `inset 0 1px` subtle top rim highlight, `ex-scroll-fade` scroll mask).
- **Zero-Project Purity:** Non-project conversations display zero coding chrome (no workbench toggle when no open resources, no file/Diff/Git/terminal/branch controls).

## 2. Layout, Chrome & Core Signature Patterns

- **Desktop Titlebar (`ShellTopBar`, `38px`, `-webkit-app-region: drag`, controls `no-drag`):**
  - **Top-left:** Optional macOS traffic-light inset (`--desktop-window-controls-inset`) → **`SidebarSimple` left-rail collapse toggle** → lowercase **`exodus` (`L2`)** wordmark → compact **`SpaceSwitcher`** (`默认空间` with `House` icon). Left rail has no wasted empty header row; its bottom corner holds **only the single Settings entry**.
  - **Top-right unified right-surface cluster:** **`[InboxAnchor]` `[Companion Card toggle]` `[Workbench toggle (when project/resources active)]`** `|` **`[DesktopWindowControls — □ ×]`** (`--desktop-window-controls-trailing-inset` for native overlays). Placing `InboxAnchor` on the left edge of the cluster lets its hover pill expand leftward into open titlebar drag space with zero shift to `Companion`, `Workbench`, or window controls, while grouping all three right-side toggles cleanly keeps the conversation header serene (object name/avatars + optional project pill only).
- **Grouped Left Rail (`ContactsRail`, `224–228px` expanded / `52–54px` icon rail):**
  - Two collapsible quiet groups: **Neighbors (Bots)** (Main Bot pinned first + quiet `+`) and **Rooms** (stacked headshot cluster + Coordinator mark + quiet `+`), separated by a centered hairline in `52px` collapsed mode.
  - **Canonical Attention Hierarchy:** lifecycle anomaly (`unready` / `archived`) > `needs_you` (universal warm `--ex-warning` icon/dot + blocker reason) > `failed` > `unread` (slightly heavier name + real latest message preview — never `"N unread"` filler + quiet neutral pill) > `running` (quiet spinner ring, **zero numbers, zero accent/red dots**) > `result` > `idle`.
- **① Frosted-Glass Floating Composer:** Floats above scrolling messages (`ComposerSurface` + `ComposerBanner` optics), minimal in non-project mode (attach + model + **English reasoning effort label / adaptive dots** + optional voice + send/stop), tactile pill draft reference chips (`Reference in chat` never auto-sends), flush top-lip paused-queue drawer when stopped, persistent left-aligned `RoomRecipientBar` in Rooms.
- **② Evolved Smart Branch Rail (`kokonut:ai-branches` + fisheye/gradient):** Metro-line SVG cubic-Bézier branch tree (active path lit, sibling Fork branches curved cleanly, hollow user / filled assistant micro-nodes, subtle chapter & segment-boundary ticks, zero Workers) enhanced with edge fade, proximity magnification & luminance gradient, and floating `ex-dropdown-glass` preview card; hides below `560px`.
- **③ Shared Right Floating Glass Slot (`CompanionCard` / `RoomCompanionCard` ↔ `InboxCard`):** `280–320px`, `height: auto`, `ex-dropdown-glass rounded-2xl`, toggled from the top-right cluster (or clicking the conversation name), degrading cleanly to an anchored Popover below the active trigger on narrow viewports. Dedicated per-Bot settings (Project Access grants, Pi Global/Project Skills, read-only Persona safety valve with Phosphor Collapsible revision history/revert/reset, Automations, lifecycle) live in **`BotConfigModal`** (`~600px` centered frosted-glass dialog).
- **④ Open Vetta Concave-Arc Connected Right Panel + Git Workspace Copies + Cursor Minimalist Diff:**
  - Three distinct tab levels: L1 `32px` SVG outer concave join arcs (`motion/react` `layoutId`), L2 `24px` `SegmentedControl`, L3 `28px` flat `TabStrip` (with `12px` active writer avatar badge).
  - Git presents underlying `git worktree` as human-friendly **Workspace Copies** (`Main workspace` vs `Isolated copy · Worker`, with `Git worktree` path in tooltip) + `Changes | Graph` + `CommitDetailPane` + Cursor-minimalist `DiffSurface` (`--ex-diff-*`, hide common `M`, unified `Reference in chat`).
- **Empty State (Option C):** Centered airy `half-body` neighbor portrait (`~148–160px`) above centered concise greeting & subtitle, floating glass Composer below.
- **Radius Ladder:** `4px` (inline code/kbd/badges), `6px` (buttons/inputs/tree rows), `8px` (contact rows/companion rows/tool gutters/menus), `12px` (cards/right panel `rounded-tl-xl`), `16px` (user bubble/Composer/Companion Card/Glass Dialogs `rounded-2xl`). Never use marketing-site `rounded-[2rem]` double-bezel wrappers.

## 3. Mandatory T3 Code & Google Canvas Reference Craft Patterns (Anti-AI-Slop)

Every builder and reviewer MUST follow these concrete visual idioms instead of inventing generic boxed "AI dashboard" UI:

1. **T3 Code Quiet Typographic `WorkLog` (Tool Call Traces):**
   - **FORBIDDEN:** Boxed bordered cards around tool calls, heavy pill wrappers on the summary line, or stamping `"Completed"` / `"已完成"` badge spam beside every finished step.
   - **REQUIRED:** Reuse `domains/conversation/rows/WorkLog.tsx` (`WorkLogBlock`, `WorkLogList`, `WorkLogButton`, `WorkLogRow`, `WorkLogDetails`). Collapsed summary is a single bare, borderless `24px` typographic line: muted `16px` Phosphor icon + concise muted summary text (`--ex-text-muted`, turns `--ex-text` on hover) + quiet right-aligned duration/timestamp. Expanded steps are sleek flat rows (`[16px muted icon] [verb + quiet target]`) with **zero "Completed" badges** (show indicator only while actively running or on failure), revealing monospace details under a single `1px solid var(--ex-border)` left gutter.
2. **T3 Code Stacked Parallel Workers (`WorkerDelegationStack` / `V2SubagentGroup` Pattern):**
   - **FORBIDDEN:** Stacking 2+ bulky bordered Worker cards vertically in a conversation timeline, or borrowing Bot portraits to impersonate a Worker.
   - **REQUIRED:** All temporary Workers use the single neutral geometric `ui/brand/WorkerAvatar` (+ optional `12px` responsible Bot corner badge). When ≥2 Workers run in a turn, collapse them by default into a **single sleek borderless row**: overlapping `WorkerAvatar` badges (`-space-x-1.5` up to 3 + `+N` ring), bold `12px` count title (`2 位临时助手`), quiet aggregated status (`1 个等待批准 · 1 个进行中`), right-aligned `tabular-nums` elapsed time, and rotating `CaretDown`. Clicking expands a quiet hairline container (`rounded-lg border border-(--ex-border) bg-(--ex-surface-subtle)/40 p-1`) of flat T3-style hover rows (`WorkerAvatar` + title + `独立副本` link + status + elapsed + `CaretRight`). Single-Worker delegations use that same sleek flat row grammar.
3. **Google Canvas Luminous Mist AI-Edit Veil (`ActiveWriterVeil`):**
   - When a Bot or Worker is actively editing an open Markdown or code file (and user has not unlocked editing), dim the prose/source gently and overlay the **top-crisp → bottom-dissolving luminous mist veil** (top ~26% crystal readable, progressive `backdrop-filter: blur(2.5px)` mask, two slow drifting radial light-shadow-accent mist clouds, subtle inner rim glow, and a calm bottom-center frosted writer pill with quick `Stop` / `Edit anyway` controls). Strictly freeze drift under `prefers-reduced-motion`.
4. **Frosted-Glass Modal & Control Craft (Zero Wireframe Forms):**
   - **FORBIDDEN:** Raw unstyled `<input>`, native OS `<select>`, native `<input type="checkbox">`, or native `<details>`/`<summary>` black triangles inside any Exodus modal or card (including Create Automation / Subscription / Project, `BotConfigModal`, `CreateBotModal`, `CreateRoomModal`).
   - **REQUIRED:** Centered `ex-dropdown-glass rounded-2xl` surface, Exodus `Input` / Base UI `Select` / `Checkbox` / `SegmentedControl` / `Collapsible` + Phosphor icons, square `48×48` avatar selection tiles, and in-place opening for Companion Card actions (never yank users out of their conversation into Settings just to add an Automation).

## 4. Typography, Icons & Copy

- **Offline Font Stack (Zero CDN):** `"Inter Variable", "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", "Noto Sans CJK SC", sans-serif` + `"JetBrains Mono Variable"` for code and `tabular-nums` everywhere numbers appear; optional lazy `LXGW WenKai Lite` for quotes/long-form reading only (never UI chrome or headings). Weights strictly `400 / 500 / 600`; no Chinese italics.
- **Icons:** Unified **`@phosphor-icons/react`** via `ui/icons.tsx` (`regular` resting, `duotone` soft active/space accents, `fill` active/checked/send, `light` subtle metadata; file-type icons stay on `WorkspaceEntryIcon`/`@pierre/trees`). **Zero emojis** in UI chrome, labels, markup, or alt text.
- **Copy & Honest States:** Follow `references/copy-voice.md` and `references/copy-tells.md` — concise, concrete domain phrasing in Chinese/English via `gt-react`, English reasoning-effort labels (`Medium`/`High`/`Low`/`Off`/`Max`) per `DESIGN.md §4.3`, zero AI marketing clichés, zero fabricated counts or fake states. Every state combines icon/text, never color alone.

## 5. Technical Stack & Engineering Guardrails

- **Stack:** React 19 + React Compiler (**no manual `useMemo` / `useCallback`**, no hookless `use*`; stabilize callbacks only at proven virtualized-list/large-subtree boundaries), Tailwind v4, isolated **`apps/web/src/ui/`** (wrapping `@base-ui/react`, `motion/react`, `@phosphor-icons/react`), TanStack Router, `@legendapp/list`, `@pierre/{diffs,trees}`, `@exodus/client-runtime/*` as sole domain state authority.
- **Strict Legacy Boundary:** Never import legacy `apps/web/src/components/ui/`, `index.css`, `ChatView`, `ChatComposer`, `Sidebar`, `composerDraftStore`, or `rightPanelStore` from `apps/web/src/{ui,shell,space,domains,gallery}/**`.
- **Anti-Slop Forbidden Patterns:**
  - No Bento marketing grids, centered Hero sections, `py-24` landing-page padding, or Next.js `'use client'` directives;
  - No perpetual/infinite decorative animations on idle chrome (only real-execution animations like `ActiveWriterVeil` or subtle active spinner, all pausing under `prefers-reduced-motion`), no GSAP/ThreeJS;
  - No static-only "happy path" components — every component must implement **normal, loading (layout-matched skeleton), empty, error, and interactive** states.

## 6. Pre-Submission Check

- [ ] Uses only `DESIGN.md` semantic tokens (`Ember` default / `Grove` / `Ocean` + pure-black Sage) and `ui/` primitives (zero hardcoded hex/rgb in views, zero legacy `components/ui/` imports).
- [ ] Top bar groups `[SidebarSimple] [exodus L2] [SpaceSwitcher]` on the left and `[Companion] [Inbox] [Workbench (if project)] | [— □ ×]` on the right; conversation header stays icon-free; left rail bottom holds Settings only.
- [ ] Tool traces use bare typographic `WorkLog` (zero boxes, zero `"Completed"` step badge spam); ≥2 parallel Workers stack via overlapping `WorkerAvatar` deck and expand on click.
- [ ] Active Bot/Worker file edits render the Google Canvas luminous mist `ActiveWriterVeil` (respecting `prefers-reduced-motion`); all dialogs (including Automation/Subscription/Project) use frosted-glass Exodus primitives with zero raw HTML `<input>`/`<select>`/`<details>`.
- [ ] Respects React 19 Compiler rules, `@exodus/client-runtime/*` state authority, `<MotionConfig reducedMotion="user">`, and zero-wake browsing invariants.
