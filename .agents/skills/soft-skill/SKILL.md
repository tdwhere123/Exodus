---
name: soft-skill
description: "Repository-local calm surface & 3-layer motion choreographer for Exodus, aligned with DESIGN.md §5 (Ember default / Grove / Ocean + pure-black Sage, motion/react + CSS @starting-style, fast restrained easing, zero decorative loops, strict reduced-motion)."
---

# Exodus Calm Surface & Motion Choreographer (`soft-skill`)

> **SPECIFICATION PRECEDENCE (MANDATORY):**
> Follow [`.do-it/ui-ux/DESIGN.md §5`](../../../.do-it/ui-ux/DESIGN.md#5-三层动效契约) and [`.do-it/ui-ux/space-architecture.md §10`](../../../.do-it/ui-ux/space-architecture.md#10-动效分层). Exodus motion is **quiet, tactile, and physical** — never theatrical, bouncy, or perpetually looping.

## 1. Three-Layer Motion Architecture

Wrap the Exodus shell in `<MotionConfig reducedMotion="user">`. **Decouple reusable motion from feature views**: centralize shared spring/easing constants and self-contained interactive motion shells in `apps/web/src/ui/motion/` (`motionTokens.ts`, `RevealDisclosure`, `ExpandableSearch`, `HoverScatterStack`, `PortraitStage`) instead of duplicating `motion` config, `useReducedMotion()` guards, or keyframes inside feature components. Use tree-shaken `motion/react` for inter-component choreography and pure CSS (`transform`/`opacity`/`@starting-style`) for high-frequency micro-interactions:

| Layer               | Examples                                                                                                                                                                                 | Duration & Curve                                                                   | Constraints                                                                                                                            |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **In-Component**    | Button & Companion Card row press (`scale(0.97–0.98)`), icon-cluster hover label reveal, tool-row expand/collapse, Composer resize                                                       | `120–160ms` · `cubic-bezier(0.22, 0.61, 0.36, 1)`                                  | Pure CSS `transform` and `opacity` only; zero bounce overshoot                                                                         |
| **Inter-Component** | Smart branch rail curve draw & proximity magnification, Open Vetta concave-arc tab `layoutId` slide, floating glass Companion Card dock/popover transition, Composer paused-queue drawer | `180–220ms` · `cubic-bezier(0.22, 0.61, 0.36, 1)` / crisp critically-damped spring | Suppress `layoutId` animation during active panel drag-resize (`suppressLayoutAnimation`); never block text selection or pointer wheel |
| **Spatial**         | Space switch, right resource panel open/close/widen & narrow Sheet slide, temporary layer push/pop, Focus Mode                                                                           | `200–240ms` · `cubic-bezier(0.32, 0.72, 0, 1)`                                     | Prefer hide/translate over unmounting `keepAlive` views (terminals, long timelines); zero frame drops during streaming or panel drag   |

## 2. Hard Restraint Rules (Anti-Distraction)

- **Zero Perpetual Marketing Loops:** Never add infinite floating cards, pulsing idle badges, auto-sorting lists, shimmering idle chrome, or continuous decorative background gradients.
- **Sanctioned Real-Execution Animations Only:** Perpetual slow motion is permitted ONLY while a real Run, Worker, or Bot file edit is actively executing — specifically: (1) a single calm micro-spinner / subtle activity shimmer on an active Run/Worker, and (2) the **Google Canvas Luminous Mist `ActiveWriterVeil`** (9–11.5s organic drifting radial light-shadow clouds + progressive top-crisp → bottom-dissolving `blur(2.5px)` veil) while a Bot/Worker is actively writing an open file. The instant execution stops or the user unlocks editing, the veil fades out cleanly (`200ms`).
- **T3 Stacked Worker & WorkLog Expand Rhythm:** Clicking a stacked parallel Worker row (`WorkerDelegationStack`) or `WorkLog` group header reveals nested rows crisply (`140–180ms` chevron rotation & opacity/height settle, zero rubbery bounce) without shifting scroll anchors.
- **No Layout-Thrashing Properties:** Never animate `top`, `left`, `width`, or `height` on hot paths; never attach `backdrop-blur` to scrolling containers themselves (apply frosted glass only to crisp floating islands/cards like Composer and Companion Card); never use `window.addEventListener('scroll')` for reveal choreography.
- **Zero Static-Content Entry Stagger:** Chat messages, contact rows, and workspace panels must appear crisply without slow `600–800ms` fade-up scroll-reveals that delay reading or work.
- **Strict Reduced Motion:** Under `<MotionConfig reducedMotion="user">` and `@media (prefers-reduced-motion: reduce)`, disable all positional transitions, spring travel, branch draw delays, and breathing pulses immediately while preserving instant visibility, hover clarity, and focus rings.

## 3. Quiet Materiality & Glass Optics

- Keep reading surfaces (`Ember` / `Grove` / `Ocean` / pure-black `Obsidian`) matte and pure with `1px solid var(--ex-border)` hairlines; reserve crisp frosted glass (`blur(12–16px) saturate(1.14)`) and subtle diffuse shadows strictly for true floating surfaces (Composer, `280px` Companion Card, branch-rail preview, popovers, dialogs, right-click menus) with a hairline `inset 0 1px rgb(255 255 255 / 4%)` specular top edge in Dark mode.
- Hover feedback stays tactile and restrained (`≤1–2px` shift, soft surface tint, or `scale(0.97)` press) — never dramatic card lifting, magnetic cursor pulling, or 3D tilt effects.
