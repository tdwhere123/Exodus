import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "../protocol/identity/baseSchemas.ts";
import { ObservationInstant, ObservationSourceKind } from "./truth/sourceKind.ts";

export const EventSearchToolName = "exodus_events_search";
export const EventReadToolName = "exodus_events_read";

const term = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
const cursor = Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(4096)));
export const EventSearchInput = Schema.Struct({
  query: Schema.optionalKey(term),
  sourceKind: Schema.optionalKey(ObservationSourceKind),
  subscriptionId: Schema.optionalKey(term),
  eventType: Schema.optionalKey(term),
  from: Schema.optionalKey(ObservationInstant),
  through: Schema.optionalKey(ObservationInstant),
  cursor,
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 }))),
});
export const EventReadInput = Schema.Struct({
  eventId: term,
  revision: Schema.Int.check(Schema.isGreaterThan(0)),
  cursor,
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65536 }))),
});
const status = Schema.Literals(["ok", "unavailable"]);
export const EventSearchHit = Schema.Struct({
  eventId: Schema.String,
  subscriptionId: Schema.String,
  sourceKind: Schema.String,
  eventType: Schema.NullOr(Schema.String),
  summaryTitle: Schema.String,
  occurredAt: Schema.String,
  revision: Schema.Int,
  sourceRef: Schema.Struct({ sourceId: Schema.String, revision: Schema.Int }),
  // Absent before the first page, null once this attempt has read the whole revision.
  resumeCursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export const EventSearchResult = Schema.Struct({
  status,
  items: Schema.Array(EventSearchHit),
  nextCursor: Schema.NullOr(Schema.String),
});
export const EventReadResult = Schema.Struct({
  status,
  text: Schema.NullOr(Schema.String),
  nextCursor: Schema.NullOr(Schema.String),
});
