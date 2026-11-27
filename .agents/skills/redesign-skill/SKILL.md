---
name: redesign-skill
description: "Repository-local Exodus UI visual QA, real-screenshot audit, and detail polish skill, used by visual reviewers (Opus 5.5 / Neon) and F2 polish passes against DESIGN.md (Grove/Ember/Ocean light + pure-black dark)."
---

# Exodus UI Visual Audit & Detail Polish Skill (`redesign-skill`)

> **MANDATORY AUDIT PROTOCOL:**
> Never judge frontend craft from code diffs alone. Every UI card review and polish pass MUST inspect real rendered browser screenshots across themes and widths against [`.do-it/ui-ux/DESIGN.md`](../../../.do-it/ui-ux/DESIGN.md), [`.do-it/ui-ux/README.md`](../../../.do-it/ui-ux/README.md), and [`.do-it/ui-ux/space-architecture.md`](../../../.do-it/ui-ux/space-architecture.md).

## 1. Visual QA Capture Matrix

Before approving or polishing any frontend slice, capture real rendered screenshots in the isolated app (`test-exodus-app`) and the dev five-state gallery (`exodus/gallery/`):

1. **Theme Matrix:** `Grove` Light (default) + `Ember` Light + `Ocean` Light + pure-black neutral Dark (`T3_CODE_DARK_THEME_COLORS`).
2. **Viewport Matrix:** Desktop wide (`1440×900`) + narrow desktop / split state (verifying conversation retains ≥`380–420px` and left-edge spine hides below `560px`).
3. **State Matrix:** Normal, loading skeleton, empty, error, and key interactive states (hovering bottom-corner cluster, hovering left-edge spine, Companion Card open, right-click menu, Composer paused queue bar).

## 2. Six-Point Aesthetic & Ergonomic Audit

Inspect every screenshot and rendered DOM tree against these concrete checks:

1. **Top-Bar Restraint & Visual Quiet:**
   - Is the top bar truly empty on the right when there are zero Pending items?
   - Have settings, background work, activity, automation, and search stayed out of the top chrome?
   - Does the conversation header stay minimal (name + optional project pill, zero extra icon clutter)?
2. **Surface Hierarchy & Hairline Discipline:**
   - Are surfaces cleanly separated by `DESIGN.md` luminance steps (Light `Grove`/`Ember`/`Ocean` or pure-black neutral Dark) and `1px solid var(--border)` rather than heavy shadows or boxed SaaS cards?
   - Are work surfaces (messages, Composer, code, Diff, terminal) 100% opaque with zero texture bleed or blurry glass?
   - Do right-panel connected tabs seamlessly merge into the top-left bordered panel frame without double borders or pixel jitter?
3. **Chinese / Mixed Typography & Numeric Alignment:**
   - Clean `Inter Variable` + `Noto Sans SC` + `JetBrains Mono` hierarchy (`11 / 12 / 13 / 14.5 / 16 / 20px`), `400/500/600` weights only, zero Chinese italics, `tabular-nums` on all timestamps/counts/metrics.
   - Check CJK/Latin baseline alignment, line-height breathing (`1.72` body, max `680px` reading measure), and zero awkward wrapping in narrow widths.
4. **Honest Status & Accessibility:**
   - Check contrast on both Light and Dark variants (body ≥`10:1`, muted text ≥`4.5:1`).
   - Verify no status relies solely on color; Activity/background completions never show red dots; Bot avatars never get recolored to express errors or activity.
5. **Anti-Slop Check:**
   - Flag and remove any leaked marketing aesthetics (oversized radii, `py-24` gaps, Bento grids, double-bezel cards, emoji icons, AI filler copy, perpetual shimmer/float loops, or unbacked fake controls).
6. **Functional Contract Preservation:**
   - Polishing must never break `@exodus/client-runtime/*` single authority, RPC boundaries, keyboard navigation, Chinese IME composition, `keepAlive` state preservation, zero-wake browsing, or `prefers-reduced-motion`.

## 3. Severity Bar for Visual Review Findings

- **P0 / P1 (Blocking):** Unreadable contrast, clipped/overlapping interactive controls, broken layout under narrow width or dark theme, top-bar chrome bloat violating `DESIGN.md`, hardcoded non-token colors, fake/misleading state cues, or broken IME/keyboard access.
- **P2 (Non-blocking polish note):** Minor `2–4px` spacing rhythm refinements, subtle hover transition smoothing, or optional density tuning (fix opportunistically or track for `F2`).
