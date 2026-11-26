import * as Schema from "effect/Schema";

import {
  EventId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "../../identity/baseSchemas.ts";
import { ScheduledTaskSchedule } from "../../orchestration/scheduledTask.ts";
import { ToolId } from "../execution.ts";
import {
  AutomationGrantId,
  BotId,
  EntityVersion,
  ObservationCorrelationId,
  ObservationDeliveryId,
  ObservationEventId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceDisclosureId,
  SourceId,
} from "../ids.ts";
import { ProjectionCursor } from "../projection.ts";
import { SourceRevisionRef } from "../sources.ts";
import {
  AutomationAudience,
  AutomationGrant,
  ObservationInstant,
  ObservationSourceKind,
  SourceDisclosureGrant,
} from "./grants.ts";

export const ObservationCoverageMode = Schema.Literals([
  "full_catchup",
  "latest_snapshot",
  "history_gap",
]);
export type ObservationCoverageMode = typeof ObservationCoverageMode.Type;

export const AutomationExecutorKind = Schema.Literals([
  "bot_worker",
  "deterministic_workflow",
]);
export type AutomationExecutorKind = typeof AutomationExecutorKind.Type;

export const ObservationDeliveryChannel = Schema.Literals([
  "notification_view",
  "worker_execution",
  "deterministic_execution",
]);
export type ObservationDeliveryChannel = typeof ObservationDeliveryChannel.Type;

export const ObservationDeliveryStatus = Schema.Literals([
  "pending",
  "delivered",
  "admitted",
  "withheld_rule_paused",
  "suppressed_quota",
  "suppressed_offline",
  "denied_auth",
  "failed",
  "unknown",
  "expired",
]);
export type ObservationDeliveryStatus = typeof ObservationDeliveryStatus.Type;

const SummaryTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
const SubscriptionIdField = { subscriptionId: ObservationSubscriptionId };

export const ObservationSubscription = Schema.Struct({
  ...SubscriptionIdField,
  sourceKind: ObservationSourceKind,
  targetKey: TrimmedNonEmptyString,
  credentialScopeKey: TrimmedNonEmptyString,
  filterDigest: TrimmedNonEmptyString,
  ownerKind: Schema.Literals(["user_private", "project", "room", "bot_private"]),
  ownerId: TrimmedNonEmptyString,
  projectId: Schema.NullOr(ProjectId),
  exclusiveBotId: Schema.NullOr(BotId),
  schedule: Schema.NullOr(ScheduledTaskSchedule),
  nextDueAt: Schema.NullOr(ObservationInstant),
  status: Schema.Literals(["active", "paused", "revoked", "deleted"]),
  version: EntityVersion,
  createdAt: ObservationInstant,
  updatedAt: ObservationInstant,
}).check(
  Schema.makeFilter(
    ({ ownerKind, ownerId, projectId }) =>
      (ownerKind !== "user_private" || ownerId === "user") &&
      (ownerKind !== "project" || projectId === ownerId),
    { expected: "canonical subscription owner" },
  ),
  Schema.makeFilter(
    ({ sourceKind, schedule }) =>
      sourceKind !== "schedule" || (schedule !== null && schedule.type !== "webhook"),
    { expected: "a time-based schedule for schedule subscriptions" },
  ),
);
export type ObservationSubscription = typeof ObservationSubscription.Type;

const checkCoverageFields = Schema.makeFilter(
  ({
    coverageMode,
    gapReason,
    coveredFromAt,
    coveredThroughAt,
  }: {
    readonly coverageMode: ObservationCoverageMode;
    readonly gapReason: string | null;
    readonly coveredFromAt: ObservationInstant | null;
    readonly coveredThroughAt: ObservationInstant | null;
  }) =>
    (coverageMode === "history_gap") === (gapReason !== null) &&
    (coveredFromAt === null || coveredThroughAt === null || coveredFromAt <= coveredThroughAt),
  { expected: "a gapReason iff history_gap and ordered coverage bounds" },
);

export const ObservationCursor = Schema.Struct({
  ...SubscriptionIdField,
  cursorValue: Schema.NullOr(Schema.String),
  coverageMode: ObservationCoverageMode,
  coveredFromAt: Schema.NullOr(ObservationInstant),
  coveredThroughAt: Schema.NullOr(ObservationInstant),
  gapReason: Schema.NullOr(TrimmedNonEmptyString),
  lastSyncAt: ObservationInstant,
  version: EntityVersion,
}).check(checkCoverageFields);
export type ObservationCursor = typeof ObservationCursor.Type;

export const ObservationCoverageInterval = Schema.Struct({
  ...SubscriptionIdField,
  cursorVersion: Revision,
  intervalOrdinal: NonNegativeInt,
  coverageMode: ObservationCoverageMode,
  coveredFromAt: Schema.NullOr(ObservationInstant),
  coveredThroughAt: Schema.NullOr(ObservationInstant),
  gapReason: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: ObservationInstant,
}).check(checkCoverageFields);
export type ObservationCoverageInterval = typeof ObservationCoverageInterval.Type;

export const ObservationEvent = Schema.Struct({
  eventId: ObservationEventId,
  ...SubscriptionIdField,
  dedupeKey: TrimmedNonEmptyString,
  sourceRef: SourceRevisionRef,
  occurredAt: ObservationInstant,
  receivedAt: ObservationInstant,
  relayReceivedAt: Schema.NullOr(ObservationInstant),
  summaryTitle: SummaryTitle,
  payload: Schema.Json,
  createdAt: ObservationInstant,
});
export type ObservationEvent = typeof ObservationEvent.Type;

export const ObservationCorrelation = Schema.Struct({
  correlationId: ObservationCorrelationId,
  eventId: ObservationEventId,
  targetKind: Schema.Literals([
    "conversation",
    "room",
    "work_item",
    "project",
    "pull_request",
    "issue",
  ]),
  targetId: TrimmedNonEmptyString,
  createdAt: ObservationInstant,
});
export type ObservationCorrelation = typeof ObservationCorrelation.Type;

export const AutomationRuleAction = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  executorKind: AutomationExecutorKind,
  subject: TrimmedNonEmptyString,
  params: Schema.Record(Schema.String, Schema.Json),
  toolIds: Schema.Array(ToolId),
  audience: AutomationAudience,
  workflowVersion: Schema.optionalKey(PositiveInt),
});
export type AutomationRuleAction = typeof AutomationRuleAction.Type;

