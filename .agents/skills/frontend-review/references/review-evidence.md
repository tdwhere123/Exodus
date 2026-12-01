# Review evidence

Choose checks from the changed contract. This is a scenario menu, not a mandatory
matrix. Use repository gates and do-it's reporting conventions.

## Match claims to evidence

| Claim                                             | Sufficient direction of evidence                                                        | Insufficient alone                                     |
| ------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| A menu supports keyboard and correct focus return | Exercise the real trigger, items, dismissal, and originating focus                      | A screenshot or an ARIA attribute list                 |
| Moving a view preserves work                      | Exercise real pane/Space transitions with a draft or scroll anchor and observe identity | A fixture that starts already in the destination       |
| Browsing never wakes a model                      | Observe the affected action's request or runtime boundary in an isolated run            | No visible spinner                                     |
| A disabled view does not subscribe                | Inspect the owner and observe disabled lifecycle behavior                               | Returning `null` after a hook subscribed               |
| Terminal status is truthful                       | Trace projection meaning and exercise the relevant authoritative transition             | A green icon, animation end, or mocked completed prop  |
| Long-history interaction is smooth                | Measure the real virtualized flow with representative content                           | Fast projection computation alone                      |
| A layout meets the approved visual direction      | Inspect a matched rendered page and relevant details                                    | JSX, a detached atom, or unmatched before/after images |

## Select high-value scenarios

For composer changes, use Chinese IME composition followed by Enter, ordinary send,
rapid target switching, preserved drafts, and an actual pending result as applicable.
Distinguish a keyboard activation from the editor's own editing shortcuts.

For overlay changes, check visible focus, dismissal, return focus, nested overlays,
scroll containment, and clipping in the real container. Verify existing Base UI
behavior before recommending custom keyboard handlers.

For timeline changes, combine variable-height text, code or rich content, streaming,
history pagination, and jump-to-latest where supported. Verify anchors and read
cursor behavior instead of judging only the newest short message.

For Space or pane changes, move a retained resource, cross the narrow layout
boundary, reverse an active transition, and reopen a parked view as relevant.
Check hidden content is inert, the interaction target remains correct, and runtime
work continues independently of view placement.

For attention changes, compare the actual states involved: a request waiting on the
user, formal unread messages, background activity, failure, and new results are not
interchangeable. Follow the canonical product priority, not a generic badge pattern.

## Describe a finding precisely

A useful finding names the affected surface or source location, its trigger, the
observed or inferred behavior, the expected contract, user impact, and evidence.
Recommend a focused correction direction; do not expand the review into an
unrequested redesign.

For example, an IME defect would need evidence that Enter commits text and also
sends a message during composition. A small text label that feels visually heavy
is a suggestion unless it violates an approved hierarchy or creates a demonstrated
reading problem. A missing live run is `NOT_VERIFIED`, not a reproduced defect.

Use existing severity conventions. Keep author claims, reviewer observations,
source-based inferences, and measurements distinct. A required acceptance check
cannot be marked passed from a plausible implementation alone.

## Record conditions without building another system

For rendered evidence, record the route or gallery case, content/fixture, viewport,
theme, text scale when material, and relevant application revision. For performance,
also record build mode, platform, dataset, measurement method, and interval.
Preserve only artifacts needed to establish the claim in the existing task workflow.

Do not place credentials, personal data, or a one-time pairing token in captures.
Do not modify fixtures in a live user profile to make a review convenient.

## Source methods

These are original adaptations of primary sources, not imported skill commands.

- [Vercel web interface guidelines](https://github.com/vercel-labs/agent-skills/blob/5a37a6329fbad3666c3207392a6a7c0110e92efb/skills/web-design-guidelines/references/command.md): inspect interaction, content, and accessibility details; use pinned rules selectively.
- [Impeccable critique rubric](https://github.com/pbakaus/impeccable/blob/d0a9235405a0e7878f6dc674679806d580fd5d8e/.agents/skills/impeccable/reference/critique-rubric.md): judge the surface's actual purpose and visible hierarchy.
- [Emil break-ui](https://github.com/emilkowalski/skills/blob/cdc447ac47ade70daa931b5134a56f9ba0b26e95/skills/break-ui/SKILL.md): challenge real rendering with valid difficult data, not cosmetic DOM edits.
