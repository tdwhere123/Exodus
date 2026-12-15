# Space and type

Primitives for composition and typography. Each entry gives the problem it
solves, what it combines with, where it fits, how to build it on the web, and
how to tell it is failing. Tags: **[R]** research, **[S]** standard or spec,
**[P]** practitioner knowledge. Concrete Exodus values live in
`apps/web/src/ui/tokens.css`; numbers here are starting points for judgment.

## Composition

### Negative space

- **Problem:** grouping without lines; a resting place for the eye; calm.
  Macro space separates regions, micro space (padding, leading) governs
  legibility.
- **Combine:** proximity does the grouping so borders and cards can disappear;
  with editorial type it produces the study-room feel.
- **Use:** reading surfaces, persona pages, first-run, empty states. **Avoid**
  excess in logs, diffs, tables, and file trees, where it destroys scanning.
- **Build:** `gap` on flex and grid from the spacing scale, not margins on
  children. Space inside a group should be clearly smaller than space between
  groups, roughly half or less.
- **Judge:** squint. Groups still visible? Failing: equal gaps everywhere,
  items whose group is ambiguous, space hiding that there is nothing to say.

### Visual weight and the optical center

- **Problem:** controls where the eye lands. Weight comes from size, contrast,
  saturation, isolation, complexity, and position. The optical center sits
  slightly above the geometric one [R/P: Arnheim, _Art and Visual Perception_].
- **Combine:** asymmetric balance, illustration placement, pop-out.
- **Exodus:** a watercolor neighbor is the heaviest object on any screen.
  Balance it with a text block, never with a second illustration or a
  saturated button.
- **Build:** center content a few percent above the middle
  (`translateY(-4%)`, or unequal block padding).
- **Judge:** blur the screenshot by 8 to 12 px. The first blob you see should
  be the intended focus.

### Asymmetric balance

- **Problem:** symmetry is static and formal; balanced asymmetry feels alive and
  editorial.
- **Use:** Bot profiles, Room overviews, empty states, onboarding. **Avoid:**
  dialogs, forms, data tables, where symmetry and alignment help scanning.
- **Build:** unequal grid tracks (`5fr 7fr`, `minmax(16rem, 1fr) 2fr`),
  `subgrid` to keep internal alignment.
- **Judge:** in the blur test one side looks about to tip; reading order breaks.

### Optical alignment

- **Problem:** geometric alignment looks wrong. Round shapes need overshoot, a
  play triangle shifts toward its point, text carries side bearings and half
  leading, icons align to cap height.
- **Build:** `text-box: trim-both cap alphabetic` to remove half leading
  (Chromium 133+, Safari 18.2+); nudge the glyph, not the button; hanging
  punctuation is Safari-only.
- **Judge:** icon-plus-label buttons look off-center, text in pills sits low.
  Check at 200% zoom.

### Elevation and layering

- **Problem:** what sits on what, and what is transient. Keep a small fixed set:
  base, raised, floating (menus, popovers, the composer), modal, transient
  (toasts).
- **Combine:** shadows, scrims, surface tone, motion along the z axis.
- **Avoid:** elevation as decoration, raised cards inside raised cards.
- **Build:** each level is one token bundle (shadow, surface, z band); real
  stacking through Base UI portals, `<dialog>`, or popover.
- **Judge:** more than about four visible levels on one screen; shadows on
  things that do not float; `z-index: 9999`.

### Semantic zoom

- **Problem:** the same object at different levels of detail, where the
  representation changes with scale, not only the size [R: Furnas 1986
  generalized fisheye views; Perlin and Fox 1993; Bederson and Hollan 1994].
- **Combine:** shared-element continuity, progressive disclosure, density.
- **Exodus:** WorkItem → Attempt → log; Room list → Room → message; a long reply
  → a workbench document; Worker group → one Worker trace. **Avoid** free canvas
  zoom for things that are really lists.
- **Build:** discrete levels of detail driven by container size or an explicit
  level; morph the card into the detail with a view transition or `layoutId`.
- **Judge:** the user loses their place after zooming; middle levels show
  truncated text instead of a redesigned summary.

### Grid versus content-out

- **Problem:** grids give rhythm; content-out layout gives fit [P: Boulton;
  Simmons, intrinsic web design].
- **Use:** grids for chrome, lists, the workbench; content-out for reading
  columns (measure-driven), illustrated panels, rich content.
- **Build:** `repeat(auto-fill, minmax(18rem, 1fr))`, `subgrid`, container
  queries, measure-based widths (`max-inline-size: 66ch` or `36ic`).
- **Judge:** columns too wide to read, or ad-hoc widths with no shared rhythm.

### Density

- **Problem:** information per glance versus comfort. Frequent expert surfaces
  want density; occasional and emotional surfaces want air. Remove non-data ink
  before shrinking data [P/R: Tufte].
- **Exodus:** density is a property of the surface. Conversation is
  comfortable; the workbench is compact. The study-to-tool transition is
  partly a density change.
- **Confirmed desktop preference:** 12 CSS px body text by default. Respect
  font and size settings. Trace [defaults](../../../../apps/web/src/appearance/deskTypography.ts),
  [runtime](../../../../apps/web/src/appearance/appearanceFonts.ts) and
  [desktop overrides](../../../../apps/web/src/ui/typography.css). Check computed
  paragraph, code and portal styles. Generic tokens alone can mislead.