export const AutomationRuleProposal = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  proposalDigest: TrimmedNonEmptyString,
  expectedRuleVersion: EntityVersion,
  expectedGrantRevision: Schema.NullOr(Revision),
  requestId: RequestId,
  proposedAction: AutomationRuleAction,
});
export type AutomationRuleProposal = typeof AutomationRuleProposal.Type;

export const ObservationRule = Schema.Struct({
  ruleId: ObservationRuleId,
  ...SubscriptionIdField,
  executorKind: AutomationExecutorKind,
  responsibleBotId: Schema.NullOr(BotId),
  targetProjectId: Schema.NullOr(ProjectId),
  workflowName: Schema.NullOr(TrimmedNonEmptyString),
  creatorKind: Schema.Literals(["user", "bot"]),
  grantId: Schema.NullOr(AutomationGrantId),
  grantRevision: Schema.NullOr(Revision),
  action: AutomationRuleAction,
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

export const SealedObservationDisclosure = Schema.Struct({
  revision: Schema.optionalKey(Revision),
  disclosureId: SourceDisclosureId,
  sourceId: Schema.NullOr(SourceId),
  sourceRevision: Schema.NullOr(Revision),
  subscriptionId: Schema.NullOr(ObservationSubscriptionId),
  expiresAt: Schema.NullOr(ObservationInstant),
}).check(
  Schema.makeFilter(
    ({ sourceId, sourceRevision, subscriptionId }) =>
      (sourceId !== null) === (sourceRevision !== null) &&
      (sourceId !== null) !== (subscriptionId !== null),
    { expected: "exactly one sealed disclosure selector" },
  ),
);
export type SealedObservationDisclosure = typeof SealedObservationDisclosure.Type;

export const SealedObservationAction = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  targetKind: AutomationExecutorKind,
  causalRootId: TrimmedNonEmptyString,
  causalParentId: Schema.NullOr(TrimmedNonEmptyString),
  causalDepth: NonNegativeInt,
  disclosures: Schema.Array(SealedObservationDisclosure),
});
export type SealedObservationAction = typeof SealedObservationAction.Type;

