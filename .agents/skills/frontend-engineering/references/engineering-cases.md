# Engineering cases

Read only cases relevant to the change. Repository contracts take precedence over
external examples; this file adds diagnostic questions, not another architecture.

## Shared controls

Production source map at `8cce9e9e3b`. Follow the consumer before changing
the shared owner. The last column identifies checks, not reproduced defects.

| Owner                                                                                                                                                     | Integration                                                                                                                                                                                                                                                                                 | Boundary to probe                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ComposerSurface](../../../../apps/web/src/ui/surfaces/ComposerSurface.tsx)                                                                               | [Composer shell](../../../../apps/web/src/domains/interaction/composer/ExodusComposerView.tsx) and [timeline veil](../../../../apps/web/src/domains/conversation/timeline/ConversationTimelineContent.tsx)                                                                                  | Scroll under a multiline draft. Check last-line clearance and opaque text.                                                                               |
| [ComposerBanner](../../../../apps/web/src/ui/surfaces/ComposerBanner.tsx)                                                                                 | [Fork](../../../../apps/web/src/domains/conversation/fork/ForkHeaderBar.tsx), [paused Room](../../../../apps/web/src/domains/interaction/composer/queued-send/RoomPausedSend.tsx), [queue](../../../../apps/web/src/domains/interaction/queue/QueuedItemsDrawer.tsx)                        | Share layout slots. Verify recipient actions and queue recovery remain distinct.                                                                         |
| [Button](../../../../apps/web/src/ui/primitives/button.tsx)                                                                                               | [Context meter compact action](../../../../apps/web/src/domains/interaction/composer/ComposerFooter.tsx), [approval](../../../../apps/web/src/domains/interaction/approval/ApprovalPrompt.tsx), [send recovery](../../../../apps/web/src/domains/interaction/send/ComposerSendRecovery.tsx) | Send uses a native button and Stop a domain control. Check both Stop placements, denial and unknown sends.                                               |
| [Popover](../../../../apps/web/src/ui/overlays/popover.tsx)                                                                                               | [Branch history](../../../../apps/web/src/domains/conversation/history/ConversationBranchHistory.tsx) and [model and mention controls](../../../../apps/web/src/domains/interaction/composer/ComposerControls.tsx)                                                                          | Inspect portal clipping, focus return and editor caret separately.                                                                                       |
| [Select](../../../../apps/web/src/ui/primitives/select.tsx) and [effort slider](../../../../apps/web/src/ui/motion/ReasoningEffortSlider.tsx)             | [Voice engine](../../../../apps/web/src/domains/interaction/voice/voiceSettings.tsx) uses Select. Model search composes Popover, input and slider.                                                                                                                                          | Test arrow keys, search cancellation and committed selection separately.                                                                                 |
| [Icon roles](../../../../apps/web/src/ui/icons.tsx) and [ProviderMark](../../../../apps/web/src/ui/brand/ProviderMark.tsx)                                | ComposerControls renders provider identity alongside action icons.                                                                                                                                                                                                                          | Verify accessible names with a mark and hidden label, then fallback text without a mark.                                                                 |
| [RevealDisclosure](../../../../apps/web/src/ui/motion/RevealDisclosure.tsx) and [ActivityShimmer](../../../../apps/web/src/ui/motion/ActivityShimmer.tsx) | [Tool trace](../../../../apps/web/src/domains/conversation/trace/ConversationToolTrace.tsx) uses both. [Delivery strip](../../../../apps/web/src/domains/conversation/room/RoomDeliveryStrip.tsx) reuses disclosure.                                                                        | Check focus on close, idle paint and [virtual viewport](../../../../apps/web/src/domains/conversation/timeline/viewport/TimelineViewport.tsx) anchoring. |

## Open Vetta source study

Pinned to `3a8af188c20f1a925386b689ae741db319c6b97e`. These are source observations
and transfer questions. No hands-on comparison or Exodus speedup is implied.

