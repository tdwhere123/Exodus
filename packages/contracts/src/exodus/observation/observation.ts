import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "../../identity/baseSchemas.ts";
import { ScheduledTaskSchedule } from "../../orchestration/scheduledTask.ts";
import { BotId, ConversationId, EntityVersion } from "../ids.ts";
import { SourceRevisionRef } from "../sources.ts";

export const ObservationSubscriptionId = TrimmedNonEmptyString.pipe(
  Schema.brand("ExodusObservationSubscriptionId"),
);
export type ObservationSubscriptionId = typeof ObservationSubscriptionId.Type;
export const ObservationEventId = TrimmedNonEmptyString.pipe(
  Schema.brand("ExodusObservationEventId"),
);
export type ObservationEventId = typeof ObservationEventId.Type;
export const ObservationRuleId = TrimmedNonEmptyString.pipe(
  Schema.brand("ExodusObservationRuleId"),
);
export type ObservationRuleId = typeof ObservationRuleId.Type;
export const ObservationDeliveryId = TrimmedNonEmptyString.pipe(
  Schema.brand("ExodusObservationDeliveryId"),
);
export type ObservationDeliveryId = typeof ObservationDeliveryId.Type;
export const ObservationCorrelationId = TrimmedNonEmptyString.pipe(
  Schema.brand("ExodusObservationCorrelationId"),
);
export type ObservationCorrelationId = typeof ObservationCorrelationId.Type;

export const ObservationSourceKind = Schema.Literals([
  "schedule",
  "webhook",
  "pull_request",
  "issue",
  "workflow",
]);
export type ObservationSourceKind = typeof ObservationSourceKind.Type;
export const ObservationCoverageMode = Schema.Literals([
  "full_catchup",
  "latest_snapshot",
  "history_gap",
]);
export type ObservationCoverageMode = typeof ObservationCoverageMode.Type;

// Canonical UTC timestamps also sort chronologically as SQLite text keys.
const Instant = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
  Schema.makeFilter((value) => {
    const time = DateTime.make(value);
    return Option.isSome(time) && DateTime.formatIso(time.value) === value;
  }),
);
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
  nextDueAt: Schema.NullOr(Instant),
  status: Schema.Literals(["active", "paused", "revoked", "deleted"]),
  version: EntityVersion,
  createdAt: Instant,
  updatedAt: Instant,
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

export const ObservationCursor = Schema.Struct({
  ...SubscriptionIdField,
  cursorValue: Schema.NullOr(Schema.String),
  coverageMode: ObservationCoverageMode,
  coveredFromAt: Schema.NullOr(Instant),
  coveredThroughAt: Schema.NullOr(Instant),
  gapReason: Schema.NullOr(TrimmedNonEmptyString),
  lastSyncAt: Instant,
  version: EntityVersion,
}).check(
  Schema.makeFilter(
    ({ coverageMode, gapReason }) => (coverageMode === "history_gap") === (gapReason !== null),
    { expected: "a reason exactly when history has a gap" },
  ),
  Schema.makeFilter(
    ({ coveredFromAt, coveredThroughAt }) =>
      coveredFromAt === null || coveredThroughAt === null || coveredFromAt <= coveredThroughAt,
    { expected: "coverage bounds in chronological order" },
  ),
);
export type ObservationCursor = typeof ObservationCursor.Type;

export const ObservationEvent = Schema.Struct({
  eventId: ObservationEventId,
  ...SubscriptionIdField,
  dedupeKey: TrimmedNonEmptyString,
  sourceRef: SourceRevisionRef,
  occurredAt: Instant,
  receivedAt: Instant,
  relayReceivedAt: Schema.NullOr(Instant),
  summaryTitle: SummaryTitle,
  payload: Schema.Json,
  createdAt: Instant,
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
  createdAt: Instant,
});
export type ObservationCorrelation = typeof ObservationCorrelation.Type;