export const ObservationDelivery = Schema.Struct({
  deliveryId: ObservationDeliveryId,
  ...SubscriptionIdField,
  ruleId: Schema.NullOr(ObservationRuleId),
  ruleVersion: Schema.NullOr(EntityVersion),
  channel: ObservationDeliveryChannel,
  grantId: Schema.NullOr(AutomationGrantId),
  grantRevision: Schema.NullOr(Revision),
  coalesceKey: TrimmedNonEmptyString,
  eventIds: Schema.Array(ObservationEventId),
  sourceRefs: Schema.Array(SourceRevisionRef),
  sealedAction: Schema.NullOr(SealedObservationAction),
  timingGeneration: Schema.NullOr(TrimmedNonEmptyString),
  dueMonoMs: Schema.NullOr(NonNegativeInt),
  claimGeneration: Schema.NullOr(TrimmedNonEmptyString),
  claimedMonoMs: Schema.NullOr(NonNegativeInt),
  status: ObservationDeliveryStatus,
  executionRef: Schema.NullOr(TrimmedNonEmptyString),
  reason: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: ObservationInstant,
  updatedAt: ObservationInstant,
}).check(
  Schema.makeFilter(
    (delivery) =>
      (delivery.grantId !== null) === (delivery.grantRevision !== null) &&
      (delivery.timingGeneration !== null) === (delivery.dueMonoMs !== null) &&
      (delivery.claimGeneration !== null) === (delivery.claimedMonoMs !== null) &&
      (delivery.channel === "notification_view"
        ? delivery.ruleId === null &&
          delivery.ruleVersion === null &&
          delivery.grantId === null &&
          delivery.sealedAction === null &&
          delivery.timingGeneration === null &&
          delivery.claimGeneration === null &&
          (delivery.status === "pending" ||
            delivery.status === "delivered" ||
            delivery.status === "failed" ||
            delivery.status === "unknown")
        : delivery.ruleId !== null &&
          delivery.ruleVersion !== null &&
          delivery.status !== "delivered") &&
      (delivery.claimGeneration === null ||
        (delivery.sealedAction !== null &&
          (delivery.status === "admitted" ||
            delivery.status === "failed" ||
            delivery.status === "unknown"))),
    { expected: "consistent view-only vs execution-only observation delivery fields" },
  ),
);
export type ObservationDelivery = typeof ObservationDelivery.Type;

export const THIN_OBSERVATION_WAKE_MAX_REFS = 64;

export const ThinObservationWakeHeader = Schema.Struct({
  ...SubscriptionIdField,
  ruleId: ObservationRuleId,
  ruleVersion: EntityVersion,
  causalRootId: TrimmedNonEmptyString,
  causalDepth: NonNegativeInt,
  eventIds: Schema.Array(ObservationEventId).check(
    Schema.isMaxLength(THIN_OBSERVATION_WAKE_MAX_REFS),
  ),
  sourceRefs: Schema.Array(SourceRevisionRef).check(
    Schema.isMaxLength(THIN_OBSERVATION_WAKE_MAX_REFS),
  ),
  disclosureIds: Schema.Array(SourceDisclosureId).check(
    Schema.isMaxLength(THIN_OBSERVATION_WAKE_MAX_REFS),
  ),
  summaryTitle: SummaryTitle,
  coverageMode: ObservationCoverageMode,
  occurredAt: ObservationInstant,
});
export type ThinObservationWakeHeader = typeof ThinObservationWakeHeader.Type;

