import {
  CALENDAR_DEFAULT_FUTURE_DAYS,
  CALENDAR_DEFAULT_PAST_DAYS,
  CALENDAR_DEFAULT_REMINDER_LEAD_MINUTES,
  type CalendarSubscriptionConfig,
} from "./definition.ts";
import type { GoogleProgress } from "./googleProgress.ts";
import { EntityVersion, Revision } from "@exodus/contracts/protocol/identity";
import { ObservationInstant } from "@exodus/contracts/observation";
import {
  ObservationFactBatch,
  type NormalizedObservationFactInput,
  type ObservationBaselineSnapshot,
} from "@exodus/observation-core/collector";
import type {
  ObservationCoverageMode,
  ObservationCursor,
  ObservationHistoryGap,
} from "@exodus/observation-core/source";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  decodePage,
  encodeCalendarCursor,
  MAX_TRACKED,
  owesReminder,
  rankTrackedEvents,
  reminderIdentity,
  REMINDER_PREFIX,
  revisionKey,
  sha256,
  type CalendarCursorState,
  type TrackedCalendarEvent,
} from "./cursorPageCodec.ts";
export { encodeCalendarCursor, type CalendarCursorState } from "./cursorPageCodec.ts";
import { calendarSourceDefinition } from "./definition.ts";
import { overlapsWindow, type CalendarEvent, type CalendarWindow } from "./event.ts";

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
    seenEpoch: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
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
  rebuilding: Schema.optionalKey(Schema.Boolean),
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
  at: Schema.optionalKey(Schema.Number),
  icsExpandedUntil: Schema.optionalKey(Schema.Finite),
  calDavExpandedUntil: Schema.optionalKey(Schema.Finite),
  revisions: Schema.optionalKey(
    Schema.Array(Schema.Struct({ key: Schema.String, revision: Schema.String })),
  ),
});
const decodeCursorState = Schema.decodeUnknownOption(CursorState);

