# Painted portraits

Static art and pigment/accessory registration live in `atlas/`. Each character
has five authored garment plates per hairstyle. The poster is the default
unaltered pose; other geometries use the same artwork and material renderer.

The reviewed V5 motion library adds:

- `motion/`: 52 state clips, 10 combined micro-expression clips, and 8 expressly
  fitted alternate-geometries (691 authored keyframes). Each WebP is a 4-column
  256 px frame atlas with an explicit millisecond timeline in the manifest.
  Atlas URLs are inert until a visible, animated portrait requests a clip.
- `expressions/`: a local eye-closure overlay and skin-pigment mask per
  character, registered to every original static geometry. Eye patches are
  composited below the existing accessories and preserve the original alpha.
- `portraitMotion.ts`: the sole compatibility gate. Default artwork can use
  its state and micro clips. Alternate full actions must match their exact
  hair, outfit and eyewear. Untested pigment/accessory/contact combinations
  use the selected artwork and its registered local expression rather than
  changing a character's appearance. Add a fitted action only after checking
  its geometry, contact, style, and any material/anchor registration.

The five presentation states derive from the existing portrait activity; the
inactive ornament may doze, but it does not update or claim actual Bot state.
Only an active island, welcome portrait, or large interactive picker plays
full actions. Reduced motion, offscreen views and hidden tabs suspend playback.
The ordinary poster/export and passive thumbnails remain static.

Art source sheets are kept outside the runtime repository. Do not commit the
raw review sheets, duplicated full portraits for palette combinations, or
video files. Keep the existing compressed-asset checks, exact-geometry gate,
and browser compatibility matrix when adding characters or motions.
