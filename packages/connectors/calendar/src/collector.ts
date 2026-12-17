import { ObservationInstant } from "@exodus/contracts/observation";
import {
  defineObservationCollectorDriver,
  makeSubscriptionConfigDecoder,
  type ObservationCollectBudget,
  type NormalizedObservationFactInput,
  type ObservationBaselineSnapshot,
  type ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import type { ObservationCursor, ObservationHistoryGap } from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  calDavPropfindBody,
  calDavSyncBody,
  calDavSyncTokenExpired,
  parseCalDavReport,
  sameOriginHref,
} from "./caldav.ts";
import {
  resolveCalendarPollIntervalMs,
  CALENDAR_MAX_RESPONSE_BYTES,
  calendarSourceDefinition,
  normalizeCalendarTarget,
  type CalendarSubscriptionConfig,
} from "./definition.ts";
import { type CalendarEvent, type CalendarWindow } from "./event.ts";
import {
  authFailed,
  header,
  invalidConfig,
  retryAfterMs,
  transient,
  transportError,
  validator,
  type CalendarReadExchange,
} from "./exchange.ts";
import {
  calendarBatch,
  calendarWindow,
  calendarSnapshotWitness,
  decodeCalendarCheckpoint,
  type CalendarCursorState,
  diffCalendarEvents,
  encodeCalendarCheckpoint,
  readCalendarCursor,
  type CalendarRead,
} from "./facts.ts";
import { parseGoogleEventPage, type GoogleEventPage } from "./google.ts";
import {
  acceptPageToken,
  googlePendingPage,
  googleProgressFromCheckpoint,
  googleScanIdentity,
  GOOGLE_PAGE_SIZE,
  GOOGLE_REQUEST_LIMIT,
  nextPages,
  type GoogleProgress,
  type GooglePendingPage,
} from "./googleProgress.ts";
import { parseIcsDocument } from "./ics.ts";

export {
  CalendarExchangeError,
  type CalendarHttpResponse,
  type CalendarReadExchange,
  type CalendarReadRequest,
} from "./exchange.ts";

const decodeSubscriptionConfig = makeSubscriptionConfigDecoder(calendarSourceDefinition);
const decodeInstant = Schema.decodeUnknownOption(ObservationInstant);

function observedAt(now: DateTime.Utc): ObservationInstant {
  return Option.getOrElse(decodeInstant(DateTime.formatIso(now)), () =>
    ObservationInstant.make("1970-01-01T00:00:00.000Z"),
  );
}

function iso(ms: number): string {
  const parsed = DateTime.make(ms);
  return Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : "1970-01-01T00:00:00.000Z";
}

const readGooglePage = Effect.fn("CalendarCollector.googlePage")(function* (
  exchange: CalendarReadExchange,
  config: CalendarSubscriptionConfig,
  token: string | null,
  pageToken: string | null,
  window: CalendarWindow,
  nowMs: number,
  credentialScopeKey: string,
  strict: boolean,
) {
  const response = yield* exchange
    .perform({
      kind: "google",
      accountId: config.accountId ?? "",
      calendarId: config.calendarId ?? "primary",
      credentialScopeKey,
      query: {
        singleEvents: "true",
        showDeleted: "true",
        maxResults: String(GOOGLE_PAGE_SIZE),
        ...(token === null
          ? { timeMin: iso(window.startMs), timeMax: iso(window.endMs) }
          : { syncToken: token }),
        ...(pageToken === null ? {} : { pageToken }),
      },
    })
    .pipe(Effect.mapError((error) => transportError(error, "accountId")));
  if (response.status === 410) return { gone: true as const };
  if (response.status === 401 || response.status === 403)
    return yield* Effect.fail(authFailed(`HTTP ${response.status}`));
  if (response.status === 429)
    return yield* Effect.fail(
      transient(retryAfterMs(header(response.headers, "retry-after"), nowMs)),
    );
  if (response.status !== 200 || (strict && response.body.byteLength > CALENDAR_MAX_RESPONSE_BYTES))
    return yield* Effect.fail(transient());
  const page = parseGoogleEventPage(response.body, strict);
  return page === undefined ? yield* Effect.fail(transient()) : { gone: false as const, page };
});