export const ObservationProjectionSnapshot = Schema.Struct({
  cursor: Schema.optionalKey(ProjectionCursor),
  subscriptions: Schema.optionalKey(Schema.Array(ObservationSubscription)),
  cursors: Schema.optionalKey(Schema.Array(ObservationCursor)),
  coverageIntervals: Schema.optionalKey(Schema.Array(ObservationCoverageInterval)),
  events: Schema.optionalKey(Schema.Array(ObservationEvent)),
  correlations: Schema.optionalKey(Schema.Array(ObservationCorrelation)),
  rules: Schema.optionalKey(Schema.Array(ObservationRule)),
  deliveries: Schema.optionalKey(Schema.Array(ObservationDelivery)),
  automationGrants: Schema.optionalKey(Schema.Array(AutomationGrant)),
  disclosureGrants: Schema.optionalKey(Schema.Array(SourceDisclosureGrant)),
});
export type ObservationProjectionSnapshot = typeof ObservationProjectionSnapshot.Type;

export const ObservationProjectionKey = Schema.Union([
  Schema.Struct({ entity: Schema.Literal("subscription"), subscriptionId: ObservationSubscriptionId }),
  Schema.Struct({ entity: Schema.Literal("cursor"), subscriptionId: ObservationSubscriptionId }),
  Schema.Struct({
    entity: Schema.Literal("coverage_interval"),
    subscriptionId: ObservationSubscriptionId,
    cursorVersion: Revision,
    intervalOrdinal: NonNegativeInt,
  }),
  Schema.Struct({ entity: Schema.Literal("event"), eventId: ObservationEventId }),
  Schema.Struct({ entity: Schema.Literal("correlation"), correlationId: ObservationCorrelationId }),
  Schema.Struct({ entity: Schema.Literal("rule"), ruleId: ObservationRuleId }),
  Schema.Struct({ entity: Schema.Literal("delivery"), deliveryId: ObservationDeliveryId }),
  Schema.Struct({ entity: Schema.Literal("automation_grant"), grantId: AutomationGrantId }),
  Schema.Struct({ entity: Schema.Literal("disclosure_grant"), disclosureId: SourceDisclosureId }),
]);
export type ObservationProjectionKey = typeof ObservationProjectionKey.Type;

export const ObservationProjectionEntity = Schema.Union([
  Schema.Struct({ entity: Schema.Literal("subscription"), value: ObservationSubscription }),
  Schema.Struct({ entity: Schema.Literal("cursor"), value: ObservationCursor }),
  Schema.Struct({ entity: Schema.Literal("coverage_interval"), value: ObservationCoverageInterval }),
  Schema.Struct({ entity: Schema.Literal("event"), value: ObservationEvent }),
  Schema.Struct({ entity: Schema.Literal("correlation"), value: ObservationCorrelation }),
  Schema.Struct({ entity: Schema.Literal("rule"), value: ObservationRule }),
  Schema.Struct({ entity: Schema.Literal("delivery"), value: ObservationDelivery }),
  Schema.Struct({ entity: Schema.Literal("automation_grant"), value: AutomationGrant }),
  Schema.Struct({ entity: Schema.Literal("disclosure_grant"), value: SourceDisclosureGrant }),
]);
export type ObservationProjectionEntity = typeof ObservationProjectionEntity.Type;

export const ObservationProjectionChange = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("upsert"), entity: ObservationProjectionEntity }),
  Schema.Struct({
    kind: Schema.Literal("remove"),
    key: ObservationProjectionKey,
    version: PositiveInt,
  }),
]);
export type ObservationProjectionChange = typeof ObservationProjectionChange.Type;

