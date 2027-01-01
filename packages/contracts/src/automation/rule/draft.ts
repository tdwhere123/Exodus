import * as Schema from "effect/Schema";
import { RichViewId } from "../../content/rich/identifiers.ts";
import { ScheduledTaskTimeSchedule } from "../../observation/subscription/scheduleTrigger.ts";
import { ObservationSourceKind } from "../../observation/truth/sourceKind.ts";
import { HostMemoryCondition } from "../../observation/sourceCatalog.ts";
import { ObservationSubscription } from "../../observation/truth/observation.ts";
import { ToolId } from "../../execution/binding/execution.ts";
import {
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
  AutomationGrantId,
  Revision,
} from "../../protocol/identity/ids.ts";
import { WorkflowPlanProposalRef } from "../../workflow/run/planProposal.ts";
import { WorkflowRemoteReadSchedule, WorkflowRemoteReadReview } from "../../workflow/run/plan.ts";

export const AutomationProposalToolName = "exodus_automation_propose";
export const AutomationProposalRef = Schema.Struct({
  viewId: RichViewId,
  sourceVersion: EntityVersion,
  proposalDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
});
export type AutomationProposalRef = typeof AutomationProposalRef.Type;
export const AutomationDraftConfirmInput = Schema.Struct({
  ...AutomationProposalRef.fields,
  remoteReadReview: Schema.optionalKey(WorkflowRemoteReadReview),
});
export type AutomationDraftConfirmInput = typeof AutomationDraftConfirmInput.Type;

export const AutomationDraftInput = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  trigger: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("schedule"), schedule: ScheduledTaskTimeSchedule }),
    Schema.Struct({
      kind: Schema.Literal("existing"),
      subscriptionId: ObservationSubscriptionId,
      expectedVersion: EntityVersion,
    }),
  ]),
  execution: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("bot_worker"),
      prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(6000)),
      readProjectFiles: Schema.optionalKey(Schema.Boolean),
    }),
    Schema.Struct({
      kind: Schema.Literal("workflow"),
      proposal: WorkflowPlanProposalRef,
      input: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
      readProjectFiles: Schema.optionalKey(Schema.Boolean),
      remoteRead: Schema.optionalKey(WorkflowRemoteReadSchedule),
    }),
  ]),
  maxRunsPerHour: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
  ),
});
export type AutomationDraftInput = typeof AutomationDraftInput.Type;

export const AutomationEditInput = Schema.Struct({
  ruleId: ObservationRuleId,
  expectedVersion: EntityVersion,
  patch: Schema.Struct({
    title: Schema.optionalKey(AutomationDraftInput.fields.title),
    prompt: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(6000))),
    maxRunsPerHour: AutomationDraftInput.fields.maxRunsPerHour,
  }),
});
export type AutomationEditInput = typeof AutomationEditInput.Type;
export const ObservationDraftInput = Schema.Struct({
  title: AutomationDraftInput.fields.title,
  source: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("host_perception"),
      condition: Schema.Union([Schema.Literal("notices"), HostMemoryCondition]),
    }),
    Schema.Struct({
      kind: Schema.Literal("schedule"),
      schedule: ScheduledTaskTimeSchedule,
    }),
  ]),
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type ObservationDraftInput = typeof ObservationDraftInput.Type;

export const AutomationProposalInput = Schema.Union([
  AutomationDraftInput,
  Schema.Struct({ inspectOwned: Schema.Literal(true) }),
  Schema.Struct({ edit: AutomationEditInput }),
  Schema.Struct({ observe: ObservationDraftInput }),
]);
export type AutomationProposalInput = typeof AutomationProposalInput.Type;
// Effect Tool's top-level object; the exact mutually exclusive forms are decoded by the handler.
export const AutomationProposalToolInput = Schema.Struct({
  title: Schema.optionalKey(AutomationDraftInput.fields.title),
  trigger: Schema.optionalKey(AutomationDraftInput.fields.trigger),
  execution: Schema.optionalKey(AutomationDraftInput.fields.execution),
  maxRunsPerHour: AutomationDraftInput.fields.maxRunsPerHour,
  inspectOwned: Schema.optionalKey(Schema.Literal(true)),
  edit: Schema.optionalKey(AutomationEditInput),
  observe: Schema.optionalKey(ObservationDraftInput),
});
export const AutomationEditSummary = Schema.Struct({
  title: Schema.String,
  prompt: Schema.optionalKey(Schema.String),
  maxRunsPerHour: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
  status: Schema.Literals(["active", "paused"]),
  workflowName: Schema.optionalKey(Schema.String),
  workflowVersion: Schema.optionalKey(PositiveInt),
});
export type AutomationEditSummary = typeof AutomationEditSummary.Type;
export const AutomationEditSnapshot = Schema.Struct({
  ruleId: ObservationRuleId,
  version: EntityVersion,
  grantId: AutomationGrantId,
  grantRevision: Revision,
  subscriptionId: ObservationSubscriptionId,
  sourceVersion: EntityVersion,
  ruleDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  before: AutomationEditSummary,
  after: AutomationEditSummary,
});
export type AutomationEditSnapshot = typeof AutomationEditSnapshot.Type;
export const AutomationOwnedRulesResult = Schema.Struct({
  status: Schema.Literal("owned"),
  rules: Schema.Array(
    Schema.Struct({
      ruleId: ObservationRuleId,
      version: EntityVersion,
      ...AutomationEditSummary.fields,
    }),
  ),
});
export type AutomationOwnedRulesResult = typeof AutomationOwnedRulesResult.Type;

