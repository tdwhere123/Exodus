# Web UI

Frontend architecture authority for `apps/web`. Product behavior lives in the
specs; design identity and principles live in
[DESIGN.md](../../.do-it/ui-ux/DESIGN.md); concrete values live in code.

## Owners and references

The current frontend lives in `apps/web/src/{ui,shell,space,gallery,domains}`.
The old T3 page shell was retired in F1i; do not recreate `components/ui`,
`ChatView`, `ChatComposer`, the old global `index.css`, or `apps/web/src/state/`.

| Concern                                                  | Authority                                                                                                        |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Product behavior, identity, permission, no-wake browsing | [product decisions](../../.do-it/specs/product.md), [conversation contract](../../.do-it/specs/conversations.md) |
| Design identity, principles, interface invariants, taste | [DESIGN.md](../../.do-it/ui-ux/DESIGN.md)                                                                        |
| Semantic tokens, themes, type scale, radii, shadows      | [`ui/tokens.css`](../../apps/web/src/ui/tokens.css)                                                              |
| Motion durations, easings, springs                       | [`ui/motion/motionTokens.ts`](../../apps/web/src/ui/motion/motionTokens.ts) and the `--ex-duration-*` tokens     |
| Primitives, overlays, reusable motion                    | [ui](../../apps/web/src/ui)                                                                                      |
| View manifests and lifecycle                             | [`space/viewRegistry.ts`](../../apps/web/src/space/viewRegistry.ts), `space/KeepAliveViewHost.tsx`               |
| Business projections and commands                        | [client-runtime](../../packages/client-runtime/src)                                                              |
| Quality gates and baseline history                       | [handbook](../handbook/README.md)                                                                                |

Use `frontend-engineering` for implementation and cleanup, `frontend-design`
for design work, and `frontend-review` for frontend-specific review. Generic
engineering and review methods remain in do-it. These skills reference the
contracts above instead of copying them.

## Layers and state ownership

Dependencies flow one way: `Shell → Space → Container → View → Component`.

| Layer     | Owns                                                                                    | Never owns                                   |
| --------- | --------------------------------------------------------------------------------------- | -------------------------------------------- |
| Shell     | Window chrome, active Space, shell overlays, the right floating-card slot, command host | Business state; hard-coded capability views  |
| Space     | View composition: layout (resource references only), view instances, active view        | Resources, Bots, conversations, execution    |
| Container | Mount form: size, visibility, collapse                                                  | View-internal state                          |
| View      | Local interaction state for one resource                                                | Business state (reads `client-runtime` only) |
| Component | Its own presentation and in-component motion                                            | Routing, global state                        |

- `space/` (including `exodusViewManifests.ts` and `SpaceWorkspace.tsx`) never
  imports `shell/`. Each capability domain separates presentation, domain
  interaction logic, and third-party adapters; `ui/` holds only design-system
  primitives and tokens.
- Views never import each other's internals. Cross-view collaboration uses
  only `ResourceRef`, `client-runtime` commands and projections, and the
  Shell's "open resource" request. Only Shell and Space know the layout.
- The backend knows nothing about layout, theme, or mount position.

| State               | Single owner                              | Lifetime                                                       | Never                                        |
| ------------------- | ----------------------------------------- | -------------------------------------------------------------- | -------------------------------------------- |
| Business projection | `packages/client-runtime`                 | Server-driven; subscribed by mounted/visible views             | Copied into components, Context, URL, stores |
| Space layout        | `space/spaceStore` + server light storage | `ResourceRef` and geometry only, versioned                     | Message bodies, diffs, execution state       |
| Interaction draft   | Interaction target, keyed by conversation | Persists across view mount/unmount, crash recovery included    | Coupled to a component's mount lifetime      |
| Local interaction   | The view or component                     | Filters, disclosure, cursor, selection; bounded snapshots      | Posing as a committed backend outcome        |
| Visual presentation | Rendering layer (transient)               | Optimistic "sending", stream smoothing, reveal, motion, follow | Blocking commands or rewriting receipts      |

Domains live under `apps/web/src/domains/` (`relations`, `conversation`,
`interaction`, `work`, `files`, `editing`, `git`, `environment`, `settings`).
Each exposes only its manifests, public components, and types. Split by real
subdomain; never create `utils`, `helpers`, or `common`.

## Views, resources, and layout

- `ViewManifest` in `space/viewRegistry.ts` is static and light; the
  implementation loads lazily through `load`. `identityKey` prevents opening the
  same resource twice; `keepAlive` serves terminals and long timelines. The only
  registration point is the Space registry; a new view touches its own domain
  plus one registration.
