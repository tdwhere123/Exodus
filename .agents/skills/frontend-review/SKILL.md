---
name: frontend-review
description: Review Exodus frontend changes with separate code, visual, interaction, and runtime evidence, and judge from real renders whether the experience actually improved. Use for frontend PR or diff review, component and page acceptance, design acceptance against DESIGN.md, accessibility checks, or verification of performance and lifecycle claims.
---

# Frontend review

Add frontend evidence to do-it's review workflow. Preserve the existing severity,
assignment, and approval conventions. A review request authorizes inspection and
findings; implement fixes only when that work is already authorized.

## Establish the review boundary

Read the task, the exact diff or current implementation, and
[AGENTS.md](../../../AGENTS.md). Identify affected consumers and mount sites.
Compare with [DESIGN.md](../../../.do-it/ui-ux/DESIGN.md), relevant specs from
the [document map](../../../.do-it/README.md), and the
[frontend architecture](../../../docs/internals/web-ui.md).

Use the current [verification gates](../../../docs/handbook/README.md).
Read [review evidence](references/review-evidence.md) to choose a focused set of
scenarios or to assess a claim supported only by screenshots, mocks, or benchmarks.
Treat old screenshots as comparison evidence, not automatic design authority.

## Keep evidence types separate

| Evidence    | What it can establish                                                                                    |
| ----------- | -------------------------------------------------------------------------------------------------------- |
| Static      | Ownership, call paths, data contracts, compiler rules, and plausible failure mechanisms                  |
| Visual      | Actual rendered hierarchy, density, typography, clipping, and contract appearance at captured conditions |
| Interaction | Keyboard, pointer, IME, focus, selection, scroll, cancellation, and lifecycle behavior exercised         |
| Runtime     | Observed commands, subscriptions, requests, authoritative transitions, and measured performance          |

State the actual checks performed. Passing typechecks does not establish visual
quality. A screenshot does not establish keyboard behavior. A mocked view does not
establish command finality, authorization, or persistence. A unit benchmark does
not establish frame rate in the application.

## Inspect frontend ownership

- Check that business projections and selectors retain one `client-runtime`
  authority across all mounts. Look for copies synchronized into local stores.
- Trace commands through the existing RPC command entry and verify target identity
  is retained across asynchronous work. Keep resources, Spaces, and targets separate.
- Check that unknown, partial, error, empty, and terminal states preserve their
  product meaning; do not accept plausible-looking fabricated status.
- Check explicit component contracts, valid variants, shared primitives and tokens,
  existing Base UI behavior, localization, and React Compiler compatibility.
- Check replacement completeness: affected consumers, obsolete branches and
  exports, duplicate subscriptions, and superseded tests. A line count alone is
  not a finding; explain the conflicting responsibilities or user-visible cost.

## Inspect the rendered composition

Start in the isolated application with the real surrounding page and client state. Use representative content
and valid fixtures, including long Chinese/English strings where relevant. Compare
baseline and changed views at matching data, viewport, theme, scale, and state.

Check hierarchy, readable secondary text, stable action placement, wrapping,
overflow, overlay stacking, empty content, error recovery, and status clarity where
the changed contract requires them. Keep the approved fonts, themes, assets, and
semantic tokens as the baseline; personal taste is not a blocking defect.

Judge design quality from the render before reading the author's claims or lint
output, using the [critique lenses](../frontend-design/references/critique.md).
Passing checks, an attractive still, or token compliance does not establish that
the experience improved; compare the changed flow with its baseline in use.
Weigh each concern by the DESIGN.md layer it touches:

| DESIGN.md layer     | A deviation is                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| §3 product contract | A defect or contract deviation, whatever the visual result                                       |
| §4 confirmed taste  | A contract deviation unless the user approved a change                                           |
| §5 current design   | Acceptable when the task approved the new direction; otherwise flag it as an unapproved redesign |
| §6 open hypothesis  | Not binding; at most a design suggestion                                                         |

Apply explicit newer user decisions to the affected preference or workflow.
Keep §3 intact. Label temporary styles, optional fixtures and external examples
as exploration. Verify the integrated result separately.

Choose coverage by reach and risk. Review shared token or shell changes across
affected themes and layouts. For a local label, inspect the dimensions it can
actually affect. Do not require a full theme-by-width-by-state Cartesian product
or invent loading/error states for a purely presentational atom.

## Exercise interaction and runtime claims

Use [test-exodus-app](../test-exodus-app/SKILL.md) for isolated browser or desktop
work and [test-exodus-mobile](../test-exodus-mobile/SKILL.md) for relevant native
behavior. Keep repository isolation and zero paid model calls. If tooling is
unavailable, report the specific blocked claim and finish useful static checks.

Choose [scenarios](references/review-evidence.md#select-high-value-scenarios) by affected contract.

For view movement or switching, check stable KeepAlive identity, draft ownership,
inert hidden content, and subscription cleanup. Closing a view must not cancel
background work, and ordinary browsing must not wake a model. Verify these claims
through the relevant observed boundary rather than inferring them from appearance.

For performance changes, compare the real affected action under equivalent
conditions. Distinguish startup transfer, input latency, React work, layout/paint,
frame timing, and memory retention. Reuse current budget definitions; do not turn
an isolated fast measurement into a broader pass claim.

## Classify each finding

| Type               | Required basis                                                                        |
| ------------------ | ------------------------------------------------------------------------------------- |
| Defect             | A demonstrated failure or a concrete source-level mechanism with an affected scenario |
| Contract deviation | An explicit approved requirement plus evidence of the differing implementation        |
| Design suggestion  | A reasoned improvement and its scope; distinguish taste from a required outcome       |
| `NOT_VERIFIED`     | A specific claim lacking sufficient evidence, with the missing check identified       |

Attach a location or view/state, evidence, trigger, impact, and focused correction
direction to each actionable finding. Mark source-inferred behavior as inferred;
do not claim reproduction. Rank defects by impact using do-it's existing scale.
An unverified required gate remains incomplete, but is not proof of a defect.

Explain which expectation makes a visual concern blocking. Do not promote an
external aesthetic rule or a newly proposed preference into an approved contract.
If requirements conflict, cite the conflict without inventing a product decision.

## Deliver a bounded review

Keep findings and evidence in the existing plan, issue, PR draft, or requested
response; do not create a separate permanent reviews ledger. Report reviewed
scope, relevant passing evidence, actionable findings, and remaining unverified
claims. Do not send or publish review messages without the required authorization.

Recheck fixes against the original failure and their affected boundary. Stop when
the review question is answered and required gates are satisfied. Preserve the
planned independent review and final local review; do not label a self-check as
independent approval or choose a permanent model/agent owner in this skill.
