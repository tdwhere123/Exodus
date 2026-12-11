# Light and form

Primitives for light, material, color, and shape. Format and tags as in
[space-and-type](space-and-type.md). Exodus values live in
`apps/web/src/ui/tokens.css`.

## One fiction of light

Every surface answers to the same imagined light: a warm desk lamp above and
slightly to the left of the desk. One direction, one shadow tint, one elevation
scale. Inconsistency reads as cheap before anyone can say why [P].

### Ambient and key light

- **Problem:** depth is readable only when light is coherent. Model a soft
  ambient light plus a directional key light.
- **Exodus:** shadows on warm paper lean warm, not neutral gray, which muddies
  cream surfaces. Dark mode is an evening study, not a void.
- **Judge:** shadows pointing different ways; gray shadows on cream paper.

### Contact and ambient shadows

- **Problem:** one `box-shadow` reads as a fuzzy gray box. Real objects cast a
  tight dark contact shadow plus a wide, faint penumbra.
- **Build:** three to six stacked shadows whose offset and blur grow
  geometrically while alpha falls, with a constant x:y ratio [P: Comeau,
  [shadow palette](https://www.joshwcomeau.com/shadow-palette/)].
  `filter: drop-shadow()` for non-rectangular cutouts such as avatars. To
  animate elevation, cross-fade a pseudo-element's opacity; animating
  `box-shadow` repaints every frame.
- **Exodus:** shadows belong only to what really floats (menus, popovers, the
  composer, floating cards). Flat content has none.
- **Judge:** equal shadow on all four sides; heavy shadows at rest in dark mode.

### Specular highlight

- **Problem:** a one-pixel highlight on the lit edge makes a surface feel
  curved and lit.
- **Build:** `inset 0 1px 0` with a translucent light color, or a gradient
  border through `background-clip`. Edges only.
- **Judge:** highlights on everything (plastic); a highlight on the bottom edge
  contradicts the light.

### Glass and refraction

- **Problem:** transient chrome that keeps the user aware of what lies beneath.
  Apple's Liquid Glass keeps glass on the floating control layer above solid
  content and adds a scroll-edge treatment where content passes under it. Usability
  critiques of heavy transparency led to more opaque, tinted options.
- **Exodus:** reading surfaces stay opaque (DESIGN.md §3). Floating layers may
  carry glass-like light (sheen, specular rim, contact shadow) on a tint opaque
  enough that text never depends on what scrolls underneath. Fade content out
  before it passes under the composer instead of letting it show through.
- **Build:** `backdrop-filter: blur() saturate()` on small areas with a solid
  fallback; real refraction needs `backdrop-filter: url(#svg-filter)` with
  `feDisplacementMap` (Chromium only, costly) or a shader. Honor
  `prefers-reduced-transparency` and the in-app equivalent.
- **Avoid:** glass over watercolor illustration, glass on glass, long text on
  glass.
- **Judge:** text contrast changes as content scrolls beneath (measure the worst
  case); frame drops while the timeline scrolls under a blurred layer.

### Depth of field and occlusion

- **Depth of field:** a scrim with light blur de-emphasizes the background for a
  modal task. Do not blur when the user must refer to the background, such as
  approving an action that refers to the timeline; use a side surface instead.
- **Occlusion:** overlap is the strongest depth cue. A sheet edge, a stacked
  card peek, or a character overlapping a frame edge tells the user there is
  more. Overlap without contrast reads as a layout bug.

### Perceptual color

- **Problem:** HSL lightness is not perceptual; OKLCH has uniform lightness, so
  scales and states are predictable [R/S: Ottosson,
  [Oklab](https://bottosson.github.io/posts/oklab/)]. Linear generates whole
  themes from three inputs (base, accent, contrast) instead of dozens of
  hand-set values.
- **Build:** derive states with relative color
  (`oklch(from var(--ex-accent) calc(l - 0.06) c h)`) and mixes with
  `color-mix(in oklch, …)` rather than new tokens. WCAG 2 contrast is the floor;
  APCA predicts perceived contrast better for thin type and dark themes.
- **Exodus hypothesis (§6):** generate the themes from paper, ink, accent, and
  contrast; express the study-to-tool shift as a contrast and chroma change, not
  a new palette.
- **Judge:** hue drift when darkening blues; saturated warm accents vibrating
  against cream.

### Dark elevation

- **Problem:** shadows vanish on dark backgrounds. Elevation becomes a lighter,
  slightly warmer surface; shadows remain only for floating and modal levels.
- **Build:** small lightness steps per level in OKLCH; text slightly below pure
  white; lower accent chroma than in light themes. Exodus's dark theme uses
  pure black chrome, so check that raised surfaces still separate.
- **Judge:** cards indistinguishable from the canvas; watercolor paper white
  glowing (the avatar backdrop token exists for this).

### Color as signal

- One hue means one thing. Reserve the strongest signal for what needs the user
  now; never encode state by color alone (DESIGN.md §3).
- Muted, low-chroma semantic colors for diffs and graphs; neutral increments
  instead of red-green judgment where the data is not good or bad.

## Form

### Concentric radii

- **Rule:** inner radius = outer radius − padding, never below a small minimum.
  Nested corners then share a center. Equal radii nested look pinched [P,
  geometric; Apple calls these concentric shapes].
- **Build:** `--r-inner: max(4px, calc(var(--r-outer) - var(--pad)))`.
- **Judge:** a button inside a card with the same radius; an inner radius larger
  than the outer one.

### Continuous curvature

- **Problem:** circular corners have a curvature jump where the arc meets the
  straight edge, visible at large radii. Superellipse corners blend smoothly
  [P: [Figma on squircles](https://www.figma.com/blog/desperately-seeking-squircles/)].
- **Build:** `corner-shape: squircle` or `superellipse(k)` with `border-radius`
  (Chromium 139+; other engines fall back to round automatically). Clip-path
  alternatives break borders and shadows.
- **Use:** large surfaces, the composer, avatars. **Avoid** mixing squircle and
  round within one cluster.

### Capsules

- **Rule:** radius equals half the height. Compact single-line controls and
  segmented sliders read as pebbles; multi-line blocks keep a rounded rectangle.

### Morphing

- **Problem:** a shape change that keeps identity (state A becomes state B as
  one object), and a hand-made quality that suits the watercolor identity.
- **Build:** CSS `d: path()` transitions with matching commands, `clip-path:
  shape()`, or JS interpolation (flubber) for mismatched paths.
- **Use:** send ↔ stop, presence that breathes once rather than loops, voice and
  thinking states. **Judge:** self-intersecting morphs; continuous morphing in
  peripheral vision (attention capture).

### Fusion

- **Problem:** show splitting and merging (a Fork leaving its Bot, a Worker
  returning a result, items joining a Room).
- **Build:** SVG blur plus alpha threshold for a few small blobs; a shader for
  many. It destroys text inside, so apply it to a shape layer only.
- **Judge:** used as decoration without split or merge meaning.

### Contour continuity

- **Problem:** elements that connect (a tab into its panel, a popover into its
  trigger) should share one continuous outline.
- **Build:** one SVG path or clip-path; inverted corners via `corner-shape:
  scoop` (Chromium) or radial-gradient masks. Exodus's connected workbench tabs
  use this idea.
- **Judge:** hairline seams at joins; border thickness changing across a join.

## Combinations

| Situation                       | Primitive stack                                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Floating composer over timeline | Opaque glass tint + scroll-edge fade + warm layered shadow + specular rim + concentric radii inside    |
| Menus and popovers              | Floating elevation + origin-aware scale from trigger + same light as the composer                      |
| Workbench joining the desk      | Contour continuity (connected tab) + surface tone instead of borders + no shadow inside the work plane |
| Evening study (dark)            | Lightness steps for elevation + reduced accent chroma + avatar backdrop + shadows only on floating UI  |
