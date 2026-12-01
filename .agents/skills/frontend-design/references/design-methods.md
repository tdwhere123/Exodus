# Design methods

Use these methods selectively. Keep the approved Exodus design contract and the
current task as authority; references supply questions and examples.

## Turn a reference into a testable decision

Record the relevant source and the behavior observed. Explain why it helps that
product, which Exodus task has the same need, and what differs. Form a candidate
that can be compared with current behavior using the same content.

For example, a command launcher's contextual action bar may improve shortcut
discovery in a resource view. It does not imply that a persistent conversation
workspace should disappear after each action or hide all primary controls.

| Primary reference                                                                            | Useful method                                                                                | Adaptation boundary                                                                            |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [Linear design refresh, March 2026](https://linear.app/now/behind-the-latest-design-refresh) | Reduce competing chrome, strengthen hierarchy, and compare changes in the actual application | Preserve readable secondary text and Exodus's approved identity                                |
| [Linear redesign, March 2024](https://linear.app/now/how-we-redesigned-the-linear-ui)        | Evaluate complete views and states, not isolated polished components                         | Keep unrelated navigation and behavior changes out of a visual refinement                      |
| [Things features](https://culturedcode.com/things/features/)                                 | Expose detail when useful and make repeated input efficient                                  | A task list's completion model does not describe Bots, Workers, permissions, or deliveries     |
| [Raycast fresh look and feel](https://www.raycast.com/blog/a-fresh-look-and-feel)            | Make contextual actions and keyboard shortcuts discoverable                                  | Persistent content and cross-platform desktop behavior need their own treatment                |
| [Rauno interaction design](https://rauno.me/craft/interaction-design)                        | Match timing and continuity to physical and perceptual expectations                          | Do not transplant touch gestures or delay semantic commits without a matching interaction need |

Do not claim a current hands-on product evaluation from reading an article. Record
the actual page, version, or screenshot context when comparing visual references.

## Compare a meaningful axis

For an inbox refinement, hold the same pending requests and history constant.
Compare whether grouping by needed action or by responsible Bot helps the approved
task. Preserve the actual request semantics and existing attention priorities.
Observe what the user notices first and how many steps the common action requires.

For a long conversation, compare reading width and disclosure placement with the
same mixed Chinese/English messages, tool output, and scroll position. Do not make
one variant appear better by giving it shorter copy or an empty timeline.

Keep differences legible at full size. A side-by-side comparison may work for small
components; switch equivalent full-window variants for large layouts. Use existing
gallery infrastructure. Preserve the user's current selected variant during review.

## Read a complete composition

Check whether the primary content remains the visual anchor, the next action can
be found, and secondary controls stay available without dominating. Inspect spacing
rhythm, text wrapping, meaningful alignment, and the relationship between active
and inactive regions. Judge color, borders, and motion by their function.

Use real edge content at the data boundary. Choose relevant short/long text, one/many
items, permitted missing data, and active/error states. Render meaningful empty
copy only when the contract actually admits an empty state.

## Motion decision

| Situation                                 | Question to answer                                                                 |
| ----------------------------------------- | ---------------------------------------------------------------------------------- |
| Frequent shortcut or repeated click       | Does feedback register immediately without waiting for decoration?                 |
| Disclosure, pane move, or view transition | Can the user track the spatial change and reverse it midway?                       |
| Streaming and background work             | Does the indicator represent current activity without obscuring reading?           |
| Cancellation or target switch             | Does animation stop cleanly without submitting, reviving, or misdirecting work?    |
| Reduced motion                            | Is the same state and action available without displacement or required animation? |

Use the established tokens instead of copying reference timings. Check rapid
repetition and teardown as well as the pleasant first run. Profile expensive motion
in context; `transform` and `opacity` are not a universal performance guarantee.

## Capture scoped preference

Record only an explicit choice or correction: the affected surface, the user's
statement or selected option, the reason if given, and the scope of application.
For example, a request for denser metadata rows does not authorize denser message
text everywhere. Keep an inferred preference tentative and avoid duplicate memory
files. Use the plan for local decisions and DESIGN.md for approved lasting rules.

## Source methods

The guidance above is original adaptation, not a copy of upstream skill text.

- [Emil prototype](https://github.com/emilkowalski/skills/blob/cdc447ac47ade70daa931b5134a56f9ba0b26e95/skills/prototype/SKILL.md) and [learn-taste](https://github.com/emilkowalski/skills/blob/cdc447ac47ade70daa931b5134a56f9ba0b26e95/skills/learn-taste/SKILL.md): comparable alternatives and explicit feedback, bounded to this task.
- [Impeccable](https://github.com/pbakaus/impeccable/blob/d0a9235405a0e7878f6dc674679806d580fd5d8e/.agents/skills/impeccable/SKILL.md): surface purpose and refinement versus redesign; no additional CLI or contract store.
- [Anthropic frontend-design](https://github.com/anthropics/skills/blob/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills/frontend-design/SKILL.md): deliberate composition and authentic content; retain approved Exodus themes and fonts.
