import {
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
  BotId,
  EntityVersion,
  ObservationSubscriptionId,
  Revision,
  RoomId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { ObservationInstant } from "@exodus/contracts/observation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  type EnvironmentSourceDefinition,
  ObservationCoverageInterval,
  ObservationCursor,
  ObservationHistoryGap,
  ObservationSourceKind,
  SourceTrustTier,
} from "./source.ts";

const strictStruct = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });

const strictTaggedStruct = <const Tag extends string, Fields extends Schema.Struct.Fields>(
  tag: Tag,
  fields: Fields,
) => Schema.TaggedStruct(tag, fields).annotate({ parseOptions: { onExcessProperty: "error" } });

export const ObservationSourceRevisionRef = strictStruct({
  sourceId: SourceId,
  revision: Revision,
});
export type ObservationSourceRevisionRef = typeof ObservationSourceRevisionRef.Type;

export const ObservationSubscriptionOwner = Schema.Union([
  strictStruct({ kind: Schema.Literal("user_private") }),
  strictStruct({ kind: Schema.Literal("project"), projectId: ProjectId }),
  strictStruct({ kind: Schema.Literal("room"), roomId: RoomId }),
  strictStruct({ kind: Schema.Literal("bot_private"), botId: BotId }),
]);
export type ObservationSubscriptionOwner = typeof ObservationSubscriptionOwner.Type;

export const ObservationAudience = Schema.Union([
  strictStruct({ kind: Schema.Literal("user_private") }),
  strictStruct({ kind: Schema.Literal("bot_private"), botId: BotId }),
  strictStruct({ kind: Schema.Literal("room"), roomId: RoomId }),
  strictStruct({ kind: Schema.Literal("project"), projectId: ProjectId }),
  strictStruct({ kind: Schema.Literal("restricted_work") }),
]);
export type ObservationAudience = typeof ObservationAudience.Type;

export const ObservationSubscriptionHostScope = strictStruct({
  owner: ObservationSubscriptionOwner,
  credentialScopeKey: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  projectId: Schema.NullOr(ProjectId),
  exclusiveBotId: Schema.NullOr(BotId),
}).check(
  Schema.makeFilter(
    ({ owner, projectId, exclusiveBotId }) =>
      (owner.kind !== "project" || projectId === owner.projectId) &&
      (owner.kind !== "bot_private" || exclusiveBotId === null || exclusiveBotId === owner.botId),
    { expected: "host scope matching subscription owner boundaries" },
  ),
);
export type ObservationSubscriptionHostScope = typeof ObservationSubscriptionHostScope.Type;

export const ScopedObservationSubscription = strictStruct({
  hostScope: ObservationSubscriptionHostScope,
  subscriptionId: ObservationSubscriptionId,
  sourceKind: ObservationSourceKind,
  trustTier: SourceTrustTier,
  configVersion: PositiveInt,
  config: Schema.Record(Schema.String, Schema.Json),
  normalizedTarget: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  normalizedFilter: Schema.String.check(Schema.isMaxLength(1024)),
  audience: ObservationAudience,
  cursor: Schema.NullOr(ObservationCursor),
  processGeneration: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  publishedGeneration: Schema.optionalKey(PositiveInt),
  version: EntityVersion,
}).check(
  Schema.makeFilter(
    ({ subscriptionId, cursor }) => cursor === null || cursor.subscriptionId === subscriptionId,
    { expected: "cursor belonging to the scoped subscription" },
  ),
);
export type ScopedObservationSubscription = typeof ScopedObservationSubscription.Type;

export const ObservationRateLimitHint = strictStruct({
  remainingRequests: Schema.optionalKey(NonNegativeInt),
  resetAt: Schema.optionalKey(ObservationInstant),
  minIntervalMs: Schema.optionalKey(NonNegativeInt),
});
export type ObservationRateLimitHint = typeof ObservationRateLimitHint.Type;

export const ObservationCollectBudget = strictStruct({
  maxFacts: PositiveInt,
  timeoutMs: PositiveInt,
  rateLimitHint: Schema.optionalKey(ObservationRateLimitHint),
});
export type ObservationCollectBudget = typeof ObservationCollectBudget.Type;

export const ObservationCorrelationTargetKind = Schema.Literals([
  "conversation",
  "room",
  "work_item",
  "project",
  "pull_request",
  "issue",
]);
export type ObservationCorrelationTargetKind = typeof ObservationCorrelationTargetKind.Type;

// Correlation hints are computed candidates only; authorizing must remain false so edges never grant access.
export const ObservationCorrelationHint = strictStruct({
  targetKind: ObservationCorrelationTargetKind,
  targetId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  authorizing: Schema.Literal(false).pipe(
    Schema.withDecodingDefault(Effect.succeed(false as const)),
  ),
  hintReason: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
});
export type ObservationCorrelationHint = typeof ObservationCorrelationHint.Type;

const OfflineBatch = TrimmedNonEmptyString.check(Schema.isMaxLength(256));

