# Lab

Use only when isolation or replay adds evidence beyond the running app.

The Gallery has three routes, all dev-only (`EXODUS_ENABLE_GALLERY=true`, never
in production builds):

| Route                | Purpose                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------- |
| `/_gallery`          | Components and primitives across themes, locales, widths, and states                    |
| `/_gallery/specimen` | Full-page fixtures that may lag the integrated application                              |
| `/_gallery/lab`      | Design experiments: variants of one question on identical content, timing, and viewport |

Code lives in `apps/web/src/gallery/lab/`. Start the app with
[test-exodus-app](../../test-exodus-app/SKILL.md) against isolated development
state.

## Reviewing a related set of interactions

Keep each pass focused on one part of the interface. Follow the path from
its entry point through the active state and back, including focus, drafts
and adjacent panes. Include actual browser screenshots of those states.
State which parts use local data and which production actions remain untested.

Open a link directly. Controls start hidden. Use the corner button or F to
show them, or add `&focus=0`. Use 1/2 to switch variants, S to compare, K to
play or pause and R to restart. Shortcuts leave typing and IME composition alone.

- `/_gallery/lab?exp=streaming-reading&variant=glide` plays the production
  timeline and composer alone. Switch to `workspace` for the same interaction
  in the production shell with a sample conversation. The preview uses the
  production header, rail, dock, timeline, composer and settings surface.
  It omits the command palette, floating composer and live account services.
- `/_gallery/lab?exp=reading-desk&variant=page` compares the centered heading
  with `corner`. Open the companion and notes to check pane sizing.
- `/_gallery/lab?exp=composable-space&variant=rail` compares the pending entry
  with `topbar`.

Use Settings in the lower left or press Cmd/Ctrl+, in a single workspace.
The shortcut is disabled during side-by-side comparison. Settings use
in-memory fixtures. The book-page header and pending entry positions remain
experiments.

Pause or scrub to write the sample time in milliseconds to the URL. For example,
`/_gallery/lab?exp=streaming-reading&variant=glide&t=6900` starts paused.
The URL does not serialize drafts, submitted turns or layout changes.
The real editor submits to an in-memory fixture that replays a scripted reply.
Attachments contribute names only. No model, upload or server persistence is tested.

## Adding or retiring a comparison

1. Register one question in `apps/web/src/gallery/lab/experiments.tsx`. Render
   the smallest production component that can answer it. Add `LabWorkspace`
   only when surrounding panes matter. Keep production free of Lab imports.
2. Share inputs and time across variants. Use `Scope` for per-experiment
   fixtures and `useLabClockValue(clock, select)` for scripted values. Select a
   primitive and use `runId` to reset replay state on restart or rewind.
3. Keep only the proposed difference in the experiment. Use semantic tokens
   and bilingual copy. Add regression coverage under `apps/web/test/gallery/lab/`
   for interactions that rely on the host.
4. Check representative widths, themes and reduced motion. Use paused samples
   for screenshots. For performance claims, capture a trace at 4× CPU throttling
   alongside the frame report. Mark unobserved behavior as `NOT_VERIFIED`.
5. Record confirmed decisions in DESIGN.md and remove superseded variants.
   Keep a replay only while it serves a specific comparison or regression.
