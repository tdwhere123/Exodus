# Web UI

Frontend architecture authority for `apps/web`. Product behavior lives in `.do-it/specs/`, design
identity and principles live in [DESIGN.md](../.do-it/ui-ux/DESIGN.md), and concrete values live
in code.

## Owners and references

The frontend lives in `apps/web/src/{ui,shell,space,gallery,domains}`. The retired legacy shell
must not be recreated (`components/ui`, `ChatView`, `ChatComposer`, old global `index.css`, or
`apps/web/src/state/`).

| Concern                                                  | Authority                                                                                                  |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Product behavior, identity, permission, no-wake browsing | [product decisions](../.do-it/specs/product.md), [conversation contract](../.do-it/specs/conversations.md) |
| Design identity, principles, interface invariants, taste | [DESIGN.md](../.do-it/ui-ux/DESIGN.md)                                                                     |
| Semantic tokens, themes, type scale, radii, shadows      | [`ui/tokens.css`](../apps/web/src/ui/tokens.css)                                                           |
| Motion durations, easings, springs                       | [`ui/motion/motionTokens.ts`](../apps/web/src/ui/motion/motionTokens.ts) and `--ex-duration-*` tokens      |
| Primitives, overlays, reusable motion                    | [`ui`](../apps/web/src/ui)                                                                                 |
| View manifests and lifecycle                             | [`space/viewRegistry.ts`](../apps/web/src/space/viewRegistry.ts), `space/KeepAliveViewHost.tsx`            |
| Business projections and commands                        | [`client-runtime`](../packages/client-runtime/src)                                                         |
| Verification gates and test rules                        | [testing.md](./testing.md)                                                                                 |

## Layers and state ownership

Dependencies flow one way: `Shell → Space → Container → View → Component`.

| Layer     | Owns                                                                                | Never owns                                   |
| --------- | ----------------------------------------------------------------------------------- | -------------------------------------------- |
| Shell     | Window chrome, active Space, shell overlays, right floating-card slot, command host | Business state; hard-coded capability views  |
| Space     | View composition: layout (resource references only), view instances, active view    | Resources, Bots, conversations, execution    |
| Container | Mount form: size, visibility, collapse                                              | View-internal state                          |
| View      | Local interaction state for one resource                                            | Business state (reads `client-runtime` only) |
| Component | Its own presentation and in-component motion                                        | Routing, global state                        |

- `space/` (including `exodusViewManifests.ts` and `SpaceWorkspace.tsx`) never imports `shell/`.
  Capability domains separate presentation, interaction logic, and adapters; `ui/` holds only
  design-system primitives and tokens.
- Views never import each other's internals. Cross-view collaboration uses only `ResourceRef`,
  `client-runtime` commands/projections, and Shell's open-resource request. Only Shell and Space
  know layout; the backend knows nothing about layout, theme, or mount position.

| State               | Single owner                              | Lifetime                                                       | Never                                        |
| ------------------- | ----------------------------------------- | -------------------------------------------------------------- | -------------------------------------------- |
| Business projection | `packages/client-runtime`                 | Server-driven; subscribed by mounted/visible views             | Copied into components, Context, URL, stores |
| Space layout        | `space/spaceStore` + server light storage | `ResourceRef` and geometry only, versioned                     | Message bodies, diffs, execution state       |
| Interaction draft   | Interaction target, keyed by conversation | Persists across view mount/unmount, crash recovery included    | Coupled to a component's mount lifetime      |
| Local interaction   | The view or component                     | Filters, disclosure, cursor, selection; bounded snapshots      | Posing as a committed backend outcome        |
| Visual presentation | Rendering layer (transient)               | Optimistic "sending", stream smoothing, reveal, motion, follow | Blocking commands or rewriting receipts      |

Domains under `apps/web/src/domains/` (`relations`, `conversation`, `interaction`, `work`, `files`,
`editing`, `git`, `environment`, `settings`) expose only manifests, public components, and types.
Split by real subdomain; never create `utils`, `helpers`, or `common`.

## Views, resources, and layout

- `ViewManifest` in `space/viewRegistry.ts` is static and light; implementations load lazily via
  `load`. `identityKey` deduplicates opens; `keepAlive` serves terminals and long timelines. The
  Space registry is the single registration point.
- A disabled component loads no code and creates no subscriptions (D33). A resource without an
  available view renders `GenericResourceCard`.
- `ResourceRef` kinds live in `packages/contracts/src/protocol/resource-ref`. `threadId` is never
  a resource key or credential; layouts store no payloads. Opening a resource changes only layout,
  never the interaction target or its working directory.
