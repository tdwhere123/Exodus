import * as Schema from "effect/Schema";
import { ExternalMcpTask } from "../../protocol/mcp/externalMcp.ts";
import { WorkflowRemoteReadPin } from "../../workflow/run/plan.ts";

import {
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import { ExecutionRuntimeCeiling, SkillId, ToolId } from "../../execution/binding/execution.ts";
import {
  AutomationGrantId,
  BotId,
  ConversationId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  RoomId,
  SourceDisclosureId,
  SourceId,
} from "../../protocol/identity/ids.ts";
import { ObservationInstant, ObservationSourceKind } from "../../observation/truth/sourceKind.ts";

export const AutomationAudience = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user_private") }),
  Schema.Struct({ kind: Schema.Literal("bot_private"), botId: BotId }),
  Schema.Struct({ kind: Schema.Literal("room"), roomId: RoomId }),
  Schema.Struct({ kind: Schema.Literal("project"), projectId: ProjectId }),
  Schema.Struct({ kind: Schema.Literal("restricted_work") }),
]);
export type AutomationAudience = typeof AutomationAudience.Type;

const subscription = Schema.optionalKey(
  Schema.Struct({
    subscriptionId: ObservationSubscriptionId,
    ruleId: ObservationRuleId,
    targetKey: TrimmedNonEmptyString,
    filterDigest: TrimmedNonEmptyString,
    scheduleDigest: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
  }),
);

export const AutomationSourceSelector = Schema.Union([
  Schema.Struct({
    ownerKind: Schema.Literal("user_private"),
    subscription,
    sourceKind: Schema.optionalKey(ObservationSourceKind),
  }),
  Schema.Struct({
    ownerKind: Schema.Literal("project"),
    subscription,
    projectId: ProjectId,
    sourceKind: Schema.optionalKey(ObservationSourceKind),
  }),
  Schema.Struct({
    ownerKind: Schema.Literal("room"),
    subscription,
    roomId: RoomId,
    sourceKind: Schema.optionalKey(ObservationSourceKind),
  }),
  Schema.Struct({
    ownerKind: Schema.Literal("bot_private"),
    subscription,
    botId: BotId,
    sourceKind: Schema.optionalKey(ObservationSourceKind),
  }),
]);
export type AutomationSourceSelector = typeof AutomationSourceSelector.Type;

export const AutomationAllowedAction = Schema.Union([
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    executorKind: Schema.Literal("bot_worker"),
    toolIds: Schema.Array(ToolId),
    allowedSkillIds: Schema.optionalKey(Schema.Array(SkillId)),
    externalMcp: Schema.optionalKey(ExternalMcpTask),
    audience: AutomationAudience,
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    executorKind: Schema.Literal("deterministic_workflow"),
    workflowName: TrimmedNonEmptyString,
    workflowVersion: Schema.optionalKey(PositiveInt),
    workflowPlanDigest: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
    remoteReadPin: Schema.optionalKey(WorkflowRemoteReadPin),
    audience: AutomationAudience,
  }),
]);
export type AutomationAllowedAction = typeof AutomationAllowedAction.Type;

export const AutomationGrantCeiling = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  summaryTransform: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String.check(Schema.isBetweenLength(1, 128)),
      digest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
      revision: Schema.Int.check(Schema.isGreaterThan(0)),
    }),
  ),
  sourceSelectors: Schema.Array(AutomationSourceSelector),
  triggers: Schema.Array(ObservationSourceKind),
  allowedActions: Schema.Array(AutomationAllowedAction),
  allowedToolIds: Schema.Array(ToolId),
  runtimeCeiling: ExecutionRuntimeCeiling,
  allowedAudiences: Schema.Array(AutomationAudience),
  allowedReportConversationIds: Schema.optionalKey(Schema.Array(ConversationId)),
  minIntervalMs: NonNegativeInt,
  quotaWindowMs: PositiveInt.check(Schema.isGreaterThanOrEqualTo(1_000)),
  maxRunsPerWindow: PositiveInt,
  maxCostUnitsPerWindow: Schema.NullOr(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  maxConcurrency: PositiveInt,
  maxDepth: NonNegativeInt,
  maxFanOut: PositiveInt,
  allowWebhook: Schema.Boolean,
  allowOfflineCatchup: Schema.Boolean,
});
export type AutomationGrantCeiling = typeof AutomationGrantCeiling.Type;

export const AutomationGrant = Schema.Struct({
  grantId: AutomationGrantId,
  botId: BotId,
  projectId: Schema.NullOr(ProjectId),
  ceiling: AutomationGrantCeiling,
  revision: Revision,
  revokedAt: Schema.NullOr(ObservationInstant),
  commandRequestId: RequestId,
  createdAt: ObservationInstant,
  updatedAt: ObservationInstant,
});
export type AutomationGrant = typeof AutomationGrant.Type;

export const SourceDisclosureGrant = Schema.Struct({
  disclosureId: SourceDisclosureId,
  targetBotId: BotId,
  ruleId: Schema.NullOr(ObservationRuleId),
  sourceId: Schema.NullOr(SourceId),
  sourceRevision: Schema.NullOr(Revision),
  subscriptionId: Schema.NullOr(ObservationSubscriptionId),
  expiresAt: Schema.NullOr(ObservationInstant),
  revokedAt: Schema.NullOr(ObservationInstant),
  revision: Revision,
  commandRequestId: RequestId,
  createdAt: ObservationInstant,
  updatedAt: ObservationInstant,
}).check(
  Schema.makeFilter(
    ({ sourceId, sourceRevision, subscriptionId }) =>
      (sourceId !== null) === (sourceRevision !== null) &&
      (sourceId !== null) !== (subscriptionId !== null),
    { expected: "exactly one source revision pair or subscription selector" },
  ),
);
export type SourceDisclosureGrant = typeof SourceDisclosureGrant.Type;