const AutomationDraftOwner = Schema.Struct({
  botId: BotId,
  bindingId: BindingId,
  bindingGeneration: Schema.Int,
  threadId: ThreadId,
  conversationId: ConversationId,
  projectId: Schema.NullOr(ProjectId),
});
const AutomationDraftCommon = Schema.Struct({
  ...AutomationDraftOwner.fields,
  toolIds: Schema.Array(ToolId),
  maxRunsPerHour: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
  source: Schema.optionalKey(
    Schema.Struct({
      sourceKind: ObservationSourceKind,
      targetLabel: Schema.String,
      configurationDigest: Schema.String,
      schedule: Schema.NullOr(ScheduledTaskTimeSchedule),
    }),
  ),
});
export const AutomationDraftCreateData = Schema.Struct({
  ...AutomationDraftCommon.fields,
  draft: AutomationDraftInput,
});
export type AutomationDraftCreateData = typeof AutomationDraftCreateData.Type;
export const AutomationDraftEditData = Schema.Struct({
  ...AutomationDraftCommon.fields,
  edit: AutomationEditSnapshot,
});
export type AutomationDraftEditData = typeof AutomationDraftEditData.Type;
export const ObservationDraftData = Schema.Struct({
  ...AutomationDraftOwner.fields,
  observe: ObservationDraftInput,
});
export type ObservationDraftData = typeof ObservationDraftData.Type;
export const AutomationDraftData = Schema.Union([
  AutomationDraftCreateData,
  AutomationDraftEditData,
  ObservationDraftData,
]);
export type AutomationDraftData = typeof AutomationDraftData.Type;
export const AutomationDraftCreateReceipt = Schema.Struct({
  ref: AutomationProposalRef,
  ...AutomationDraftCreateData.fields,
});
export type AutomationDraftCreateReceipt = typeof AutomationDraftCreateReceipt.Type;
export const AutomationDraftEditReceipt = Schema.Struct({
  ref: AutomationProposalRef,
  ...AutomationDraftEditData.fields,
});
export type AutomationDraftEditReceipt = typeof AutomationDraftEditReceipt.Type;
export const ObservationDraftReceipt = Schema.Struct({
  ref: AutomationProposalRef,
  ...ObservationDraftData.fields,
});
export type ObservationDraftReceipt = typeof ObservationDraftReceipt.Type;
export const AutomationDraftReceipt = Schema.Union([
  AutomationDraftCreateReceipt,
  AutomationDraftEditReceipt,
  ObservationDraftReceipt,
]);
export type AutomationDraftReceipt = typeof AutomationDraftReceipt.Type;
export const AutomationDraftProposalResult = Schema.Struct({
  ref: AutomationProposalRef,
  status: Schema.Literal("pending"),
  summary: Schema.String,
});
export type AutomationDraftProposalResult = typeof AutomationDraftProposalResult.Type;
export const AutomationProposalToolResult = Schema.Union([
  AutomationDraftProposalResult,
  AutomationOwnedRulesResult,
]);
export const AutomationDraftDecisionResult = Schema.Union([
  Schema.Struct({
    ref: AutomationProposalRef,
    status: Schema.Literal("active"),
    ruleId: ObservationRuleId,
    subscriptionId: ObservationSubscriptionId,
    grantId: AutomationGrantId,
    version: EntityVersion,
  }),
  Schema.Struct({
    ref: AutomationProposalRef,
    status: Schema.Literal("subscribed"),
    subscriptionId: ObservationSubscriptionId,
    version: EntityVersion,
  }),
  Schema.Struct({ ref: AutomationProposalRef, status: Schema.Literal("rejected") }),
]);
export type AutomationDraftDecisionResult = typeof AutomationDraftDecisionResult.Type;
const decisionFields = {
  decision: Schema.NullOr(AutomationDraftDecisionResult),
  subscriptionStatus: Schema.optionalKey(Schema.NullOr(ObservationSubscription.fields.status)),
  ruleStatus: Schema.NullOr(
    Schema.Literals(["active", "paused", "awaiting_approval", "revoked", "unbound"]),
  ),
};
export const AutomationDraftDetails = Schema.Union([
  Schema.Struct({ ...AutomationDraftCreateReceipt.fields, ...decisionFields }),
  Schema.Struct({ ...AutomationDraftEditReceipt.fields, ...decisionFields }),
  Schema.Struct({ ...ObservationDraftReceipt.fields, ...decisionFields }),
]);
export type AutomationDraftDetails = typeof AutomationDraftDetails.Type;
export class AutomationDraftRequestError extends Schema.TaggedError<AutomationDraftRequestError>()(
  "AutomationDraftRequestError",
  { message: Schema.String },
) {}
