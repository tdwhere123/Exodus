import * as NodeNet from "node:net";

import {
  makeNewsCollectorDriver,
  previewNews,
  newsCandidate,
  type NewsFeedExchange,
  type NewsFeedFailure,
} from "@exodus/connector-news/collector";
import {
  canonicalNewsFeedUrl,
  newsCollectionConfig,
  NEWS_SOURCE_KIND,
  NEWS_CREDENTIAL_SCOPE_KEY,
} from "@exodus/connector-news/definition";
import { NewsSource } from "../../observation/subscription/newsSource.ts";
import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as RcMap from "effect/RcMap";
import * as SqlClient from "effect/sql/SqlClient";

import {
  DEFAULT_MAX_OUTBOUND_REDIRECTS,
  DEFAULT_OUTBOUND_DEADLINE_MS,
  OutboundUrlRejected,
  guardOutboundUrl,
  nodeOutboundLookup,
  pinnedOutboundFetch,
} from "../../platform/http/outboundUrlGuard.ts";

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
function makeNewsFeedExchange(options?: {
  readonly permitLoopback?: boolean;
  readonly preview?: boolean;
  readonly directOnly?: boolean;
}): NewsFeedExchange {
  const permitLoopback = options?.permitLoopback === true;
  let remainingBytes = options?.preview ? 6 * 1024 * 1024 : Infinity;
  let remainingHops = options?.preview ? 5 : Infinity;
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
      if (remainingHops-- <= 0) return yield* new OutboundUrlRejected({ reason: "redirect" });
      const limit = Math.min(request.maxBytes, remainingBytes);
      if (limit <= 0) return yield* new OutboundUrlRejected({ reason: "body" });
      // Reserve before yielding so parallel candidates cannot both spend the same bytes.
      remainingBytes -= limit;
      const response = yield* fetchHop(current, request.headers, limit);
      remainingBytes += limit - response.body.byteLength;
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
      if (options?.directOnly) return yield* new OutboundUrlRejected({ reason: "redirect" });
      const location = response.headers.location;
      if (location === undefined || redirect === DEFAULT_MAX_OUTBOUND_REDIRECTS) {
        return yield* new OutboundUrlRejected({ reason: "redirect" });
      }
      const next = yield* Effect.try({
        try: () => new URL(location, current),
        catch: () => new OutboundUrlRejected({ reason: "redirect" }),
      });
      // Discovery can offer the destination for selection. Polling must not
      // send a saved source's conditional headers to another target.
      if (!options?.preview && canonicalNewsFeedUrl(next.href) !== request.url) {
        return yield* Effect.fail(transportFailure("target_changed"));
      }
      if (new URL(current).protocol === "https:" && next.protocol === "http:") {
        return yield* new OutboundUrlRejected({ reason: "redirect" });
      }
      current = next.toString();
    }
    return yield* new OutboundUrlRejected({ reason: "redirect" });
  });
  return {
    get: (request) =>
      perform(request).pipe(Effect.mapError((error) => transportFailure(error.reason))),
  };
}

const readArticles = Effect.fn("NewsCollector.readArticles")(function* (
  subscriptionId: ObservationSubscriptionId,
  keys: readonly string[],
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ key: string; dedupeKey: string }>`
    SELECT entity_key AS key, json_extract(state_json, '$.dedupeKey') AS dedupeKey
    FROM exodus_observation_entities
    WHERE subscription_id = ${subscriptionId} AND entity_key IN ${sql.in(keys)}
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.mapError(() => ({
      _tag: "transient_unavailable" as const,
      sourceKind: NEWS_SOURCE_KIND,
    })),
  );
  return new Map(rows.map(({ key, dedupeKey }) => [key, dedupeKey]));
});

export function makeNewsObservationDriver(options?: {
  readonly permitLoopback?: boolean;
  readonly exchange?: NewsFeedExchange;
}) {
  return makeNewsCollectorDriver(options?.exchange ?? makeNewsFeedExchange(options), readArticles);
}

export class NewsObservationTransport extends Context.Reference<NewsFeedExchange>(
  "@exodus/server/composition/NewsObservationTransport",
  { defaultValue: () => makeNewsFeedExchange() },
) {}

// Each host owns one map. An HTTP response lives only until the last overlapping
// read exits. Parsing, filtering, checkpointing and retries stay per subscription.
export const makePollingNewsDriver = Effect.fn("NewsCollector.makePollingDriver")(function* () {
  const transport = yield* NewsObservationTransport;
  type Read = Parameters<NewsFeedExchange["get"]>;
  const pending = yield* RcMap.make({
    lookup: ([request]: Read) => transport.get(request),
  });
  return makeNewsCollectorDriver(
    {
      get: (request, scope) =>
        scope &&
        scope.hostScope.credentialScopeKey === NEWS_CREDENTIAL_SCOPE_KEY &&
        scope.hostScope.owner.kind === "user_private" &&
        scope.audience.kind === "user_private"
          ? Effect.scoped(RcMap.get(pending, [request, scope]))
          : transport.get(request),
    },
    readArticles,
  );
});

export function makeNewsSource(exchange?: NewsFeedExchange) {
  const transport = () => exchange ?? makeNewsFeedExchange({ preview: true });
  return NewsSource.of({
    direct: Effect.fn("NewsSource.direct")(function* (feedUrl) {
      const result = yield* previewNews(
        exchange ?? makeNewsFeedExchange({ preview: true, directOnly: true }),
        { feedUrl },
        false,
      );
      const selected = result.candidates[0];
      return result.status === "ready" &&
        result.candidates.length === 1 &&
        selected?.targetKey === feedUrl
        ? selected
        : undefined;
    }),
    preview: Effect.fn("NewsSource.preview")(({ kind: _kind, ...input }) =>
      previewNews(transport(), input),
    ),
    stored: (record) => {
      const config = newsCollectionConfig(record);
      return config && newsCandidate(config);
    },
    verify: Effect.fn("NewsSource.verify")((record) => {
      const config = newsCollectionConfig(record);
      return config
        ? previewNews(transport(), config, false).pipe(
            Effect.map(
              (result) =>
                result.status === "ready" && result.candidates[0]?.targetKey === record.targetKey,
            ),
          )
        : Effect.succeed(false);
    }),
  });
}