- **Slow opening.** [Async guidance](https://github.com/openvetta/open-vetta/blob/3a8af188c20f1a925386b689ae741db319c6b97e/apps/desktop/docs/ui-first-async-work.md#L7-L51)
  separates a visible shell from usable capability. Let a valid target show
  its draft while optional history loads. Identity, permission and recovery
  preconditions still gate protected content and actions. Measure intent to
  visible paint and to readiness separately. Fail preparation and switch
  targets during it. Check draft survival, stale results and zero model wake.
- **Toolbar oscillation.** [Row](https://github.com/openvetta/open-vetta/blob/3a8af188c20f1a925386b689ae741db319c6b97e/packages/theme-ui/src/chat/ComposerActionRowView.tsx#L301-L338)
  declares full width independently of visible count and observes allocated
  width. Zero means unmeasured. [Fit](https://github.com/openvetta/open-vetta/blob/3a8af188c20f1a925386b689ae741db319c6b97e/packages/theme-ui/src/chat/composer-action-fit.ts#L6-L20)
  budgets gaps and reserves the tray only on overflow, moving a suffix.
  [Exodus CSS](../../../../apps/web/src/domains/interaction/composer/composer.css) wraps and shortens labels. Variable-width model names,
  effort and Stop modes invalidate a fixed slot count. If clipping is observed,
  compare measured groups with stable ordering. Keep Stop reachable. Sweep
  both ways across each boundary, including parked return and focus in overflow.
- **Expensive tool rows.** [Content](https://github.com/openvetta/open-vetta/blob/3a8af188c20f1a925386b689ae741db319c6b97e/packages/theme-ui/src/chat/ToolCallBlockView.tsx#L161-L173)
  separates export mounting from user expansion. [CollapsePanel](https://github.com/openvetta/open-vetta/blob/3a8af188c20f1a925386b689ae741db319c6b97e/packages/theme-ui/src/shared/CollapsePanel.tsx#L51-L125)
  mounts on demand, transitions grid rows, hides then schedules bounded idle
  disposal. Reopening cancels pending disposal. CSS still changes layout and
  its reduced-motion rule does not cancel the timer. Exodus disclosure animates
  height with Motion. Trace list measurements, anchor drift and unmount commits
  before changing it. Reverse during close and idle delay. Hidden controls must
  lose focusability immediately. Never defer permission or subscription cleanup.
- **Idle animation cost.** [Design notes](https://github.com/openvetta/open-vetta/blob/3a8af188c20f1a925386b689ae741db319c6b97e/apps/desktop/DESIGN.md#L166-L175)
  describe a translucent macOS host. [Registry](https://github.com/openvetta/open-vetta/blob/3a8af188c20f1a925386b689ae741db319c6b97e/apps/desktop/src/renderer/shared/lib/live-animations.ts#L85-L144)
  aligns stepped animations to document time and removes them on class or DOM
  changes. It checks reduction at installation. [Tool status](https://github.com/openvetta/open-vetta/blob/3a8af188c20f1a925386b689ae741db319c6b97e/packages/theme-ui/src/chat/ToolCallBlockView.tsx#L114-L129)
  also uses a spinner, so the policy alone cannot establish universal coverage.
  Compare [Exodus loops](../../../../apps/web/src/ui/motion/motion.css) against static labels under
  identical streams. Trace idle paint, CPU and dropped frames with multiple
  indicators, parked views and live preference changes before considering
  coordination. Avoid importing a global observer or upstream cost figures.
- **Rigid cards.** [Composition guide](https://github.com/openvetta/open-vetta/blob/3a8af188c20f1a925386b689ae741db319c6b97e/apps/desktop/docs/composable-ui-components.md#L165-L226)
  separates behavior, layout, visual parts and domain wiring. The
  [trigger](https://github.com/openvetta/open-vetta/blob/3a8af188c20f1a925386b689ae741db319c6b97e/packages/theme-ui/src/chat/ToolCallBlockView.tsx#L91-L111) respects cancelled clicks
  and reads expansion from its root. Exercise two real banner consumers with
  different actions. Check one focusable host, forwarded ref, accessible state
  and single activation. Retain Base UI composition and client-runtime authority.

## Component and state ownership

Before extracting a component, identify who owns its data, command, lifetime, and
presentation. For a companion card reused in a pane, both mounts should consume
the same projection and command authority while retaining appropriate local focus
and disclosure state. A Context adapter may expose that authority; it must not
subscribe broadly and redistribute copied business state.

Prefer a small number of meaningful slots or variants over a flag for every caller.
Avoid an abstraction that merely forwards all props or requires a new provider for
each small component. Check an actual second use before designing an extension API.

Read existing consumers before changing a callback to always see the latest state.
An action started for conversation A must not resume against B after an `await`.
Capture required command identity at invocation; use current state only where the
interaction contract calls for it.

## Retained views and subscriptions

Use the existing `KeepAliveViewHost` and view registry as implementation references.
For changed lifecycle behavior, select applicable scenarios:

- Move one resource between the activity area, resource pane, and temporary view;
  verify a single stable identity and preserved editor or scroll state.
- Park a focused view, switch Spaces, and return; verify sensible focus restoration
  and no keyboard access or read-cursor updates in inert content.
- Cross the narrow-layout boundary during resize; verify portal movement precedes
  outlet disposal and restored content has measurable dimensions.
- Disable, re-enable, or remove a capability; verify its view-owned subscriptions,
  listeners, observers, and retained entries follow the documented lifetime.
- Continue background work while its view is closed; verify reopening renders the
  same authoritative progress without restarting execution.

Do not generalize one scenario's required retention to every component. Inspect
what remains subscribed or retained after repeated transitions, not just the
first successful return.

## Real slow paths

| Observed problem                   | Useful evidence                                                                              |
| ---------------------------------- | -------------------------------------------------------------------------------------------- |
| Typing stalls during streaming     | Input latency and main-thread trace with an active stream and realistic history              |
| History jumps or scrolling hitches | Real virtualized viewport, variable-height content, anchor changes, and frame trace          |
| Pane resize becomes sticky         | Pointer and keyboard resize, layout/paint trace, and active layout animation                 |
| Reopening views grows memory       | Repeated lifecycle sequence, retained nodes/listeners, and comparable heap observations      |
| Startup appears slow               | Time until the composer accepts input, full dependency transfer, and lazy capability loading |

State dataset size, build mode, platform, and measured interval. Use repeated
observations when noise can change the conclusion. Compare equivalent runs; report
uncertain measurements as uncertain. Apply current budget definitions from
[web-ui.md](../../../../docs/internals/web-ui.md#performance-budgets), not copied
upstream targets.

## Contract-driven fixtures

Prefer the isolated application and API. Use props or optional fixtures for focused stress.
Use long Chinese and English names, paths, mixed content, and realistic collection
sizes. Exercise null, missing, partial, or denied states only where the schema and
product contract allow them. Do not use CSS-only DOM edits to claim real behavior.

A successful render with mocked data does not prove command authorization,
idempotency, persistence, or zero model wake-up. Select a real boundary check when
the change affects one of those claims.

## Source methods

These are original project-specific adaptations, not vendored upstream skills.

- [Vercel composition patterns](https://github.com/vercel-labs/agent-skills/blob/5a37a6329fbad3666c3207392a6a7c0110e92efb/skills/composition-patterns/SKILL.md): explicit composition and state interfaces; avoid introducing another store.
- [Emil animation performance](https://github.com/emilkowalski/skills/blob/cdc447ac47ade70daa931b5134a56f9ba0b26e95/skills/animation-performance/SKILL.md): inspect real rendering cost before choosing an optimization.
- [Emil break-ui](https://github.com/emilkowalski/skills/blob/cdc447ac47ade70daa931b5134a56f9ba0b26e95/skills/break-ui/SKILL.md): use adversarial but valid content at an actual data boundary.