- **SpaceLayout v3:** the activity area follows the interaction target (Spaces never store a
  conversation, D30); the resource area is a bounded recursive split tree; floating panes and
  composer mode live in the layout; activity keeps at least `420px`. Temporary layers (Worker, Fork,
  focus mode) push and pop without mutating saved layouts. Docked and floating panes share one
  window-level `KeepAliveViewHost` portal so terminals, previews, and editors move without
  remounting.
- `SpaceStore.openViewInPane` applies placement in one update: targeting a pane moves the existing
  view; opening alongside another tab reveals an existing copy in place. Drag previews and release
  share the same source identity checks; only accepted drops run the settling animation.

## View lifecycle

| State                   | Code         | React tree and DOM                                               | Client subscriptions         | Server work |
| ----------------------- | ------------ | ---------------------------------------------------------------- | ---------------------------- | ----------- |
| `disabled`              | Not loaded   | `GenericResourceCard` only                                       | None                         | Unaffected  |
| `visible`               | Loaded       | Mounted and interactive                                          | Full                         | Independent |
| `hidden-warm`           | Loaded       | Bounded by LRU limits and idle TTL; parked without layout; inert | Non-essential UI work paused | Independent |
| `unmounted-snapshotted` | Module cache | Unmounted; bounded snapshot of scroll position and filters       | Released                     | Independent |
| `background-alive`      | View closed  | None                                                             | Shell Presence deltas only   | Continues   |

A parked view never steals focus, advances a read cursor, or runs visual work. Closing a view
never stops background observation or work. Module-level history caches carry explicit LRU bounds.

## Interaction target and takeover

- Every interaction surface binds `InteractionTarget { conversationId }` and displays target
  identity, execution host, and project. Only explicit user actions change the target. Docked,
  floating, and quick composers share one draft and send-recovery authority.
- `SpaceStoreSnapshot.viewConversationId` identifies the conversation for view-scoped actions
  (creating a Fork, quoting a selection), following a focused visible conversation pane and then
  the selected activity conversation; null falls back to the explicit interaction target. This
  focus is transient and never mutates the target or project.
- Composer placement owns dock/float mode and saved bounds, keeping live drag coordinates local
  and discarding them on cancellation or Space switch. Focus restoration verifies target and Space
  before moving the caret.
- Send state follows the native receipt; before receipt, only "sending" is shown. Selection actions
  in files, editors, and messages write a real excerpt into the current target's draft (D30).
- **AI takeover (D35):** files use a server per-file writer lease with exact writer identity,
  `ActiveWriterVeil`, and "interrupt and take over"; saves use atomic compare-and-set with a
  three-way conflict choice. Preview and device sessions use single-controller/multi-observer
  control. Terminals expose managed command state and interrupt into an interactive shell without
  fake PTY locks.

## Presence and attention

`client-runtime` selectors compute presence dimensions and priority; views only render them.
Primary cue priority: lifecycle problem (not ready, archived) > waiting on user > failure > unread
formal messages > background-only work > new results. Hover reveals all dimensions linked to their
source. "Pending" collects only items whose backend state waits on the user; resolving anywhere
resolves everywhere. Activity is uncounted and silent by default.

## Primitives and composition

Reuse semantic primitives in `ui/primitives`, `ui/layout`, `ui/surfaces`, and `ui/overlays`; do not
restyle their visual contract with ad-hoc `className` overrides. Add a variant or slot when real
consumers share a treatment. Native elements fit distinct semantics (resize handles, editor
surfaces, color swatches). [`ComposerBanner`](../apps/web/src/ui/surfaces/ComposerBanner.tsx) is a
slot-based example; only add slots or context when real consumers need them.

Route commands through `createEnvironmentRpcCommand` (raw clients stay in `rpc/`). Keep ephemeral
UI state local rather than introducing a second business store.

## Styles, overlays, and motion

- `ui/tokens.css` owns `--ex-*` semantic tokens and the four themes (`ember` default, `grove`,
  `ocean`, `dark`) under `[data-exodus-shell]`. Lint rejects raw color literals outside it. Static
  styling stays with its owning component; runtime geometry may use inline styles. The settings
  text-scale option scales the full type-token set.
- Menus, dialogs, tooltips, and popovers use Base UI wrappers in `ui/overlays` (Portal, focus,
  dismissal, keyboard). Never hand-position an absolute menu inside a clipping container.
- **Motion ownership:** components animate themselves (press, disclosure); composing parents
  animate between children; containers animate spatial changes (panels, Spaces, temporary layers).
  All share motion tokens, run under `<MotionConfig reducedMotion="user">`, honor
  `data-ex-reduced-motion`, and read `useExodusReducedMotion` so app, OS, and MotionConfig agree.