const readGoogle = Effect.fn("CalendarCollector.readGoogle")(function* (
  exchange: CalendarReadExchange,
  config: CalendarSubscriptionConfig,
  syncToken: string | null,
  window: CalendarWindow,
  nowMs: number,
  credentialScopeKey: string,
) {
  const load = Effect.fn("CalendarCollector.googleLegacyPage")(function* (token: string | null) {
    const items: CalendarEvent[] = [];
    let pageToken: string | null = null;
    for (let count = 0; count < GOOGLE_REQUEST_LIMIT; count++) {
      const result: { gone: true } | { gone: false; page: GoogleEventPage } = yield* readGooglePage(
        exchange,
        config,
        token,
        pageToken,
        window,
        nowMs,
        credentialScopeKey,
        false,
      );
      if (result.gone) return result;
      items.push(...result.page.items);
      if (result.page.nextPageToken === null)
        return { gone: false as const, items, nextSync: result.page.nextSyncToken };
      pageToken = result.page.nextPageToken;
    }
    return yield* Effect.fail(transient());
  });
  const firstToken = syncToken;
  const first = yield* load(firstToken);
  if (first.gone !== true && "items" in first) {
    return {
      mode: firstToken === null ? "snapshot" : "incremental",
      unchanged: false,
      events: first.items,
      removedKeys: [],
      sync: first.nextSync,
      etag: null,
      modified: null,
      ctag: null,
      gap: null,
    } satisfies CalendarRead;
  }
  if (firstToken === null) return yield* Effect.fail(transient());
  const rebuilt = yield* load(null);
  if (rebuilt.gone === true || !("items" in rebuilt)) return yield* Effect.fail(transient());
  return {
    mode: "snapshot",
    unchanged: false,
    events: rebuilt.items,
    removedKeys: [],
    sync: rebuilt.nextSync,
    etag: null,
    modified: null,
    ctag: null,
    gap: "sync_token_gone",
  } satisfies CalendarRead;
});