export interface CalendarRead {
  readonly mode: "snapshot" | "incremental";
  readonly unchanged: boolean;
  readonly events: ReadonlyArray<CalendarEvent>;
  readonly removedKeys: ReadonlyArray<string>;
  readonly reconciledHrefs?: ReadonlyArray<string>;
  readonly sync: string | null;
  readonly etag: string | null;
  readonly modified: string | null;
  readonly ctag: string | null;
  readonly calDavExpandedUntil?: number;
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

const legacyEventRevision = (event: CalendarEvent) =>
  sha256(
    `${event.startsAt}|${event.endsAt}|${event.cancelled ? 1 : 0}|${event.summary}|${event.location ?? ""}`,
  ).slice(0, 12);

function eventRevision(event: CalendarEvent): string {
  return sha256(
    JSON.stringify([event.startsAt, event.endsAt, event.cancelled, event.summary, event.location]),
  ).slice(0, 12);
}

export function calendarWindow(config: CalendarSubscriptionConfig, nowMs: number): CalendarWindow {
  return {
    startMs: nowMs - (config.pastDays ?? CALENDAR_DEFAULT_PAST_DAYS) * 86_400_000,
    endMs: nowMs + (config.futureDays ?? CALENDAR_DEFAULT_FUTURE_DAYS) * 86_400_000,
    nowMs,
    reminderLeadMs: (config.reminderLeadMinutes ?? CALENDAR_DEFAULT_REMINDER_LEAD_MINUTES) * 60_000,
  };
}
export function readCalendarCursor(cursor: ObservationCursor | null): CalendarCursorState {
  if (cursor?.cursorToken == null) return EMPTY_CURSOR;
  try {
    return decodeCalendarCheckpoint(JSON.parse(cursor.cursorToken) as unknown) ?? EMPTY_CURSOR;
  } catch {
    return EMPTY_CURSOR;
  }
}

export function decodeCalendarCheckpoint(value: unknown): CalendarCursorState | undefined {
  const parsed = decodeCursorState(value);
  if (Option.isNone(parsed)) return undefined;
  const tail = decodePage(parsed.value.tail);
  const packedOwed = parsed.value.owedReminders ?? [];
  return {
    ...parsed.value,
    known: [
      ...parsed.value.known.map((item) =>
        "key" in item
          ? {
              key: item.key,
              revision: item.revision,
              startsAt: item.startsAt ?? null,
              endsAt: item.endsAt ?? null,
              summary: item.summary ?? "",
              allDay: item.allDay === true,
              location: item.location ?? null,
              sourceId: item.sourceId ?? null,
              ...(item.seenEpoch === undefined ? {} : { seenEpoch: item.seenEpoch }),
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
            },
      ),
      ...tail.known.filter(
        (item) =>
          !parsed.value.known.some((entry) => ("key" in entry ? entry.key : entry.k) === item.key),
      ),
    ],
    owedReminders: [...packedOwed, ...tail.owed.filter((id) => !packedOwed.includes(id))],
    seenRevisions: [
      ...(parsed.value.revisions ?? []),
      ...tail.seen,
      ...(parsed.value.ids ?? []).flatMap((pair) =>
        pair[1] !== undefined && pair[4] !== undefined && /^[0-9a-f]{12}$/.test(pair[4])
          ? [{ key: revisionKey(pair[1]), revision: pair[4] }]
          : [],
      ),
    ],
    trimmed: parsed.value.trimmed === true,
    ...(typeof parsed.value.at === "number" ? { pageAt: parsed.value.at } : {}),
    sourceIndex: (parsed.value.ids ?? []).flatMap((pair) =>
      pair[0] !== undefined && pair[1] !== undefined && pair[0].length > 0 && pair[1].length > 0
        ? [
            {
              sourceId: pair[0],
              key: pair[1],
              startsAt: pair[2] !== undefined && pair[2].length > 0 ? pair[2] : null,
              endsAt: pair[3] !== undefined && pair[3].length > 0 ? pair[3] : null,
              ...(typeof pair[5] === "string" && /^[1-9][0-9]{0,14}$/.test(pair[5])
                ? { seenEpoch: Number(pair[5]) }
                : {}),
            },
          ]
        : [],
    ),
  };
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

// The host saves this private state alongside the observation commit. Its size
// is not constrained by the public cursor token, and no identities are rotated.
const readPersistedCheckpoint = Schema.decodeOption(Schema.fromJsonString(Schema.Unknown));
export function calendarCheckpointHasWork(checkpoint: string): boolean {
  const decoded = readPersistedCheckpoint(checkpoint);
  if (Option.isNone(decoded)) return false;
  const state = decodeCalendarCheckpoint(decoded.value);
  return (
    state !== undefined &&
    (state.owedReminders.length > 0 ||
      (typeof decoded.value === "object" &&
        decoded.value !== null &&
        "googleScan" in decoded.value))
  );
}

export function encodeCalendarCheckpoint(
  state: CalendarCursorState,
  googleScan?: GoogleProgress,
  googleAuthorityGeneration?: number | null,
): string {
  return JSON.stringify({
    ...(state.rebuilding ? { rebuilding: true } : {}),
    sync: state.sync,
    etag: state.etag,
    modified: state.modified,
    ctag: state.ctag,
    ...(state.icsExpandedUntil === undefined ? {} : { icsExpandedUntil: state.icsExpandedUntil }),
    ...(state.calDavExpandedUntil === undefined
      ? {}
      : { calDavExpandedUntil: state.calDavExpandedUntil }),
    known: state.known,
    reminded: state.reminded,
    owedReminders: state.owedReminders,
    hrefs: state.hrefs,
    ids: state.sourceIndex.map((item) => [
      item.sourceId,
      item.key,
      item.startsAt ?? "",
      item.endsAt ?? "",
      ...(item.seenEpoch === undefined ? [] : ["", String(item.seenEpoch)]),
    ]),
    revisions: state.seenRevisions ?? [],
    trimmed: state.trimmed,
    ...(googleScan === undefined ? {} : { googleScan }),
    ...(googleAuthorityGeneration === undefined ? {} : { googleAuthorityGeneration }),
  });
}

function observedInstant(iso: string): ObservationInstant {
  return Option.getOrElse(decodeInstant(iso), () =>
    ObservationInstant.make("1970-01-01T00:00:00.000Z"),
  );
}

function factKind(
  event: CalendarEvent,
  previous: string | undefined,
): "event_created" | "event_updated" | "event_cancelled" {
  if (event.cancelled) return "event_cancelled";
  return previous === undefined || previous.length === 0 ? "event_created" : "event_updated";
}

function factFor(
  event: CalendarEvent,
  kind: "event_created" | "event_updated" | "event_cancelled" | "upcoming_reminder",
  occurredAt: ObservationInstant,
): NormalizedObservationFactInput {
  const revision = eventRevision(event);
  const identity =
    kind === "upcoming_reminder" ? `${event.key}|${event.startsAt}` : `${event.key}|${revision}`;
  return {
    dedupeKey: `cal:v1:${kind}:${sha256(identity).slice(0, 32)}`,
    occurredAt,
    summary: event.summary || "Calendar event",
    payload: {
      factKind: kind,
      trustTier: "external_untrusted" as const,
      uid: event.uid,
      recurrenceId: event.recurrenceId,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      allDay: event.allDay,
      location: event.location,
      attendees: event.attendees.map((person) => ({ name: person.name })),
    },
    ...(kind !== "upcoming_reminder"
      ? {
          entityKey: `calendar:${sha256(event.key).slice(0, 48)}`,
          stateSnapshot: {
            factKind: kind,
            revision,
            cancelled: event.cancelled,
            startsAt: event.startsAt,
          },
        }
      : {}),
  };
}

function reminderDue(event: CalendarEvent, window: CalendarWindow): boolean {
  if (event.cancelled || window.reminderLeadMs <= 0) return false;
  const start = Date.parse(event.startsAt);
  return (
    Number.isFinite(start) && start > window.nowMs && start - window.nowMs <= window.reminderLeadMs
  );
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

/** Matches parseIcsDocument's strict authoritative window bounds so window-edge items are not treated as deleted. */
function strictlyInsideAuthoritativeWindow(
  item: TrackedCalendarEvent,
  window: CalendarWindow,
): boolean {
  if (item.startsAt === null || item.endsAt === null) return false;
  const start = Date.parse(item.startsAt);
  const end = Date.parse(item.endsAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  return start < window.endMs && end > window.startMs;
}

function owedHeld(ids: ReadonlySet<string>, key: string, startsAt: string | null): boolean {
  if (startsAt === null) return false;
  const id = reminderIdentity(key, startsAt);
  return ids.has(id) || ids.has(id.slice(0, REMINDER_PREFIX.length + 16));
}

export function diffCalendarEvents(input: {
  readonly previous: CalendarCursorState;
  readonly read: CalendarRead;
  readonly window: CalendarWindow;
  readonly observedAt: ObservationInstant;
  readonly maxFacts: number;
  readonly durable?: boolean;
  readonly deferReminders?: boolean;
  readonly googleSweep?: { readonly epoch: number; readonly phase: "mark" | "finalize" };
}): {
  readonly facts: ReadonlyArray<NormalizedObservationFactInput>;
  readonly cursor: CalendarCursorState;
  readonly baseline: ObservationBaselineSnapshot | undefined;
  readonly gapReason: "sync_token_gone" | "cursor_bounded" | null;
  readonly pending: boolean;
  readonly sweepPending: boolean;
} {
  const facts: NormalizedObservationFactInput[] = [];
  const carriedOwed = new Set(input.previous.owedReminders);
  const reported = new Map(
    (input.previous.seenRevisions ?? []).map((item) => [item.key, item.revision]),
  );
  const base = new Map(input.previous.known.map((item) => [item.key, item]));
  const sourceIndex = new Map(input.previous.sourceIndex.map((item) => [item.sourceId, item]));
  for (const [sourceId, item] of sourceIndex) {
    const inside = storedOverlaps(indexTracked(item), input.window);
    if (inside === false) sourceIndex.delete(sourceId);
  }
  const hrefByKey = new Map(input.previous.hrefs.map((item) => [item.key, item.href]));
  const reminded = new Set(input.previous.reminded);
  const pendingCancel = new Set<string>();
  const retired = new Set<string>();
  let owed = false;
  let sweepPending = false;
  if (!input.read.unchanged) {
    const bySource = new Map<string, string>();
    for (const item of base.values())
      if (item.sourceId !== null) bySource.set(item.sourceId, item.key);
    const doomed = new Set<string>();
    const seen = new Set<string>();
    const remember = (event: CalendarEvent) => {
      const prior = base.get(event.key);
      const mark = input.googleSweep?.phase === "mark" ? input.googleSweep.epoch : prior?.seenEpoch;
      const tracked =
        mark === undefined ? trackEvent(event) : { ...trackEvent(event), seenEpoch: mark };
      const revision = eventRevision(event);
      const visible = overlapsWindow(event, input.window) || prior !== undefined;
      const prefix =
        event.startsAt === null ? undefined : sha256(`${event.key}|${event.startsAt}`).slice(0, 16);
      const seenRevision =
        reported.get(revisionKey(event.key)) ??
        (prefix === undefined ? undefined : reported.get(prefix));
      const baselineRevision = prior?.revision ?? seenRevision;
      const recoveringOwed =
        prior === undefined &&
        seenRevision === undefined &&
        owedHeld(carriedOwed, event.key, event.startsAt);
      // Existing checkpoints keep the old digest. On first touch, recognize an unchanged legacy
      // row without hiding separator changes whose previous fields are still available.
      const matchesLegacy =
        baselineRevision !== undefined &&
        baselineRevision !== revision &&
        baselineRevision === legacyEventRevision(event) &&
        (prior === undefined ||
          (prior.summary === tracked.summary && prior.location === tracked.location) ||
          (prior.summary === "" && prior.location === null));
      const needsFact =
        baselineRevision !== revision && !matchesLegacy && visible && !recoveringOwed;
      if (needsFact && facts.length >= input.maxFacts) {
        owed = true;
        const kept =
          prior !== undefined && /^[0-9a-f]{12}$/.test(prior.revision)
            ? prior.revision
            : prior === undefined &&
                seenRevision !== undefined &&
                /^[0-9a-f]{12}$/.test(seenRevision)
              ? seenRevision
              : "";
        base.set(event.key, { ...tracked, revision: kept });
        if (tracked.sourceId !== null) {
          bySource.set(tracked.sourceId, event.key);
          sourceIndex.delete(tracked.sourceId);
        }
        if (event.href !== undefined) hrefByKey.set(event.key, event.href);
        return;
      }
      if (needsFact)
        facts.push(
          factFor(event, factKind(event, baselineRevision), observedInstant(event.startsAt)),
        );
      base.set(event.key, tracked);
      if (tracked.sourceId !== null) {
        bySource.set(tracked.sourceId, event.key);
        sourceIndex.delete(tracked.sourceId);
      }
      if (event.href !== undefined) hrefByKey.set(event.key, event.href);
    };
    const markCancel = (event: CalendarEvent) => {
      const indexed =
        event.sourceId === undefined || event.sourceId.length === 0
          ? undefined
          : sourceIndex.get(event.sourceId);
      const key =
        event.sourceId !== undefined && event.sourceId.length > 0
          ? (bySource.get(event.sourceId) ?? indexed?.key ?? null)
          : base.has(event.key)
            ? event.key
            : null;
      if (key === null) return;
      if (!base.has(key) && indexed !== undefined) base.set(key, indexTracked(indexed));
      doomed.add(key);
      seen.add(key);
    };
    for (const event of input.read.events) {
      if (event.cancelled) markCancel(event);
      else if (
        (input.read.mode === "snapshot" || input.googleSweep?.phase === "mark") &&
        !overlapsWindow(event, input.window)
      )
        continue;
      else {
        seen.add(event.key);
        remember(event);
      }
    }
    for (const key of input.read.removedKeys) if (base.has(key)) doomed.add(key);
    if (
      input.read.mode === "incremental" &&
      input.read.reconciledHrefs !== undefined &&
      input.read.reconciledHrefs.length > 0
    ) {
      const reconciled = new Set(input.read.reconciledHrefs);
      for (const [key, item] of base) {
        if (seen.has(key) || doomed.has(key)) continue;
        const itemHref = hrefByKey.get(key);
        if (itemHref === undefined || !reconciled.has(itemHref)) continue;
        if (strictlyInsideAuthoritativeWindow(item, input.window)) doomed.add(key);
      }
    }
    if (input.read.mode === "snapshot") {
      for (const [key, item] of base) {
        if (seen.has(key) || doomed.has(key)) continue;
        const inside = storedOverlaps(item, input.window);
        if (inside === false) {
          base.delete(key);
          hrefByKey.delete(key);
        } else if (inside === true) doomed.add(key);
      }
      const seenSources = new Set(
        input.read.events.flatMap((event) =>
          event.sourceId === undefined || event.sourceId.length === 0 ? [] : [event.sourceId],
        ),
      );
      for (const [sourceId, indexed] of sourceIndex) {
        if (seenSources.has(sourceId) || doomed.has(indexed.key) || base.has(indexed.key)) continue;
        if (storedOverlaps(indexTracked(indexed), input.window) !== true) continue;
        base.set(indexed.key, indexTracked(indexed));
        doomed.add(indexed.key);
      }
    }
    if (input.googleSweep?.phase === "finalize") {
      const epoch = input.googleSweep.epoch;
      const roomForSweep = Math.max(0, input.maxFacts - facts.length);
      for (const [key, item] of base) {
        if (item.seenEpoch === epoch || storedOverlaps(item, input.window) !== true) continue;
        if (doomed.size >= roomForSweep) {
          sweepPending = true;
          break;
        }
        doomed.add(key);
      }
      if (!sweepPending)
        for (const indexed of sourceIndex.values()) {
          if (
            indexed.seenEpoch === epoch ||
            base.has(indexed.key) ||
            storedOverlaps(indexTracked(indexed), input.window) !== true
          )
            continue;
          if (doomed.size >= roomForSweep) {
            sweepPending = true;
            break;
          }
          base.set(indexed.key, indexTracked(indexed));
          doomed.add(indexed.key);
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
      facts.push(
        factFor(
          { ...eventFromTracked(prior), cancelled: true },
          "event_cancelled",
          input.observedAt,
        ),
      );
      if (prior.startsAt !== null) reminded.delete(reminderIdentity(prior.key, prior.startsAt));
      if (prior.sourceId !== null) sourceIndex.delete(prior.sourceId);
      retired.add(key);
      base.delete(key);
      hrefByKey.delete(key);
    }
  }
  const changesPending = owed || sweepPending;
  const nextReminded: string[] = [];
  const nextOwed: string[] = [];
  for (const item of base.values()) {
    if (item.startsAt === null || pendingCancel.has(item.key)) continue;
    const event = eventFromTracked(item);
    const reminder = factFor(event, "upcoming_reminder", observedInstant(event.startsAt));
    const due = reminderDue(event, input.window);
    const waiting = owedHeld(carriedOwed, event.key, event.startsAt);
    const startMs = Date.parse(event.startsAt);
    if (!due && !(waiting && startMs <= input.window.nowMs)) {
      if (waiting) nextOwed.push(reminder.dedupeKey);
      continue;
    }
    if (reminded.has(reminder.dedupeKey)) {
      if (due) nextReminded.push(reminder.dedupeKey);
      continue;
    }
    if (input.deferReminders || (input.read.mode === "snapshot" && changesPending)) {
      nextOwed.push(reminder.dedupeKey);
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
  // Once delivery is caught up, ended events outside the window no longer
  // need to occupy the host checkpoint. Do not trim unreported obligations.
  if (input.durable === true && !owed) {
    for (const [key, item] of base) {
      if (item.endsAt === null || Date.parse(item.endsAt) >= input.window.startMs) continue;
      base.delete(key);
      hrefByKey.delete(key);
      reported.delete(revisionKey(key));
      if (item.startsAt !== null) reported.delete(sha256(`${key}|${item.startsAt}`).slice(0, 16));
    }
  }
  const retainKeys = [...base.values()].flatMap((item) =>
    eventStillReminds(item, nextOwed, input.window.nowMs, input.window.reminderLeadMs)
      ? [item.key]
      : [],
  );
  const ranked = rankTrackedEvents([...base.values()], nextOwed, new Set(retainKeys));
  const known = ranked.known;
  for (const key of retired) reported.delete(revisionKey(key));
  for (const item of known)
    if (/^[0-9a-f]{12}$/.test(item.revision)) reported.set(revisionKey(item.key), item.revision);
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
    input.read.mode === "snapshot" && !input.read.unchanged && !changesPending
      ? calendarSnapshotWitness(known, input.observedAt, input.read.gap !== null)
      : undefined;
  return {
    facts,
    pending: owed || nextOwed.length > 0,
    sweepPending,
    cursor: {
      sync: owed || input.read.unchanged ? input.previous.sync : input.read.sync,
      etag: owed ? input.previous.etag : (input.read.etag ?? input.previous.etag),
      modified: owed ? input.previous.modified : (input.read.modified ?? input.previous.modified),
      ctag: owed ? input.previous.ctag : (input.read.ctag ?? input.previous.ctag),
      known,
      reminded: input.durable === true ? nextReminded : nextReminded.slice(0, MAX_TRACKED),
      owedReminders: ranked.owedReminders,
      hrefs,
      trimmed: known.length < base.size,
      retainKeys,
      sourceIndex: [...sourceIndex.values()].filter(
        (item) =>
          !known.some((entry) => entry.key === item.key || entry.sourceId === item.sourceId),
      ),
      seenRevisions: [...reported].map(([key, revision]) => ({ key, revision })),
      ...(input.previous.pageAt === undefined ? {} : { pageAt: input.previous.pageAt }),
      ...(input.previous.icsExpandedUntil === undefined
        ? {}
        : { icsExpandedUntil: input.previous.icsExpandedUntil }),
      ...(() => {
        const calDavExpandedUntil = owed
          ? input.previous.calDavExpandedUntil
          : (input.read.calDavExpandedUntil ?? input.previous.calDavExpandedUntil);
        return calDavExpandedUntil === undefined ? {} : { calDavExpandedUntil };
      })(),
    },
    baseline,
    gapReason,
  };
}

export function calendarSnapshotWitness(
  known: ReadonlyArray<TrackedCalendarEvent>,
  capturedAt: ObservationInstant,
  replacesPriorBaseline: boolean,
): ObservationBaselineSnapshot {
  return {
    baselineId: `calendar:${sha256(`${capturedAt}:${known.length}`).slice(0, 24)}`,
    capturedAt,
    replacesPriorBaseline,
    entities: (replacesPriorBaseline ? known : known.slice(0, 24)).map((item) => ({
      entityKey: `calendar:${sha256(item.key).slice(0, 48)}`,
      state: {
        uid: item.key.split("\t")[0] ?? item.key,
        startsAt: item.startsAt,
        endsAt: item.endsAt,
        revision: item.revision,
      },
      observedAt: capturedAt,
    })),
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
  readonly checkpointToken?: string;
  readonly coverageThrough?: ObservationInstant | null;
}): ObservationFactBatch {
  const nextVersion = (input.cursor?.version ?? 0) + 1;
  let earliest: ObservationInstant = input.observedAt;
  for (const fact of input.facts) if (fact.occurredAt < earliest) earliest = fact.occurredAt;
  const priorFrom = input.cursor?.coveredFromAt ?? earliest;
  const coveredFromAt = priorFrom <= input.observedAt ? priorFrom : input.observedAt;
  const coverageThrough =
    input.coverageThrough === undefined ? input.observedAt : input.coverageThrough;
  const span = {
    subscriptionId: input.subscriptionId,
    coverageMode: input.mode,
    coveredFromAt:
      coverageThrough === null
        ? null
        : coveredFromAt <= coverageThrough
          ? coveredFromAt
          : coverageThrough,
    coveredThroughAt: coverageThrough,
  };
  return decodeBatch({
    subscriptionId: input.subscriptionId,
    sourceKind: calendarSourceDefinition.kind,
    // State changes can revisit a prior value. The commit cursor and intra-batch index name the
    // transition, while its content digest still detects unchanged entries in the producer.
    facts: input.facts.map((fact, index) =>
      fact.dedupeKey.startsWith(REMINDER_PREFIX)
        ? fact
        : {
            ...fact,
            dedupeKey: `cal:v2:${nextVersion}:${index}:${fact.dedupeKey}`,
          },
    ),
    nextCursor: {
      ...span,
      cursorToken: input.checkpointToken ?? encodeCalendarCursor(input.next),
      historyGap: input.gap ?? input.cursor?.historyGap ?? null,
      syncedAt: input.observedAt,
      version: EntityVersion.make(nextVersion),
    },
    coverageInterval: {
      ...span,
      cursorVersion: Revision.make(nextVersion),
      intervalOrdinal: 0,
      historyGap: input.gap,
      recordedAt: input.observedAt,
    },
    ...(input.gap === null ? {} : { historyGap: input.gap }),
    ...(input.baseline === undefined ? {} : { baselineSnapshot: input.baseline }),
  });
}