- A disabled component loads no code and creates no subscriptions (D33). A
  resource without an available view renders `GenericResourceCard`.
- `ResourceRef` kinds are defined in
  `packages/contracts/src/protocol/resource-ref`. `threadId` is never a resource
  key or a credential; layouts never store payloads. Opening a resource changes
  only the layout, never the interaction target or its working directory.
- **SpaceLayout v3:** the activity area always follows the interaction target
  (a Space never stores a conversation, D30); the resource area is a bounded
  recursive split tree; floating panes and the composer mode are part of the
  layout; the activity area keeps at least `420px`. Saved layouts persist on
  change; temporary layers (Worker, Fork, focus mode) push and pop without
  touching the saved layout. Docked and floating panes share one window-level
  `KeepAliveViewHost` portal so terminals, previews, and editors move without
  remounting.
- `SpaceStore.openViewInPane` resolves a destination in the current layer.
  Choosing a pane moves the existing view. Opening alongside another tab
  reveals an existing copy in place. The store applies the placement in one
  update. Drag previews and release use the same source identity checks.
  Only accepted drops start the settling animation.

## View lifecycle

| State                   | Code         | React tree and DOM                                               | Client subscriptions         | Server work |
| ----------------------- | ------------ | ---------------------------------------------------------------- | ---------------------------- | ----------- |
| `disabled`              | Not loaded   | `GenericResourceCard` only                                       | None                         | Unaffected  |
| `visible`               | Loaded       | Mounted and interactive                                          | Full                         | Independent |
| `hidden-warm`           | Loaded       | Bounded by LRU limits and idle TTL; parked without layout; inert | Non-essential UI work paused | Independent |
| `unmounted-snapshotted` | Module cache | Unmounted; bounded snapshot of scroll position and filters       | Released                     | Independent |
| `background-alive`      | View closed  | None                                                             | Shell Presence deltas only   | Continues   |

A parked view never steals focus, advances a read cursor, or runs visual work.
Closing a view never stops background observation or work. Module-level
history caches carry explicit LRU bounds.

## Interaction target and takeover

- Every interaction surface binds `InteractionTarget { conversationId }` and
  shows the target identity, execution host, and project. Only an explicit user
  action changes the target. The docked composer, in-window floating composer,
  and global quick composer share one draft and send-recovery authority.
- `SpaceStoreSnapshot.viewConversationId` identifies the conversation for
  view-scoped actions such as creating a Fork or quoting a selection. It
  follows a focused, visible conversation pane, then the selected activity
  conversation. A null value lets the caller use the explicit interaction
  target. This focus is transient and never writes the target or a project.
  Each timeline still supplies its own conversation ID to its editor.
- Composer placement owns dock/float mode and saved bounds. Its frame keeps
  live drag coordinates local and discards them on cancellation or Space
  switch. Focus restoration checks the target and Space before moving the caret.
- Send state follows the native receipt; before it, only "sending" is shown.
- Selection actions in files, editors, and messages write a real excerpt into
  the current target's draft (D30).
- AI takeover (D35): files use a server per-file writer lease with exact writer
  identity, `ActiveWriterVeil`, and "interrupt and take over"; saves use atomic
  compare-and-set with a three-way conflict choice. Preview and device sessions
  use single-controller/multi-observer control. Terminals show managed command
  state and allow interrupting into an interactive shell; no fake PTY locks.

## Presence and attention

Presence dimensions and their priority are computed by selectors in
`client-runtime`; views only render them. Priority for the primary cue:
lifecycle problem (not ready, archived) > waiting on the user > failure >
unread formal messages > background-only work > new results. Hover reveals all
dimensions, each linking to its source. "Pending" collects only items whose
backend state waits on the user; handling an item anywhere resolves it
everywhere. Activity is never counted and is silent by default.

## Primitives and composition

Reuse semantic primitives in `ui/primitives`, `ui/layout`, `ui/surfaces`, and
`ui/overlays`. A business page assembles them; it does not restyle their visual
contract through arbitrary overrides. Introduce a variant or slot when real
consumers need a shared treatment. Native elements are appropriate for distinct
semantics such as resize handles, editor surfaces, or color swatches.

[`ComposerBanner`](../../apps/web/src/ui/surfaces/ComposerBanner.tsx) is a
current slot-based composition example. Reuse its contract where applicable;
do not infer that every new component needs slots, a context, or a provider.
Components cover states that can actually occur for their contract. Pages
compose real capability views with explicit inputs and actions.

Separate presentation, ephemeral interaction state, business projections, and
commands. Use the existing `createEnvironmentRpcCommand` entry and RPC adapters.
A local draft, open menu, or layout preference is not a second business store.

