import * as Schema from "effect/Schema";
import { ExternalMcpTask } from "../../protocol/mcp/externalMcp.ts";
import { WorkflowRemoteReadPin } from "../../workflow/run/plan.ts";

import {
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import { SkillId, ToolId } from "../../execution/binding/execution.ts";
import {
  AutomationGrantId,
  BotId,
  ConversationId,
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
} from "../../protocol/identity/ids.ts";
import { ObservationInstant } from "../../observation/truth/sourceKind.ts";
import { AutomationAudience } from "../grant/grants.ts";

export const AutomationExecutorKind = Schema.Literals(["bot_worker", "deterministic_workflow"]);
export type AutomationExecutorKind = typeof AutomationExecutorKind.Type;

export const AutomationRuleAction = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  executorKind: AutomationExecutorKind,
  subject: TrimmedNonEmptyString,
  matterId: Schema.optionalKey(TrimmedNonEmptyString),
  eventHandling: Schema.optionalKey(Schema.Literals(["each", "latest"])),
  params: Schema.Record(Schema.String, Schema.Json),
  toolIds: Schema.Array(ToolId),
  allowedSkillIds: Schema.optionalKey(Schema.Array(SkillId)),
  externalMcp: Schema.optionalKey(ExternalMcpTask),
  audience: AutomationAudience,
  workflowVersion: Schema.optionalKey(PositiveInt),
  workflowPlanDigest: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
  remoteReadPin: Schema.optionalKey(WorkflowRemoteReadPin),
  reportTargetConversationId: Schema.optionalKey(Schema.NullOr(ConversationId)),
});
export type AutomationRuleAction = typeof AutomationRuleAction.Type;

export const AutomationRulePolicyPatch = Schema.Struct({
  coalesceWindowMs: NonNegativeInt,
  offlineCatchupEnabled: Schema.Boolean,
  maxWakesPerWindow: PositiveInt,
  quotaWindowMs: PositiveInt.check(Schema.isGreaterThanOrEqualTo(1_000)),
});
export type AutomationRulePolicyPatch = typeof AutomationRulePolicyPatch.Type;

export const AutomationRuleProposal = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  proposalDigest: TrimmedNonEmptyString,
  expectedRuleVersion: EntityVersion,
  expectedGrantRevision: Schema.NullOr(Revision),
  requestId: RequestId,
  proposedAction: AutomationRuleAction,
  proposedPolicy: Schema.optionalKey(AutomationRulePolicyPatch),
});
export type AutomationRuleProposal = typeof AutomationRuleProposal.Type;

export const ObservationRule = Schema.Struct({
  ruleId: ObservationRuleId,
  subscriptionId: ObservationSubscriptionId,
  executorKind: AutomationExecutorKind,
  responsibleBotId: Schema.NullOr(BotId),
  targetProjectId: Schema.NullOr(ProjectId),
  workflowName: Schema.NullOr(TrimmedNonEmptyString),
  creatorKind: Schema.Literals(["user", "bot"]),
  grantId: Schema.NullOr(AutomationGrantId),
  grantRevision: Schema.NullOr(Revision),
  action: AutomationRuleAction,
  reportTargetConversationId: Schema.optionalKey(Schema.NullOr(ConversationId)),
  pendingProposal: Schema.NullOr(AutomationRuleProposal),
  resumeAfterSequence: Schema.NullOr(NonNegativeInt),
  coalesceWindowMs: NonNegativeInt,
  offlineCatchupEnabled: Schema.Boolean,
  maxWakesPerWindow: PositiveInt,
  quotaWindowMs: PositiveInt.check(Schema.isGreaterThanOrEqualTo(1_000)),
  status: Schema.Literals(["active", "paused", "awaiting_approval", "revoked", "unbound"]),
  version: EntityVersion,
  createdAt: ObservationInstant,
  updatedAt: ObservationInstant,
}).check(
  Schema.makeFilter(
    (rule) =>
      rule.action.executorKind === rule.executorKind &&
      (rule.grantId !== null) === (rule.grantRevision !== null) &&
      (rule.grantId === null || rule.responsibleBotId !== null) &&
      (rule.executorKind !== "bot_worker" || rule.responsibleBotId !== null) &&
      (rule.executorKind === "deterministic_workflow") === (rule.workflowName !== null) &&
      (rule.creatorKind !== "bot" || rule.responsibleBotId !== null) &&
      (rule.creatorKind !== "bot" ||
        rule.status === "awaiting_approval" ||
        rule.status === "revoked" ||
        rule.status === "unbound" ||
        rule.grantId !== null) &&
      (rule.status !== "awaiting_approval" || rule.pendingProposal !== null),
    { expected: "an executor, grant binding, action, and approval state meeting invariants" },
  ),
);
export type ObservationRule = typeof ObservationRule.Type;