const readWebDav = Effect.fn("CalendarCollector.readWebDav")(function* (
  exchange: CalendarReadExchange,
  config: CalendarSubscriptionConfig,
  previousSync: string | null,
  previousCtag: string | null,
  previousHrefs: ReadonlyArray<{ readonly href: string; readonly key: string }>,
  window: CalendarWindow,
) {
  const url = normalizeCalendarTarget(config);
  const username = config.username;
  const credential = config.credential;
  if (username === undefined || credential === undefined)
    return yield* Effect.fail(invalidConfig("credential"));
  const propfind = yield* exchange
    .perform({
      kind: "webdav",
      url,
      method: "PROPFIND",
      username,
      credential,
      body: calDavPropfindBody(),
      headers: { depth: "0", "content-type": "application/xml; charset=utf-8" },
    })
    .pipe(Effect.mapError((error) => transportError(error, "calendarUrl")));
  if (propfind.status === 401 || propfind.status === 403)
    return yield* Effect.fail(authFailed(`HTTP ${propfind.status}`));
  const probed =
    propfind.status === 207 || propfind.status === 200
      ? parseCalDavReport(propfind.body)
      : undefined;
  const ctag = probed?.incomplete === false ? probed.ctag : null;
  if (ctag !== null && ctag === previousCtag && previousSync !== null) {
    return {
      mode: "incremental",
      unchanged: true,
      events: [],
      removedKeys: [],
      sync: previousSync,
      etag: null,
      modified: null,
      ctag,
      gap: null,
    } satisfies CalendarRead;
  }
  const reportOnce = (token: string | null) =>
    exchange.perform({
      kind: "webdav",
      url,
      method: "REPORT",
      username,
      credential,
      body: calDavSyncBody(token),
      headers: { depth: "0", "content-type": "application/xml; charset=utf-8" },
    });
  let gap: CalendarRead["gap"] = null;
  let token = previousSync;
  let report = yield* reportOnce(token).pipe(
    Effect.mapError((error) => transportError(error, "calendarUrl")),
  );
  if (token !== null && calDavSyncTokenExpired(report.status, report.body)) {
    gap = "sync_token_gone";
    token = null;
    report = yield* reportOnce(null).pipe(
      Effect.mapError((error) => transportError(error, "calendarUrl")),
    );
  }
  if (report.status === 401 || report.status === 403)
    return yield* Effect.fail(authFailed(`HTTP ${report.status}`));
  if (report.status !== 207 && report.status !== 200) return yield* Effect.fail(transient());
  const parsed = parseCalDavReport(report.body);
  // A truncated collection cannot authorize a replacement or promote its sync token.
  if (parsed === undefined || parsed.incomplete || parsed.syncToken === null)
    return yield* Effect.fail(transient());
  const keysForHref = (target: string, raw: string): string[] => {
    const keys = previousHrefs
      .filter((item) => item.href === target || item.href === raw)
      .map((item) => item.key);
    return [...new Set(keys)];
  };
  const events: CalendarEvent[] = [];
  const removedKeys: string[] = [];
  for (const entry of parsed.entries) {
    const target = sameOriginHref(url, entry.href);
    if (target === undefined) continue;
    if (entry.status === 404) {
      removedKeys.push(...keysForHref(target, entry.href));
      continue;
    }
    const fetched = yield* exchange
      .perform({
        kind: "webdav",
        url: target,
        method: "GET",
        username,
        credential,
        headers: { accept: "text/calendar" },
      })
      .pipe(Effect.mapError((error) => transportError(error, "calendarUrl")));
    if (fetched.status === 401 || fetched.status === 403)
      return yield* Effect.fail(authFailed(`HTTP ${fetched.status}`));
    if (fetched.status === 404) {
      removedKeys.push(...keysForHref(target, target));
      continue;
    }
    if (fetched.status !== 200) return yield* Effect.fail(transient());
    const document = parseIcsDocument(new TextDecoder().decode(fetched.body), window);
    if (document._tag === "unsupported_datetime")
      return yield* Effect.fail(invalidConfig("datetime"));
    if (document._tag !== "events") return yield* Effect.fail(transient());
    for (const event of document.events) events.push({ ...event, href: target });
  }
  return {
    mode: token === null || gap !== null ? "snapshot" : "incremental",
    unchanged: false,
    events,
    removedKeys,
    sync: parsed.syncToken,
    etag: null,
    modified: null,
    ctag: ctag ?? parsed.ctag,
    gap,
  } satisfies CalendarRead;
});

const readIcs = Effect.fn("CalendarCollector.readIcs")(function* (
  exchange: CalendarReadExchange,
  url: string,
  etag: string | null,
  modified: string | null,
  window: CalendarWindow,
  nowMs: number,
) {
  const response = yield* exchange
    .perform({
      kind: "ics",
      url,
      headers: {
        accept: "text/calendar, text/plain;q=0.5",
        "user-agent": "Exodus-calendar",
        ...(etag === null ? {} : { "if-none-match": etag }),
        ...(modified === null ? {} : { "if-modified-since": modified }),
      },
    })
    .pipe(Effect.mapError((error) => transportError(error, "feedUrl")));
  const nextEtag = validator(header(response.headers, "etag"), 256) ?? etag;
  const nextModified = validator(header(response.headers, "last-modified"), 128) ?? modified;
  if (response.status === 304) {
    return {
      mode: "snapshot",
      unchanged: true,
      events: [],
      removedKeys: [],
      sync: null,
      etag: nextEtag,
      modified: nextModified,
      ctag: null,
      gap: null,
    } satisfies CalendarRead;
  }
  if (response.status === 401 || response.status === 403)
    return yield* Effect.fail(authFailed(`HTTP ${response.status}`));
  if (response.status === 429)
    return yield* Effect.fail(
      transient(retryAfterMs(header(response.headers, "retry-after"), nowMs)),
    );
  if (response.status === 404) return yield* Effect.fail(invalidConfig("feedUrl"));
  if (response.status !== 200) return yield* Effect.fail(transient());
  const events = parseIcsDocument(new TextDecoder().decode(response.body), window);
  // Keep the old validators on an incomplete document. Its missing keys are not deletions.
  if (events._tag === "unsupported_datetime") return yield* Effect.fail(invalidConfig("datetime"));
  if (events._tag !== "events") return yield* Effect.fail(transient());
  return {
    mode: "snapshot",
    unchanged: false,
    events: events.events,
    removedKeys: [],
    sync: null,
    etag: nextEtag,
    modified: nextModified,
    ctag: null,
    gap: null,
  } satisfies CalendarRead;
});

