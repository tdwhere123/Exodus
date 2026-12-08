// @effect-diagnostics-next-line nodeBuiltinImport:off -- Filter digests hash the canonical subscription config.
import * as NodeCrypto from "node:crypto";

import { PositiveInt, TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import { defineEnvironmentSource, ObservationSourceKind } from "@exodus/observation-core/source";
import * as Schema from "effect/Schema";

export const NEWS_SOURCE_KIND = ObservationSourceKind.make("external.news");
export const NEWS_MIN_POLL_INTERVAL_SECONDS = 900;
export const NEWS_DEFAULT_POLL_INTERVAL_SECONDS = 900;
export const NEWS_MAX_POLL_INTERVAL_SECONDS = 86_400;
export const NEWS_DEFAULT_MAX_ITEMS = 20;
export const NEWS_MAX_ITEMS = 40;
export const NEWS_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const NEWS_CREDENTIAL_SCOPE_KEY = "user:news";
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

export const NewsSubscriptionConfig = strictStruct({
  feedUrl: NewsFeedUrl,
  titleIncludes: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(160))),
  keywords: Schema.optionalKey(
    Schema.Array(Keyword).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
  ),
  pollIntervalSeconds: Schema.optionalKey(NewsPollIntervalSeconds),
  maxItems: Schema.optionalKey(NewsMaxItems),
});
export type NewsSubscriptionConfig = typeof NewsSubscriptionConfig.Type;

export function normalizeNewsTarget(config: NewsSubscriptionConfig): string {
  return canonicalNewsFeedUrl(config.feedUrl) ?? config.feedUrl.trim();
}

function canonicalNewsFilter(config: NewsSubscriptionConfig) {
  const keywords = [
    ...new Set((config.keywords ?? []).map((keyword) => keyword.trim().toLowerCase())),
  ].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return {
    keywords,
    maxItems: config.maxItems ?? NEWS_DEFAULT_MAX_ITEMS,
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
  return config.maxItems ?? NEWS_DEFAULT_MAX_ITEMS;
}

export function describeNewsSource(config: NewsSubscriptionConfig): string {
  return normalizeNewsTarget(config);
}

export const newsSourceDefinition = defineEnvironmentSource<NewsSubscriptionConfig>({
  kind: NEWS_SOURCE_KIND,
  trustTier: "external_untrusted",
  configVersion: PositiveInt.make(1),
  configSchema: NewsSubscriptionConfig,
  supportedCoverageModes: ["latest_snapshot"],
  normalizeTarget: normalizeNewsTarget,
  normalizeFilter: normalizeNewsFilterDigest,
  describeSource: describeNewsSource,
});
