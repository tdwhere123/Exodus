import * as Schema from "effect/Schema";
import { RichViewId } from "../../content/rich/identifiers.ts";
import { ScheduledTaskTimeSchedule } from "../../observation/subscription/scheduleTrigger.ts";
import { ObservationSourceKind } from "../../observation/truth/sourceKind.ts";
import { ToolId } from "../../execution/binding/execution.ts";
import { ProjectId, ThreadId, TrimmedNonEmptyString } from "../../protocol/identity/baseSchemas.ts";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
  AutomationGrantId,
} from "../../protocol/identity/ids.ts";
import { WorkflowPlanProposalRef } from "../../workflow/run/planProposal.ts";

export const AutomationProposalToolName = "exodus_automation_propose";
export const AutomationProposalRef = Schema.Struct({
  viewId: RichViewId,
  sourceVersion: EntityVersion,
  proposalDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
});
export type AutomationProposalRef = typeof AutomationProposalRef.Type;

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
    }),
  ]),
  maxRunsPerHour: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
  ),
});
export type AutomationDraftInput = typeof AutomationDraftInput.Type;

export const AutomationDraftData = Schema.Struct({
  draft: AutomationDraftInput,
  botId: BotId,
  bindingId: BindingId,
  bindingGeneration: Schema.Int,
  threadId: ThreadId,
  conversationId: ConversationId,
  projectId: Schema.NullOr(ProjectId),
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
export type AutomationDraftData = typeof AutomationDraftData.Type;

export const AutomationDraftReceipt = Schema.Struct({
  ref: AutomationProposalRef,
  ...AutomationDraftData.fields,
});
export type AutomationDraftReceipt = typeof AutomationDraftReceipt.Type;
export const AutomationDraftProposalResult = Schema.Struct({
  ref: AutomationProposalRef,
  status: Schema.Literal("pending"),
  summary: Schema.String,
});
export type AutomationDraftProposalResult = typeof AutomationDraftProposalResult.Type;
export const AutomationDraftDecisionResult = Schema.Union([
  Schema.Struct({
    ref: AutomationProposalRef,
    status: Schema.Literal("active"),
    ruleId: ObservationRuleId,
    subscriptionId: ObservationSubscriptionId,
    grantId: AutomationGrantId,
    version: EntityVersion,
  }),
  Schema.Struct({ ref: AutomationProposalRef, status: Schema.Literal("rejected") }),
]);
export type AutomationDraftDecisionResult = typeof AutomationDraftDecisionResult.Type;
export const AutomationDraftDetails = Schema.Struct({
  ...AutomationDraftReceipt.fields,
  decision: Schema.NullOr(AutomationDraftDecisionResult),
  ruleStatus: Schema.NullOr(
    Schema.Literals(["active", "paused", "awaiting_approval", "revoked", "unbound"]),
  ),
});
export type AutomationDraftDetails = typeof AutomationDraftDetails.Type;
export class AutomationDraftRequestError extends Schema.TaggedError<AutomationDraftRequestError>()(
  "AutomationDraftRequestError",
  { message: Schema.String },
) {}
