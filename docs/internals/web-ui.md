# Web UI

## Owners and references

The current frontend lives in `apps/web/src/{ui,shell,space,gallery,domains}`.
The old T3 page shell was retired in F1i; do not recreate `components/ui`,
`ChatView`, `ChatComposer`, or the old global `index.css`.

| Concern                                                        | Authority                                                                                                        |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Product behavior, identity, permission, no-wake browsing       | [product decisions](../../.do-it/specs/product.md), [conversation contract](../../.do-it/specs/conversations.md) |
| Space, view lifecycle, resource references, interaction target | [space architecture](../../.do-it/ui-ux/space-architecture.md)                                                   |
| Approved visual direction, themes, typography, motion          | [DESIGN.md](../../.do-it/ui-ux/DESIGN.md)                                                                        |
| Primitives, tokens, overlays, reusable motion                  | [ui](../../apps/web/src/ui)                                                                                      |
| Business projections and commands                              | [client-runtime](../../packages/client-runtime/src)                                                              |
| Quality gates and baseline history                             | [handbook](../handbook/README.md)                                                                                |

Use `frontend-engineering` for implementation and cleanup, `frontend-design`
for design work, and `frontend-review` for frontend-specific review. Generic
engineering and review methods remain in do-it. These skills reference the
contracts above instead of copying another design system into their text.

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
commands. `client-runtime` remains the single client business authority. Use
the existing `createEnvironmentRpcCommand` entry and RPC adapters. A local
draft, open menu, or layout preference is not a second business store.

## Styles, overlays, and motion

`ui/tokens.css` owns the `--ex-*` semantic tokens and approved themes. Keep
static styling with its owning component; runtime-computed geometry may use
inline values. Keep CSS for generated content, shared motion, theme variables,
and platform integration near their owner. Do not revive retired global CSS.

Use Base UI wrappers in `ui/overlays` for menus, dialogs, tooltips, and popovers,
including their Portal, focus, dismissal, and keyboard behavior. Test nested
panels and overflow clipping. A screenshot does not verify focus return.

Use `ui/motion` and existing motion tokens. Motion must remain interruptible,
respect reduced motion, and never determine whether a domain command commits.
Readability, focus, caret, and input response take precedence over animation.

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

Space keep-alive and incremental projection infrastructure already exist.
Measure subscription fan-out, hidden work, streaming text, long-history
virtualization, scroll anchoring, and composition input before optimizing.
Disabled views must load no view code or subscriptions (D33); a hidden retained
view has a different lifecycle. Closing a view must not stop background work.

## Verification

Use the existing Vitest unit and Vitest Browser projects. The browser project
uses the Playwright provider with Chromium; this does not make it an
`@playwright/test` suite. Inspect the installed runner's APIs before adding
screenshot assertions. Do not introduce another test stack for a design task.

Use `/_gallery` for isolated components and approved page fixtures, then verify
the affected integrated flow against isolated development state. Select
themes, widths, locales, and states according to impact; shared tokens or
primitives need broader coverage than a local wording change. Persist fixtures
and reproducible checks, not generated screenshots in source control.

Record the commit, fixture, environment, commands, and observed behavior. Keep
static, visual, interaction, performance, and backend evidence separate. The
historical measurements in `DESIGN.md` are dated evidence; they do not certify
the current checkout. Missing browser/device access remains `NOT_VERIFIED`.
