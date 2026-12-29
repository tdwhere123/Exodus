import * as Schema from "effect/Schema";

import { BotId, EntityVersion, ObservationSubscriptionId } from "../protocol/identity/ids.ts";
import { PositiveInt, ProjectId, TrimmedNonEmptyString } from "../protocol/identity/baseSchemas.ts";
import { ObservationSourceKind } from "./truth/sourceKind.ts";
import type { ObservationSubscription } from "./truth/observation.ts";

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

const StoredSourceRequest = Schema.Struct({
  kind: Schema.Literal("stored"),
  subscriptionId: ObservationSubscriptionId,
  version: EntityVersion,
});

export function forgeSourceKind(kind: string) {
  switch (kind) {
    case "builtin.pull-request":
    case "pull_request":
      return "pull_request" as const;
    case "builtin.issue":
    case "issue":
      return "issue" as const;
  }
}

// Registered polls publish their own evidence. News and Forge also expose an
// explicit unchecked state before their first attempt on a new version.
export function hasCollectionAttempts({
  sourceKind,
  collection,
}: Pick<ObservationSubscription, "sourceKind" | "collection">) {
  return (
    collection !== undefined ||
    sourceKind === "external.news" ||
    forgeSourceKind(sourceKind) !== undefined
  );
}

// Each connector's strict config schema owns the fields and normalization.
const ForgeConfig = Schema.Record(Schema.String, Schema.Json);
export const ForgeSourceRequest = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("prepare"),
    projectId: ProjectId,
    sourceKind: Schema.Literals(["pull_request", "issue"]),
    config: ForgeConfig,
  }),
  StoredSourceRequest,
]);
export type ForgeSourceRequest = typeof ForgeSourceRequest.Type;
export const ForgeSourceResponse = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ready"),
    projectId: ProjectId,
    sourceKind: Schema.Literals(["pull_request", "issue"]),
    config: ForgeConfig,
    targetKey: TrimmedNonEmptyString,
    credentialScopeKey: TrimmedNonEmptyString,
    filterDigest: TrimmedNonEmptyString,
  }),
  Schema.Struct({ status: Schema.Literals(["invalid", "restricted", "unavailable"]) }),
]);
export type ForgeSourceResponse = typeof ForgeSourceResponse.Type;

const GrantRevision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
// A delegated request names one direct HTTPS feed. The host also pins the destination address.
export function publicFeedTarget(raw: string) {
  const url = URL.parse(raw);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hostname.endsWith(".") ||
    /[?#]/.test(url.href) ||
    url.href.length > 512
  )
    return;
  return url.href;
}
export const PublicFeedGrantRequest = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("read"), botId: BotId }),
  Schema.Struct({
    kind: Schema.Literal("set"),
    botId: BotId,
    enabled: Schema.Boolean,
    expectedRevision: GrantRevision,
  }),
]);
export type PublicFeedGrantRequest = typeof PublicFeedGrantRequest.Type;
export const PublicFeedGrantResponse = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ready"),
    botId: BotId,
    enabled: Schema.Boolean,
    revision: GrantRevision,
    recent: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          receiptId: TrimmedNonEmptyString,
          createdAt: TrimmedNonEmptyString,
          feedUrl: TrimmedNonEmptyString,
          grantRevision: PositiveInt,
          outcome: Schema.Literals(["success", "error"]),
        }),
      ),
    ),
  }),
  Schema.Struct({
    status: Schema.Literals(["conflict", "restricted", "unavailable", "unsupported"]),
  }),
]);
export type PublicFeedGrantResponse = typeof PublicFeedGrantResponse.Type;

export const NewsPageKey = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const ExampleUrl = TrimmedNonEmptyString.check(Schema.isMaxLength(512));
const RegionText = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export const NewsSourceRequest = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("preview"),
    examples: Schema.optionalKey(Schema.Tuple([ExampleUrl, ExampleUrl])),
    regionText: Schema.optionalKey(RegionText),
    regionKey: Schema.optionalKey(NewsPageKey),
    listKey: Schema.optionalKey(NewsPageKey),
    feedUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
    keywords: Schema.optionalKey(
      Schema.Array(Schema.String.check(Schema.isMaxLength(64))).check(Schema.isMaxLength(8)),
    ),
    titleIncludes: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(160))),
    pollIntervalSeconds: Schema.optionalKey(Schema.Int),
    maxItems: Schema.optionalKey(Schema.Int),
  }),
  StoredSourceRequest,
]);
export type NewsSourceRequest = typeof NewsSourceRequest.Type;

