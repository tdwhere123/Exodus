import * as Schema from "effect/Schema";

import { EventId, NonNegativeInt, PositiveInt } from "../../protocol/identity/baseSchemas.ts";
import {
  AutomationGrantId,
  ObservationCorrelationId,
  ObservationDeliveryId,
  ObservationEventId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceDisclosureId,
} from "../../protocol/identity/ids.ts";
import { ProjectionCursor } from "../../protocol/projection/projection.ts";
import {
  ObservationCorrelation,
  ObservationCoverageInterval,
  ObservationCursor,
  ObservationEvent,
  ObservationSubscription,
} from "../../observation/truth/observation.ts";
import { ObservationInstant } from "../../observation/truth/sourceKind.ts";
import { AutomationGrant, SourceDisclosureGrant } from "../grant/grants.ts";
import { ObservationRule } from "../rule/rules.ts";
import { ObservationDelivery } from "./delivery.ts";

export const ObservationProjectionSnapshot = Schema.Struct({
  cursor: ProjectionCursor,
  subscriptions: Schema.Array(ObservationSubscription),
  cursors: Schema.Array(ObservationCursor),
  coverageIntervals: Schema.Array(ObservationCoverageInterval),
  events: Schema.Array(ObservationEvent),
  correlations: Schema.Array(ObservationCorrelation),
  rules: Schema.Array(ObservationRule),
  deliveries: Schema.Array(ObservationDelivery),
  automationGrants: Schema.Array(AutomationGrant),
  disclosureGrants: Schema.Array(SourceDisclosureGrant),
});
export type ObservationProjectionSnapshot = typeof ObservationProjectionSnapshot.Type;

const observationSnapshotPageCollections = {
  subscriptions: Schema.optionalKey(Schema.Array(ObservationSubscription)),
  cursors: Schema.optionalKey(Schema.Array(ObservationCursor)),
  coverageIntervals: Schema.optionalKey(Schema.Array(ObservationCoverageInterval)),
  events: Schema.optionalKey(Schema.Array(ObservationEvent)),
  correlations: Schema.optionalKey(Schema.Array(ObservationCorrelation)),
  rules: Schema.optionalKey(Schema.Array(ObservationRule)),
  deliveries: Schema.optionalKey(Schema.Array(ObservationDelivery)),
  automationGrants: Schema.optionalKey(Schema.Array(AutomationGrant)),
  disclosureGrants: Schema.optionalKey(Schema.Array(SourceDisclosureGrant)),
};

export const ObservationProjectionSnapshotPage = Schema.Struct({
  kind: Schema.Literal("snapshotPage"),
  cursor: ProjectionCursor,
  pageIndex: NonNegativeInt,
  totalPages: Schema.optionalKey(PositiveInt),
  isLastPage: Schema.Boolean,
  ...observationSnapshotPageCollections,
}).check(
  Schema.makeFilter(
    (page) =>
      page.totalPages === undefined ||
      (page.pageIndex < page.totalPages &&
        page.isLastPage === (page.pageIndex === page.totalPages - 1)),
    { expected: "snapshotPage pageIndex and isLastPage consistent with totalPages" },
  ),
);
export type ObservationProjectionSnapshotPage = typeof ObservationProjectionSnapshotPage.Type;

export const ObservationProjectionKey = Schema.Union([
  Schema.Struct({
    entity: Schema.Literal("subscription"),
    subscriptionId: ObservationSubscriptionId,
  }),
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
  Schema.Struct({
    entity: Schema.Literal("coverage_interval"),
    value: ObservationCoverageInterval,
  }),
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
    snapshot: ObservationProjectionSnapshot,
  }),
  ObservationProjectionSnapshotPage,
  Schema.Struct({ kind: Schema.Literal("delta"), delta: ObservationProjectionDelta }),
  Schema.Struct({ kind: Schema.Literal("synchronized"), cursor: ProjectionCursor }),
  Schema.Struct({
    kind: Schema.Literal("snapshot_required"),
    reason: Schema.Literals(["cursor_expired", "stream_changed", "gap"]),
  }),
]);
export type ObservationProjectionStreamItem = typeof ObservationProjectionStreamItem.Type;
