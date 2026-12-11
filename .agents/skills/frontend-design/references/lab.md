# Lab

The Gallery has three routes, all dev-only (`EXODUS_ENABLE_GALLERY=true`, never
in production builds):

| Route                | Purpose                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------- |
| `/_gallery`          | Components and primitives across themes, locales, widths, and states                    |
| `/_gallery/specimen` | Approved full-page scenes with realistic fixtures: the current design, rendered         |
| `/_gallery/lab`      | Design experiments: variants of one question on identical content, timing, and viewport |

Code lives in `apps/web/src/gallery/lab/`. Start the app with
[test-exodus-app](../../test-exodus-app/SKILL.md) against isolated development
state.

## Using the lab

- The bar selects the experiment, variant, layout (single or side by side),
  theme, and locale. The brief shows the question, the active variant's
  hypothesis, and what to observe.
- Keys: digits switch variants instantly in place (the best way to see a
  difference), `K` plays or pauses, `R` restarts, `S` toggles side by side.
- The transport drives a virtual clock shared by every variant: play, restart,
  scrub, and 0.5×, 1×, or 2× speed. Pausing writes `t` into the URL, so
  `/_gallery/lab?exp=streaming-reading&variant=anchor&t=6900` reproduces the
  exact frame for screenshots and reviews.
- The frame report counts frames, slow frames (over two 60 Hz budgets), the
  worst gap, and Long Animation Frames with blocking time where supported. It
  resets on restart. It flags a run worth tracing; a DevTools or Playwright trace
  is the proof.

## Adding an experiment

1. Write the question as one sentence with a decision axis. If you cannot, the
   experiment is not ready.
2. Create `apps/web/src/gallery/lab/<topic>/` with a `LabExperiment`: `id`,
   bilingual `title` and `question`, the `observe` list, `durationMs`, and two or
   more `variants`, each with a bilingual `name`, a `hypothesis` it can confirm
   or refute, and `render(context)`. Add it to `LAB_EXPERIMENTS` in `LabPage.tsx`.
3. Hold content, timing, and viewport identical across variants. Derive scripted
   state from the clock with `useLabClockValue(clock, select)`; return a
   primitive from `select` so components re-render only when it changes. Key
   per-run view state on `runId` so restarting and rewinding reset it.
4. Include the current production behavior as a variant when one exists, built
   from the real components (the streaming experiment reuses `ChatMarkdown` and
   the production stream smoother).
5. Use realistic bilingual fixtures. Fixture copy lives in `{ zh, en }` objects
   read with `pick`; keep field names that are not user-facing copy so the
   translation lint stays quiet without suppressions.
6. Prototype freely inside the experiment: new layouts, components, materials,
   and motion. Use tokens for color. Add no production dependency and do not
   import lab code from production.
7. Add a focused test when the experiment has logic worth keeping (see
   `apps/web/test/gallery/lab/`).

## Evidence

- Screenshots at named `t` values for each variant, in the themes and widths
  that matter.
- A trace of the interaction at 4× CPU throttling for motion or scrolling
  claims, plus the frame report.
- A reduced-motion run (DevTools Rendering emulation).
- What you could not observe, as `NOT_VERIFIED`.

## Retiring

When the user chooses a direction, implement it in production, then delete the
experiment, or keep it only while it still answers an open question. Record the
outcome in DESIGN.md (§4 for a confirmed taste, §5 for the new current design,
§6 removal for a settled hypothesis). The lab is not an archive.

## Current experiments

- `streaming-reading`: how the viewport relates to a reply that grows past one
  screen while streaming. Variants: production pin-to-bottom, a critically
  damped glide follow, and anchoring the prompt at the top while the reply grows
  below.