export const ObservationProjectionDelta = Schema.Struct({
  cursor: ProjectionCursor,
  eventId: EventId,
  requestId: Schema.NullOr(RequestId),
  occurredAt: ObservationInstant,
  change: ObservationProjectionChange,
});
export type ObservationProjectionDelta = typeof ObservationProjectionDelta.Type;

export const ObservationProjectionStreamItem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    page: NonNegativeInt,
    last: Schema.Boolean,
    snapshot: ObservationProjectionSnapshot,
  }),
  Schema.Struct({ kind: Schema.Literal("delta"), delta: ObservationProjectionDelta }),
  Schema.Struct({ kind: Schema.Literal("synchronized"), cursor: ProjectionCursor }),
  Schema.Struct({
    kind: Schema.Literal("snapshot_required"),
    reason: Schema.Literals(["cursor_expired", "stream_changed", "gap"]),
  }),
]);
export type ObservationProjectionStreamItem = typeof ObservationProjectionStreamItem.Type;

export const ObservationProjectionUpdate = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("snapshot"), snapshot: ObservationProjectionSnapshot }),
  Schema.Struct({ kind: Schema.Literal("upsert_subscription"), subscription: ObservationSubscription }),
  Schema.Struct({ kind: Schema.Literal("remove_subscription"), subscriptionId: ObservationSubscriptionId, version: NonNegativeInt }),
  Schema.Struct({ kind: Schema.Literal("upsert_cursor"), cursor: ObservationCursor }),
  Schema.Struct({ kind: Schema.Literal("upsert_coverage_interval"), interval: ObservationCoverageInterval }),
  Schema.Struct({ kind: Schema.Literal("upsert_event"), event: ObservationEvent }),
  Schema.Struct({ kind: Schema.Literal("upsert_correlation"), correlation: ObservationCorrelation }),
  Schema.Struct({ kind: Schema.Literal("remove_correlation"), correlationId: ObservationCorrelationId }),
  Schema.Struct({ kind: Schema.Literal("upsert_rule"), rule: ObservationRule }),
  Schema.Struct({ kind: Schema.Literal("remove_rule"), ruleId: ObservationRuleId, version: NonNegativeInt }),
  Schema.Struct({ kind: Schema.Literal("upsert_delivery"), delivery: ObservationDelivery }),
  Schema.Struct({ kind: Schema.Literal("remove_delivery"), deliveryId: ObservationDeliveryId, version: NonNegativeInt }),
  Schema.Struct({ kind: Schema.Literal("upsert_automation_grant"), grant: AutomationGrant }),
  Schema.Struct({ kind: Schema.Literal("remove_automation_grant"), grantId: AutomationGrantId, version: PositiveInt }),
  Schema.Struct({ kind: Schema.Literal("upsert_disclosure_grant"), disclosure: SourceDisclosureGrant }),
  Schema.Struct({ kind: Schema.Literal("remove_disclosure_grant"), disclosureId: SourceDisclosureId, version: PositiveInt }),
  Schema.Struct({ kind: Schema.Literal("synchronized"), cursor: ProjectionCursor }),
  Schema.Struct({
    kind: Schema.Literal("snapshot_required"),
    reason: Schema.Literals(["cursor_expired", "stream_changed", "gap"]),
  }),
]);
export type ObservationProjectionUpdate = typeof ObservationProjectionUpdate.Type;

export const ObservationSnapshotRequest = Schema.Struct({
  subscriptionId: Schema.optionalKey(ObservationSubscriptionId),
  botId: Schema.optionalKey(BotId),
});
export type ObservationSnapshotRequest = typeof ObservationSnapshotRequest.Type;

export const ObservationSubscribeRequest = Schema.Struct({
  subscriptionId: Schema.optionalKey(ObservationSubscriptionId),
  botId: Schema.optionalKey(BotId),
  after: Schema.optionalKey(Schema.NullOr(ProjectionCursor)),
});
export type ObservationSubscribeRequest = typeof ObservationSubscribeRequest.Type;
