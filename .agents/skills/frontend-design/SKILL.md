---
name: frontend-design
description: Diagnose, refine, explore, and implement Exodus page and component design. Use for information hierarchy, full-page composition, visual polish, authentic content, interaction and motion design, comparing design directions, or applying an approved design to the existing frontend.
---

# Frontend design

Design for repeated use of a personal workspace with persistent Bots. Apply this
skill alongside do-it's task workflow and frontend-engineering when implementation
changes component ownership, state wiring, or lifecycle.

## Read the design authority

Read [AGENTS.md](../../../AGENTS.md), the assigned task, and relevant sections of
[DESIGN.md](../../../.do-it/ui-ux/DESIGN.md). Use the
[UI constraints](../../../.do-it/ui-ux/README.md),
[space architecture](../../../.do-it/ui-ux/space-architecture.md), and
[product document map](../../../.do-it/README.md) for behavior and placement.

Read [design methods](references/design-methods.md) when choosing references,
comparing alternatives, interpreting feedback, or designing motion. Keep approved
tokens, themes, fonts, icons, and brand assets as implementation constraints.
External taste rules do not overrule them.

## Determine the work mode

| Mode      | Work product and boundary                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------- |
| Diagnose  | Inspect actual pages and explain observable problems; do not change production code on a diagnosis-only request     |
| Refine    | Improve hierarchy, spacing, copy, states, and interactions within the approved identity and authorized scope        |
| Explore   | Compare meaningful alternatives within the requested design scope; keep candidates separate from approved contracts |
| Implement | Carry the selected direction through components, page composition, and applicable verification                      |

Infer the mode from the user's request and existing decisions. A request to polish
a panel normally means refinement. A request to explore a new direction permits
exploration of that scope, not a silent rewrite of unrelated themes or product rules.
Reuse existing authorization; ask only when a remaining choice changes the approved
boundary and cannot be resolved from the task.

## Frame the design decision

State briefly who is acting, what they need to understand or do, what real content
must fit, and what improvement would count as success. Put this in the existing
task when useful; do not create a separate brief or design system for every change.

Identify the surface's purpose. Operational controls need predictability and fast
feedback; conversation and documents need readable rhythm; identity elements may
carry personality. Do not apply landing-page composition to every surface.

Inspect the complete window and the transition into and out of the affected view.
Decide information order, action placement, density, and progressive disclosure
before refining small decoration. Keep common actions discoverable and stable;
reducing visual noise must not hide the next step or make text unreadable.

## Work with real product content

Use representative Chinese and English copy, realistic Bot and Room identities,
long paths and messages, and relevant execution states. State labels and attention
cues must reflect authoritative product semantics. Do not fabricate activity,
collapse all presence into busy/idle, or imply completion from partial output.

Keep Space, conversation target, and project context legible without conflating
them. Resource browsing must not appear to switch the conversation target. Surface
only implementation details that help the user make a meaningful decision.

Compose existing primitives into a complete page before judging isolated components.
Reuse `apps/web/src/ui/`, semantic tokens, Base UI overlays, and the existing
`apps/web/src/gallery/` when appropriate. Keep candidates out of normal production
navigation and avoid building a second preview app or theme editor.

## Compare alternatives only when they answer a question

Name the decision axis: for example information density, action visibility, spatial
grouping, or disclosure depth. Keep content, viewport, and state equivalent across
alternatives. Show full-size views and permit direct comparison in the existing
preview surface; tiny mosaics cannot establish reading comfort.

Use as many alternatives as the unresolved decision needs. A small correction may
need one candidate; a structural choice may need several distinct hypotheses.
Changing only colors does not explore information architecture. Do not force a
fixed option count, iteration count, model assignment, or voting ritual.

Explain each option's effect on the user's task and its meaningful tradeoff. Separate
observations from taste and uncertain hypotheses. Borrow a reference's reasoning,
not its palette or a control whose behavior belongs to a different product model.

## Converge after selection

Apply the selected direction consistently across relevant components and page states.
Remove superseded candidate code and fixtures within scope; retain a useful comparison
only when it has a named purpose. Do not merge every option's distinctive feature.

Record an explicit user choice with its source, scope, and reason in the existing
plan. Promote a lasting approved rule into the relevant DESIGN section when the
task includes that update. Keep a local preference local until it is confirmed as
broader guidance; do not invent a permanent taste profile or scan unrelated history.

## Make motion support interaction

Give each animation a purpose: feedback, spatial continuity, or state explanation.
Use the existing motion tokens and ownership layers. Frequent actions must respond
immediately; a transition must not delay typing, selection, scrolling, or a command.

Allow interruption, reversal, cancellation, and rapid target changes. Keep semantics
independent of animation completion callbacks. Running indicators must track real
activity and stop on the relevant terminal state. Respect reduced motion with a
usable immediate outcome, not merely a slower animation.

## Verify the designed experience

Render with the real primitives and applicable fixtures. Inspect the whole-page
hierarchy plus affected details at relevant widths, text scales, themes, and states.
Choose coverage from the change's reach; a shared token needs broader review than
one label. Do not impose every state on an atom that has no such contract.

Use [test-exodus-app](../test-exodus-app/SKILL.md) for isolated browser or desktop
verification and [test-exodus-mobile](../test-exodus-mobile/SKILL.md) when native
behavior is affected. Exercise relevant keyboard, focus, IME, pointer, scroll, and
motion behavior; screenshots alone cannot establish those claims.

Report the resulting design decision, its task-level benefit, actual evidence, and
remaining choices or `NOT_VERIFIED` behavior. Use frontend-review for an assessment;
do not describe unrendered code or a candidate as an approved finished design.