- **Mechanism order:** CSS transitions and Base UI data-attribute states first; `motion/react`
  springs/`layoutId` for interruptible or gesture continuity; native View Transitions for
  structural swaps with one owner. Never combine two transition owners on one element. Treat
  [Chromium-only or experimental techniques](../.agents/skills/frontend-design/references/techniques.md)
  as progressive enhancements with plain fallbacks.
- Settings keeps its scroll owner and Presence boundary mounted across page swaps (`PAGE_EXIT`
  before `PAGE_ENTER` on the keyed child; rapid selection resolves to the latest page). Floating
  details owns spatial motion at dock/popup while body swaps fade without a second translation.
  Inbox deck FLIP uses shared panel-enter/card-exit timing and cancels native animations on
  reversal, unmount, or live reduced-motion changes.
- Motion stays interruptible, never decides domain finality, and never compromises readability,
  focus, caret, or input response. Streaming, virtualized scroll, and drag must not drop frames.

### Rich-content surfaces and local interaction

- Rich reading cards inherit the current container's `--ex-canvas` (including pane overrides),
  use semantic fills for recessed controls, and mix the active accent with that canvas for selected
  choices. Palette switches preserve local inputs and table filters. The HTML theme bridge samples
  inherited colors, observes ancestor theme/palette/style changes, and updates the existing
  sandboxed frame.
- Table filtering reports matching row counts locally. Line, area, and grouped bar chart legends
  are keyboard-operable series toggles keyed by `(baseId, occurrence)` tuples so duplicate names
  never collide; hidden series keep their colors on restore, and hiding all series shows a local
  selection prompt.
- Charts expose full-height pointer targets per x-axis position, keep readouts visible on hover or
  selection, distinguish missing values from zero, and provide a labeled native select for keyboard
  and touch access. All inspection stays local with no form submit or model invocation. Browser
  regressions live in `PrimitivePalette.browser.test.tsx`, `HtmlRenderPalette.browser.test.tsx`,
  and `HtmlRenderSurface.browser.test.tsx`.
- Structured-view creation carries Pi's tool-call ID in MCP metadata, scoped to the authenticated
  Run and binding so credential renewal preserves invocation identity. `CommandAdmission` commits
  the view and a compact typed receipt atomically: matching retries return the receipt, changed
  arguments conflict, independent calls create independent views, and live authorization runs inside
  the admission transaction before reading any receipt. Covered by
  `richViewInvocation.integration.test.ts` and `mcpInvocation.test.ts`.

## Fonts, icons, and assets

- Offline fonts: `Inter Variable` (Latin), frequency-sliced `Noto Sans SC` (Chinese),
  `JetBrains Mono Variable` (code), and lazily loaded `LXGW WenKai Lite` (quotes/long-form reading).
  Preload only Latin and the first Chinese slice. Never place `system-ui` ahead of Inter or force
  `-webkit-font-smoothing` on Windows. Weights: 400/500/600.
- Icons come from `@phosphor-icons/react` via `ui/icons.tsx` (`regular` navigation/actions, `fill`
  selected and primary send/stop, `light` secondary metadata, `duotone` sparingly for Space
  identity); model/Worker marks use `ui/brand/ProviderMark`.
- Ten built-in portraits use authored transparent plates in `assets/avatars/painted/atlas`: one
  image atlas and one semantic material mask atlas per sitter, independently fitted accessory
  sprites, and lightweight 192px default posters. Hair and outfit geometry are authored per
  supported combination; pigments and fitted accessories are composed independently. Passive
  default portraits need no canvas, decoder, or motion asset; custom plates load only the
  required character atlas. Theo retains stored ID `ren`. The wardrobe
  encoding preserves previous wire tokens. Reviewed state-keyed motion runs only on visible
  active islands, welcome portraits, and large interactive pickers. Full actions require an
  exact authored appearance match; other supported looks retain their selected artwork and
  local eye expressions. Reduced motion, hidden tabs, and offscreen portraits suspend playback.
  See the [painted pack contract](../apps/web/src/assets/avatars/painted/README.md) for the
  compatibility gate. Asset budgets are checked in `test/ui/assetBudget.test.ts`.

## Dependency baseline

Keep: `@base-ui/react`, Tailwind v4, `@pierre/{diffs,trees}`, `@legendapp/list`, `@tiptap/*`,
`@codemirror/view` (minimal languages), Effect atoms, `gt-react` (zh/en), `motion`,
`@phosphor-icons/react`, `react-resizable-panels`. Do not add `monaco-editor`, `dockview-react`,
`radix-ui`, `jotai`, `gsap`, Module Federation, `xterm`, or a second animation, markdown, or state
engine. New design dependencies require demonstrated user benefit, a fallback, and measured cost.

## React Compiler and long-lived views