export const NormalizedObservationFactInput = strictStruct({
  dedupeKey: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  occurredAt: ObservationInstant,
  receivedAt: Schema.optionalKey(ObservationInstant),
  // A snapshot can mix late publications and live changes.
  offlineBatch: Schema.optionalKey(OfflineBatch),
  relayReceivedAt: Schema.optionalKey(Schema.NullOr(ObservationInstant)),
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  payload: Schema.Json,
  entityKey: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
  stateSnapshot: Schema.optionalKey(Schema.Json),
  correlationHints: Schema.optionalKey(Schema.Array(ObservationCorrelationHint)),
}).check(
  Schema.makeFilter(
    ({ entityKey, stateSnapshot }) => stateSnapshot === undefined || entityKey !== undefined,
    { expected: "entityKey when stateSnapshot is present" },
  ),
);
export type NormalizedObservationFactInput = typeof NormalizedObservationFactInput.Type;

export const ObservationBaselineEntitySnapshot = strictStruct({
  entityKey: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  state: Schema.Json,
  observedAt: ObservationInstant,
});
export type ObservationBaselineEntitySnapshot = typeof ObservationBaselineEntitySnapshot.Type;

export const ObservationBaselineSnapshot = strictStruct({
  baselineId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  capturedAt: ObservationInstant,
  replacesPriorBaseline: Schema.Boolean,
  entities: Schema.Array(ObservationBaselineEntitySnapshot),
});
export type ObservationBaselineSnapshot = typeof ObservationBaselineSnapshot.Type;

export const ObservationFactBatch = strictStruct({
  subscriptionId: ObservationSubscriptionId,
  sourceKind: ObservationSourceKind,
  facts: Schema.Array(NormalizedObservationFactInput),
  // The producer observed a previous interval while reconciling its baseline.
  offlineBatch: Schema.optionalKey(OfflineBatch),
  // Paged backlog is claimable only after its terminal coverage interval.
  offlineWindowState: Schema.optionalKey(Schema.Literals(["open", "closed", "invalidated"])),
  // Polls that span commits retain the opening checkpoint for rule-specific resumes.
  observedAfterCursorVersion: Schema.optionalKey(EntityVersion),
  nextCursor: ObservationCursor,
  coverageInterval: ObservationCoverageInterval,
  historyGap: Schema.optionalKey(ObservationHistoryGap),
  baselineSnapshot: Schema.optionalKey(ObservationBaselineSnapshot),
}).check(
  Schema.makeFilter(
    ({ offlineBatch, offlineWindowState }) =>
      offlineWindowState === undefined || offlineBatch !== undefined,
    { expected: "a named offline batch for a paged recovery window" },
  ),
  Schema.makeFilter(
    ({ subscriptionId, nextCursor, coverageInterval }) =>
      nextCursor.subscriptionId === subscriptionId &&
      coverageInterval.subscriptionId === subscriptionId &&
      Number(coverageInterval.cursorVersion) === Number(nextCursor.version),
    { expected: "batch cursor and coverage interval bound to the same subscription and version" },
  ),
);
export type ObservationFactBatch = typeof ObservationFactBatch.Type;

export const ObservationCollectorError = Schema.Union([
  strictTaggedStruct("rate_limited", {
    sourceKind: ObservationSourceKind,
    retryAfterMs: Schema.optionalKey(NonNegativeInt),
    retryAt: Schema.optionalKey(ObservationInstant),
  }),
  strictTaggedStruct("auth_failed", {
    sourceKind: ObservationSourceKind,
    reason: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  }),
  strictTaggedStruct("transient_unavailable", {
    sourceKind: ObservationSourceKind,
    retryAfterMs: Schema.optionalKey(NonNegativeInt),
  }),
  strictTaggedStruct("invalid_config", {
    sourceKind: ObservationSourceKind,
    configVersion: PositiveInt,
    field: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  }),
  strictTaggedStruct("unsupported_source_kind", {
    sourceKind: Schema.String,
  }),
]);
export type ObservationCollectorError = typeof ObservationCollectorError.Type;

export interface ObservationCollectorDriver<Config = unknown, R = never> {
  readonly definition: EnvironmentSourceDefinition<Config>;
  readonly collect: (
    subscription: ScopedObservationSubscription,
    cursor: ObservationCursor | null,
    budget: ObservationCollectBudget,
  ) => Effect.Effect<ObservationFactBatch, ObservationCollectorError, R>;
}

export const defineObservationCollectorDriver = <Config = unknown, R = never>(
  driver: ObservationCollectorDriver<Config, R>,
): ObservationCollectorDriver<Config, R> => driver;

export function makeSubscriptionConfigDecoder<Config>(
  definition: EnvironmentSourceDefinition<Config>,
): (
  subscription: ScopedObservationSubscription,
) => Effect.Effect<Config, ObservationCollectorError> {
  const decodeConfig = Schema.decodeUnknownOption(definition.configSchema, {
    onExcessProperty: "error",
  });
  return (subscription) => {
    if (subscription.sourceKind !== definition.kind) {
      return Effect.fail({
        _tag: "unsupported_source_kind",
        sourceKind: subscription.sourceKind,
      });
    }
    if (
      subscription.trustTier !== definition.trustTier ||
      subscription.configVersion !== definition.configVersion
    ) {
      return Effect.fail({
        _tag: "invalid_config",
        sourceKind: definition.kind,
        configVersion: PositiveInt.make(definition.configVersion),
        field: subscription.trustTier !== definition.trustTier ? "trustTier" : "configVersion",
      });
    }
    return Effect.fromOption(decodeConfig(subscription.config)).pipe(
      Effect.mapError(() => ({
        _tag: "invalid_config" as const,
        sourceKind: definition.kind,
        configVersion: PositiveInt.make(definition.configVersion),
        field: "config",
      })),
    );
  };
}
