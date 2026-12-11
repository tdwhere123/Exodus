# Engineering cases

Read only cases relevant to the change. Repository contracts take precedence over
external examples; this file adds diagnostic questions, not another architecture.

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

Drive stress through component props, gallery fixtures, or the isolated API boundary.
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
