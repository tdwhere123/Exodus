import { FormalSourceCatalogCursor } from "@exodus/contracts/source";
import {
  PositiveInt,
  TrimmedNonEmptyString,
  BotId,
  ObservationEventId,
  ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import { ObservationInstant } from "@exodus/contracts/observation";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import {
  ObservationAudience,
  ObservationBaselineSnapshot,
  ObservationCorrelationHint,
  ObservationSourceRevisionRef,
} from "./collector.ts";
import {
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

export const ObservationFeedConsumerKind = Schema.Literals([
  "automation",
  "workflow",
  "awareness",
  "alaya",
]);
export type ObservationFeedConsumerKind = typeof ObservationFeedConsumerKind.Type;

export const ObservationFeedCursor = strictStruct({
  consumer: ObservationFeedConsumerKind,
  token: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
}).pipe(Schema.brand("ObservationFeedCursor"));
export type ObservationFeedCursor = typeof ObservationFeedCursor.Type;

/** Persist both positions together after applying facts, then withdrawals by sourceId.
 * A quiet feed still needs catalog polling. Neither cursor is a collection cursor. */
export const ObservationSourceCheckpoint = strictStruct({
  scopeKey: TrimmedNonEmptyString,
  feed: Schema.NullOr(ObservationFeedCursor),
  catalog: Schema.NullOr(FormalSourceCatalogCursor),
});
export type ObservationSourceCheckpoint = typeof ObservationSourceCheckpoint.Type;

export const ObservationConsumerScope = strictStruct({
  consumer: ObservationFeedConsumerKind,
  consumerId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  subscriptionId: Schema.optionalKey(ObservationSubscriptionId),
  botId: Schema.optionalKey(BotId),
  sourceKind: Schema.optionalKey(ObservationSourceKind),
});
export type ObservationConsumerScope = typeof ObservationConsumerScope.Type;

export const ObservationFactRecord = strictStruct({
  eventId: ObservationEventId,
  subscriptionId: ObservationSubscriptionId,
  sourceKind: ObservationSourceKind,
  trustTier: SourceTrustTier,
  dedupeKey: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  sourceRef: ObservationSourceRevisionRef,
  audience: ObservationAudience,
  occurredAt: ObservationInstant,
  receivedAt: ObservationInstant,
  relayReceivedAt: Schema.NullOr(ObservationInstant),
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  payload: Schema.Json,
  entityKey: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
  stateSnapshot: Schema.optionalKey(Schema.Json),
  correlationHints: Schema.Array(ObservationCorrelationHint),
  createdAt: ObservationInstant,
}).check(
  Schema.makeFilter(
    ({ entityKey, stateSnapshot }) => stateSnapshot === undefined || entityKey !== undefined,
    { expected: "entityKey when stateSnapshot is present" },
  ),
);
export type ObservationFactRecord = typeof ObservationFactRecord.Type;

export const ObservationBaselineRecord = strictStruct({
  subscriptionId: ObservationSubscriptionId,
  entityKey: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  state: Schema.Json,
  sourceRef: ObservationSourceRevisionRef,
  observedAt: ObservationInstant,
  updatedAt: ObservationInstant,
});
export type ObservationBaselineRecord = typeof ObservationBaselineRecord.Type;

export const ObservationCoverageSummary = strictStruct({
  cursor: Schema.NullOr(ObservationCursor),
  intervals: Schema.Array(ObservationCoverageInterval),
  hasHistoryGap: Schema.Boolean,
  latestGap: Schema.NullOr(ObservationHistoryGap),
}).check(
  Schema.makeFilter(({ hasHistoryGap, latestGap }) => hasHistoryGap === (latestGap !== null), {
    expected: "hasHistoryGap matching presence of latestGap",
  }),
);
export type ObservationCoverageSummary = typeof ObservationCoverageSummary.Type;

export const ObservationTruthSnapshot = strictStruct({
  subscriptionId: ObservationSubscriptionId,
  sourceKind: ObservationSourceKind,
  trustTier: SourceTrustTier,
  cursor: Schema.NullOr(ObservationCursor),
  coverage: ObservationCoverageSummary,
  baseline: Schema.NullOr(ObservationBaselineSnapshot),
  entities: Schema.Array(ObservationBaselineRecord),
  recentFacts: Schema.Array(ObservationFactRecord),
  capturedAt: ObservationInstant,
});
export type ObservationTruthSnapshot = typeof ObservationTruthSnapshot.Type;

export const ObservationFeedCoverage = strictStruct({
  intervals: Schema.Array(ObservationCoverageInterval),
  gaps: Schema.Array(ObservationHistoryGap),
  hasHistoryGap: Schema.Boolean,
}).check(
  Schema.makeFilter(({ hasHistoryGap, gaps }) => hasHistoryGap === gaps.length > 0, {
    expected: "hasHistoryGap matching non-empty gaps",
  }),
);
export type ObservationFeedCoverage = typeof ObservationFeedCoverage.Type;

export const ObservationFeedChange = Schema.Union([
  strictTaggedStruct("fact", {
    sequence: PositiveInt,
    cursor: ObservationFeedCursor,
    fact: ObservationFactRecord,
  }),
  strictTaggedStruct("gap", {
    sequence: PositiveInt,
    cursor: ObservationFeedCursor,
    subscriptionId: ObservationSubscriptionId,
    gap: ObservationHistoryGap,
  }),
]);
export type ObservationFeedChange = typeof ObservationFeedChange.Type;

export const ObservationFeedPage = strictStruct({
  changes: Schema.Array(ObservationFeedChange),
  facts: Schema.Array(ObservationFactRecord),
  nextCursor: Schema.NullOr(ObservationFeedCursor),
  hasMore: Schema.Boolean,
  coverage: ObservationFeedCoverage,
}).check(
  Schema.makeFilter(({ hasMore, nextCursor }) => !hasMore || nextCursor !== null, {
    expected: "non-null nextCursor when hasMore is true",
  }),
);
export type ObservationFeedPage = typeof ObservationFeedPage.Type;

export const ObservationFactListPage = strictStruct({
  facts: Schema.Array(ObservationFactRecord),
  nextCursor: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
  hasMore: Schema.Boolean,
  coverage: ObservationFeedCoverage,
}).check(
  Schema.makeFilter(({ hasMore, nextCursor }) => !hasMore || nextCursor !== null, {
    expected: "non-null nextCursor when hasMore is true",
  }),
);
export type ObservationFactListPage = typeof ObservationFactListPage.Type;

export const ObservationTruthSnapshotQuery = strictStruct({
  subscriptionId: ObservationSubscriptionId,
  factLimit: Schema.optionalKey(PositiveInt),
});
export type ObservationTruthSnapshotQuery = typeof ObservationTruthSnapshotQuery.Type;

export const ObservationFactsQuery = strictStruct({
  subscriptionId: Schema.optionalKey(ObservationSubscriptionId),
  sourceKind: Schema.optionalKey(ObservationSourceKind),
  afterCursor: Schema.optionalKey(
    Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
  ),
  limit: PositiveInt,
});
export type ObservationFactsQuery = typeof ObservationFactsQuery.Type;

export const ObservationFeedError = Schema.Union([
  strictTaggedStruct("invalid_cursor", {
    reason: Schema.Literals(["malformed", "consumer_mismatch", "expired"]),
  }),
  strictTaggedStruct("subscription_not_found", {
    subscriptionId: ObservationSubscriptionId,
  }),
  strictTaggedStruct("unauthorized_scope", {
    reason: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  }),
  strictTaggedStruct("internal_fault", {}),
]);
export type ObservationFeedError = typeof ObservationFeedError.Type;

export const ObservationChangeFeedEvent = Schema.Union([
  strictTaggedStruct("facts", {
    page: ObservationFeedPage,
  }),
  strictTaggedStruct("gap_detected", {
    subscriptionId: ObservationSubscriptionId,
    gap: ObservationHistoryGap,
    cursor: ObservationFeedCursor,
  }),
  strictTaggedStruct("resync_required", {
    reason: Schema.Literals(["cursor_expired", "stream_reset"]),
  }),
]);
export type ObservationChangeFeedEvent = typeof ObservationChangeFeedEvent.Type;

export class ObservationTruthQuery extends Context.Service<
  ObservationTruthQuery,
  {
    readonly readTruthSnapshot: (
      query: ObservationTruthSnapshotQuery,
    ) => Effect.Effect<ObservationTruthSnapshot, ObservationFeedError>;
    readonly listFacts: (
      query: ObservationFactsQuery,
    ) => Effect.Effect<ObservationFactListPage, ObservationFeedError>;
    readonly readCoverage: (
      subscriptionId: ObservationSubscriptionId,
    ) => Effect.Effect<ObservationCoverageSummary, ObservationFeedError>;
  }
>()("@exodus/observation-core/feed/ObservationTruthQuery") {}

export class ObservationChangeFeed extends Context.Service<
  ObservationChangeFeed,
  {
    readonly readAfter: (
      consumerScope: ObservationConsumerScope,
      afterCursor: ObservationFeedCursor | null,
      limit: typeof PositiveInt.Type,
    ) => Effect.Effect<ObservationFeedPage, ObservationFeedError>;
    readonly subscribe: (
      consumerScope: ObservationConsumerScope,
      afterCursor: ObservationFeedCursor | null,
    ) => Stream.Stream<ObservationChangeFeedEvent, ObservationFeedError>;
  }
>()("@exodus/observation-core/feed/ObservationChangeFeed") {}
