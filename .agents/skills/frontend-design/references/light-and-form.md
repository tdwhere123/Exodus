# Light and form

Primitives for light, material, color, and shape. Format and tags as in
[space-and-type](space-and-type.md). Exodus values live in
[surface tokens](../../../../apps/web/src/ui/tokens.css) and
[desktop appearance](../../../../apps/web/src/shell/workspaceAppearance.css).

## Matte surfaces

**Confirmed direction.** Aim for the soft, dry feel of velvet under diffuse
light. Keep prose, code, terminals, tables and diffs solid. Preserve watercolor colors.
Avoid fabric noise, moving glints, white rims and mirror reflections.

**Current implementation.** [Palette choices](../../../../apps/web/src/appearance/deskPalette.ts)
name 青瓷, 暖纸 and 夜航. Scheme and palette are separate. Dark choices resolve
to the dark base. Inspect [preset derivation](../../../../apps/web/src/appearance/themeEngine.ts)
and the desktop overrides above. The current composer still has a highlight
and can blur content underneath. Trial swatches remain provisional.

**Candidate.** When chrome competes with content, first remove sheen in a
matched comparison. Then vary only the separation between environment (rail),
paper and raised material. Derive states from shared theme ink, accent and
surface roles. Compare custom choices, focus, selection and disabled states.
Preserve distinguishable palettes and non-color status cues.

### Contact and ambient shadows

If a floating control blends into paper, try a short contact shadow and a wide,
faint theme-tinted falloff. Leave flat groups unraised. In dark scenes try a
small surface lightness step first. Scroll dense text beneath the control,
compare resting and pressed edges, and check contrast on each actual surface.
Repeat in forced colors and with transparency reduced. Reject bleed-through,
flashing edges or extra paints that compromise scrolling.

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
  white; lower accent chroma than in light themes. Check the computed rail,
  canvas and floating surfaces for each dark palette. The desktop mixes its
  tint into the dark base, so black alone is a poor test background.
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
| Floating composer over timeline | Matte solid fill + scroll-edge fade + contact shadow + concentric radii                                |
| Menus and popovers              | Floating elevation + origin-aware scale from trigger + same light as the composer                      |
| Workbench joining the desk      | Contour continuity (connected tab) + surface tone instead of borders + no shadow inside the work plane |
| Evening study (dark)            | Lightness steps for elevation + reduced accent chroma + avatar backdrop + shadows only on floating UI  |