export const ObservationRule = Schema.Struct({
  ruleId: ObservationRuleId,
  ...SubscriptionIdField,
  executorKind: Schema.Literals(["deterministic_workflow", "bot_conversation", "bot_worker"]),
  responsibleBotId: Schema.NullOr(BotId),
  targetConversationId: Schema.NullOr(ConversationId),
  targetProjectId: Schema.NullOr(ProjectId),
  workflowName: Schema.NullOr(TrimmedNonEmptyString),
  coalesceWindowMs: NonNegativeInt,
  offlineCatchupEnabled: Schema.Boolean,
  maxWakesPerWindow: PositiveInt,
  quotaWindowMs: PositiveInt.check(Schema.isGreaterThanOrEqualTo(1_000)),
  status: Schema.Literals(["active", "paused", "revoked", "unbound"]),
  version: EntityVersion,
  createdAt: Instant,
  updatedAt: Instant,
}).check(
  Schema.makeFilter(
    ({ executorKind, responsibleBotId, workflowName }) =>
      executorKind === "deterministic_workflow"
        ? responsibleBotId === null && workflowName !== null
        : responsibleBotId !== null && workflowName === null,
    { expected: "an executor with its required identity" },
  ),
);
export type ObservationRule = typeof ObservationRule.Type;

export const ObservationDelivery = Schema.Struct({
  deliveryId: ObservationDeliveryId,
  ...SubscriptionIdField,
  ruleId: Schema.NullOr(ObservationRuleId),
  channel: Schema.Literals(["notification_view", "deterministic_execution", "bot_wake"]),
  coalesceKey: TrimmedNonEmptyString,
  eventIds: Schema.Array(ObservationEventId),
  sourceRefs: Schema.Array(SourceRevisionRef),
  status: Schema.Literals([
    "pending",
    "delivered",
    "admitted",
    "suppressed_quota",
    "suppressed_offline",
    "denied_auth",
    "failed",
    "unknown",
  ]),
  executionRef: Schema.NullOr(TrimmedNonEmptyString),
  reason: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: Instant,
  updatedAt: Instant,
});
export type ObservationDelivery = typeof ObservationDelivery.Type;

export const ThinObservationWakeHeader = Schema.Struct({
  ...SubscriptionIdField,
  eventIds: Schema.Array(ObservationEventId),
  sourceRefs: Schema.Array(SourceRevisionRef),
  summaryTitle: SummaryTitle,
  coverageMode: ObservationCoverageMode,
  occurredAt: Instant,
});
export type ThinObservationWakeHeader = typeof ThinObservationWakeHeader.Type;

export const ObservationProjectionSnapshot = Schema.Struct({
  subscriptions: Schema.optionalKey(Schema.Array(ObservationSubscription)),
  cursors: Schema.optionalKey(Schema.Array(ObservationCursor)),
  events: Schema.optionalKey(Schema.Array(ObservationEvent)),
  correlations: Schema.optionalKey(Schema.Array(ObservationCorrelation)),
  rules: Schema.optionalKey(Schema.Array(ObservationRule)),
  deliveries: Schema.optionalKey(Schema.Array(ObservationDelivery)),
});
export type ObservationProjectionSnapshot = typeof ObservationProjectionSnapshot.Type;

export const ObservationProjectionUpdate = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    snapshot: ObservationProjectionSnapshot,
  }),
  Schema.Struct({
    kind: Schema.Literal("upsert_subscription"),
    subscription: ObservationSubscription,
  }),
  Schema.Struct({
    kind: Schema.Literal("remove_subscription"),
    subscriptionId: ObservationSubscriptionId,
    version: NonNegativeInt,
  }),
  Schema.Struct({
    kind: Schema.Literal("upsert_cursor"),
    cursor: ObservationCursor,
  }),
  Schema.Struct({
    kind: Schema.Literal("upsert_event"),
    event: ObservationEvent,
  }),
  Schema.Struct({
    kind: Schema.Literal("upsert_correlation"),
    correlation: ObservationCorrelation,
  }),
  Schema.Struct({
    kind: Schema.Literal("remove_correlation"),
    correlationId: ObservationCorrelationId,
  }),
  Schema.Struct({
    kind: Schema.Literal("upsert_rule"),
    rule: ObservationRule,
  }),
  Schema.Struct({
    kind: Schema.Literal("remove_rule"),
    ruleId: ObservationRuleId,
    version: NonNegativeInt,
  }),
  Schema.Struct({
    kind: Schema.Literal("upsert_delivery"),
    delivery: ObservationDelivery,
  }),
]);
export type ObservationProjectionUpdate = typeof ObservationProjectionUpdate.Type;

export const ObservationSnapshotRequest = Schema.Struct({
  subscriptionId: Schema.optionalKey(ObservationSubscriptionId),
  botId: Schema.optionalKey(BotId),
});
export type ObservationSnapshotRequest = typeof ObservationSnapshotRequest.Type;

export const ObservationSubscribeRequest = ObservationSnapshotRequest;
export type ObservationSubscribeRequest = typeof ObservationSubscribeRequest.Type;
