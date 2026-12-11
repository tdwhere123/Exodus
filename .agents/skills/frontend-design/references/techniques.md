# Techniques

Connects design intent to implementation mechanisms so a proposal can reach
past ordinary CSS when that helps the user, and stay with ordinary CSS when it
does not. Researched December 2026; recheck support before relying on an entry.

## Runtime facts

- Desktop runs Electron 44 (Chromium 152). The same web app is also served to
  ordinary browsers, so a Chromium-only feature is an enhancement with a plain
  fallback, detected with `@supports` or `CSS.supports()`, never by user agent.
- Stack: React 19.3 (stable `<ViewTransition>`, `addTransitionType`,
  `<Activity>`), React Compiler, `motion` 14 (`motion/react`), Base UI 1.9,
  Tailwind 4, `@legendapp/list` 3.7 (has `maintainScrollAtEnd`,
  `maintainVisibleContentPosition`, `alignItemsAtEnd`, `anchoredEndSpace`).
- The conversation already has a remark → hast → islands markdown pipeline and
  an rAF text revealer (`StreamTextSmoother`).

**Maturity labels:** **E44** works in Electron 44 today. **BL** cross-browser
Baseline. **CR** Chromium only. **FLAG** behind a flag. **DEMO** concept or demo
quality, not a system primitive.

## Adoption gate

A technique moves from the lab into production only when all hold:

1. The lab shows a user benefit you can name, compared with the plain approach
   on the same content.
2. There is a fallback: the web build without the feature, reduced motion, and
   reduced transparency each produce a usable result.
3. Cost is measured on the real flow (trace, Long Animation Frames, frame
   report), including the streaming timeline and an integrated GPU.
4. It reuses the stack: no second animation, markdown, scroll, or state engine.
   A new dependency needs explicit approval.
5. One owner per transition: never combine router view transitions, React
   `<ViewTransition>`, and `motion` layout on the same element.

## Intent → mechanism