`apps/web/vite.config.ts` enables React Compiler. Lint rejects manual `useMemo`, `useCallback`,
`"use memo"`, and hookless `use*` helpers;
[`reactCompilerCoverage.test.ts`](../apps/web/test/reactCompilerCoverage.test.ts) checks coverage
(never suppress a bailout to pass a refactor). Keep async continuations bound to the target and
request identity; use [`useStableCallback`](../apps/web/src/ui/hooks/useStableCallback.ts) only
where a boundary requires it. Profile subscription fan-out, hidden work, streaming, virtualization,
scroll anchoring, and IME before optimizing.

## Structure guards

`scripts/ci/repository-structure-policy.json` and `oxlint-plugin-exodus` enforce: no imports of
retired shells/primitives, public-only cross-domain imports, acyclic graphs, `ui/**` sibling
budgets, no new files in retired directories, no raw color literals outside `ui/tokens.css`,
translated copy, and no manual memoization.

Anti-patterns: keying panel state by thread or reading routed threads inside views; giant panel
`switch` statements; shell hard-coding capabilities; closing a view to stop work or keeping all
tabs mounted forever; mounting all slots to return `null`; payloads in layouts; splitting one
conversation's presentations into separate conversations; shotgun edits across shell/views for one
capability.

## Performance budgets

| Budget                                             | Target                                        | Guard or reproduction                                            |
| -------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------- |
| First-screen fonts (Inter + first Chinese slice)   | ≤ 240 KB WOFF2                                | `test/ui/assetBudget.test.ts`                                    |
| Passive portraits (10 painted posters)             | < 500 KiB                                     | `test/ui/assetBudget.test.ts`                                    |
| Static wardrobe and pigment/accessory atlases      | < 9 MiB                                       | Same asset-budget test                                           |
| On-demand motion atlases (70 WebP)                 | < 14 MiB                                      | Same asset-budget test                                           |
| Local eye-expression overlays (20 WebP)            | < 512 KiB                                     | Same asset-budget test                                           |
| First-screen JS/CSS                                | No disabled-view chunks                       | Production build manifest                                        |
| Cold start to shell visible and composer typeable  | Light, zero external network requests         | Isolated `exodus serve` production build, fresh browser contexts |
| Fast typing and Chinese IME during telemetry ticks | No long tasks; no shell or composer re-render | `test/performance/architectureBaseline.browser.test.tsx`         |
| Long virtualized timeline and segment fan-out      | 60 fps, no long tasks, cold segments idle     | `test/performance/hotspotRegressions.browser.test.tsx`           |
| Streaming while toggling overlays and panels       | No composer/top-bar re-render, no long tasks  | Same browser fixtures; live model stream is `NOT_VERIFIED`       |
| KeepAlive view switching                           | No model requests, no long tasks              | Same browser fixtures                                            |
| Theme contrast (all four themes)                   | Body ≥ 10:1, secondary ≥ 4.5:1                | Token audit across canvas, rail, surface, subtle surface         |

Run browser performance fixtures with
`VITE_PERF_BASELINE_LOG=1 vp test run --project browser <files> --maxWorkers 1`. Measurements are
dated evidence for the commit they ran on, not permanent certification.

### Long native timeline notes

- The timeline owns inter-row and intra-row product spacing, live-edge following, and the rendering boundary. Route attached user-message receipts, tool output, and rich products through the same product flow; cards own only their internal layout and semantic material tokens. An empty slot takes no space. Preserve source identity and avoid re-rendering unchanged receipts on unrelated text/selection updates.

The 1,200-item multi-conversation fixture (`architectureBaseline.browser.test.tsx`, `-t '1,200-item'`)
uses LegendList with separate learned height groups per message/row type and a `100px` draw
distance for native rows (Room retains `250px` to preserve scroll-to-top correction). Reproduce
from `apps/web` with:

```sh
VITE_PERF_BASELINE_LOG=1 pnpm exec vp test run --project browser test/performance/architectureBaseline.browser.test.tsx -t '1,200-item' --maxWorkers 1 --silent false
```

The synthetic dev-build sweep still runs above the 60 fps target under WSL2 headless Chromium;
production-build, continuous wheel/touch scroll, GPU, Electron, mobile, and live-model smoothness
remain `NOT_VERIFIED` until measured directly.

## Verification

Use the existing Vitest unit and Vitest Browser (Playwright/Chromium) projects rather than adding
another test stack. Use `/_gallery` for isolated components, `/_gallery/specimen` for approved
fixtures, and `/_gallery/lab` for experiments, then verify integrated flows against isolated dev
state. Keep static, visual, interaction, performance, and backend evidence separate; mark missing
browser or device access `NOT_VERIFIED`.
