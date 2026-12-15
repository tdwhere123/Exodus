import * as NodeNet from "node:net";

import {
  makeNewsCollectorDriver,
  type NewsFeedExchange,
  type NewsFeedFailure,
} from "@exodus/connector-news/collector";
import {
  NewsSubscriptionConfig,
  canonicalNewsFeedUrl,
  newsSourceDefinition,
  normalizeNewsFilterDigest,
  normalizeNewsTarget,
  resolveNewsPollIntervalMs,
} from "@exodus/connector-news/definition";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import {
  defineObservationCollectorDriver,
  type ObservationCollectorDriver,
} from "@exodus/observation-core/collector";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  DEFAULT_MAX_OUTBOUND_REDIRECTS,
  DEFAULT_OUTBOUND_DEADLINE_MS,
  OutboundUrlRejected,
  guardOutboundUrl,
  nodeOutboundLookup,
  pinnedOutboundFetch,
} from "../../platform/http/outboundUrlGuard.ts";

const isOutboundUrlRejected = Schema.is(OutboundUrlRejected);
const decodeNewsConfig = Schema.decodeUnknownOption(NewsSubscriptionConfig);
const FilterBody = Schema.Struct({
  keywords: Schema.Array(Schema.String),
  maxItems: Schema.Int,
  pollIntervalSeconds: Schema.Int,
  titleIncludes: Schema.String,
});
const decodeFilterBody = Schema.decodeUnknownOption(FilterBody);

const rateLimitUntil = new Map<string, number>();

// The poll interval callback is synchronous and is compared with the scheduler's wall clock.
function wallClockMs(): number {
  // @effect-diagnostics-next-line globalDate:off
  return Date.now();
}

export function newsCollectionConfig(
  subscription: ObservationSubscription,
): NewsSubscriptionConfig | undefined {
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
    ...(value.titleIncludes === "" ? {} : { titleIncludes: value.titleIncludes }),
    ...(value.keywords.length === 0 ? {} : { keywords: [...value.keywords] }),
    pollIntervalSeconds: value.pollIntervalSeconds,
    maxItems: value.maxItems,
  };
  const decoded = decodeNewsConfig(config);
  if (Option.isNone(decoded)) return undefined;
  if (normalizeNewsFilterDigest(decoded.value) !== digest) return undefined;
  if (normalizeNewsTarget(decoded.value) !== subscription.targetKey) return undefined;
  return decoded.value;
}

function rememberNewsBackoff(
  subscriptionId: string,
  retryAfterMs: number,
  nowMs = wallClockMs(),
): void {
  const until = nowMs + retryAfterMs;
  const current = rateLimitUntil.get(subscriptionId) ?? 0;
  if (until > current) rateLimitUntil.set(subscriptionId, until);
}

export function newsPollIntervalMs(subscription: ObservationSubscription): number | undefined {
  const config = newsCollectionConfig(subscription);
  if (config === undefined) return undefined;
  const poll = resolveNewsPollIntervalMs(config);
  const remaining = (rateLimitUntil.get(subscription.subscriptionId) ?? 0) - wallClockMs();
  return remaining > poll ? remaining : poll;
}

function isLiteralLoopback(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  if (host === "::1") return true;
  if (NodeNet.isIP(host) !== 4) return false;
  return host.split(".")[0] === "127";
}

function transportFailure(reason: NewsFeedFailure["reason"]): NewsFeedFailure {
  return { _tag: "transport", reason };
}

/**
 * `permitLoopback` is a test switch for a local feed server. It is not subscription
 * config. Production leaves it off, so loopback, private, and metadata addresses stay blocked.
 */
function makeNewsFeedExchange(options?: { readonly permitLoopback?: boolean }): NewsFeedExchange {
  const permitLoopback = options?.permitLoopback === true;
  const fetchHop = Effect.fn("NewsFeedExchange.fetchHop")(function* (
    url: string,
    headers: Readonly<Record<string, string>>,
    maxBytes: number,
  ) {
    const parsed = new URL(url);
    if (permitLoopback && isLiteralLoopback(parsed)) {
      return yield* pinnedOutboundFetch({
        url,
        method: "GET",
        headers,
        addresses: [parsed.hostname],
        maxBytes,
        deadlineMs: DEFAULT_OUTBOUND_DEADLINE_MS,
      });
    }
    const guarded = yield* guardOutboundUrl(url, nodeOutboundLookup);
    return yield* pinnedOutboundFetch({
      url,
      method: "GET",
      headers,
      addresses: guarded.addresses,
      maxBytes,
      deadlineMs: DEFAULT_OUTBOUND_DEADLINE_MS,
    });
  });
  const perform = Effect.fn("NewsFeedExchange.get")(function* (request: {
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly maxBytes: number;
  }) {
    let current = request.url;
    const seen = new Set<string>();
    for (let redirect = 0; redirect <= DEFAULT_MAX_OUTBOUND_REDIRECTS; redirect += 1) {
      if (seen.has(current)) return yield* new OutboundUrlRejected({ reason: "redirect" });
      seen.add(current);
      const response = yield* fetchHop(current, request.headers, request.maxBytes);
      // 304 is a conditional GET result. Only the redirect statuses carry a next URL.
      if (
        response.status !== 301 &&
        response.status !== 302 &&
        response.status !== 303 &&
        response.status !== 307 &&
        response.status !== 308
      ) {
        return {
          status: response.status,
          headers: response.headers,
          body: response.body,
          finalUrl: current,
        };
      }
      const location = response.headers.location;
      if (location === undefined || redirect === DEFAULT_MAX_OUTBOUND_REDIRECTS) {
        return yield* new OutboundUrlRejected({ reason: "redirect" });
      }
      const next = yield* Effect.try({
        try: () => new URL(location, current),
        catch: () => new OutboundUrlRejected({ reason: "redirect" }),
      });
      if (new URL(current).protocol === "https:" && next.protocol === "http:") {
        return yield* new OutboundUrlRejected({ reason: "redirect" });
      }
      current = next.toString();
    }
    return yield* new OutboundUrlRejected({ reason: "redirect" });
  });
  return {
    get: (request) =>
      perform(request).pipe(
        Effect.mapError((error) =>
          isOutboundUrlRejected(error) ? transportFailure(error.reason) : transportFailure("dns"),
        ),
      ),
  };
}

export function makeNewsObservationDriver(options?: {
  readonly permitLoopback?: boolean;
}): ObservationCollectorDriver<NewsSubscriptionConfig> {
  const inner = makeNewsCollectorDriver(makeNewsFeedExchange(options));
  return defineObservationCollectorDriver({
    definition: newsSourceDefinition,
    collect: (subscription, cursor, budget) =>
      inner.collect(subscription, cursor, budget).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (error._tag === "rate_limited" && error.retryAfterMs !== undefined) {
              rememberNewsBackoff(subscription.subscriptionId, error.retryAfterMs);
            }
          }),
        ),
      ),
  });
}

export const newsCollectorDriver = makeNewsObservationDriver();

export class NewsObservationTransport extends Context.Reference<typeof newsCollectorDriver>(
  "@exodus/server/composition/NewsObservationTransport",
  { defaultValue: () => newsCollectorDriver },
) {}
