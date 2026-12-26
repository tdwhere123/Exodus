import {
  EntityVersion,
  NonNegativeInt,
  PositiveInt,
  Revision,
} from "@exodus/contracts/protocol/identity";
import { ObservationInstant } from "@exodus/contracts/observation";
import {
  ObservationCollectorError,
  ObservationFactBatch,
  defineObservationCollectorDriver,
  makeSubscriptionConfigDecoder,
  type NormalizedObservationFactInput,
  type ObservationCollectBudget,
  type ObservationCollectorDriver,
  type ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import type { ObservationCursor } from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  NEWS_MAX_RESPONSE_BYTES,
  newsSourceDefinition,
  normalizeNewsTarget,
  resolveNewsMaxItems,
  type NewsSubscriptionConfig,
} from "./definition.ts";
import { parseNewsDocument, type ParsedNewsItem } from "./parse.ts";

const MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1_000;
const VALIDATOR_PATTERN = /^[\t\x20-\x7e]+$/;

export const NewsFeedFailure = Schema.TaggedStruct("transport", {
  reason: Schema.Literals([
    "scheme",
    "credentials",
    "host",
    "address",
    "dns",
    "redirect",
    "body",
    "deadline",
  ]),
});
export type NewsFeedFailure = typeof NewsFeedFailure.Type;

export interface NewsFeedResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

export interface NewsFeedExchange {
  readonly get: (input: {
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly maxBytes: number;
  }) => Effect.Effect<NewsFeedResponse, NewsFeedFailure>;
}

const decodeSubscriptionConfig = makeSubscriptionConfigDecoder(newsSourceDefinition);
const decodeFactBatch = Schema.decodeUnknownSync(ObservationFactBatch, {
  onExcessProperty: "error",
});
const decodeInstantOption = Schema.decodeUnknownOption(ObservationInstant);
const NewsCursorState = Schema.Struct({
  etag: Schema.NullOr(Schema.String),
  lastModified: Schema.NullOr(Schema.String),
  continuity: Schema.optionalKey(Schema.String),
});
const decodeCursorState = Schema.decodeUnknownOption(NewsCursorState);
const decodeCollectorError = Schema.decodeUnknownSync(ObservationCollectorError, {
  onExcessProperty: "error",
});

function header(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const direct = headers[name];
  if (direct !== undefined) return direct;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

function safeNewsValidator(value: string | undefined, maxLength: number): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) return null;
  return VALIDATOR_PATTERN.test(trimmed) ? trimmed : null;
}

function readCursorState(cursor: ObservationCursor | null): typeof NewsCursorState.Type {
  if (cursor?.cursorToken == null) return { etag: null, lastModified: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(cursor.cursorToken) as unknown;
  } catch {
    return { etag: null, lastModified: null };
  }
  const state = decodeCursorState(parsed);
  if (Option.isNone(state)) return { etag: null, lastModified: null };
  return {
    ...state.value,
    etag: safeNewsValidator(state.value.etag ?? undefined, 256),
    lastModified: safeNewsValidator(state.value.lastModified ?? undefined, 128),
  };
}

function encodeCursorState(state: typeof NewsCursorState.Type): string {
  return JSON.stringify({
    continuity: state.continuity,
    etag: safeNewsValidator(state.etag ?? undefined, 256),
    lastModified: safeNewsValidator(state.lastModified ?? undefined, 128),
  });
}

function conditionalHeaders(state: {
  readonly etag: string | null;
  readonly lastModified: string | null;
}): Record<string, string> {
  return {
    accept:
      "application/feed+json, application/json, application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1",
    "user-agent": "Exodus-news",
    ...(state.etag === null ? {} : { "if-none-match": state.etag }),
    ...(state.lastModified === null ? {} : { "if-modified-since": state.lastModified }),
  };
}

function observedInstant(now: DateTime.Utc): ObservationInstant {
  const iso = DateTime.formatIso(now);
  return Option.getOrElse(decodeInstantOption(iso), () =>
    ObservationInstant.make("1970-01-01T00:00:00.000Z"),
  );
}

function publishedMillis(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const millis = Date.parse(raw.trim());
  return Number.isFinite(millis) ? millis : undefined;
}

