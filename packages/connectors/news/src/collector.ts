import {
  EntityVersion,
  NonNegativeInt,
  PositiveInt,
  Revision,
} from "@exodus/contracts/protocol/identity";
import {
  ObservationInstant,
  type NewsSourceCandidate,
  type NewsSourceResponse,
} from "@exodus/contracts/observation";
import {
  ObservationCollectorError,
  ObservationFactBatch,
  defineObservationCollectorDriver,
  makeSubscriptionConfigDecoder,
  type ObservationBaselineEntitySnapshot,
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
  NEWS_CREDENTIAL_SCOPE_KEY,
  canonicalNewsFilter,
  canonicalNewsFeedUrl,
  normalizeNewsFilterDigest,
  NewsSubscriptionConfig,
  newsSourceDefinition,
  normalizeNewsTarget,
  resolveNewsMaxItems,
} from "./definition.ts";
import { declaredFeeds } from "./discovery.ts";
import {
  type PageExamples,
  parseStaticSelection,
  staticNewsExamples,
  staticRegionChoices,
} from "./staticPage.ts";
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
    "target_changed",
    "body",
    "deadline",
  ]),
});
export type NewsFeedFailure = typeof NewsFeedFailure.Type;

export interface NewsFeedResponse {
  readonly finalUrl: string;
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

export interface NewsFeedExchange {
  readonly get: (
    input: {
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly maxBytes: number;
    },
    scope?: {
      readonly hostScope: ScopedObservationSubscription["hostScope"];
      readonly audience: ScopedObservationSubscription["audience"];
      readonly continuity: string;
      readonly cursorToken: string | null;
    },
  ) => Effect.Effect<NewsFeedResponse, NewsFeedFailure>;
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
  // The original true marker covered only the displayed articles.
  articleIndex: Schema.optionalKey(Schema.Literals([true, "complete", "partial"])),
  listSize: Schema.optionalKey(PositiveInt),
  clockFloor: Schema.optionalKey(ObservationInstant),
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
    articleIndex: state.articleIndex,
    clockFloor: state.clockFloor,
    listSize: state.listSize,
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

function publishedMillis(raw: string | null | undefined): number | undefined {
  if (raw == null) return undefined;
  const millis = Date.parse(raw.trim());
  return Number.isFinite(millis) ? millis : undefined;
}

function occurredAt(raw: string | null, fallback: ObservationInstant): ObservationInstant {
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
    publishedAt: publishedMillis(item.publishedAt),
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
  const selected: ParsedNewsItem[] = [];
  const seen = new Set<string>();
  for (const { item } of ranked) {
    const key = item.entityKey ?? item.dedupeKey;
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(item);
    if (selected.length === limit) break;
  }
  return selected;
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

function articleChange(
  item: ParsedNewsItem,
  known: ReadonlyMap<string, string>,
  previousIndex: typeof NewsCursorState.Type.articleIndex,
  since: ObservationInstant | undefined,
  nowMs: number,
) {
  if (!item.entityKey || !previousIndex || previousIndex === true) return "snapshot";
  const prior = known.get(item.entityKey);
  if (prior !== undefined) return prior === item.dedupeKey ? "snapshot" : "revised";
  if (previousIndex === "complete") return "added";
  // An unindexed ID might simply have moved into view. A modification time
  // or the observation clock cannot establish publication in this interval.
  const publication = publishedMillis(item.publication);
  return since !== undefined &&
    publication !== undefined &&
    publication > Date.parse(since) &&
    publication <= nowMs
    ? "added"
    : "snapshot";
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
  readonly entities?: ReadonlyArray<ObservationBaselineEntitySnapshot>;
  readonly indexGap?: boolean;
}): ObservationFactBatch {
  const nextVersion = (input.cursor?.version ?? 0) + 1;
  let earliest: ObservationInstant = input.observedAt;
  for (const fact of input.facts) {
    if (fact.occurredAt < earliest) earliest = fact.occurredAt;
  }
  const priorFrom = input.cursor?.coveredFromAt ?? earliest;
  const coveredFromAt = priorFrom <= input.observedAt ? priorFrom : input.observedAt;
  const gap = input.indexGap
    ? {
        reason: "news_article_index_partial",
        gapFromAt:
          input.cursor && input.cursor.syncedAt <= input.observedAt ? input.cursor.syncedAt : null,
        gapThroughAt: input.observedAt,
        detectedAt: input.observedAt,
      }
    : null;
  return decodeFactBatch({
    subscriptionId: input.subscription.subscriptionId,
    sourceKind: newsSourceDefinition.kind,
    facts: input.facts,
    ...(input.entities?.length
      ? {
          baselineSnapshot: {
            baselineId: `news:${nextVersion}`,
            capturedAt: input.observedAt,
            replacesPriorBaseline: false,
            entities: input.entities,
          },
        }
      : {}),
    ...(input.cursor === null ? {} : { observedAfterCursorVersion: input.cursor.version }),
    nextCursor: {
      subscriptionId: input.subscription.subscriptionId,
      cursorToken: encodeCursorState(input.validators),
      coverageMode: "latest_snapshot",
      coveredFromAt,
      coveredThroughAt: input.observedAt,
      historyGap: gap ?? input.cursor?.historyGap ?? null,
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
      historyGap: gap,
      recordedAt: input.observedAt,
    },
    ...(gap === null ? {} : { historyGap: gap }),
  });
}

export function makeNewsCollectorDriver<R>(
  exchange: NewsFeedExchange,
  readArticles: (
    subscriptionId: ScopedObservationSubscription["subscriptionId"],
    keys: readonly string[],
  ) => Effect.Effect<ReadonlyMap<string, string>, ObservationCollectorError, R>,
): ObservationCollectorDriver<NewsSubscriptionConfig, R> {
  return defineObservationCollectorDriver({
    definition: newsSourceDefinition,
    collect: Effect.fn("NewsCollector.collect")(function* (
      subscription: ScopedObservationSubscription,
      cursor: ObservationCursor | null,
      budget: ObservationCollectBudget,
    ) {
      const config = yield* decodeSubscriptionConfig(subscription);
      const feedUrl = normalizeNewsTarget(config);
      const targetField = config.regionKey ? "regionKey" : config.listKey ? "listKey" : "feedUrl";
      const now = DateTime.toUtc(yield* DateTime.now);
      const observedAt = observedInstant(now);
      const nowMs = DateTime.toEpochMillis(now);
      const previous = readCursorState(cursor);
      const indexPriorWindow =
        cursor?.cursorToken != null &&
        (previous.articleIndex === undefined || previous.articleIndex === true);
      const continuity = `${subscription.processGeneration ?? ""}:${subscription.version}`;
      const condition = indexPriorWindow ? { etag: null, lastModified: null } : previous;
      const response = yield* exchange
        .get(
          {
            url: feedUrl,
            headers: conditionalHeaders(condition),
            maxBytes: NEWS_MAX_RESPONSE_BYTES,
          },
          {
            hostScope: subscription.hostScope,
            audience: subscription.audience,
            continuity,
            cursorToken: cursor?.cursorToken ?? null,
          },
        )
        .pipe(
          Effect.mapError((error) => {
            if (error.reason === "target_changed") return invalidConfig(targetField);
            return error.reason === "address" ||
              error.reason === "host" ||
              error.reason === "scheme" ||
              error.reason === "credentials"
              ? invalidConfig("feedUrl")
              : decodeCollectorError({
                  _tag: "transient_unavailable",
                  sourceKind: newsSourceDefinition.kind,
                });
          }),
        );
      // Even a bodyless 304 must belong to the selected source before its
      // validators can advance this subscription's cursor.
      if (canonicalNewsFeedUrl(response.finalUrl) !== feedUrl) {
        return yield* Effect.fail(invalidConfig(targetField));
      }
      const unchanged = response.status === 304;
      const etag =
        safeNewsValidator(header(response.headers, "etag"), 256) ??
        (unchanged ? previous.etag : null);
      const lastModified =
        safeNewsValidator(header(response.headers, "last-modified"), 128) ??
        (unchanged ? previous.lastModified : null);
      // A successful poll during clock rollback must not lower the boundary
      // for deciding whether a publication is part of an earlier interval.
      const priorTime = previous.clockFloor ?? cursor?.syncedAt;
      const rollback = priorTime !== undefined && priorTime > observedAt;
      const validators = {
        etag,
        lastModified,
        continuity,
        ...(previous.articleIndex ? { articleIndex: previous.articleIndex } : {}),
        ...(previous.listSize ? { listSize: previous.listSize } : {}),
        ...(rollback ? { clockFloor: priorTime } : {}),
      };
      if (unchanged && (condition.etag !== null || condition.lastModified !== null)) {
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
      const page = parseStaticSelection(response.body, response.finalUrl, config);
      if (page && page.status !== "ready") return yield* Effect.fail(invalidConfig(targetField));
      if (page && "listKey" in page) {
        const count = page.items.length;
        // Count the full unfiltered list. A change of scale needs a fresh human review.
        if (previous.listSize && (count * 2 < previous.listSize || count > previous.listSize * 2))
          return yield* Effect.fail(invalidConfig("listKey"));
        validators.listSize = PositiveInt.make(count);
      }
      const parsed =
        page?.items ?? parseNewsDocument(response.body, header(response.headers, "content-type"));
      if (parsed === undefined) {
        return yield* Effect.fail(
          decodeCollectorError({
            _tag: "transient_unavailable",
            sourceKind: newsSourceDefinition.kind,
          }),
        );
      }
      const limit = Math.min(resolveNewsMaxItems(config), budget.maxFacts);
      const since =
        previous.continuity === continuity && !indexPriorWindow && !rollback
          ? priorTime
          : undefined;
      const items = selectLatestSnapshot(
        parsed.filter((item) => matchesFilter(item, config)),
        limit,
      );
      // An article can move into the displayed window through a reorder or edit.
      // Reserve slots for visible facts, then retain only identities and digests.
      const visible = new Map<string, string>();
      for (const item of items) if (item.entityKey) visible.set(item.entityKey, item.dedupeKey);
      const index = new Map(visible);
      const capacity = budget.maxFacts - items.length + visible.size;
      let partial = false;
      for (const { entityKey, dedupeKey } of parsed) {
        if (!entityKey || index.has(entityKey)) continue;
        if (index.size === capacity) {
          partial = true;
          break;
        }
        index.set(entityKey, dedupeKey);
      }
      const known =
        cursor?.cursorToken != null && index.size
          ? yield* readArticles(subscription.subscriptionId, [...index.keys()])
          : new Map<string, string>();
      const entities: ObservationBaselineEntitySnapshot[] = [];
      for (const [entityKey, dedupeKey] of index) {
        // Legacy content-only facts can dedupe before the sink sees their identity.
        if (known.has(entityKey) || (!indexPriorWindow && visible.has(entityKey))) continue;
        entities.push({ entityKey, state: { dedupeKey }, observedAt });
      }
      const facts: NormalizedObservationFactInput[] = [];
      for (const item of items) {
        const published = occurredAt(item.publishedAt, observedAt);
        const prior = item.entityKey && known.get(item.entityKey);
        if (config.regionKey && prior === item.dedupeKey) continue;
        const change = config.regionKey
          ? prior
            ? "region_changed"
            : "snapshot"
          : articleChange(item, known, previous.articleIndex, since, nowMs);
        facts.push({
          // A region can return to an earlier value. Its state is a content
          // digest, while a transition is unique to the committed cursor step.
          dedupeKey: config.regionKey
            ? `${item.dedupeKey}:${cursor?.version ?? 0}`
            : item.dedupeKey,
          ...(item.entityKey === undefined
            ? {}
            : {
                entityKey: item.entityKey,
                stateSnapshot: { dedupeKey: item.dedupeKey },
              }),
          occurredAt: published,
          ...(since === undefined || published < since
            ? { offlineBatch: `news:${observedAt}` }
            : {}),
          summary: item.title,
          payload: {
            change,
            title: item.title,
            link: item.link,
            publishedAt: item.publishedAt,
            author: item.author,
            text: item.text,
            feedUrl,
          },
        });
      }
      return batchFor({
        subscription,
        facts,
        cursor,
        observedAt,
        validators: { ...validators, articleIndex: partial ? "partial" : "complete" },
        entities,
        indexGap: partial || previous.articleIndex === "partial",
      });
    }),
  });
}

export function newsCandidate(
  config: NewsSubscriptionConfig,
  name = "",
  items?: ReadonlyArray<ParsedNewsItem>,
): NewsSourceCandidate {
  const targetKey = normalizeNewsTarget(config);
  const samples = items
    ? selectLatestSnapshot(
        items.filter((item) => matchesFilter(item, config)),
        Math.min(3, resolveNewsMaxItems(config)),
      ).map((item) => item.title)
    : [];
  return {
    ...canonicalNewsFilter(config),
    targetKey,
    credentialScopeKey: NEWS_CREDENTIAL_SCOPE_KEY,
    filterDigest: normalizeNewsFilterDigest(config),
    name: name || new URL(targetKey).hostname,
    samples,
    state: !items ? "stored" : !items.length ? "empty" : samples.length ? "matched" : "filtered",
  };
}

const decodePreview = Schema.decodeUnknownOption(NewsSubscriptionConfig);
type PreviewStatus = NewsSourceResponse["status"];
const emptyPreview = (status: PreviewStatus): NewsSourceResponse => ({ status, candidates: [] });

const readPreview = Effect.fn("News.previewDocument")(function* (
  exchange: NewsFeedExchange,
  config: NewsSubscriptionConfig,
  name: string,
  discover: boolean,
  selection?: PageExamples,
): Effect.fn.Return<NewsSourceResponse> {
  const target = normalizeNewsTarget(config);
  const response = yield* exchange
    .get({
      url: target,
      headers: conditionalHeaders({ etag: null, lastModified: null }),
      maxBytes: NEWS_MAX_RESPONSE_BYTES,
    })
    .pipe(Effect.catch((error) => Effect.succeed(error)));
  if ("reason" in response) {
    switch (response.reason) {
      case "deadline":
        return emptyPreview("timeout");
      case "body":
      case "redirect":
        return emptyPreview("incomplete");
      case "dns":
        return emptyPreview("unavailable");
      default:
        return emptyPreview("restricted");
    }
  }
  if (
    (config.listKey || config.regionKey || selection?.regionText || selection?.examples) &&
    canonicalNewsFeedUrl(response.finalUrl) !== target
  )
    return emptyPreview("drift");
  if (response.status === 401 || response.status === 403) return emptyPreview("restricted");
  if (response.status !== 200) return emptyPreview("unavailable");
  const type = header(response.headers, "content-type");
  const selected = parseStaticSelection(response.body, response.finalUrl, config, selection);
  if (selected) {
    if (selected.status !== "ready") return emptyPreview(selected.status);
    const feedUrl = canonicalNewsFeedUrl(response.finalUrl);
    if (!feedUrl) return emptyPreview("invalid");
    const scoped = decodePreview({
      ...config,
      feedUrl,
      ...("regionKey" in selected
        ? { regionKey: selected.regionKey }
        : { listKey: selected.listKey }),
    });
    if (Option.isNone(scoped)) return emptyPreview("invalid");
    return { status: "ready", candidates: [newsCandidate(scoped.value, name, selected.items)] };
  }
  const items = parseNewsDocument(response.body, type, true);
  if (items) {
    const feedUrl = canonicalNewsFeedUrl(response.finalUrl);
    if (!feedUrl) return emptyPreview("invalid");
    return { status: "ready", candidates: [newsCandidate({ ...config, feedUrl }, name, items)] };
  }
  if (
    !discover ||
    !(
      type?.toLowerCase().includes("html") ||
      /^\s*<(?:!doctype\s+html|html|head)\b/i.test(
        new TextDecoder().decode(response.body.subarray(0, 512)),
      )
    )
  )
    return emptyPreview("parse_error");
  const { feeds, incomplete, page } = declaredFeeds(response.body, response.finalUrl);
  if (!feeds.size) {
    if (incomplete) return emptyPreview("incomplete");
    const choices = staticNewsExamples(page);
    const regions = staticRegionChoices(page);
    if (!choices.length && !regions.length) return emptyPreview("no_feed");
    const pageUrl = canonicalNewsFeedUrl(response.finalUrl);
    if (!pageUrl) return emptyPreview("invalid");
    return {
      status: "no_feed",
      pageUrl,
      candidates: [],
      ...(choices.length >= 2 && { examples: choices }),
      ...(regions.length > 0 && { regions }),
    };
  }
  const results = yield* Effect.forEach(
    [...feeds],
    ([feedUrl, title]) => readPreview(exchange, { ...config, feedUrl }, title, false),
    { concurrency: 2 },
  );
  const candidates = [
    ...new Map(
      results.flatMap((result) =>
        result.candidates.map((candidate) => [candidate.targetKey, candidate] as const),
      ),
    ).values(),
  ];
  if (!incomplete && results.length === 1 && results[0]) return results[0];
  return {
    status:
      incomplete || results.some((result) => result.status !== "ready") ? "incomplete" : "ready",
    candidates,
  };
});

export const previewNews = Effect.fn("News.preview")(function* (
  exchange: NewsFeedExchange,
  input: NewsSubscriptionConfig & PageExamples,
  discover = true,
) {
  const { examples, regionText, ...config } = input;
  if ([examples, regionText, config.listKey, config.regionKey].filter(Boolean).length > 1)
    return emptyPreview("invalid");
  const parsed = decodePreview(config);
  if (Option.isNone(parsed)) return emptyPreview("invalid");
  const url = new URL(parsed.value.feedUrl);
  if (
    ["github.com", "gitlab.com"].includes(url.hostname) &&
    /^\/[^/]+\/[^/]+(?:\/(?:pull|issues)\/\d+)?\/?$/.test(url.pathname)
  )
    return emptyPreview("forge");
  return yield* readPreview(exchange, parsed.value, "", discover, input).pipe(
    Effect.timeoutOption(10000),
    Effect.map(Option.getOrElse(() => emptyPreview("timeout"))),
  );
});
