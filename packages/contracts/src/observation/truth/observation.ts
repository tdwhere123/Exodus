import * as Schema from "effect/Schema";

import {
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import { ScheduledTaskSchedule } from "../subscription/scheduleTrigger.ts";
import {
  BotId,
  EntityVersion,
  ObservationCorrelationId,
  ObservationEventId,
  ObservationRuleId,
  ObservationSubscriptionId,
  Revision,
  SourceDisclosureId,
} from "../../protocol/identity/ids.ts";
import { ProjectionCursor } from "../../protocol/projection/projection.ts";
import { SourceRevisionRef } from "../../source/catalog/sources.ts";
import { ObservationInstant, ObservationSourceKind } from "./sourceKind.ts";

export const ObservationCoverageMode = Schema.Literals([
  "full_catchup",
  "latest_snapshot",
  "history_gap",
]);
export type ObservationCoverageMode = typeof ObservationCoverageMode.Type;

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
  collection: Schema.optionalKey(
    Schema.Struct({
      lastAttemptAt: ObservationInstant,
      lastSuccessAt: Schema.NullOr(ObservationInstant),
      failure: Schema.NullOr(
        Schema.Literals([
          "auth_failed",
          "rate_limited",
          "invalid_config",
          "unavailable",
          "layout_changed",
        ]),
      ),
      retryAt: Schema.NullOr(ObservationInstant),
    }),
  ),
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
    ({ sourceKind, schedule, credentialScopeKey, nextDueAt, status }) =>
      (sourceKind !== "schedule" && sourceKind !== "builtin.schedule") ||
      (schedule !== null && schedule.type !== "webhook") ||
      // Retain historical facts after the host removes a workflow's timed declaration.
      // Collection and execution reject this state until the declaration is registered again.
      (credentialScopeKey === "workflow" &&
        schedule === null &&
        nextDueAt === null &&
        status !== "active"),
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
  totalMemberCount: Schema.optionalKey(PositiveInt),
  windowStartAt: Schema.optionalKey(ObservationInstant),
  windowEndAt: Schema.optionalKey(ObservationInstant),
});
export type ThinObservationWakeHeader = typeof ThinObservationWakeHeader.Type;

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