## Styles, overlays, and motion

- `ui/tokens.css` owns the `--ex-*` semantic tokens and the four themes
  (`ember` default, `grove`, `ocean`, `dark`) under `[data-exodus-shell]`. Lint
  rejects raw color literals outside it. Keep static styling with its owning
  component; runtime geometry may use inline values. The settings text-scale
  option scales the whole type-token set.
- Menus, dialogs, tooltips, and popovers use the Base UI wrappers in
  `ui/overlays`, including Portal, focus, dismissal, and keyboard behavior. Never
  hand-position an absolute menu inside a clipping container.
- Motion ownership: a component animates itself (press, disclosure); the
  composing parent animates between its children (card into view); the
  container animates spatial changes (panels, Spaces, temporary layers). All
  share the motion tokens, run under `<MotionConfig reducedMotion="user">`, and
  honor the in-app `data-ex-reduced-motion` flag.
- Mechanism order: CSS transitions and Base UI data-attribute states first;
  `motion/react` springs and `layoutId` for interruptible or gesture-driven
  continuity; native View Transitions for structural swaps where one owner can
  run them. Do not combine two transition owners on one element. Treat
  [Chromium-only or experimental techniques](../../.agents/skills/frontend-design/references/techniques.md)
  as progressive enhancements with a plain fallback.
- Settings keeps its scroll owner and Presence boundary mounted across page
  changes. The page key belongs to the animated child, which uses `PAGE_EXIT`
  before `PAGE_ENTER`; rapid selection resolves to the latest page. Floating
  details owns spatial motion at the dock or popup, while body changes fade
  using the page tokens without a second translation. Inbox deck FLIP uses the
  shared panel-enter and card-exit timing and cancels its owned native
  animations on reversal, unmount, or a live reduced-motion change.
  Production Motion consumers read
  `useExodusReducedMotion` so app, OS, and MotionConfig preferences agree.
  Chromium regressions cover Settings continuity, rapid selection, live app
  preference changes, branch-preview final geometry, and floating-body swaps.
- Motion stays interruptible, never decides whether a domain command commits,
  and never takes precedence over readability, focus, caret, or input response.
  Streaming, virtualized scrolling, and drag must not drop frames.

### Rich-content surfaces and local interaction

Rich reading cards use the current container's `--ex-canvas`, including when a
conversation or resource pane overrides the outer workspace canvas. Recessed
controls use semantic fills and selected choices mix the current accent with that
canvas. They do not retain the generic floating-surface background. Palette
changes preserve local inputs and table filters. The HTML theme bridge samples
the frame host's inherited colors and observes theme, palette, and style changes
along its ancestor chain, then updates the existing sandboxed frame.

Table filtering reports the matching row count locally. Line, area, and grouped
bar chart legends are keyboard-operable series toggles. Series identities encode
the base ID and occurrence as a tuple so duplicate names and suffix-like IDs
cannot share visibility state. Hidden series keep their original color identities
when restored, and hiding every series offers a local selection prompt.

Line, area, and grouped bar charts expose full-height pointer targets for every
horizontal-axis position. Hovering or selecting a position keeps its readout
visible, highlights matching line points, and displays each visible series' exact
value and unit. Missing values remain distinct from zero. A labeled native select
provides keyboard and touch access, disambiguates repeated labels by position,
and falls back to its selection prompt when a revision removes the selected
position. Inspection is local and does not invoke a model. These actions do not submit a form or invoke a model. Native
rich-content controls expose keyboard focus using the current focus-ring token.
Browser regressions live in `PrimitivePalette.browser.test.tsx`,
`HtmlRenderPalette.browser.test.tsx`, and `HtmlRenderSurface.browser.test.tsx`.

Structured-view creation carries Pi's tool-call ID in MCP metadata. The Host
scopes that ID to the authenticated Run and binding, so renewing MCP credentials
keeps the same invocation identity. `CommandAdmission` commits the view and a
compact typed tool receipt atomically. Matching retries return that receipt,
changed arguments conflict, and independent calls with identical arguments
create independent views. Live authorization runs inside the admission
transaction before reading a receipt, including replay. Calls without protocol
identity retain independent-create behavior. Concurrent calls within one model
response follow database commit order. Timeline item ordering remains separate.

`richViewInvocation.integration.test.ts` exercises authenticated HTTP, credential
renewal, SQLite connection/service rebuild, concurrent replay, revocation, and
rollback when receipt insertion fails. `mcpInvocation.test.ts` checks metadata
forwarding without changing model arguments. The pinned-Pi lifecycle suite wires
real admission and asserts persisted create receipts. Lost-response recovery is
modeled by discarding the first successful response. A full Host process crash,
network disconnect during response streaming, and automatic runtime retry after
such a disconnect remain NOT_VERIFIED.