export const NewsSourceCandidate = Schema.Struct({
  listKey: Schema.optionalKey(NewsPageKey),
  regionKey: Schema.optionalKey(NewsPageKey),
  targetKey: TrimmedNonEmptyString,
  credentialScopeKey: TrimmedNonEmptyString,
  filterDigest: TrimmedNonEmptyString,
  keywords: Schema.Array(Schema.String),
  titleIncludes: Schema.String,
  pollIntervalSeconds: Schema.Int,
  maxItems: Schema.Int,
  name: Schema.String,
  samples: Schema.Array(Schema.String).check(Schema.isMaxLength(3)),
  state: Schema.Literals(["matched", "empty", "filtered", "stored"]),
});
export type NewsSourceCandidate = typeof NewsSourceCandidate.Type;

export const NewsSourceResponse = Schema.Struct({
  status: Schema.Literals([
    "ready",
    "incomplete",
    "invalid",
    "restricted",
    "timeout",
    "unavailable",
    "no_feed",
    "invalid_samples",
    "ambiguous",
    "drift",
    "parse_error",
    "forge",
  ]),
  candidates: Schema.Array(NewsSourceCandidate).check(Schema.isMaxLength(4)),
  pageUrl: Schema.optionalKey(ExampleUrl),
  regions: Schema.optionalKey(
    Schema.Array(Schema.Struct({ regionKey: NewsPageKey, text: RegionText })).check(
      Schema.isMaxLength(24),
    ),
  ),
  examples: Schema.optionalKey(
    Schema.Array(Schema.Struct({ url: ExampleUrl, title: TrimmedNonEmptyString })).check(
      Schema.isMaxLength(16),
    ),
  ),
});
export type NewsSourceResponse = typeof NewsSourceResponse.Type;

const memorySampleLimit = 120;
const heavyIntervalMs = 800;
// The shortest regular sampling interval bounds what the retained history can
// prove. Extra refreshes can shorten the actual window at collection time.
export const HOST_MEMORY_HISTORY = {
  sampleLimit: memorySampleLimit,
  heavyIntervalMs,
  maxSeconds: Math.floor(((memorySampleLimit - 1) * heavyIntervalMs) / 1_000),
} as const;
const memoryDuration = PositiveInt.check(
  Schema.isLessThanOrEqualTo(HOST_MEMORY_HISTORY.maxSeconds),
);

export const HostMemoryCondition = Schema.Struct({
  belowBytes: PositiveInt,
  belowSeconds: memoryDuration,
  recoverBytes: PositiveInt,
  recoverSeconds: memoryDuration,
}).check(Schema.makeFilter(({ belowBytes, recoverBytes }) => recoverBytes > belowBytes));
export type HostMemoryCondition = typeof HostMemoryCondition.Type;

export function hostObservationRecord(condition: HostMemoryCondition | "notices") {
  return {
    targetKey: "local-host",
    credentialScopeKey: "host:local",
    filterDigest:
      condition === "notices"
        ? "host-perception"
        : `memory:v1:${condition.belowBytes}:${condition.belowSeconds}:${condition.recoverBytes}:${condition.recoverSeconds}`,
  };
}

const noticeRecord = hostObservationRecord("notices");
export const isHostMemoryCondition = Schema.is(HostMemoryCondition);

export function decodeHostObservationRecord(
  record: ReturnType<typeof hostObservationRecord>,
): HostMemoryCondition | "notices" | undefined {
  if (
    record.targetKey !== noticeRecord.targetKey ||
    record.credentialScopeKey !== noticeRecord.credentialScopeKey
  )
    return undefined;
  if (record.filterDigest === noticeRecord.filterDigest) return "notices";
  const [, , belowBytes, belowSeconds, recoverBytes, recoverSeconds] =
    record.filterDigest.split(":");
  const condition = {
    belowBytes: Number(belowBytes),
    belowSeconds: Number(belowSeconds),
    recoverBytes: Number(recoverBytes),
    recoverSeconds: Number(recoverSeconds),
  };
  return isHostMemoryCondition(condition) &&
    hostObservationRecord(condition).filterDigest === record.filterDigest
    ? condition
    : undefined;
}
