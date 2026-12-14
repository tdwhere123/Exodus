import * as Schema from "effect/Schema";
import { PositiveInt, TrimmedNonEmptyString } from "../protocol/identity/baseSchemas.ts";
import {
  EntityVersion,
  ObservationDeliveryId,
  ObservationEventId,
  ObservationSubscriptionId,
} from "../protocol/identity/ids.ts";
import { SourceRevisionRef } from "../source/catalog/sources.ts";
import { ObservationInstant } from "./truth/sourceKind.ts";

const strict = <const Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });

export const InboxNotificationReference = strict({
  deliveryId: ObservationDeliveryId,
  eventId: ObservationEventId,
  sourceRef: SourceRevisionRef,
});
export type InboxNotificationReference = typeof InboxNotificationReference.Type;

export const InboxNotificationArchiveTarget = strict({
  ...InboxNotificationReference.fields,
  collectionGeneration: PositiveInt,
});
export type InboxNotificationArchiveTarget = typeof InboxNotificationArchiveTarget.Type;

export const InboxNotificationArchiveEntry = Schema.Struct({
  target: InboxNotificationArchiveTarget,
  version: Schema.NullOr(EntityVersion),
  archivedAt: Schema.NullOr(ObservationInstant),
  summaryTitle: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  occurredAt: ObservationInstant,
  subscriptionId: ObservationSubscriptionId,
});
export type InboxNotificationArchiveEntry = typeof InboxNotificationArchiveEntry.Type;

const InboxArchiveContinuation = TrimmedNonEmptyString.check(Schema.isMaxLength(2048));

export const InboxNotificationArchiveListRequest = Schema.Union([
  strict({
    kind: Schema.Literal("visible"),
    targets: Schema.Array(InboxNotificationReference).check(Schema.isMaxLength(128)),
  }),
  strict({
    kind: Schema.Literal("archived"),
    after: Schema.optionalKey(InboxArchiveContinuation),
    limit: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(80))),
  }),
]);
export type InboxNotificationArchiveListRequest = typeof InboxNotificationArchiveListRequest.Type;

export const InboxNotificationArchiveListResponse = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unavailable") }),
  Schema.Struct({ kind: Schema.Literal("invalid_cursor") }),
  Schema.Struct({
    kind: Schema.Literals(["visible", "archived"]),
    entries: Schema.Array(InboxNotificationArchiveEntry),
    nextCursor: Schema.NullOr(InboxArchiveContinuation),
  }),
]);
export type InboxNotificationArchiveListResponse = typeof InboxNotificationArchiveListResponse.Type;

export const InboxNotificationSetArchivedRequest = strict({
  target: InboxNotificationArchiveTarget,
  archived: Schema.Boolean,
  expectedVersion: Schema.NullOr(EntityVersion),
});
export type InboxNotificationSetArchivedRequest = typeof InboxNotificationSetArchivedRequest.Type;

export const InboxNotificationSetArchivedResponse = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unavailable") }),
  Schema.Struct({ kind: Schema.Literal("not_found") }),
  Schema.Struct({
    kind: Schema.Literals(["ok", "version_conflict"]),
    entry: InboxNotificationArchiveEntry,
  }),
]);
export type InboxNotificationSetArchivedResponse = typeof InboxNotificationSetArchivedResponse.Type;
