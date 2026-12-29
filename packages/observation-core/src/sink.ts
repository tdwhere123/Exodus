import {
  NonNegativeInt,
  TrimmedNonEmptyString,
  EntityVersion,
  ObservationEventId,
  ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import { ObservationInstant } from "@exodus/contracts/observation";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ObservationFactBatch, ObservationSourceRevisionRef } from "./collector.ts";
import { ObservationCursor, ObservationSourceKind } from "./source.ts";

const strictStruct = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });

const strictTaggedStruct = <const Tag extends string, Fields extends Schema.Struct.Fields>(
  tag: Tag,
  fields: Fields,
) => Schema.TaggedStruct(tag, fields).annotate({ parseOptions: { onExcessProperty: "error" } });

export const ObservationCommittedFactRef = strictStruct({
  dedupeKey: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  eventId: ObservationEventId,
  sourceRef: ObservationSourceRevisionRef,
  status: Schema.Literals(["recorded", "duplicate"]),
});
export type ObservationCommittedFactRef = typeof ObservationCommittedFactRef.Type;

export const ObservationCommitReceipt = strictStruct({
  subscriptionId: ObservationSubscriptionId,
  sourceKind: ObservationSourceKind,
  cursor: ObservationCursor,
  recordedCount: NonNegativeInt,
  duplicateCount: NonNegativeInt,
  recordedFacts: Schema.Array(ObservationCommittedFactRef),
  committedAt: ObservationInstant,
  baselineUpdated: Schema.Boolean,
}).check(
  Schema.makeFilter(
    ({ subscriptionId, cursor, recordedCount, duplicateCount, recordedFacts }) => {
      if (cursor.subscriptionId !== subscriptionId) return false;
      let recorded = 0;
      let duplicate = 0;
      for (const fact of recordedFacts) {
        if (fact.status === "recorded") recorded += 1;
        else duplicate += 1;
      }
      return recorded === recordedCount && duplicate === duplicateCount;
    },
    { expected: "commit counts and cursor matching the committed subscription receipt" },
  ),
);
export type ObservationCommitReceipt = typeof ObservationCommitReceipt.Type;

export const ObservationCommitRequest = strictStruct({
  batch: ObservationFactBatch,
  expectedCursorVersion: Schema.NullOr(EntityVersion),
});
export type ObservationCommitRequest = typeof ObservationCommitRequest.Type;

export const ObservationSinkError = Schema.Union([
  strictTaggedStruct("collection_invalidated", {
    subscriptionId: ObservationSubscriptionId,
  }),
  strictTaggedStruct("cursor_version_conflict", {
    subscriptionId: ObservationSubscriptionId,
    expectedCursorVersion: Schema.NullOr(EntityVersion),
    actualCursorVersion: Schema.NullOr(EntityVersion),
  }),
  strictTaggedStruct("subscription_inactive", {
    subscriptionId: ObservationSubscriptionId,
    status: Schema.Literals(["paused", "revoked", "deleted"]),
  }),
  strictTaggedStruct("subscription_not_found", {
    subscriptionId: ObservationSubscriptionId,
  }),
  strictTaggedStruct("unsupported_source_kind", {
    subscriptionId: ObservationSubscriptionId,
    sourceKind: Schema.String,
  }),
  strictTaggedStruct("internal_fault", {}),
]);
export type ObservationSinkError = typeof ObservationSinkError.Type;

/** The collector host owns this scope. It expires when the driver is released. */
export interface ObservationCollectionScope {
  readonly subscriptionId: ObservationSubscriptionId;
  readonly version: EntityVersion;
  readonly isActive: () => boolean;
}

export class ObservationFactSink extends Context.Service<
  ObservationFactSink,
  {
    readonly commit: (
      batch: ObservationFactBatch,
      expectedCursorVersion: EntityVersion | null,
      collection?: ObservationCollectionScope,
    ) => Effect.Effect<ObservationCommitReceipt, ObservationSinkError>;
  }
>()("@exodus/observation-core/sink/ObservationFactSink") {}