function occurredAt(raw: string | undefined, fallback: ObservationInstant): ObservationInstant {
  const millis = publishedMillis(raw);
  if (millis === undefined) return fallback;
  const parsed = DateTime.make(millis);
  if (Option.isNone(parsed)) return fallback;
  const iso = DateTime.formatIso(DateTime.toUtc(parsed.value));
  return Option.getOrElse(decodeInstantOption(iso), () => fallback);
}

function retryAfterMs(headerValue: string | undefined, nowMs: number): number | undefined {
  if (headerValue === undefined) return undefined;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds)) return undefined;
    return Math.min(MAX_RETRY_AFTER_MS, seconds * 1_000);
  }
  const millis = Date.parse(trimmed);
  if (!Number.isFinite(millis)) return undefined;
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, millis - nowMs));
}

/**
 * A readable date outranks a date that cannot be parsed. An unreadable date
 * does not borrow the collection clock. Undated entries keep document order
 * and take only the slots left after dated entries. Equal dates keep document order.
 */
function selectLatestSnapshot(
  items: ReadonlyArray<ParsedNewsItem>,
  limit: number,
): ReadonlyArray<ParsedNewsItem> {
  const ranked = items.map((item, index) => ({
    item,
    index,
    publishedAt: publishedMillis(item.rawPublished),
  }));
  ranked.sort((left, right) => {
    if (
      left.publishedAt !== undefined &&
      right.publishedAt !== undefined &&
      left.publishedAt !== right.publishedAt
    ) {
      return right.publishedAt - left.publishedAt;
    }
    if ((left.publishedAt === undefined) !== (right.publishedAt === undefined)) {
      return left.publishedAt === undefined ? 1 : -1;
    }
    return left.index - right.index;
  });
  return ranked.slice(0, limit).map((entry) => entry.item);
}

function matchesFilter(item: ParsedNewsItem, config: NewsSubscriptionConfig): boolean {
  const title = item.title.toLowerCase();
  const haystack = `${title}\n${item.text.toLowerCase()}`;
  if (
    config.titleIncludes !== undefined &&
    !title.includes(config.titleIncludes.trim().toLowerCase())
  ) {
    return false;
  }
  return (config.keywords ?? []).every((keyword) =>
    haystack.includes(keyword.trim().toLowerCase()),
  );
}

function invalidConfig(field: string) {
  return decodeCollectorError({
    _tag: "invalid_config",
    sourceKind: newsSourceDefinition.kind,
    configVersion: PositiveInt.make(newsSourceDefinition.configVersion),
    field,
  });
}

function batchFor(input: {
  readonly subscription: ScopedObservationSubscription;
  readonly facts: ReadonlyArray<NormalizedObservationFactInput>;
  readonly cursor: ObservationCursor | null;
  readonly observedAt: ObservationInstant;
  readonly validators: typeof NewsCursorState.Type;
}): ObservationFactBatch {
  const nextVersion = (input.cursor?.version ?? 0) + 1;
  let earliest: ObservationInstant = input.observedAt;
  for (const fact of input.facts) {
    if (fact.occurredAt < earliest) earliest = fact.occurredAt;
  }
  const priorFrom = input.cursor?.coveredFromAt ?? earliest;
  const coveredFromAt = priorFrom <= input.observedAt ? priorFrom : input.observedAt;
  return decodeFactBatch({
    subscriptionId: input.subscription.subscriptionId,
    sourceKind: newsSourceDefinition.kind,
    facts: input.facts,
    ...(input.cursor === null ? {} : { observedAfterCursorVersion: input.cursor.version }),
    nextCursor: {
      subscriptionId: input.subscription.subscriptionId,
      cursorToken: encodeCursorState(input.validators),
      coverageMode: "latest_snapshot",
      coveredFromAt,
      coveredThroughAt: input.observedAt,
      historyGap: input.cursor?.historyGap ?? null,
      syncedAt: input.observedAt,
      version: EntityVersion.make(nextVersion),
    },
    coverageInterval: {
      subscriptionId: input.subscription.subscriptionId,
      cursorVersion: Revision.make(nextVersion),
      intervalOrdinal: 0,
      coverageMode: "latest_snapshot",
      coveredFromAt,
      coveredThroughAt: input.observedAt,
      historyGap: null,
      recordedAt: input.observedAt,
    },
  });
}

