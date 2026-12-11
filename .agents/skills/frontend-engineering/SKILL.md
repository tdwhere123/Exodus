---
name: frontend-engineering
description: Improve Exodus frontend implementation while preserving approved behavior. Use for frontend bug diagnosis, component or hook refactoring, client-runtime wiring, view lifecycle changes, rendering performance, frontend dependency evaluation, and engineering quality passes before page polish.
---

# Frontend engineering

Add Exodus-specific checks to the applicable do-it workflow. Keep do-it responsible
for general research, task execution, code quality, and review coordination.

## Read the current contract

- Start with [AGENTS.md](../../../AGENTS.md) and the assigned plan or issue.
- Use the [frontend architecture](../../../docs/internals/web-ui.md) for layers,
  state ownership, view lifecycle, motion ownership, dependencies, and budgets.
- Read [DESIGN.md](../../../.do-it/ui-ux/DESIGN.md) when changing primitives,
  tokens, layout, or interaction; its §3 contracts bind implementation. Read only
  relevant product specs from the [document map](../../../.do-it/README.md).
- Follow the current [verification gates](../../../docs/handbook/README.md).
  Read [engineering cases](references/engineering-cases.md) when changing
  composition, subscriptions, retained views, or a measured slow path.

Confirm these references against the current checkout. Report material document
drift; do not resurrect a retired shell because an old example still names it.
Treat diagnosis as inspection unless implementation is already authorized.

## Keep responsibilities explicit

| Boundary                           | Responsibility                                                    |
| ---------------------------------- | ----------------------------------------------------------------- |
| `apps/web/src/ui/`                 | Shared semantic tokens, controls, overlays, and motion primitives |
| `apps/web/src/domains/`            | Capability components, presentation, and domain wiring            |
| `apps/web/src/shell/` and `space/` | Composition, view placement, and workspace interaction            |
| `packages/client-runtime/`         | Canonical client business projections and selectors               |
| Existing RPC command boundary      | Validated commands through `createEnvironmentRpcCommand`          |

Give reusable components explicit data and event contracts. Keep route and shell
adapters thin. Extract at a real ownership boundary; a large cohesive table is
not defective merely because it crosses a line budget.

Use explicit variants or slots when combinations of booleans obscure a component's
valid states. Add context only for a concrete composition need; expose an existing
owner's state and actions rather than creating another business store.

## Preserve one state authority

- Consume business state from `client-runtime`; do not synchronize a second copy
  into component state, a Context provider, URL parameters, or a module store.
- Keep ephemeral interaction state local. Reuse existing layout and draft owners
  for persistent UI state; drafts remain keyed by target conversation, independent
  of where the composer mounts. Layout stores references, not business payloads.
- Keep resource viewing, Space selection, conversation target, and project selection
  separate. Moving a view must not silently redirect a command or its working directory.
- Use the existing command entry. Keep raw RPC clients inside their designated
  transport boundary; UI handlers do not reproduce permissions, retries, or finality.
- Preserve distinct backend states, including unknown, partial, failed, and valid-empty.
  A local spinner, optimistic row, or animation callback cannot establish completion.

## Preserve lifecycle behavior

Retain the existing `identityKey` and window-level KeepAlive portal controller.
Preserve lazy loading, inert parking, and scroll restoration after the destination
becomes measurable. Do not replace this with a second cache or remount workaround.

Separate visibility, component enablement, and business execution. A parked view
must not steal focus, advance a read cursor, or run unnecessary visual work. A
disabled capability must not load or subscribe. Closing a view does not cancel
runtime work; do not keep every possible tab mounted to avoid handling lifecycle.

For affected flows, preserve draft text and attachments, editor selection, focus,
scroll anchors, subscription cleanup, and behavior across pane moves and narrow
layouts. Use the existing view registry; do not scatter capability checks across
the shell or introduce a speculative plugin system.

## Respect the rendering baseline

Use React Compiler-compatible components and hooks. Follow repository rules on
`useMemo`, `useCallback`, hookless `use*` helpers, and compiler bailouts. Do not add
manual memoization or compiler directives to hide an ownership or ordering problem.
Use the documented stable callback boundary only where its semantics are needed;
an asynchronous action must still address the target it was started for.

Retain incremental subscriptions, virtualized lists, pagination, and lazy capability
loading. Extend current `ui/` primitives and Base UI behavior before inventing a
new control, focus manager, or popup layer. Preserve `gt-react` copy handling and
the approved offline fonts, themes, and tokens.

Apply external React guidance only after checking this stack. Next.js server
components, server caching, and a new UI SDK are not automatic migration targets.

## Carry a design into production

When implementing a direction chosen through frontend-design, change the owning
token, motion token, or `ui/` primitive and update its consumers instead of
restyling locally. Choose the motion mechanism by the order in
[web-ui.md](../../../docs/internals/web-ui.md#styles-overlays-and-motion), with one
transition owner per element. A Chromium-only or experimental technique must pass
the [adoption gate](../frontend-design/references/techniques.md#adoption-gate):
lab evidence of benefit, a plain fallback, measured cost on the real flow, and no
second engine. Production code never imports `gallery/lab`; delete the experiment
once its decision ships.

## Optimize a demonstrated cost

Describe the slow user action and reproduce it with realistic data. Measure the
relevant cost before and after under the same build, viewport, fixture, and device
conditions. Separate projection computation, React commits, layout/paint, startup,
and retained memory; optimize the owner of the measured cost.

Use stream updates with long history, pane resize, view switching, or repeated
open/close cycles when those expose the problem. A selector microbenchmark does
not prove scroll smoothness. A small bootstrap chunk does not equal total startup
transfer. Do not add blanket `will-change` or claim cheap animation without a trace.

## Complete and verify the replacement

Update affected consumers and remove superseded implementations, exports, fixtures,
and obsolete tests within the authorized slice. Keep a temporary adapter only with
a named consumer, the same authority, and a concrete removal condition. Preserve
unrelated changes and existing behavior unless the task explicitly changes it.

Choose checks for the changed risk and honor repository gates. Exercise behavior
at its real boundary where mocks cannot establish it. Use
[test-exodus-app](../test-exodus-app/SKILL.md) for isolated web or desktop runs and
[test-exodus-mobile](../test-exodus-mobile/SKILL.md) for applicable native behavior.
Keep existing isolation rules, including zero paid model calls.

Report the ownership change, preserved behavior, removed paths, actual commands
and outcomes, and remaining `NOT_VERIFIED` seams. Use frontend-design for unresolved
product presentation choices and frontend-review for the corresponding review.