function historyGap(
  reason: "sync_token_gone" | "cursor_bounded",
  cursor: ObservationCursor | null,
  observed: ObservationInstant,
): ObservationHistoryGap {
  const label =
    reason === "sync_token_gone" ? "calendar_sync_token_gone" : "calendar_cursor_bounded";
  return {
    reason: label,
    gapFromAt: cursor?.coveredThroughAt ?? null,
    gapThroughAt: observed,
    detectedAt: observed,
  };
}

const decodeCheckpointJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const collectGoogleCheckpoint = Effect.fn("CalendarCollector.collectGoogleCheckpoint")(
  function* (input: {
    readonly exchange: CalendarReadExchange;
    readonly config: CalendarSubscriptionConfig;
    readonly subscription: ScopedObservationSubscription;
    readonly cursor: ObservationCursor | null;
    readonly checkpoint: string | null;
    readonly previous: CalendarCursorState;
    readonly window: CalendarWindow;
    readonly observedAt: ObservationInstant;
    readonly maxFacts: number;
    readonly authorityGeneration: number | null;
  }) {
    let next = input.previous;
    let scan: GoogleProgress | null = null;
    if (input.checkpoint !== null) {
      const decoded = decodeCheckpointJson(input.checkpoint);
      if (Option.isNone(decoded)) return yield* Effect.fail(transient());
      const state = decodeCalendarCheckpoint(decoded.value);
      const progress = googleProgressFromCheckpoint(decoded.value);
      if (state === undefined || progress === undefined) return yield* Effect.fail(transient());
      scan = progress;
      next = state;
      const storedGeneration = (decoded.value as { googleAuthorityGeneration?: unknown })
        .googleAuthorityGeneration;
      const priorGeneration = storedGeneration === undefined ? null : storedGeneration;
      if (
        priorGeneration !== null &&
        (typeof priorGeneration !== "number" ||
          !Number.isSafeInteger(priorGeneration) ||
          priorGeneration < 1)
      )
        return yield* Effect.fail(transient());
      if (scan !== null && scan.authorityGeneration !== priorGeneration)
        return yield* Effect.fail(transient());
      if (priorGeneration !== input.authorityGeneration) {
        // Never deliver a locally staged page or reuse a provider anchor under a different grant.
        if (input.authorityGeneration === null)
          return yield* Effect.fail(authFailed("calendar_credential_generation"));
        scan = null;
        next = { ...next, sync: null };
      }
    }
    if (input.checkpoint === null && input.authorityGeneration !== null && next.sync !== null) {
      // A public legacy token has no credential-generation proof.
      next = { ...next, sync: null };
    }
    const identity = googleScanIdentity(
      input.subscription.normalizedTarget,
      input.subscription.normalizedFilter,
    );
    const begin = (
      anchor: string | null,
      priorThrough: ObservationInstant | null,
    ): GoogleProgress => ({
      version: 1,
      identity,
      epoch: (input.cursor?.version ?? 0) + 1,
      kind: anchor === null ? "snapshot" : "incremental",
      anchor,
      authorityGeneration: input.authorityGeneration,
      startMs: input.window.startMs,
      endMs: input.window.endMs,
      priorThrough,
      pageToken: null,
      previousPages: [],
      pending: null,
      final: null,
    });
    if (scan === null) scan = begin(next.sync, input.cursor?.coveredThroughAt ?? null);
    if (
      scan.anchor !== next.sync ||
      scan.identity !== identity ||
      scan.epoch > (input.cursor?.version ?? 0) + 1
    )
      return yield* Effect.fail(transient());
    const facts: NormalizedObservationFactInput[] = [];
    let gap: ObservationHistoryGap | null = null;
    let complete: {
      sync: string;
      fetchedAt: ObservationInstant;
      kind: GoogleProgress["kind"];
    } | null = null;
    let baseline: ObservationBaselineSnapshot | undefined;
    let requests = 0;
    let consumed = 0;
    const maxConsumed = GOOGLE_PAGE_SIZE * GOOGLE_REQUEST_LIMIT;
    while (facts.length < input.maxFacts && consumed < maxConsumed) {
      const window = { ...input.window, startMs: scan.startMs, endMs: scan.endMs };
      if (scan.final !== null) {
        const diff = diffCalendarEvents({
          previous: next,
          read: {
            mode: "incremental",
            unchanged: false,
            events: [],
            removedKeys: [],
            sync: scan.anchor,
            etag: null,
            modified: null,
            ctag: null,
            gap: null,
          },
          observedAt: input.observedAt,
          window,
          maxFacts: input.maxFacts - facts.length,
          durable: true,
          deferReminders: true,
          googleSweep: { epoch: scan.epoch, phase: "finalize" },
        });
        facts.push(...diff.facts);
        next = diff.cursor;
        if (!diff.sweepPending) {
          complete = { ...scan.final, kind: scan.kind };
          baseline = calendarSnapshotWitness(next.known, scan.final.fetchedAt, false);
        }
        break;
      }
      if (scan.pending === null) {
        if (requests >= GOOGLE_REQUEST_LIMIT) break;
        requests++;
        const fetched = yield* readGooglePage(
          input.exchange,
          input.config,
          scan.anchor,
          scan.pageToken,
          window,
          input.window.nowMs,
          input.subscription.hostScope.credentialScopeKey,
          true,
        );
        if (fetched.gone) {
          // The invalid anchor never moves forward. Preserve prior confirmed facts and separately start
          // a new snapshot. Free the page/epoch so the rebuilt sweep cannot inherit stale sightings.
          if (scan.anchor === null) {
            if (scan.pageToken === null) return yield* Effect.fail(transient());
            // The page token of an unanchored snapshot can also expire. Record no new
            // incremental gap; start a new sweep epoch at the same frozen bounds next poll.
            scan = {
              ...begin(null, scan.priorThrough),
              startMs: scan.startMs,
              endMs: scan.endMs,
              epoch: (input.cursor?.version ?? 0) + 2,
            };
            break;
          }
          gap = {
            reason: "calendar_sync_token_gone",
            gapFromAt: scan.priorThrough,
            gapThroughAt: input.observedAt,
            detectedAt: input.observedAt,
          };
          next = { ...next, sync: null };
          scan = begin(null, scan.priorThrough);
          continue;
        }
        if (!acceptPageToken(scan, fetched.page.nextPageToken))
          return yield* Effect.fail(transient());
        const pending = googlePendingPage({
          ...fetched.page,
          offset: 0,
          fetchedAt: input.observedAt,
        });
        if (pending === undefined) return yield* Effect.fail(transient());
        scan = { ...scan, pending };
      }
      const page: GooglePendingPage | null = scan.pending;
      if (page === null) return yield* Effect.fail(transient());
      const end = Math.min(
        page.items.length,
        page.offset + input.maxFacts - facts.length,
        page.offset + maxConsumed - consumed,
      );
      const selected = page.items.slice(page.offset, end);
      consumed += selected.length;
      const diff = diffCalendarEvents({
        previous: next,
        read: {
          mode: "incremental",
          unchanged: false,
          events: selected,
          removedKeys: [],
          sync: scan.anchor,
          etag: null,
          modified: null,
          ctag: null,
          gap: null,
        },
        observedAt: input.observedAt,
        window,
        maxFacts: input.maxFacts - facts.length,
        durable: true,
        deferReminders: true,
        ...(scan.kind === "snapshot" ? { googleSweep: { epoch: scan.epoch, phase: "mark" } } : {}),
      });
      next = diff.cursor;
      facts.push(...diff.facts);
      if (end < page.items.length) {
        scan = { ...scan, pending: { ...page, offset: end } };
      } else if (page.nextPageToken !== null) {
        scan = {
          ...scan,
          pending: null,
          pageToken: page.nextPageToken,
          previousPages: nextPages(scan, page.nextPageToken),
        };
      } else if (page.nextSyncToken === null) {
        return yield* Effect.fail(transient());
      } else if (scan.kind === "snapshot") {
        scan = {
          ...scan,
          pending: null,
          pageToken: null,
          final: { sync: page.nextSyncToken, fetchedAt: page.fetchedAt },
        };
      } else {
        complete = { sync: page.nextSyncToken, fetchedAt: page.fetchedAt, kind: scan.kind };
        break;
      }
    }

    if (complete !== null) {
      const completedInOnePoll = scan.epoch === (input.cursor?.version ?? 0) + 1;
      // A scan spanning polls or replacing an expired token can be stale. Leave its
      // reminders owed until the first live delta has had a chance to cancel them.
      if (
        (complete.kind === "incremental" || (completedInOnePoll && gap === null)) &&
        facts.length < input.maxFacts
      ) {
        const reminders = diffCalendarEvents({
          previous: next,
          read: {
            mode: "incremental",
            unchanged: true,
            events: [],
            removedKeys: [],
            sync: next.sync,
            etag: null,
            modified: null,
            ctag: null,
            gap: null,
          },
          observedAt: input.observedAt,
          window: input.window,
          maxFacts: input.maxFacts - facts.length,
          durable: true,
        });
        facts.push(...reminders.facts);
        next = reminders.cursor;
      }
      next = { ...next, sync: complete.sync };
    }
    const batch = calendarBatch({
      subscriptionId: input.subscription.subscriptionId,
      facts,
      cursor: input.cursor,
      next,
      observedAt: input.observedAt,
      mode: complete?.kind === "incremental" ? "full_catchup" : "latest_snapshot",
      gap,
      baseline,
      checkpointToken: CALENDAR_CHECKPOINT_TOKEN,
      coverageThrough: complete?.fetchedAt ?? null,
    });
    return {
      batch,
      // Even a partial incremental page contains live changes. A replacement sweep never does.
      calendarDelta: scan.kind === "incremental",
      continueCollection: complete === null || next.owedReminders.length > 0,
      checkpoint: encodeCalendarCheckpoint(
        next,
        complete === null ? scan : undefined,
        input.authorityGeneration,
      ),
    };
  },
);

