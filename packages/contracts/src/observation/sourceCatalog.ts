import * as Schema from "effect/Schema";

import { PositiveInt, TrimmedNonEmptyString } from "../protocol/identity/baseSchemas.ts";
import { ObservationSourceKind } from "./truth/sourceKind.ts";

export const ObservationSourceConfigField = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  required: Schema.Boolean,
  valueKind: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  description: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
});
export type ObservationSourceConfigField = typeof ObservationSourceConfigField.Type;

export const ObservationSourceCatalogEntry = Schema.Struct({
  kind: ObservationSourceKind,
  trustTier: Schema.Literals(["external_untrusted", "host_local"]),
  configVersion: PositiveInt,
  supportedCoverageModes: Schema.Array(
    Schema.Literals(["full_catchup", "latest_snapshot", "push_stream"]),
  ),
  fields: Schema.Array(ObservationSourceConfigField),
});
export type ObservationSourceCatalogEntry = typeof ObservationSourceCatalogEntry.Type;

export const ObservationSourceCatalogRequest = Schema.Struct({});
export type ObservationSourceCatalogRequest = typeof ObservationSourceCatalogRequest.Type;

export const ObservationSourceCatalogResponse = Schema.Struct({
  sources: Schema.Array(ObservationSourceCatalogEntry),
});
export type ObservationSourceCatalogResponse = typeof ObservationSourceCatalogResponse.Type;
