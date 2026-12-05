// @effect-diagnostics-next-line nodeBuiltinImport:off -- Fact identities hash the sanitized event.
import * as NodeCrypto from "node:crypto";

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

const TrackedEvent = Schema.Struct({
  key: Schema.String,
  revision: Schema.String,
  startsAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  endsAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  summary: Schema.optionalKey(Schema.String),
  allDay: Schema.optionalKey(Schema.Boolean),
  location: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sourceId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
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
    return {
      ...parsed.value,
      known: parsed.value.known.map((item) => ({
        key: item.key,
        revision: item.revision,
        startsAt: item.startsAt ?? null,
        endsAt: item.endsAt ?? null,
        summary: item.summary ?? "",
        allDay: item.allDay === true,
        location: item.location ?? null,
        sourceId: item.sourceId ?? null,
      })),
      owedReminders: parsed.value.owedReminders ?? [],
      trimmed: parsed.value.trimmed === true,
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

function packEvent(item: TrackedCalendarEvent, detail: "full" | "timed" | "identity") {
  const identity = {
    key: item.key,
    revision: item.revision,
    ...(item.startsAt === null ? {} : { startsAt: item.startsAt }),
    ...(item.sourceId === null ? {} : { sourceId: item.sourceId }),
  };
  if (detail === "identity") return identity;
  const timed = {
    ...identity,
    ...(item.endsAt === null ? {} : { endsAt: item.endsAt }),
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
  readonly detail: "full" | "timed" | "identity";
}): string {
  return JSON.stringify({
    sync: input.sync,
    etag: input.etag,
    modified: input.modified,
    ctag: input.ctag,
    known: input.known.map((item) => packEvent(item, input.detail)),
    reminded: input.reminded,
    owedReminders: input.owedReminders,
    hrefs: input.hrefs,
    ...(input.trimmed ? { trimmed: true } : {}),
  });
}

export function encodeCalendarCursor(state: CalendarCursorState): string {
  const known = state.known.slice(0, MAX_TRACKED);
  const hrefs = state.hrefs.slice(0, MAX_TRACKED);
  const reminded = state.reminded.slice(0, MAX_TRACKED);
  const owedReminders = state.owedReminders.slice(0, MAX_TRACKED);
  const tokens = {
    sync: safeToken(state.sync, 2048),
    etag: safeToken(state.etag, 256),
    modified: safeToken(state.modified, 128),
    ctag: safeToken(state.ctag, 256),
  };
  const sliced = known.length < state.known.length
    || hrefs.length < state.hrefs.length
    || reminded.length < state.reminded.length
    || owedReminders.length < state.owedReminders.length;
  const pinned = new Set(owedReminders);
  const attempts: Array<{ readonly keepTokens: boolean; readonly detail: "full" | "timed" | "identity"; readonly keepReminded: boolean; readonly keepHrefs: boolean }> = [
    { keepTokens: true, detail: "full", keepReminded: true, keepHrefs: true },
    { keepTokens: true, detail: "full", keepReminded: true, keepHrefs: false },
    { keepTokens: true, detail: "full", keepReminded: false, keepHrefs: false },
    { keepTokens: true, detail: "timed", keepReminded: false, keepHrefs: false },
    { keepTokens: true, detail: "identity", keepReminded: false, keepHrefs: false },
  ];
  for (const attempt of attempts) {
    const encoded = packCursor({
      sync: attempt.keepTokens ? tokens.sync : null,
      etag: attempt.keepTokens ? tokens.etag : null,
      modified: attempt.keepTokens ? tokens.modified : null,
      ctag: attempt.keepTokens ? tokens.ctag : null,
      known,
      reminded: attempt.keepReminded ? reminded : [],
      owedReminders,
      hrefs: attempt.keepHrefs ? hrefs : [],
      trimmed: state.trimmed || sliced || attempt.detail !== "full" || !attempt.keepHrefs || !attempt.keepReminded,
      detail: attempt.detail,
    });
    if (encoded.length <= CURSOR_LIMIT) return encoded;
  }
  for (const detail of ["full", "timed", "identity"] as const) {
    const encoded = packCursor({
      sync: null,
      etag: null,
      modified: null,
      ctag: null,
      known,
      reminded: [],
      owedReminders,
      hrefs: [],
      trimmed: true,
      detail,
    });
    if (encoded.length <= CURSOR_LIMIT) return encoded;
  }
  const owedKeys = new Set(
    known.flatMap((item) => item.startsAt !== null && pinned.has(reminderIdentity(item.key, item.startsAt)) ? [item.key] : []),
  );
  const ordered = [
    ...known.filter((item) => owedKeys.has(item.key)),
    ...known.filter((item) => !owedKeys.has(item.key)),
  ];
  const keptOwed = owedReminders.filter((id) => known.some((item) => item.startsAt !== null && reminderIdentity(item.key, item.startsAt) === id && owedKeys.has(item.key)));
  for (let count = ordered.length; count >= owedKeys.size; count -= 1) {
    const kept = ordered.slice(0, count);
    const encoded = packCursor({
      ...{ sync: null, etag: null, modified: null, ctag: null },
      known: kept,
      reminded: [],
      owedReminders: keptOwed,
      hrefs: [],
      trimmed: true,
      detail: "identity",
    });
    if (encoded.length <= CURSOR_LIMIT) return encoded;
  }
  return JSON.stringify({ ...EMPTY_CURSOR, trimmed: true });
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

function storedOverlaps(item: TrackedCalendarEvent, window: CalendarWindow): boolean | null {
  if (item.startsAt === null || item.endsAt === null) return null;
  return overlapsWindow(eventFromTracked(item), window);
}

function reminderIdentity(key: string, startsAt: string): string {
  return `cal:v1:upcoming_reminder:${sha256(`${key}|${startsAt}`).slice(0, 32)}`;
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
  const base = new Map(input.previous.known.map((item) => [item.key, item]));
  const hrefByKey = new Map(input.previous.hrefs.map((item) => [item.key, item.href]));
  const reminded = new Set(input.previous.reminded);
  const pendingCancel = new Set<string>();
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
      const needsFact = prior?.revision !== revision && visible;
      if (needsFact && facts.length >= input.maxFacts) {
        owed = true;
        return;
      }
      if (needsFact) facts.push(factFor(event, factKind(event, prior?.revision), observedInstant(event.startsAt)));
      const tracked = trackEvent(event);
      base.set(event.key, tracked);
      if (tracked.sourceId !== null) bySource.set(tracked.sourceId, event.key);
      if (event.href !== undefined) hrefByKey.set(event.key, event.href);
    };
    const markCancel = (event: CalendarEvent) => {
      const key = event.sourceId !== undefined && event.sourceId.length > 0
        ? bySource.get(event.sourceId) ?? null
        : base.has(event.key) ? event.key : null;
      if (key !== null) doomed.add(key);
      if (key !== null) seen.add(key);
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
      base.delete(key);
      hrefByKey.delete(key);
    }
  }
  const carriedOwed = new Set(input.previous.owedReminders);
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
  const known = [...base.values()].slice(0, MAX_TRACKED);
  const hrefs = [...hrefByKey.entries()]
    .filter(([key]) => base.has(key))
    .slice(0, MAX_TRACKED)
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
      owedReminders: nextOwed.slice(0, MAX_TRACKED),
      hrefs,
      trimmed: known.length < base.size,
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
