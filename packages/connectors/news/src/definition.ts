// @effect-diagnostics-next-line nodeBuiltinImport:off -- Filter digests hash the canonical subscription config.
import * as NodeCrypto from "node:crypto";

import { PositiveInt, TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import { defineEnvironmentSource, ObservationSourceKind } from "@exodus/observation-core/source";
import { ScopedObservationSubscription } from "@exodus/observation-core/collector";
import { NewsPageKey, type ObservationSubscription } from "@exodus/contracts/observation";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const NEWS_SOURCE_KIND = ObservationSourceKind.make("external.news");
const NEWS_MIN_POLL_INTERVAL_SECONDS = 900;
export const NEWS_DEFAULT_POLL_INTERVAL_SECONDS = 900;
const NEWS_MAX_POLL_INTERVAL_SECONDS = 86_400;
const NEWS_DEFAULT_MAX_ITEMS = 20;
const NEWS_MAX_ITEMS = 40;
export const NEWS_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const NEWS_DEFAULT_AUDIENCE = { kind: "user_private" } as const;

const strictStruct = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });

const Keyword = TrimmedNonEmptyString.check(Schema.isMaxLength(64));

export const NewsPollIntervalSeconds = Schema.Int.check(
  Schema.isBetween({
    minimum: NEWS_MIN_POLL_INTERVAL_SECONDS,
    maximum: NEWS_MAX_POLL_INTERVAL_SECONDS,
  }),
);
export type NewsPollIntervalSeconds = typeof NewsPollIntervalSeconds.Type;

export const NewsMaxItems = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: NEWS_MAX_ITEMS }),
);
export type NewsMaxItems = typeof NewsMaxItems.Type;

/** Canonical http(s) URL, or undefined when the input cannot be stored as a feed target. */
export function canonicalNewsFeedUrl(input: string): string | undefined {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username !== "" || url.password !== "") return undefined;
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (hostname.length === 0 || hostname.includes("%")) return undefined;
  url.username = "";
  url.password = "";
  url.hostname = hostname;
  url.hash = "";
  if (
    (url.protocol === "http:" && url.port === "80") ||
    (url.protocol === "https:" && url.port === "443")
  ) {
    url.port = "";
  }
  const params = [...url.searchParams.entries()].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  url.search = "";
  for (const [key, value] of params) url.searchParams.append(key, value);
  const canonical = url.toString();
  return canonical.length <= 512 ? canonical : undefined;
}

const NewsFeedUrl = TrimmedNonEmptyString.check(Schema.isMaxLength(2048)).check(
  Schema.makeFilter((value) => canonicalNewsFeedUrl(value) !== undefined, {
    expected: "an http(s) feed URL without credentials",
  }),
);

const fitsCollectorFilter = Schema.is(ScopedObservationSubscription.fields.normalizedFilter);
const NewsConfigFields = strictStruct({
  feedUrl: NewsFeedUrl,
  listKey: Schema.optionalKey(NewsPageKey),
  regionKey: Schema.optionalKey(NewsPageKey),
  titleIncludes: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(160))),
  keywords: Schema.optionalKey(
    Schema.Array(Keyword).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
  ),
  pollIntervalSeconds: Schema.optionalKey(NewsPollIntervalSeconds),
  maxItems: Schema.optionalKey(NewsMaxItems),
});
export type NewsSubscriptionConfig = typeof NewsConfigFields.Type;
export const NewsSubscriptionConfig = NewsConfigFields.check(
  Schema.makeFilter(
    (config) =>
      !config.regionKey ||
      (!config.listKey &&
        !config.keywords &&
        !config.titleIncludes &&
        (config.maxItems === undefined || config.maxItems === 1)),
  ),
  Schema.makeFilter((config) => fitsCollectorFilter(normalizeNewsFilterDigest(config))),
);

export function normalizeNewsTarget(config: NewsSubscriptionConfig): string {
  return canonicalNewsFeedUrl(config.feedUrl) ?? config.feedUrl.trim();
}

export function canonicalNewsFilter(config: NewsSubscriptionConfig) {
  const keywords = [
    ...new Set((config.keywords ?? []).map((keyword) => keyword.trim().toLowerCase())),
  ].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return {
    ...(config.listKey ? { listKey: config.listKey } : {}),
    ...(config.regionKey ? { regionKey: config.regionKey } : {}),
    keywords,
    maxItems: resolveNewsMaxItems(config),
    pollIntervalSeconds: config.pollIntervalSeconds ?? NEWS_DEFAULT_POLL_INTERVAL_SECONDS,
    titleIncludes: config.titleIncludes?.trim().toLowerCase() ?? "",
  };
}