The recovery integration, admission, Pi metadata, and pinned-Pi lifecycle suites
passed 22 tests. Restoring credential-scoped identity made the credential-renewal
regression fail. The integrated `pnpm check:changed --concurrency 1` passed 247
related tests plus 19 React Compiler checks. Full typecheck, lint, structure,
both Knip checks, and `pnpm build` passed. Existing lint, bundle, sourcemap, and
CommonJS `import.meta` warnings remain. Electron, real touch, and subjective
motion acceptance remain NOT_VERIFIED.

## Fonts, icons, and assets

- Fonts are bundled offline: `Inter Variable` for Latin, a subset of
  `Noto Sans SC` split into frequency slices for Chinese, `JetBrains Mono
  Variable` for code, and `LXGW WenKai Lite` loaded lazily only for quotes and
  long-form reading. Only the Latin and first Chinese slices are preloaded.
  Never place `system-ui` ahead of Inter; never force
  `-webkit-font-smoothing` on Windows. Weights are 400/500/600.
- Icons come from `@phosphor-icons/react` through `ui/icons.tsx`: `regular` for
  navigation and actions, `fill` for selected and primary send/stop, `light` for
  secondary metadata, `duotone` sparingly for Space identity. File-type icons use
  the workspace entry icons; model and Worker marks use `ui/brand/ProviderMark`.
- From `apps/web`, run `node scripts/build-neighbor-avatars.mts` with Playwright
  Chromium installed to rebuild the 24 transparent WebP headshots and half-body
  portraits. The script uses the same `paintPortrait` renderer and frame 60
  of the daily actions as the resting pose. It records optical centers in
  `avatarCatalog.ts`. Theo retains the stored ID `ren`. The 500 KiB poster
  budget and the motion assets are checked separately in `test/ui/assetBudget.test.ts`.

## Dependency baseline

Keep: `@base-ui/react`, Tailwind v4, `@pierre/{diffs,trees}`,
`@legendapp/list`, `@tiptap/*`, `@codemirror/view` (minimal language packages),
Effect atoms, `gt-react` (zh/en), `motion`,
`@phosphor-icons/react`, `react-resizable-panels`. Do not introduce
`monaco-editor`, `dockview-react`, `radix-ui`, `jotai`, `gsap`, Module
Federation, `xterm`, or a second animation, markdown, or state engine. A new
dependency for design expression needs demonstrated user benefit, a fallback,
and measured cost.

## React Compiler and long-lived views

`apps/web/vite.config.ts` enables React Compiler. Repository lint rules reject
manual `useMemo`, `useCallback`, `"use memo"`, and hookless `use*` helpers;
these are local rules, not a blanket restriction imposed by React.
[`reactCompilerCoverage.test.ts`](../../apps/web/test/reactCompilerCoverage.test.ts)
checks coverage. Keep the existing check working; do not suppress a bailout to
make a refactor pass.

Keep callbacks and async continuations bound to the correct target and request
identity. [`useStableCallback`](../../apps/web/src/ui/hooks/useStableCallback.ts)
is an existing boundary tool, not a reason to wrap every handler. Evaluate
closure retention with a profile before attributing a memory leak to it.

Measure subscription fan-out, hidden work, streaming text, long-history
virtualization, scroll anchoring, and composition input before optimizing.

## Structure guards

`scripts/ci/repository-structure-policy.json` and `oxlint-plugin-exodus`
enforce: no imports of retired ADE shells or primitives from the new frontend;
domains talk only through public manifests, components, and types; no import
cycles; `ui/**` sibling budgets; no new files in retired directories; no raw
color literals outside `ui/tokens.css`; translated copy; no manual memoization.

Anti-patterns: keying panel state by thread or reading the routed thread in a
view; a giant `switch` over panel content; the shell hard-coding a capability;
closing a view to stop work, or mounting every tab forever; mounting all slots
and returning `null`; registries built on Jotai, Module Federation, or heavy DI;
payloads in layouts; turning a conversation's presentations (timeline, floating
composer) into different conversations; shotgun edits across views and shell
for one capability; SDKs or marketplaces for components that do not exist yet.

## Performance budgets

