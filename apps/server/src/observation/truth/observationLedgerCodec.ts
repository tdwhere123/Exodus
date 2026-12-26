import { SourceOwner } from "@exodus/contracts/source";
import {
  ObservationFactRecord,
  type ObservationConsumerScope,
} from "@exodus/observation-core/feed";
import {
  ObservationCoverageMode,
  ObservationHistoryGap,
  ObservationSourceKind,
  type AnyEnvironmentSourceDefinition,
  type SourceTrustTier,
} from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { builtinObservationSourceDefinitions } from "../subscription/builtinSourceCatalog.ts";
import { canonicalObservationSourceKind } from "../subscription/sourceKindSupport.ts";
import { lookupSourceDefinition } from "./sourceRestartPolicy.ts";
import { observationPayloadDigest } from "./observationStore.ts";

const decodeKind = Schema.decodeUnknownEffect(ObservationSourceKind);

export const readSourceKind = (stored: string) =>
  decodeKind(canonicalObservationSourceKind(stored));

export function sourceTrustTier(
  kind: ObservationSourceKind,
  definitions: ReadonlyArray<AnyEnvironmentSourceDefinition> = builtinObservationSourceDefinitions,
): SourceTrustTier {
  return (
    lookupSourceDefinition(kind, definitions)?.trustTier ??
    lookupSourceDefinition(kind, builtinObservationSourceDefinitions)?.trustTier ??
    "external_untrusted"
  );
}

export function sourceOwnerInput(kind: string, id: string): unknown {
  switch (kind) {
    case "user_private":
      return { kind };
    case "bot_private":
      return { kind, botId: id };
    case "project":
      return { kind, projectId: id };
    case "room":
      return { kind, roomId: id };
    default:
      return { kind };
  }
}

const CoverageDetails = Schema.Struct({
  coverageMode: ObservationCoverageMode,
  historyGap: Schema.NullOr(ObservationHistoryGap),
});
// Automation consumes terminal markers by interval identity. Public coverage
// keeps the same shape for both old and new ledger rows.
const ArchivedCoverage = Schema.Struct({
  ...CoverageDetails.fields,
  offlineWindowEnd: Schema.optionalKey(
    Schema.Struct({
      batch: Schema.NonEmptyString,
      state: Schema.Literals(["closed", "invalidated"]),
    }),
  ),
});
export type OfflineWindowEnd = NonNullable<typeof ArchivedCoverage.Type.offlineWindowEnd>;
const CursorDetailsJson = Schema.fromJsonString(
  Schema.Struct({ ...CoverageDetails.fields, version: Schema.Int }),
);
const FactDetailsJson = Schema.fromJsonString(
  Schema.Struct({
    entityKey: ObservationFactRecord.fields.entityKey,
    stateSnapshot: ObservationFactRecord.fields.stateSnapshot,
    correlationHints: ObservationFactRecord.fields.correlationHints,
  }),
);

export const decodeCoverageDetails = Schema.decodeUnknownEffect(
  Schema.fromJsonString(CoverageDetails),
);
export const decodeCursorDetails = Schema.decodeUnknownEffect(CursorDetailsJson);
export const decodeFactDetails = Schema.decodeUnknownEffect(FactDetailsJson);
export const encodeCoverageDetails = Schema.encodeEffect(Schema.fromJsonString(ArchivedCoverage));
export const encodeCursorDetails = Schema.encodeEffect(CursorDetailsJson);
export const encodeFactDetails = Schema.encodeEffect(FactDetailsJson);

// The established projection port represents gaps as a mode and has no push-stream mode.
export function projectionCoverage({ coverageMode, historyGap }: typeof CoverageDetails.Type) {
  return {
    coverageMode:
      historyGap !== null
        ? ("history_gap" as const)
        : coverageMode === "push_stream"
          ? ("latest_snapshot" as const)
          : coverageMode,
    gapReason: historyGap?.reason ?? null,
  };
}

export const decodeSourceOwner = Schema.decodeUnknownEffect(SourceOwner);

export function scopeKey(scope: Partial<ObservationConsumerScope>) {
  return observationPayloadDigest(
    JSON.stringify([
      scope.consumer ?? null,
      scope.consumerId ?? null,
      scope.subscriptionId ?? null,
      scope.sourceKind ?? null,
      scope.botId ?? null,
    ]),
  );
}

export const parseOffset = Effect.fn("ObservationChangeFeed.parseOffset")(function* (
  token: string | null,
  key: string,
) {
  if (token === null) return 0;
  const match = /^([0-9a-f]{64}):([1-9][0-9]*)$/.exec(token);
  const offset = Number(match?.[2]);
  if (match === null || !Number.isSafeInteger(offset)) {
    return yield* Effect.fail({ _tag: "invalid_cursor", reason: "malformed" } as const);
  }
  if (match[1] !== key) {
    return yield* Effect.fail({ _tag: "invalid_cursor", reason: "consumer_mismatch" } as const);
  }
  return offset;
});