export function normalizeNewsFilterDigest(config: NewsSubscriptionConfig): string {
  const body = JSON.stringify(canonicalNewsFilter(config));
  const digest = NodeCrypto.createHash("sha256").update(body, "utf8").digest("hex");
  return `news:v1:${digest}:${body}`;
}

export function resolveNewsPollIntervalMs(config: NewsSubscriptionConfig): number {
  return (config.pollIntervalSeconds ?? NEWS_DEFAULT_POLL_INTERVAL_SECONDS) * 1_000;
}

export function resolveNewsMaxItems(config: NewsSubscriptionConfig): number {
  return config.regionKey ? 1 : (config.maxItems ?? NEWS_DEFAULT_MAX_ITEMS);
}

export const NEWS_CREDENTIAL_SCOPE_KEY = "user:news";

const decodeNewsConfig = Schema.decodeUnknownOption(NewsSubscriptionConfig);
const FilterBody = Schema.Struct({
  listKey: Schema.optionalKey(NewsPageKey),
  regionKey: Schema.optionalKey(NewsPageKey),
  keywords: Schema.Array(Schema.String),
  maxItems: Schema.Int,
  pollIntervalSeconds: Schema.Int,
  titleIncludes: Schema.String,
});
const decodeFilterBody = Schema.decodeUnknownOption(FilterBody);

export function newsCollectionConfig(
  subscription: Pick<ObservationSubscription, "targetKey" | "filterDigest" | "credentialScopeKey">,
): NewsSubscriptionConfig | undefined {
  if (subscription.credentialScopeKey !== NEWS_CREDENTIAL_SCOPE_KEY) return undefined;
  const feedUrl = canonicalNewsFeedUrl(subscription.targetKey);
  if (feedUrl === undefined || feedUrl !== subscription.targetKey) return undefined;
  const digest = subscription.filterDigest;
  const marker = "news:v1:";
  if (!digest.startsWith(marker) || digest.length < marker.length + 65) return undefined;
  if (digest[marker.length + 64] !== ":") return undefined;
  let body: unknown;
  try {
    body = JSON.parse(digest.slice(marker.length + 65)) as unknown;
  } catch {
    return undefined;
  }
  const parsed = decodeFilterBody(body);
  if (Option.isNone(parsed)) return undefined;
  const value = parsed.value;
  const config = {
    feedUrl,
    ...(value.listKey ? { listKey: value.listKey } : {}),
    ...(value.regionKey ? { regionKey: value.regionKey } : {}),
    ...(value.titleIncludes === "" ? {} : { titleIncludes: value.titleIncludes }),
    ...(value.keywords.length === 0 ? {} : { keywords: [...value.keywords] }),
    pollIntervalSeconds: value.pollIntervalSeconds,
    maxItems: value.maxItems,
  };
  const decoded = decodeNewsConfig(config);
  if (Option.isNone(decoded)) return undefined;
  if (normalizeNewsFilterDigest(decoded.value) !== digest) return undefined;
  return decoded.value;
}

export function newsPollIntervalMs(subscription: ObservationSubscription): number | undefined {
  const config = newsCollectionConfig(subscription);
  return config === undefined ? undefined : resolveNewsPollIntervalMs(config);
}

function describeNewsSource(config: NewsSubscriptionConfig): string {
  return normalizeNewsTarget(config);
}

export const newsSourceDefinition = defineEnvironmentSource<NewsSubscriptionConfig>({
  kind: NEWS_SOURCE_KIND,
  trustTier: "external_untrusted",
  configVersion: PositiveInt.make(1),
  configSchema: NewsSubscriptionConfig,
  supportedCoverageModes: ["latest_snapshot"],
  entityOrder: "cursor",
  normalizeTarget: normalizeNewsTarget,
  normalizeFilter: normalizeNewsFilterDigest,
  reuseByConfig: true,
  describeSource: describeNewsSource,
  // History and subscription grants belong to one canonical address.
  admitSubscription: (sub, previous) =>
    (!previous || previous.targetKey === sub.targetKey) &&
    sub.schedule === null &&
    sub.nextDueAt === null &&
    newsCollectionConfig(sub) !== undefined,
});