| Intent                                               | First choice                                                                                               | Alternative                                   | Maturity                               | Cost and pitfalls                                                       |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------- |
| Enter and exit of popovers, toasts, small elements   | CSS transitions + `@starting-style` + `transition-behavior: allow-discrete`; Base UI `data-starting-style` | `AnimatePresence` for React-owned lists       | BL                                     | Cheap on opacity and transform                                          |
| Interruptible, physical feel (drag, sheets, detents) | `motion/react` springs (`visualDuration`, `bounce`), velocity carried on interrupt                         | CSS `linear()` spring for fire-and-forget     | E44 / BL                               | JS springs run on the main thread unless handed to WAAPI                |
| This card became that panel                          | `motion` `layoutId` in one tree; React `<ViewTransition>` for structural swaps                             | FLIP by hand                                  | `layoutId` E44; same-document VT BL    | VT snapshots each named element; never name hundreds of rows            |
| Transition one region while the rest stays live      | Element-scoped view transitions                                                                            | `layoutId`                                    | CR (Chrome 147+)                       | Web needs a fallback                                                    |
| Animate to and from `height: auto`                   | `interpolate-size: allow-keywords` / `calc-size()`                                                         | `motion` height auto; grid `0fr → 1fr`        | CR (Chrome 129+)                       | Layout animation: keep subtrees small                                   |
| Shape morph (send ↔ stop, presence)                  | SVG path interpolation; CSS `shape()` for clip-path                                                        | Cross-fade two icons                          | E44; `shape()` reported BL             | flubber is a small stable library if paths mismatch                     |
| Merge and split blobs                                | SVG blur + alpha threshold filter (few blobs)                                                              | SDF metaball shader                           | BL / E44                               | Filter cost grows with area; destroys text inside                       |
| Continuous corners                                   | `corner-shape: squircle` / `superellipse(k)`                                                               | `border-radius`                               | CR (Chrome 139+)                       | Falls back to round automatically                                       |
| Inverted joins (tab into panel)                      | `corner-shape: scoop`, SVG path                                                                            | Radial-gradient masks                         | CR / BL                                | Check seams at every zoom level                                         |
| Glass and depth on floating chrome                   | Opaque tint + sheen + specular + `backdrop-filter` on small areas                                          | Solid surface                                 | BL                                     | Re-blurs every frame while content scrolls beneath                      |
| Refraction ("liquid glass")                          | `backdrop-filter: url(#svg)` with `feDisplacementMap`                                                      | Shader over a captured texture                | CR; shader libraries DEMO              | High cost; at most one hero surface, never over the streaming timeline  |
| Ambient procedural backgrounds                       | One shared WebGL2 canvas, half resolution, paused when hidden                                              | Static image or CSS gradient                  | E44; WebGPU on Linux depends on driver | About 16 contexts per page; handle context loss; cap device pixel ratio |
| Perceptual theming and state colors                  | OKLCH tokens, `color-mix(in oklch, …)`, relative color syntax                                              | Precomputed tokens                            | BL                                     | Free                                                                    |
| Animate custom properties (angles, gradients)        | `@property` typed custom properties                                                                        | —                                             | BL                                     | `inherits: false` limits recalculation fan-out                          |
| Edge fades on scrollers                              | `mask-image` gradients, shown only when scrollable                                                         | Overlay gradient                              | BL                                     | Combine with scroll-state queries where available                       |
| Scroll-linked reveal, progress, condensing header    | `animation-timeline: scroll()` / `view()`                                                                  | IntersectionObserver + WAAPI                  | E44; BL reported late 2026             | Not inside virtualized lists                                            |
| Stuck, snapped, scrollable state styling             | `@container scroll-state(…)`                                                                               | Sentinel + IntersectionObserver               | CR (Chrome 133+)                       | No-op elsewhere                                                         |
| Component-intrinsic layout                           | Size container queries; style queries                                                                      | —                                             | BL                                     | Free                                                                    |
| Decorations anchored to a trigger                    | CSS anchor positioning                                                                                     | Base UI positioning (menus stay with Base UI) | BL                                     | Do not double-own positioning                                           |
| Optical vertical centering in pills and buttons      | `text-box: trim-both cap alphabetic`                                                                       | Manual padding nudges                         | E44; Safari 18.2; Firefox reported     | Large win for small controls                                            |
| CJK–Latin spacing, punctuation compression           | `text-autospace`; `text-spacing-trim`                                                                      | OpenType `chws` / `halt`                      | E44 (Chrome 140, 123); others vary     | Never mutate user text                                                  |
| Paragraph rag and balanced headings                  | `text-wrap: pretty` / `balance`                                                                            | —                                             | balance BL; pretty E44                 | Never on the streaming tail                                             |
| Keep hidden panes alive                              | React `<Activity>`; the existing KeepAlive host                                                            | —                                             | E44                                    | Follow the lifecycle contract in web-ui.md                              |
| Move live DOM without losing state                   | `Element.moveBefore()`                                                                                     | Portals                                       | E44 (Chrome 133); Safari pending       | Relevant for docking terminals and iframes                              |

## Streaming text

The conversation's core experience, so the mechanisms deserve care.

- **Decouple network cadence from visual cadence.** Accumulate outside React; an
  rAF ticker advances a reveal cursor that speeds up as the backlog grows;
  flush instantly on completion, focus change, or reduced motion.
  `StreamTextSmoother` does this; clamping to grapheme clusters with
  `Intl.Segmenter` would also keep ZWJ emoji whole.
- **Incremental markdown.** Finished blocks are immutable and memoized; only the
  tail block re-parses. Heal unclosed syntax in the tail before parsing (the
  small `remend` package does only this). Defer syntax highlighting, math, and
  diagrams until a block closes. Adopting a whole streaming markdown library
  would duplicate the existing pipeline.
- **Arrival.** If new text fades in, wrap only the newest run (word or chunk, not
  character) for 150 to 250 ms of opacity and remove the wrappers once settled.
  Never animate width, height, or margins.
- **Scroll.** Detect intent from wheel, touch, keys, and pointer drags, not from
  `scroll` events (content growth fires them too). Follow only when the reader
  is at the end; scrolling up pauses following, not the stream; show a way back
  to the latest. Anchoring the sent prompt near the top and letting the reply
  grow below is an alternative under test in the lab. Prefer Legend List's own
  props in production over a second scroll controller.
