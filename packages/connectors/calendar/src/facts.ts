// @effect-diagnostics-next-line nodeBuiltinImport:off -- Fact identities hash the event and the cursor tail compresses owed ids.
import * as NodeCrypto from "node:crypto";
import * as NodeZlib from "node:zlib";

import { EntityVersion, Revision } from "@exodus/contracts/protocol/identity";
import { ObservationInstant } from "@exodus/contracts/observation";
import {
  ObservationFactBatch,
  type NormalizedObservationFactInput,
  type ObservationBaselineSnapshot,
} from "@exodus/observation-core/collector";
import type { ObservationCoverageMode, ObservationCursor, ObservationHistoryGap } from "@exodus/observation-core/source";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { calendarSourceDefinition } from "./definition.ts";
import { overlapsWindow, type CalendarEvent, type CalendarWindow } from "./event.ts";

const MAX_TRACKED = 32;
const decodeInstant = Schema.decodeUnknownOption(ObservationInstant);
const decodeBatch = Schema.decodeUnknownSync(ObservationFactBatch, { onExcessProperty: "error" });

const TrackedEvent = Schema.Union([
  Schema.Struct({
    key: Schema.String,
    revision: Schema.String,
    startsAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
    endsAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
    summary: Schema.optionalKey(Schema.String),
    allDay: Schema.optionalKey(Schema.Boolean),
    location: Schema.optionalKey(Schema.NullOr(Schema.String)),
    sourceId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    k: Schema.String,
    r: Schema.String,
    s: Schema.optionalKey(Schema.NullOr(Schema.String)),
    e: Schema.optionalKey(Schema.NullOr(Schema.String)),
    i: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
]);
const TrackedHref = Schema.Struct({
  href: Schema.String,
  key: Schema.String,
});
const CursorState = Schema.Struct({
  sync: Schema.NullOr(Schema.String),
  etag: Schema.NullOr(Schema.String),
  modified: Schema.NullOr(Schema.String),
  ctag: Schema.NullOr(Schema.String),
  known: Schema.Array(TrackedEvent),
  reminded: Schema.Array(Schema.String),
  owedReminders: Schema.optionalKey(Schema.Array(Schema.String)),
  hrefs: Schema.Array(TrackedHref),
  trimmed: Schema.optionalKey(Schema.Boolean),
  ids: Schema.optionalKey(Schema.Array(Schema.Array(Schema.String))),
  tail: Schema.optionalKey(Schema.String),
});
const decodeCursorState = Schema.decodeUnknownOption(CursorState);

export interface TrackedCalendarEvent {
  readonly key: string;
  readonly revision: string;
  readonly startsAt: string | null;
  readonly endsAt: string | null;
  readonly summary: string;
  readonly allDay: boolean;
  readonly location: string | null;
  readonly sourceId: string | null;
}

export interface CalendarCursorState {
  readonly sync: string | null;
  readonly etag: string | null;
  readonly modified: string | null;
  readonly ctag: string | null;
  readonly known: ReadonlyArray<TrackedCalendarEvent>;
  readonly reminded: ReadonlyArray<string>;
  /** Due reminders that did not fit in the budget. Absent from cursors written before this field. */
  readonly owedReminders: ReadonlyArray<string>;
  readonly hrefs: ReadonlyArray<{ readonly href: string; readonly key: string }>;
  readonly trimmed: boolean;
  /** Provider id, event key, and time bounds for cancels. Separate from reminder retention. */
  readonly sourceIndex: ReadonlyArray<{
    readonly sourceId: string;
    readonly key: string;
    readonly startsAt: string | null;
    readonly endsAt: string | null;
  }>;
  /** Events that can still remind. Omitted means every tracked event. Not written into the cursor. */
  readonly retainKeys?: ReadonlyArray<string>;
  readonly seenRevisions?: ReadonlyArray<{ readonly key: string; readonly revision: string }>;
}

export interface CalendarRead {
  readonly mode: "snapshot" | "incremental";
  readonly unchanged: boolean;
  readonly events: ReadonlyArray<CalendarEvent>;
  readonly removedKeys: ReadonlyArray<string>;
  readonly sync: string | null;
  readonly etag: string | null;
  readonly modified: string | null;
  readonly ctag: string | null;
  readonly gap: "sync_token_gone" | null;
}

const EMPTY_CURSOR: CalendarCursorState = {
  sync: null,
  etag: null,
  modified: null,
  ctag: null,
  known: [],
  reminded: [],
  owedReminders: [],
  hrefs: [],
  trimmed: false,
  sourceIndex: [],
};

function sha256(value: string): string {
  return NodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function eventRevision(event: CalendarEvent): string {
  return sha256(
    `${event.startsAt}|${event.endsAt}|${event.cancelled ? 1 : 0}|${event.summary}|${event.location ?? ""}`,
  ).slice(0, 12);
}

export function readCalendarCursor(cursor: ObservationCursor | null): CalendarCursorState {
  if (cursor?.cursorToken == null) return EMPTY_CURSOR;
  try {
    const parsed = decodeCursorState(JSON.parse(cursor.cursorToken) as unknown);
    if (Option.isNone(parsed)) return EMPTY_CURSOR;
    const tail = decodeDurableTail(parsed.value.tail);
    const packedOwed = parsed.value.owedReminders ?? [];
    return {
      ...parsed.value,
      known: parsed.value.known.map((item) => "key" in item
        ? {
            key: item.key,
            revision: item.revision,
            startsAt: item.startsAt ?? null,
            endsAt: item.endsAt ?? null,
            summary: item.summary ?? "",
            allDay: item.allDay === true,
            location: item.location ?? null,
            sourceId: item.sourceId ?? null,
          }
        : {
            key: item.k,
            revision: item.r,
            startsAt: item.s ?? null,
            endsAt: item.e ?? null,
            summary: "",
            allDay: false,
            location: null,
            sourceId: item.i ?? null,
          }),
      owedReminders: [...packedOwed, ...tail.owed.filter((id) => !packedOwed.includes(id))],
      seenRevisions: tail.seen,
      trimmed: parsed.value.trimmed === true,
      sourceIndex: (parsed.value.ids ?? []).flatMap((pair) => {
        const sourceId = pair[0] ?? "";
        const key = pair[1] ?? "";
        if (sourceId.length === 0 || key.length === 0) return [];
        const startsAt = pair[2] !== undefined && pair[2].length > 0 ? pair[2] : null;
        const endsAt = pair[3] !== undefined && pair[3].length > 0 ? pair[3] : null;
        return [{ sourceId, key, startsAt, endsAt }];
      }),
    };
  } catch {
    return EMPTY_CURSOR;
  }
}

function safeToken(value: string | null, maxLength: number): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength || /[^\t\x20-\x7e]/.test(trimmed)) return null;
  return trimmed;
}

const CURSOR_LIMIT = 3900;
const REMINDER_PREFIX = "cal:v1:upcoming_reminder:";

function encodeDurableTail(
  owed: ReadonlyArray<string>,
  seen: ReadonlyArray<{ readonly key: string; readonly revision: string }>,
): string | null {
  if (owed.length === 0 && seen.length === 0) return null;
  const body = JSON.stringify({
    o: owed.map((id) => id.startsWith(REMINDER_PREFIX) ? id.slice(REMINDER_PREFIX.length) : id),
    s: seen.map((item) => [item.key, item.revision]),
  });
  return NodeZlib.deflateRawSync(Buffer.from(body)).toString("base64url");
}

function decodeDurableTail(tail: string | undefined): {
  readonly owed: string[];
  readonly seen: Array<{ readonly key: string; readonly revision: string }>;
} {
  const empty = { owed: [] as string[], seen: [] as Array<{ key: string; revision: string }> };
  if (tail === undefined || tail.length === 0) return empty;
  try {
    const raw = Buffer.from(tail, "base64url");
    if (raw.length === 0 || raw.length > CURSOR_LIMIT) return empty;
    const parsed = JSON.parse(NodeZlib.inflateRawSync(raw, { maxOutputLength: 65_536 }).toString("utf8")) as { o?: unknown; s?: unknown };
    const owed = Array.isArray(parsed.o) ? parsed.o.flatMap((id) => typeof id === "string" && id.length > 0 ? [/^[0-9a-f]{32}$/.test(id) ? `${REMINDER_PREFIX}${id}` : id] : []) : [];
    const seen = Array.isArray(parsed.s) ? parsed.s.flatMap((pair) => Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string" && pair[0] && pair[1] ? [{ key: pair[0], revision: pair[1] }] : []) : [];
    return { owed, seen };
  } catch {
    return empty;
  }
}

function packEvent(item: TrackedCalendarEvent, detail: "full" | "timed" | "compact") {
  // endsAt stays with startsAt. A rebuild uses both to decide whether an absent event left the window.
  if (detail === "compact") {
    return {
      k: item.key,
      r: item.revision,
      ...(item.startsAt === null ? {} : { s: item.startsAt }),
      ...(item.endsAt === null ? {} : { e: item.endsAt }),
      ...(item.sourceId === null ? {} : { i: item.sourceId }),
    };
  }
  const timed = {
    key: item.key,
    revision: item.revision,
    ...(item.startsAt === null ? {} : { startsAt: item.startsAt }),
    ...(item.endsAt === null ? {} : { endsAt: item.endsAt }),
    ...(item.sourceId === null ? {} : { sourceId: item.sourceId }),
  };
  if (detail === "timed") return timed;
  return {
    ...timed,
    ...(item.summary.length === 0 ? {} : { summary: item.summary }),
    ...(item.allDay ? { allDay: true } : {}),
    ...(item.location === null ? {} : { location: item.location }),
  };
}

function packCursor(input: {
  readonly sync: string | null;
  readonly etag: string | null;
  readonly modified: string | null;
  readonly ctag: string | null;
  readonly known: ReadonlyArray<TrackedCalendarEvent>;
  readonly reminded: ReadonlyArray<string>;
  readonly owedReminders: ReadonlyArray<string>;
  readonly hrefs: ReadonlyArray<{ readonly href: string; readonly key: string }>;
  readonly trimmed: boolean;
  readonly detail: "full" | "timed" | "compact";
  readonly sourceIndex: ReadonlyArray<{
    readonly sourceId: string;
    readonly key: string;
    readonly startsAt: string | null;
    readonly endsAt: string | null;
  }>;
  readonly queueOwed?: ReadonlyArray<string>;
  readonly seenRevisions?: ReadonlyArray<{ readonly key: string; readonly revision: string }>;
}): string {
  const packed = new Set(input.owedReminders);
  const kept = new Set(input.known.map((item) => item.key));
  const tail = encodeDurableTail(
    (input.queueOwed ?? input.owedReminders).filter((id) => !packed.has(id)),
    (input.seenRevisions ?? []).filter((item) => !kept.has(item.key)),
  );
  return JSON.stringify({
    sync: input.sync,
    etag: input.etag,
    modified: input.modified,
    ctag: input.ctag,
    known: input.known.map((item) => packEvent(item, input.detail)),
    reminded: input.reminded,
    owedReminders: input.owedReminders,
    hrefs: input.hrefs,
    ...(input.sourceIndex.length === 0
      ? {}
      : {
          ids: input.sourceIndex.map((item) => [item.sourceId, item.key, item.startsAt ?? "", item.endsAt ?? ""]),
        }),
    ...(tail === null ? {} : { tail }),
    ...(input.trimmed ? { trimmed: true } : {}),
  });
}

function owesReminder(item: TrackedCalendarEvent, owedReminders: ReadonlyArray<string>): boolean {
  return item.startsAt !== null && owedReminders.includes(reminderIdentity(item.key, item.startsAt));
}

function eventStillReminds(
  item: TrackedCalendarEvent,
  owedReminders: ReadonlyArray<string>,
  nowMs: number,
  leadMs: number,
): boolean {
  if (owesReminder(item, owedReminders)) return true;
  if (item.startsAt === null) return true;
  if (leadMs <= 0) return false;
  const start = Date.parse(item.startsAt);
  return Number.isFinite(start) && start > nowMs;
}

/** Owed and still-pending events stay ahead of events that can no longer remind. */
function rankTrackedEvents(
  known: ReadonlyArray<TrackedCalendarEvent>,
  owedReminders: ReadonlyArray<string>,
  retainKeys?: ReadonlySet<string>,
): { readonly known: ReadonlyArray<TrackedCalendarEvent>; readonly owedReminders: ReadonlyArray<string> } {
  const keptForLater = (item: TrackedCalendarEvent) =>
    !owesReminder(item, owedReminders) && (retainKeys === undefined || retainKeys.has(item.key));
  const owed = known.filter((item) => owesReminder(item, owedReminders));
  const pending = known.filter((item) => keptForLater(item));
  const rest = retainKeys === undefined ? [] : known.filter((item) => !owesReminder(item, owedReminders) && !retainKeys.has(item.key));
  const ordered = [...owed, ...pending, ...rest];
  return {
    known: ordered,
    owedReminders: owedReminders.filter((id) => ordered.some((item) => owesReminder(item, [id]))),
  };
}

function packOwedQueue(
  owedIds: ReadonlyArray<string>,
  owedEvents: ReadonlyArray<TrackedCalendarEvent>,
  seenRevisions: ReadonlyArray<{ readonly key: string; readonly revision: string }>,
): string {
  const pack = (
    ids: ReadonlyArray<string>,
    known: ReadonlyArray<TrackedCalendarEvent>,
    queue: ReadonlyArray<string>,
    seen: ReadonlyArray<{ readonly key: string; readonly revision: string }>,
  ) => packCursor({
    sync: null,
    etag: null,
    modified: null,
    ctag: null,
    known,
    reminded: [],
    owedReminders: ids,
    hrefs: [],
    trimmed: true,
    detail: "compact",
    sourceIndex: [],
    queueOwed: queue,
    seenRevisions: seen,
  });
  for (const ids of [owedIds, [] as ReadonlyArray<string>]) {
    for (let count = owedEvents.length; count >= 0; count -= 1) {
      const encoded = pack(ids, owedEvents.slice(0, count), owedIds, seenRevisions);
      if (encoded.length <= CURSOR_LIMIT) return encoded;
    }
  }
  const owedOnly = pack([], [], owedIds, []);
  if (owedOnly.length <= CURSOR_LIMIT) return owedOnly;
  for (let count = owedIds.length - 1; count >= 1; count -= 1) {
    const encoded = pack([], [], owedIds.slice(0, count), []);
    if (encoded.length <= CURSOR_LIMIT) return encoded;
  }
  return pack([], [], [], []);
}

export function encodeCalendarCursor(state: CalendarCursorState): string {
  const retainKeys = state.retainKeys === undefined ? undefined : new Set(state.retainKeys);
  const ranked = rankTrackedEvents(state.known, state.owedReminders, retainKeys);
  const hrefLimit = state.hrefs.slice(0, MAX_TRACKED);
  const reminded = state.reminded.slice(0, MAX_TRACKED);
  const hrefsIncomplete = hrefLimit.length < state.hrefs.length;
  const remindedSliced = reminded.length < state.reminded.length;
  const tokens = {
    sync: safeToken(state.sync, 2048),
    etag: safeToken(state.etag, 256),
    modified: safeToken(state.modified, 128),
    ctag: safeToken(state.ctag, 256),
  };
  const cleared = { sync: null, etag: null, modified: null, ctag: null };
  // Hrefs name CalDAV resources. One href can be several recurrence keys, so an
  // incremental sync token is only kept when every href row still fits.
  const identitiesFor = (kept: ReadonlyArray<TrackedCalendarEvent>) => {
    const keptKeys = new Set(kept.map((item) => item.key));
    const keptSources = new Set(kept.flatMap((item) => item.sourceId === null ? [] : [item.sourceId]));
    const ids = new Map<string, { readonly key: string; readonly startsAt: string | null; readonly endsAt: string | null }>();
    for (const item of state.sourceIndex) {
      if (!keptKeys.has(item.key) && !keptSources.has(item.sourceId)) {
        ids.set(item.sourceId, { key: item.key, startsAt: item.startsAt, endsAt: item.endsAt });
      }
    }
    for (const item of ranked.known) {
      if (item.sourceId === null || keptKeys.has(item.key)) continue;
      ids.set(item.sourceId, { key: item.key, startsAt: item.startsAt, endsAt: item.endsAt });
    }
    return [...ids.entries()].map(([sourceId, item]) => ({ sourceId, ...item }));
  };
  const fit = (
    known: ReadonlyArray<TrackedCalendarEvent>,
    owedReminders: ReadonlyArray<string>,
    detail: "full" | "timed" | "compact",
    keepTokens: boolean,
    keepHrefs: boolean,
    keepReminded: boolean,
  ): string | null => {
    const hrefs = keepHrefs ? hrefLimit.filter((row) => known.some((item) => item.key === row.key)) : [];
    if (keepTokens && (hrefsIncomplete || hrefs.length < state.hrefs.length)) return null;
    const encoded = packCursor({
      ...(keepTokens ? tokens : cleared),
      known,
      reminded: keepReminded ? reminded : [],
      owedReminders,
      hrefs,
      trimmed: state.trimmed
        || remindedSliced
        || detail !== "full"
        || !keepReminded
        || known.length < ranked.known.length
        || hrefs.length < state.hrefs.length,
      detail,
      sourceIndex: identitiesFor(known),
    });
    return encoded.length <= CURSOR_LIMIT ? encoded : null;
  };
  if (!hrefsIncomplete) {
    for (const attempt of [
      { detail: "full" as const, keepReminded: true },
      { detail: "timed" as const, keepReminded: true },
      { detail: "timed" as const, keepReminded: false },
    ]) {
      const encoded = fit(ranked.known, ranked.owedReminders, attempt.detail, true, true, attempt.keepReminded);
      if (encoded !== null) return encoded;
    }
  }
  for (const keepHrefs of [true, false]) {
    for (const detail of ["full", "timed"] as const) {
      const encoded = fit(ranked.known, ranked.owedReminders, detail, false, keepHrefs, false);
      if (encoded !== null) return encoded;
    }
  }
  const requiredKeys = retainKeys ?? new Set(ranked.known.map((item) => item.key));
  for (let count = ranked.known.length; count >= 0; count -= 1) {
    const kept = ranked.known.slice(0, count);
    const keptOwed = ranked.owedReminders.filter((id) => kept.some((item) => owesReminder(item, [id])));
    const keptKeys = new Set(kept.map((item) => item.key));
    const droppedPending = [...requiredKeys].some((key) => !keptKeys.has(key));
    // A shorter cursor may keep the sync token only when every event that can
    // still remind is in the kept prefix. Otherwise the next read rebuilds.
    if (!droppedPending && keptOwed.length === ranked.owedReminders.length && kept.length > 0) {
      const encoded = fit(kept, keptOwed, "compact", true, true, false);
      if (encoded !== null) return encoded;
    }
    const encoded = fit(kept, keptOwed, "compact", false, false, false);
    // A shorter event list must not drop part of the owed queue.
    if (encoded !== null && keptOwed.length === ranked.owedReminders.length) return encoded;
  }
  return packOwedQueue(
    ranked.owedReminders,
    ranked.known.filter((item) => owesReminder(item, ranked.owedReminders)),
    state.seenRevisions ?? [],
  );
}

function observedInstant(iso: string): ObservationInstant {
  return Option.getOrElse(decodeInstant(iso), () => ObservationInstant.make("1970-01-01T00:00:00.000Z"));
}

function factKind(event: CalendarEvent, previous: string | undefined): "event_created" | "event_updated" | "event_cancelled" {
  if (event.cancelled) return "event_cancelled";
  return previous === undefined ? "event_created" : "event_updated";
}

function factFor(
  event: CalendarEvent,
  kind: "event_created" | "event_updated" | "event_cancelled" | "upcoming_reminder",
  occurredAt: ObservationInstant,
): NormalizedObservationFactInput {
  const revision = eventRevision(event);
  const identity = kind === "upcoming_reminder" ? `${event.key}|${event.startsAt}` : `${event.key}|${revision}`;
  const payload = {
    factKind: kind,
    trustTier: "external_untrusted" as const,
    uid: event.uid,
    recurrenceId: event.recurrenceId,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    allDay: event.allDay,
    location: event.location,
    attendees: event.attendees.map((person) => ({ name: person.name })),
  };
  return {
    dedupeKey: `cal:v1:${kind}:${sha256(identity).slice(0, 32)}`,
    occurredAt,
    summary: event.summary || "Calendar event",
    payload,
    entityKey: `calendar:${sha256(event.key).slice(0, 48)}`,
    stateSnapshot: { factKind: kind, revision, cancelled: event.cancelled, startsAt: event.startsAt },
  };
}

function reminderDue(event: CalendarEvent, window: CalendarWindow): boolean {
  if (event.cancelled || window.reminderLeadMs <= 0) return false;
  const start = Date.parse(event.startsAt);
  return Number.isFinite(start) && start > window.nowMs && start - window.nowMs <= window.reminderLeadMs;
}

function trackEvent(event: CalendarEvent): TrackedCalendarEvent {
  return {
    key: event.key,
    revision: eventRevision(event),
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    summary: event.summary.slice(0, 80),
    allDay: event.allDay,
    location: event.location === null ? null : event.location.slice(0, 40),
    sourceId: event.sourceId ?? null,
  };
}

function eventFromTracked(item: TrackedCalendarEvent): CalendarEvent {
  const [uid, recurrenceId = ""] = item.key.split("\t");
  return {
    key: item.key,
    uid: uid ?? item.key,
    recurrenceId: recurrenceId.length === 0 ? null : recurrenceId,
    startsAt: item.startsAt ?? "1970-01-01T00:00:00.000Z",
    endsAt: item.endsAt ?? item.startsAt ?? "1970-01-01T00:00:00.000Z",
    allDay: item.allDay,
    summary: item.summary || "Calendar event",
    location: item.location,
    cancelled: false,
    attendees: [],
    ...(item.sourceId === null ? {} : { sourceId: item.sourceId }),
  };
}

function indexTracked(item: {
  readonly sourceId: string;
  readonly key: string;
  readonly startsAt: string | null;
  readonly endsAt: string | null;
}): TrackedCalendarEvent {
  return {
    key: item.key,
    revision: "",
    startsAt: item.startsAt,
    endsAt: item.endsAt,
    summary: "",
    allDay: false,
    location: null,
    sourceId: item.sourceId,
  };
}

function storedOverlaps(item: TrackedCalendarEvent, window: CalendarWindow): boolean | null {
  if (item.startsAt === null || item.endsAt === null) return null;
  return overlapsWindow(eventFromTracked(item), window);
}

function reminderIdentity(key: string, startsAt: string): string {
  return `${REMINDER_PREFIX}${sha256(`${key}|${startsAt}`).slice(0, 32)}`;
}

export function diffCalendarEvents(input: {
  readonly previous: CalendarCursorState;
  readonly read: CalendarRead;
  readonly window: CalendarWindow;
  readonly observedAt: ObservationInstant;
  readonly maxFacts: number;
}): {
  readonly facts: ReadonlyArray<NormalizedObservationFactInput>;
  readonly cursor: CalendarCursorState;
  readonly baseline: ObservationBaselineSnapshot | undefined;
  readonly gapReason: "sync_token_gone" | "cursor_bounded" | null;
} {
  const facts: NormalizedObservationFactInput[] = [];
  const carriedOwed = new Set(input.previous.owedReminders);
  const reported = new Map((input.previous.seenRevisions ?? []).map((item) => [item.key, item.revision]));
  const base = new Map(input.previous.known.map((item) => [item.key, item]));
  const sourceIndex = new Map(input.previous.sourceIndex.map((item) => [item.sourceId, item]));
  for (const [sourceId, item] of [...sourceIndex]) {
    const inside = storedOverlaps(indexTracked(item), input.window);
    if (inside === false) sourceIndex.delete(sourceId);
  }
  const hrefByKey = new Map(input.previous.hrefs.map((item) => [item.key, item.href]));
  const reminded = new Set(input.previous.reminded);
  const pendingCancel = new Set<string>();
  const retired = new Set<string>();
  let owed = false;
  const priorCount = base.size;
  if (!input.read.unchanged) {
    const bySource = new Map<string, string>();
    for (const item of base.values()) if (item.sourceId !== null) bySource.set(item.sourceId, item.key);
    const doomed = new Set<string>();
    const seen = new Set<string>();
    const remember = (event: CalendarEvent) => {
      const prior = base.get(event.key);
      const revision = eventRevision(event);
      const visible = overlapsWindow(event, input.window) || prior !== undefined;
      const seenRevision = reported.get(event.key);
      const baselineRevision = prior?.revision ?? seenRevision;
      // The create was already delivered. The event was only absent because the cursor page dropped it.
      const recoveringOwed = prior === undefined
        && seenRevision === undefined
        && carriedOwed.has(reminderIdentity(event.key, event.startsAt));
      const needsFact = baselineRevision !== revision && visible && !recoveringOwed;
      if (needsFact && facts.length >= input.maxFacts) {
        owed = true;
        return;
      }
      if (needsFact) facts.push(factFor(event, factKind(event, baselineRevision), observedInstant(event.startsAt)));
      const tracked = trackEvent(event);
      base.set(event.key, tracked);
      if (tracked.sourceId !== null) {
        bySource.set(tracked.sourceId, event.key);
        sourceIndex.delete(tracked.sourceId);
      }
      if (event.href !== undefined) hrefByKey.set(event.key, event.href);
    };
    const markCancel = (event: CalendarEvent) => {
      const indexed = event.sourceId === undefined || event.sourceId.length === 0
        ? undefined
        : sourceIndex.get(event.sourceId);
      const key = event.sourceId !== undefined && event.sourceId.length > 0
        ? bySource.get(event.sourceId) ?? indexed?.key ?? null
        : base.has(event.key) ? event.key : null;
      if (key === null) return;
      if (!base.has(key) && indexed !== undefined) base.set(key, indexTracked(indexed));
      doomed.add(key);
      seen.add(key);
    };
    for (const event of input.read.events) {
      if (event.cancelled) markCancel(event);
      else if (input.read.mode === "snapshot" && !overlapsWindow(event, input.window)) continue;
      else {
        seen.add(event.key);
        remember(event);
      }
    }
    for (const key of input.read.removedKeys) if (base.has(key)) doomed.add(key);
    if (input.read.mode === "snapshot") {
      for (const [key, item] of base) {
        if (seen.has(key) || doomed.has(key)) continue;
        const inside = storedOverlaps(item, input.window);
        if (inside === false) {
          base.delete(key);
          hrefByKey.delete(key);
        } else if (inside === true) doomed.add(key);
      }
      const seenSources = new Set(input.read.events.flatMap((event) =>
        event.sourceId === undefined || event.sourceId.length === 0 ? [] : [event.sourceId],
      ));
      for (const [sourceId, indexed] of sourceIndex) {
        if (seenSources.has(sourceId) || doomed.has(indexed.key) || base.has(indexed.key)) continue;
        const inside = storedOverlaps(indexTracked(indexed), input.window);
        if (inside === true) {
          base.set(indexed.key, indexTracked(indexed));
          doomed.add(indexed.key);
        }
      }
    }
    for (const key of doomed) {
      const prior = base.get(key);
      if (prior === undefined) continue;
      if (facts.length >= input.maxFacts) {
        owed = true;
        pendingCancel.add(key);
        continue;
      }
      const event = { ...eventFromTracked(prior), cancelled: true };
      facts.push(factFor(event, "event_cancelled", input.observedAt));
      if (prior.startsAt !== null) reminded.delete(reminderIdentity(prior.key, prior.startsAt));
      if (prior.sourceId !== null) sourceIndex.delete(prior.sourceId);
      retired.add(key);
      base.delete(key);
      hrefByKey.delete(key);
    }
  }
  const nextReminded: string[] = [];
  const nextOwed: string[] = [];
  // An unsent reminder stays owed until it is sent, cancelled, or rescheduled.
  // The next poll can pass its start, so reminderDue alone cannot recover it.
  for (const item of base.values()) {
    if (item.startsAt === null || pendingCancel.has(item.key)) continue;
    const event = eventFromTracked(item);
    const reminder = factFor(event, "upcoming_reminder", observedInstant(event.startsAt));
    const due = reminderDue(event, input.window);
    const waiting = carriedOwed.has(reminder.dedupeKey);
    if (!due && !waiting) continue;
    if (reminded.has(reminder.dedupeKey)) {
      if (due) nextReminded.push(reminder.dedupeKey);
      continue;
    }
    if (facts.length >= input.maxFacts) {
      owed = true;
      nextOwed.push(reminder.dedupeKey);
      continue;
    }
    facts.push(reminder);
    if (due) nextReminded.push(reminder.dedupeKey);
  }
  // An owed reminder is stored only beside the event it names. Events that have
  // not started stay with it so a later poll can still remind them.
  const retainKeys = [...base.values()].flatMap((item) =>
    eventStillReminds(item, nextOwed, input.window.nowMs, input.window.reminderLeadMs) ? [item.key] : [],
  );
  const ranked = rankTrackedEvents([...base.values()], nextOwed, new Set(retainKeys));
  const known = ranked.known;
  for (const key of retired) reported.delete(key);
  for (const item of known) reported.set(item.key, item.revision);
  const hrefs = [...hrefByKey.entries()]
    .filter(([key]) => known.some((item) => item.key === key))
    .map(([key, href]) => ({ href, key }));
  const gapReason =
    input.read.gap === "sync_token_gone"
      ? "sync_token_gone"
      : input.previous.trimmed
        ? "cursor_bounded"
        : null;
  const baseline =
    input.read.mode === "snapshot" && !input.read.unchanged && !owed
      ? {
          baselineId: `calendar:${sha256(`${input.observedAt}:${known.length}`).slice(0, 24)}`,
          capturedAt: input.observedAt,
          replacesPriorBaseline: priorCount > 0 || input.read.gap !== null,
          entities: known.slice(0, 24).map((item) => ({
            entityKey: `calendar:${sha256(item.key).slice(0, 48)}`,
            state: {
              uid: item.key.split("\t")[0] ?? item.key,
              startsAt: item.startsAt,
              endsAt: item.endsAt,
              revision: item.revision,
            },
            observedAt: input.observedAt,
          })),
        }
      : undefined;
  return {
    facts,
    cursor: {
      sync: owed || input.read.unchanged ? input.previous.sync : input.read.sync,
      etag: owed ? input.previous.etag : input.read.etag ?? input.previous.etag,
      modified: owed ? input.previous.modified : input.read.modified ?? input.previous.modified,
      ctag: owed ? input.previous.ctag : input.read.ctag ?? input.previous.ctag,
      known,
      reminded: nextReminded.slice(0, MAX_TRACKED),
      owedReminders: ranked.owedReminders,
      hrefs,
      trimmed: known.length < base.size,
      retainKeys,
      sourceIndex: [...sourceIndex.values()].filter((item) =>
        !known.some((entry) => entry.key === item.key || entry.sourceId === item.sourceId),
      ),
      seenRevisions: [...reported].map(([key, revision]) => ({ key, revision })),
    },
    baseline,
    gapReason,
  };
}

export function calendarBatch(input: {
  readonly subscriptionId: ObservationCursor["subscriptionId"];
  readonly facts: ReadonlyArray<NormalizedObservationFactInput>;
  readonly cursor: ObservationCursor | null;
  readonly next: CalendarCursorState;
  readonly observedAt: ObservationInstant;
  readonly mode: ObservationCoverageMode;
  readonly gap: ObservationHistoryGap | null;
  readonly baseline: ObservationBaselineSnapshot | undefined;
}): ObservationFactBatch {
  const nextVersion = (input.cursor?.version ?? 0) + 1;
  let earliest: ObservationInstant = input.observedAt;
  for (const fact of input.facts) if (fact.occurredAt < earliest) earliest = fact.occurredAt;
  const priorFrom = input.cursor?.coveredFromAt ?? earliest;
  const coveredFromAt = priorFrom <= input.observedAt ? priorFrom : input.observedAt;
  return decodeBatch({
    subscriptionId: input.subscriptionId,
    sourceKind: calendarSourceDefinition.kind,
    facts: input.facts,
    nextCursor: {
      subscriptionId: input.subscriptionId,
      cursorToken: encodeCalendarCursor(input.next),
      coverageMode: input.mode,
      coveredFromAt,
      coveredThroughAt: input.observedAt,
      historyGap: input.gap ?? input.cursor?.historyGap ?? null,
      syncedAt: input.observedAt,
      version: EntityVersion.make(nextVersion),
    },
    coverageInterval: {
      subscriptionId: input.subscriptionId,
      cursorVersion: Revision.make(nextVersion),
      intervalOrdinal: 0,
      coverageMode: input.mode,
      coveredFromAt,
      coveredThroughAt: input.observedAt,
      historyGap: input.gap,
      recordedAt: input.observedAt,
    },
    ...(input.gap === null ? {} : { historyGap: input.gap }),
    ...(input.baseline === undefined ? {} : { baselineSnapshot: input.baseline }),
  });
}
