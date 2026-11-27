import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// Canonical UTC timestamps also sort chronologically as SQLite text keys.
export const ObservationInstant = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
  Schema.makeFilter((value) => {
    const time = DateTime.make(value);
    return Option.isSome(time) && DateTime.formatIso(time.value) === value;
  }),
);
export type ObservationInstant = typeof ObservationInstant.Type;

export const LEGACY_OBSERVATION_SOURCE_KINDS = [
  "schedule",
  "webhook",
  "pull_request",
  "issue",
  "workflow",
  "host_perception",
] as const;

export const ObservationSourceKind = Schema.Union([
  Schema.Literals(LEGACY_OBSERVATION_SOURCE_KINDS),
  Schema.String.check(
    Schema.isMaxLength(128),
    Schema.isPattern(/^[a-z](?:[a-z0-9-]*[a-z0-9])?\.[a-z](?:[a-z0-9-]*[a-z0-9])?$/),
  ),
]);
export type ObservationSourceKind = typeof ObservationSourceKind.Type;