| Budget                                             | Target                                        | Guard or reproduction                                            |
| -------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------- |
| First-screen fonts (Inter + first Chinese slice)   | ≤ 240 KB WOFF2                                | `test/ui/assetBudget.test.ts`                                    |
| All neighbor avatars (24 transparent WebP)         | ≤ 500 KB                                      | `test/ui/assetBudget.test.ts`                                    |
| First-screen JS/CSS                                | No disabled-view chunks                       | Production build manifest                                        |
| Cold start to shell visible and composer typeable  | Light, zero external network requests         | Isolated `exodus serve` production build, fresh browser contexts |
| Fast typing and Chinese IME during telemetry ticks | No long tasks; no shell or composer re-render | `test/performance/architectureBaseline.browser.test.tsx`         |
| Long virtualized timeline and segment fan-out      | 60 fps, no long tasks, cold segments idle     | `test/performance/hotspotRegressions.browser.test.tsx`           |
| Streaming while toggling overlays and panels       | No composer/top-bar re-render, no long tasks  | Same browser fixtures; real model stream is `NOT_VERIFIED`       |
| KeepAlive view switching                           | No model requests, no long tasks              | Same browser fixtures                                            |
| Theme contrast (all four themes)                   | Body ≥ 10:1, secondary ≥ 4.5:1                | Token audit across canvas, rail, surface, subtle surface         |

Run the browser fixtures with
`VITE_PERF_BASELINE_LOG=1 vp test run --project browser <files> --maxWorkers 1`.
Measurements are dated evidence for the commit they ran on; they do not
certify the current checkout.

### Long native timeline measurement

The 1,200-item fixture at baseline `e35ac43a1` reproduced 91.66 ms/frame in
headless Chromium under WSL2, Node 26.13.1 and pnpm 12.14.0. The desktop viewport
was 1440 × 900, with one active and three parked conversations, 16 segments per
conversation and 24 large history jumps. This uses the development-transformed
Vitest Browser build and local synthetic projections with no model calls.

Chromium CPU sampling attributed 979 ms to LegendList's synchronous
`measureContainerLayoutSize` → `getBoundingClientRect` path. A separate timeline
trace recorded 865 ms of layout during that sweep. The viewport now gives
LegendList separate learned height groups for message types and grouped rows,
and uses a 100 px draw distance for native rows. Room retains 250 px because
reducing its buffer broke scroll-to-top correction at both tested widths.
Variable-height measurement, read visibility, pagination and anchoring remain enabled.

Three repeated controls and three tuned runs used the same fixture, build,
viewport and Profiler/Tracing instrumentation. Host variation is visible in the
control range, so these values establish a bounded improvement in this fixture.

| Sweep metric                 | Control runs             | Tuned runs            |
| ---------------------------- | ------------------------ | --------------------- |
| Mean frame interval, ms      | 120.83 / 106.25 / 102.77 | 81.94 / 77.78 / 76.39 |
| p95 frame interval, ms       | 216.6 / 183.3 / 166.7    | 100.1 / 116.6 / 100.1 |
| Total layout time, ms        | 1,054 / 968 / 951        | 603 / 629 / 571       |
| Mounted articles after sweep | 12                       | 10                    |

The median run mean fell 26.8%. The 60 fps budget remains unmet. Viewport/row
containment and a larger global height estimate did not improve the measured
path and were discarded. These measurements do not establish production-build,
continuous wheel/touch scroll, GPU, Electron, mobile or live-model performance.
Those paths remain `NOT_VERIFIED`.

Reproduce the maintained fixture from `apps/web` with
`VITE_PERF_BASELINE_LOG=1 pnpm exec vp test run --project browser test/performance/architectureBaseline.browser.test.tsx -t '1,200-item' --maxWorkers 1 --silent false`.
The targeted case logs its own summary and checks that every sampled jump retains
mounted rows. CPU/layout figures above used temporary CDP instrumentation around
only the 24-jump sweep, removed after profiling. The timeline view suite covers
Room scrolling, anchors and variable-height updates. The broader hotspot suite
also has a Room composer hint assertion failure reproduced with unchanged
viewport settings, outside this rendering change.

## Verification

Use the existing Vitest unit and Vitest Browser projects. The browser project
uses the Playwright provider with Chromium; this does not make it an
`@playwright/test` suite. Inspect the installed runner's APIs before adding
screenshot assertions. Do not introduce another test stack for a design task.

Use `/_gallery` for isolated components, `/_gallery/specimen` for approved
full-page fixtures, and `/_gallery/lab` for design experiments; then verify the
affected integrated flow against isolated development state. Select themes,
widths, locales, and states according to impact; shared tokens or primitives
need broader coverage than a local wording change. Persist fixtures and
reproducible checks, not generated screenshots in source control.

Record the commit, fixture, environment, commands, and observed behavior. Keep
static, visual, interaction, performance, and backend evidence separate.
Missing browser or device access remains `NOT_VERIFIED`.
