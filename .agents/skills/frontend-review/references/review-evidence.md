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

Start with the affected [consumer and its shared owner](../../frontend-engineering/references/engineering-cases.md#shared-controls).
Prioritize loss of control or input, then reading continuity and sustained cost.

1. **Send and stop.** Compose Chinese, confirm the IME selection, then send.
   Switch targets during a delayed receipt. Verify one intended command, the
   correct draft and distinct pending, failed and unknown states. Never retry
   solely because a receipt is missing.
2. **Narrow controls.** Use a long model name, attachments and active Stop.
   Resize both ways with the picker open. Check pointer targets, keyboard
   traversal, nested Escape, focus return, clipping and access to each action.
   Dismiss by clicking outside, then reopen and scroll to the popup boundary.
   Check that scrolling stays inside and focus remains visible. Exercise
   keyboard and pointer resizing where supported. Inspect existing Base UI
   behavior before proposing custom event handlers.
3. **Long timeline.** Scroll back while streaming mixed prose and code.
   Reverse a heavy tool disclosure, paginate, then return to latest. Record
   the same visible line, cursor changes, focus, list measurements and paint.
   Repeat with reduced motion and after parking.
4. **Shared style.** Compare the same scene in 青瓷, 暖纸 and 夜航 at default
   and changed type settings. Inspect actual ink contrast on reading, raised
   and portal surfaces, plus forced colors. Keep zoom fixed within each pair.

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