export function makeNewsCollectorDriver(
  exchange: NewsFeedExchange,
): ObservationCollectorDriver<NewsSubscriptionConfig> {
  return defineObservationCollectorDriver({
    definition: newsSourceDefinition,
    collect: Effect.fn("NewsCollector.collect")(function* (
      subscription: ScopedObservationSubscription,
      cursor: ObservationCursor | null,
      budget: ObservationCollectBudget,
    ) {
      const config = yield* decodeSubscriptionConfig(subscription);
      const feedUrl = normalizeNewsTarget(config);
      const now = DateTime.toUtc(yield* DateTime.now);
      const observedAt = observedInstant(now);
      const nowMs = DateTime.toEpochMillis(now);
      const previous = readCursorState(cursor);
      const response = yield* exchange
        .get({
          url: feedUrl,
          headers: conditionalHeaders(previous),
          maxBytes: NEWS_MAX_RESPONSE_BYTES,
        })
        .pipe(
          Effect.mapError((error) =>
            error.reason === "address" ||
            error.reason === "host" ||
            error.reason === "scheme" ||
            error.reason === "credentials"
              ? invalidConfig("feedUrl")
              : decodeCollectorError({
                  _tag: "transient_unavailable",
                  sourceKind: newsSourceDefinition.kind,
                }),
          ),
        );
      const etag = safeNewsValidator(header(response.headers, "etag"), 256) ?? previous.etag;
      const lastModified =
        safeNewsValidator(header(response.headers, "last-modified"), 128) ?? previous.lastModified;
      const continuity = `${subscription.processGeneration ?? ""}:${subscription.version}`;
      const validators = { etag, lastModified, continuity };
      if (response.status === 304) {
        return batchFor({
          subscription,
          facts: [],
          cursor,
          observedAt,
          validators,
        });
      }
      if (response.status === 429) {
        const retryAfter = retryAfterMs(header(response.headers, "retry-after"), nowMs);
        return yield* Effect.fail(
          decodeCollectorError({
            _tag: "rate_limited",
            sourceKind: newsSourceDefinition.kind,
            ...(retryAfter === undefined ? {} : { retryAfterMs: NonNegativeInt.make(retryAfter) }),
          }),
        );
      }
      if (response.status === 401 || response.status === 403) {
        return yield* Effect.fail(
          decodeCollectorError({
            _tag: "auth_failed",
            sourceKind: newsSourceDefinition.kind,
            reason: `HTTP ${response.status}`,
          }),
        );
      }
      if (response.status === 404) return yield* Effect.fail(invalidConfig("feedUrl"));
      if (response.status !== 200) {
        return yield* Effect.fail(
          decodeCollectorError({
            _tag: "transient_unavailable",
            sourceKind: newsSourceDefinition.kind,
          }),
        );
      }
      const parsed = parseNewsDocument(response.body, header(response.headers, "content-type"));
      if (parsed === undefined) {
        return yield* Effect.fail(
          decodeCollectorError({
            _tag: "transient_unavailable",
            sourceKind: newsSourceDefinition.kind,
          }),
        );
      }
      const limit = Math.min(resolveNewsMaxItems(config), budget.maxFacts);
      // The first successful read after a discontinuity establishes the
      // baseline. In a continuous feed an undated entry is new on first sight.
      const since = previous.continuity === continuity ? cursor?.syncedAt : undefined;
      const facts: NormalizedObservationFactInput[] = selectLatestSnapshot(
        parsed.filter((item) => matchesFilter(item, config)),
        limit,
      ).map((item) => {
        const published = occurredAt(item.rawPublished, observedAt);
        return {
          dedupeKey: item.dedupeKey,
          occurredAt: published,
          ...(since === undefined || published < since
            ? { offlineBatch: `news:${observedAt}` }
            : {}),
          summary: item.title,
          payload: {
            title: item.title,
            link: item.link,
            publishedAt: item.publishedAt,
            author: item.author,
            text: item.text,
            feedUrl,
          },
        };
      });
      return batchFor({ subscription, facts, cursor, observedAt, validators });
    }),
  });
}
