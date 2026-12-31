import * as Schema from "effect/Schema";
import { RichViewId } from "../../content/rich/identifiers.ts";
import { EntityVersion } from "../../protocol/identity/ids.ts";
import { PositiveInt } from "../../protocol/identity/baseSchemas.ts";
import { WorkflowPlan } from "./plan.ts";
import { WorkflowDefinitionProblem } from "./workflow.ts";

const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
/** Reference to an immutable, authenticated proposal, not a file or source-code write. */
export const WorkflowPlanProposalRef = Schema.Struct({
  viewId: RichViewId,
  sourceVersion: EntityVersion,
  proposalDigest: digest,
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type WorkflowPlanProposalRef = typeof WorkflowPlanProposalRef.Type;

export const WorkflowPlanProposalBase = Schema.NullOr(
  Schema.Struct({
    version: PositiveInt,
    digest,
  }),
);
export type WorkflowPlanProposalBase = typeof WorkflowPlanProposalBase.Type;

export const WorkflowPlanProposal = Schema.Struct({
  ref: WorkflowPlanProposalRef,
  plan: WorkflowPlan,
  base: WorkflowPlanProposalBase,
  planDigest: digest,
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type WorkflowPlanProposal = typeof WorkflowPlanProposal.Type;

export const WorkflowPlanConfirmationResult = Schema.Struct({
  workflow: Schema.NonEmptyString,
  version: PositiveInt,
  planDigest: digest,
  registered: Schema.Boolean,
  changed: Schema.Boolean,
  problems: Schema.Array(WorkflowDefinitionProblem),
});
export type WorkflowPlanConfirmationResult = typeof WorkflowPlanConfirmationResult.Type;

export const WorkflowPlanProposalMarker = "workflowPlanProposal";

export const WorkflowPlanProposalToolName = "exodus_workflow_propose";

export const WorkflowPlanProposalDecision = Schema.Literals(["pending", "approved", "rejected"]);
export type WorkflowPlanProposalDecision = typeof WorkflowPlanProposalDecision.Type;

export const WorkflowPlanProposalReview = Schema.Struct({
  ...WorkflowPlanProposal.fields,
  decision: WorkflowPlanProposalDecision,
  registered: Schema.Boolean,
});
export type WorkflowPlanProposalReview = typeof WorkflowPlanProposalReview.Type;