- **Judge:** density achieved by removing labels or shrinking targets; chrome
  denser than content.

## Typography

### Hierarchy at the desktop baseline

Use the [Swiss typographic grid](https://www.nb.admin.ch/en/the-international-style-1950-1970)
to align related content. [IBM's examples](https://www.ibm.com/design/language/typography/type-basics/)
show how weight and contrast distinguish a heading from its subtitle.
[Carbon](https://www.carbondesignsystem.com/elements/typography/overview/)
separates productive and expressive type. Keep Exodus fonts and scale.

- If lists scan poorly, align label starts and numeric ends. Try one weight
  step for the current item. Mute secondary ink within the [contrast budget](../../../../docs/internals/web-ui.md#performance-budgets).
  Compare finding the same item in both schemes.
- If Chinese paragraphs merge, open leading for dense glyphs, then separate
  paragraphs more than lines. Keep captions close. Vary one axis at a time
  with punctuation, Latin identifiers, numbers and inline code. Check line
  return, punctuation at wraps and jumps as streamed text settles.
- Reserve expressive scale for identity moments. Repeat at actual size, narrow
  width and larger user settings. Treat ranges below as comparison points.

### Editorial typography

- **Problem:** type as the primary structure and voice; contrast of size,
  weight, and rhythm replaces dividers.
- **Use:** persona documents, long replies, summaries, Bot profiles, empty
  states. **Avoid** decorative display type in dense tools.
- **Build:** `text-wrap: balance` for headings, `text-wrap: pretty` for settled
  paragraphs (never on the streaming tail: it rewraps earlier lines).
- **Judge:** more than two families, more than about four sizes on one screen,
  headings wrapping into single-word lines.

### Scale and rhythm

- **Problem:** a limited, harmonious set of sizes and a consistent vertical
  cadence across text, code, and media.
- **Build:** ratio about 1.125 to 1.2 for product UI [P: Brown, "More
  Meaningful Typography"]; a gentler step for CJK-heavy headings, because CJK
  glyphs fill the em box. Space with `lh`/`rlh` units; aim for consistent
  multiples rather than a strict baseline grid.
- **Judge:** many near-identical sizes coexisting; uneven space above and below
  headings; Latin runs or inline code making CJK lines taller.

### Optical size and tracking

- **Problem:** small text needs looser spacing and more x-height; display text
  the opposite.
- **Build:** `font-optical-sizing: auto` with `opsz` fonts; slight negative
  tracking on large Latin display, slight positive on small labels. Never apply
  Latin negative tracking to CJK. `letter-spacing` disables ligatures, so scope
  it.
- **Judge:** gappy display headings, clotted tiny labels, squeezed Chinese.

### Measure

- **Latin:** 45 to 75 characters, about 66 ideal [P: Bringhurst]. **CJK:**
  roughly 30 to 40 characters per line; use the `ic` unit.
- **Judge:** text spanning the full desktop width; a mixed-language column tuned
  for only one script.

### CJK and Latin together

Primary sources: W3C [clreq](https://www.w3.org/TR/clreq/),
[jlreq](https://www.w3.org/TR/jlreq/),
[CSS Text 4](https://www.w3.org/TR/css-text-4/).

- **Language tags first.** Han unification means the same code point renders
  differently in zh-Hans, zh-Hant, and ja. Set the correct language on each run (for example `lang="zh-Hans"`) or
  Chinese renders with Japanese glyph forms and punctuation positions [S].
- **Spacing between CJK and Latin.** Inspect mixed-script spacing and line edges. `text-autospace` inserts it automatically
  (Chrome 140+, verify other engines). Do not also hand-insert spaces in UI
  strings, and never mutate user-authored text.
- **Punctuation compression.** `text-spacing-trim` collapses adjacent
  full-width punctuation (Chromium 123+ only); fall back to OpenType `chws` or
  `halt` where the font supports it.
- **Leading.** CJK body needs more than Latin, around 1.6 to 1.8 [P].
- **Fallback and metrics.** Latin face first, then the CJK face, so Latin uses
  the Latin design. Normalize fallback metrics with `size-adjust`,
  `ascent-override`, and `descent-override` to stop line boxes jumping.
- **No italics in Chinese.** Use weight or emphasis dots
  (`text-emphasis: filled dot`). `line-break: strict` respects kinsoku.
- **IME.** Ignore shortcut handlers while `event.isComposing`; Enter must not
  send mid-composition.
- **Judge:** rivers around punctuation, Japanese glyph shapes in Chinese, fake
  italic Chinese, double spacing, line height jumping when a Latin word appears.

### Numerals

- **Use:** `tabular-nums` for timers, counts, token usage, tables, and progress
  so values do not jitter; `slashed-zero` for hashes and identifiers.
- **Exodus:** unknown usage renders "—", never `0`.

## Combinations

| Situation                     | Primitive stack                                                                                           |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| Persona or Bot profile page   | Editorial type + asymmetric balance with the illustration as counterweight + generous space + CJK leading |
| Long agent reply              | Measure-driven column + editorial hierarchy + promote to workbench document (semantic zoom) when long     |
| Workbench list or Git changes | Grid + compact density + weight for the current item instead of borders + tabular numerals                |
| Empty conversation            | Optical center + negative space as invitation + one illustration + one line of copy                       |