export { calendarCheckpointHasWork } from "./facts.ts";

export const CALENDAR_CHECKPOINT_TOKEN = "calendar-checkpoint:v1";

export function makeCalendarCollectorDriver(exchange: CalendarReadExchange) {
  const collect = Effect.fn("CalendarCollector.collect")(function* (
    subscription: ScopedObservationSubscription,
    cursor: ObservationCursor | null,
    budget: ObservationCollectBudget,
    checkpoint?: string | null,
    authorityGeneration: number | null = null,
  ) {
    const config = yield* decodeSubscriptionConfig(subscription);
    const now = DateTime.toUtc(yield* DateTime.now);
    const nowMs = DateTime.toEpochMillis(now);
    const observed = observedAt(now);
    const window = calendarWindow(config, nowMs);
    const durable = checkpoint !== undefined;
    if (cursor?.cursorToken === CALENDAR_CHECKPOINT_TOKEN && checkpoint == null) {
      return yield* Effect.fail(transient());
    }
    const stored = readCalendarCursor(
      cursor === null || checkpoint == null ? cursor : { ...cursor, cursorToken: checkpoint },
    );
    // A legacy compressed cursor may have already forgotten events. Keep the
    // identities it still has, but reconcile once without old validators.
    const previous =
      durable && checkpoint === null && stored.trimmed
        ? { ...stored, sync: null, etag: null, modified: null, ctag: null }
        : stored;
    if (durable && config.access === "google")
      return yield* collectGoogleCheckpoint({
        exchange,
        config,
        subscription,
        cursor,
        checkpoint,
        previous,
        window,
        observedAt: observed,
        maxFacts: budget.maxFacts,
        authorityGeneration,
      });
    const refreshWindow =
      config.access === "ics" &&
      (previous.icsExpandedUntil === undefined ||
        nowMs + window.reminderLeadMs + resolveCalendarPollIntervalMs(config) >=
          previous.icsExpandedUntil ||
        window.endMs - previous.icsExpandedUntil >= 12 * 60 * 60_000);
    const read = yield* config.access === "google"
      ? readGoogle(
          exchange,
          config,
          previous.sync,
          window,
          nowMs,
          subscription.hostScope.credentialScopeKey,
        )
      : config.access === "caldav"
        ? readWebDav(exchange, config, previous.sync, previous.ctag, previous.hrefs, window)
        : readIcs(
            exchange,
            normalizeCalendarTarget(config),
            refreshWindow ? null : previous.etag,
            refreshWindow ? null : previous.modified,
            window,
            nowMs,
          );
    const diff = diffCalendarEvents({
      previous,
      read,
      window,
      observedAt: observed,
      maxFacts: budget.maxFacts,
      durable,
      // As on Google, do not mark a reminder emitted during a DAV recovery gap.
      deferReminders: durable && (read.gap !== null || previous.trimmed),
    });
    const next =
      config.access === "ics" && !read.unchanged
        ? { ...diff.cursor, icsExpandedUntil: window.endMs }
        : diff.cursor;
    const gap = diff.gapReason === null ? null : historyGap(diff.gapReason, cursor, observed);
    const mode =
      read.mode === "incremental" && gap === null && !diff.pending
        ? "full_catchup"
        : "latest_snapshot";
    const batch = calendarBatch({
      subscriptionId: subscription.subscriptionId,
      facts: diff.facts,
      cursor,
      next,
      observedAt: observed,
      mode,
      gap,
      baseline: diff.baseline,
      ...(durable ? { checkpointToken: CALENDAR_CHECKPOINT_TOKEN } : {}),
    });
    return {
      batch,
      // ICS is snapshot-only: diff against the last complete baseline, not a sync token.
      calendarDelta: config.access === "ics" || read.mode === "incremental",
      continueCollection: diff.pending,
      checkpoint: durable ? encodeCalendarCheckpoint(next) : null,
    };
  });
  const driver = defineObservationCollectorDriver<CalendarSubscriptionConfig>({
    definition: calendarSourceDefinition,
    collect: (subscription, cursor, budget) =>
      collect(subscription, cursor, budget).pipe(Effect.map(({ batch }) => batch)),
  });
  return {
    ...driver,
    collectCheckpoint: (
      subscription: ScopedObservationSubscription,
      cursor: ObservationCursor | null,
      budget: ObservationCollectBudget,
      checkpoint: string | null,
      authorityGeneration?: number | null,
    ) => collect(subscription, cursor, budget, checkpoint, authorityGeneration),
  };
}
