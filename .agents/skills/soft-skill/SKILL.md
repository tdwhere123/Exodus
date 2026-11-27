---
name: soft-skill
description: "Repository-local calm surface & 3-layer motion choreographer for Exodus, aligned with DESIGN.md §5 (Grove/Ember/Ocean light + pure-black dark, fast restrained easing, zero decorative loops, strict reduced-motion)."
---

# Exodus Calm Surface & Motion Choreographer (`soft-skill`)

> **SPECIFICATION PRECEDENCE (MANDATORY):**
> Follow [`.do-it/ui-ux/DESIGN.md §5`](../../../.do-it/ui-ux/DESIGN.md#5-三层动效契约) and [`.do-it/ui-ux/space-architecture.md §10`](../../../.do-it/ui-ux/space-architecture.md#10-动效分层). Exodus motion is **quiet, swift, and physical** — never theatrical, bouncy, or perpetually looping.

## 1. Three-Layer Motion Architecture

Share semantic duration and easing tokens across layers; never couple layers into a single global animation runtime.

| Layer               | Examples                                                                                                                 | Duration & Curve                                  | Constraints                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **In-Component**    | Button tactile press, icon-cluster hover label reveal, tool-row expand/collapse, Composer resize                         | `120–160ms` · `cubic-bezier(0.22, 0.61, 0.36, 1)` | Animate `transform` and `opacity` only; `:active` button press `scale(0.98)`; zero bounce overshoot                                  |
| **Inter-Component** | Left-edge spine hover preview & Fork branch unfold, Companion Card dock/popover transition, card → resource view handoff | `180–220ms` · `cubic-bezier(0.22, 0.61, 0.36, 1)` | Owned by direct parent composition; never block text selection or pointer hit targets                                                |
| **Spatial**         | Space switch, right resource panel open/close/widen, temporary layer push/pop, Focus Mode                                | `200–240ms` · `cubic-bezier(0.22, 0.61, 0.36, 1)` | Prefer hide/translate over unmounting `keepAlive` views (terminals, long timelines); zero frame drops during streaming or panel drag |

## 2. Hard Restraint Rules (Anti-Distraction)

- **Zero Perpetual Marketing Loops:** Never add infinite floating cards, pulsing badges, auto-sorting lists, shimmering idle chrome, or continuous background gradients.
- **Single Subtle Activity Pulse:** When a real Run or Worker is actively executing, use at most one restrained rhythmic micro-indicator (quiet opacity breath or `steps(12)` indicator) — never simultaneous flashing across multiple chrome zones.
- **No Layout-Thrashing Properties:** Never animate `top`, `left`, `width`, or `height` on hot paths; never attach `backdrop-blur` or grain filters to scrolling containers; never use `window.addEventListener('scroll')` for reveal choreography.
- **Zero Static-Content Entry Stagger:** Chat messages, contact rows, and workspace panels must appear crisply without slow `600–800ms` fade-up scroll-reveals that delay reading or work.
- **Strict Reduced Motion:** Under `@media (prefers-reduced-motion: reduce)`, disable all positional transitions, spine-unfold delays, and breathing pulses immediately while preserving instant visibility, hover color clarity, and focus rings.

## 3. Quiet Materiality & Elevation

- Keep Light (`Grove` / `Ember` / `Ocean`) and pure-black Dark surfaces calm and matte: `1px solid var(--border)` hairlines define structure; reserve subtle diffuse shadows strictly for true overlays (Companion Card, popovers, dialogs, right-click menus) and light-mode Composer lift.
- Hover feedback stays subtle (`≤1–2px` shift or soft surface tint via theme tokens) — never dramatic card lifting, magnetic cursor pulling, or 3D tilt effects.