- **Stability.** At most one commit per frame for the streaming row; read layout
  before writing, or let ResizeObserver report it; reserve space for media and
  code blocks. `content-visibility` helps only long non-virtualized documents.
- **Height estimates.** `@chenglou/pretext` estimates text height without the
  DOM. Young; use only as an estimator.

## Measuring

| Tool                                               | Proves                                                                                  |
| -------------------------------------------------- | --------------------------------------------------------------------------------------- |
| DevTools Performance panel (Electron DevTools too) | Dropped frames, long tasks, layout and style cost, non-composited animation reasons     |
| Rendering tab                                      | Paint flashing, layer borders, emulated reduced motion and reduced transparency         |
| Long Animation Frames API                          | Frames over 50 ms with script attribution and forced layout time (CR, fine in Electron) |
| rAF frame sampler (the lab's frame report)         | Approximate frame gaps; flags a run worth tracing, does not prove smoothness            |
| Playwright Chromium tracing or CDP                 | A real trace with a filmstrip; video alone does not prove smoothness                    |
| `document.getAnimations()`                         | Which animations run and finish, without sleeping in tests                              |

Evidence for a motion change: a trace of the real interaction at 4× CPU
throttling without long frames or non-composited warnings, a reduced-motion run,
and the lab or flow URL that reproduces it.

## Sources

- View transitions: [Chrome docs](https://developer.chrome.com/docs/web-platform/view-transitions),
  [React `<ViewTransition>`](https://react.dev/reference/react/ViewTransition),
  [spec](https://drafts.csswg.org/css-view-transitions-2/)
- Motion: [motion docs](https://motion.dev/docs), [layout animations](https://motion.dev/docs/react-layout-animations);
  FLIP: [Lewis](https://aerotwist.com/blog/flip-your-animations/);
  [`linear()` generator](https://linear-easing-generator.netlify.app/)
- Entry and exit: [Chrome blog](https://developer.chrome.com/blog/entry-exit-animations)
- Shapes: [flubber](https://github.com/veltman/flubber),
  [corner shaping spec](https://drafts.csswg.org/css-borders-4/),
  [2D SDFs](https://iquilezles.org/articles/distfunctions2d/),
  [fast rounded shadows](https://madebyevan.com/shaders/fast-rounded-rectangle-shadows/),
  [gooey effect](https://css-tricks.com/gooey-effect/)
- Materials: [liquid glass with CSS and SVG](https://kube.io/blog/liquid-glass-css-svg/),
  [Paper shaders](https://github.com/paper-design/shaders),
  [WebGPU status](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status),
  [Houdini status](https://ishoudinireadyyet.com/)
- Color: [Oklab](https://bottosson.github.io/posts/oklab/),
  [OKLCH in CSS](https://evilmartians.com/chronicles/oklch-in-css-why-quit-rgb-hsl)
- Layout: [anchor positioning](https://developer.chrome.com/docs/css-ui/anchor-positioning-api),
  [scroll-driven animations](https://scroll-driven-animations.style/),
  [scroll-state queries](https://developer.chrome.com/blog/css-scroll-state-queries),
  [`moveBefore`](https://developer.chrome.com/blog/movebefore-api)
- Streaming: [streamdown](https://github.com/vercel/streamdown),
  [remend](https://www.npmjs.com/package/remend),
  [use-stick-to-bottom](https://github.com/stackblitz-labs/use-stick-to-bottom),
  [pretext](https://github.com/chenglou/pretext),
  [Legend List](https://legendapp.com/open-source/list/)
- Measuring: [Long Animation Frames](https://developer.chrome.com/docs/web-platform/long-animation-frames),
  [`scheduler.yield`](https://developer.chrome.com/blog/use-scheduler-yield),
  [Playwright tracing](https://playwright.dev/docs/trace-viewer)
- Status: [webstatus.dev](https://webstatus.dev), [caniuse](https://caniuse.com),
  [Chrome release notes](https://developer.chrome.com/release-notes)

Uncertain as of writing: several Firefox 2026 version numbers, `text-wrap:
pretty` in Firefox, `overflow-anchor` and `text-autospace` in Safari, the
Chrome 150 to 152 additions, and how `motion` 14 hands springs to WAAPI.
