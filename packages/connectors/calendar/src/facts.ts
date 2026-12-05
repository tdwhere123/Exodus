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
  hrefs: Schema.Array(TrackedHref),
  trimmed: Schema.optionalKey(Schema.Boolean),
});
const decodeCursorState = Schema.decodeUnknownOption(CursorState);

export interface CalendarCursorState {
  readonly sync: string | null;
  readonly etag: string | null;
  readonly modified: string | null;
  readonly ctag: string | null;
  readonly known: ReadonlyArray<{ readonly key: string; readonly revision: string }>;
  readonly reminded: ReadonlyArray<string>;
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
    return { ...parsed.value, trimmed: parsed.value.trimmed === true };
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

export function encodeCalendarCursor(state: CalendarCursorState): string {
  const known = state.known.slice(0, MAX_TRACKED);
  const hrefs = state.hrefs.slice(0, MAX_TRACKED);
  const reminded = state.reminded.slice(0, MAX_TRACKED);
  let encoded = JSON.stringify({
    sync: safeToken(state.sync, 2048),
    etag: safeToken(state.etag, 256),
    modified: safeToken(state.modified, 128),
    ctag: safeToken(state.ctag, 256),
    known,
    reminded,
    hrefs,
    ...(known.length < state.known.length || hrefs.length < state.hrefs.length ? { trimmed: true } : {}),
  });
  if (encoded.length <= 3900) return encoded;
  encoded = JSON.stringify({
    sync: safeToken(state.sync, 2048),
    etag: safeToken(state.etag, 256),
    modified: safeToken(state.modified, 128),
    ctag: safeToken(state.ctag, 256),
    known: [],
    reminded: [],
    hrefs: [],
    trimmed: true,
  });
  return encoded.length <= 4096 ? encoded : JSON.stringify({ ...EMPTY_CURSOR, trimmed: true });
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
  if (input.read.unchanged) {
    return {
      facts: [],
      cursor: {
        ...input.previous,
        etag: input.read.etag ?? input.previous.etag,
        modified: input.read.modified ?? input.previous.modified,
        ctag: input.read.ctag ?? input.previous.ctag,
      },
      baseline: undefined,
      gapReason: null,
    };
  }
  const previous = new Map(input.previous.known.map((item) => [item.key, item.revision]));
  const current = new Map<string, CalendarEvent>();
  for (const event of input.read.events) {
    if (input.read.mode === "snapshot" && !event.cancelled && !overlapsWindow(event, input.window)) continue;
    current.set(event.key, event);
  }
  const facts: NormalizedObservationFactInput[] = [];
  const removed = new Set(input.read.removedKeys);
  if (input.read.mode === "snapshot") {
    for (const key of previous.keys()) if (!current.has(key)) removed.add(key);
  }
  for (const key of removed) {
    if (facts.length >= input.maxFacts) break;
    const [uid, recurrenceId = ""] = key.split("\t");
    if (uid === undefined || uid.length === 0) continue;
    facts.push(
      factFor(
        {
          key,
          uid,
          recurrenceId: recurrenceId.length === 0 ? null : recurrenceId,
          startsAt: input.observedAt,
          endsAt: input.observedAt,
          allDay: false,
          summary: "Calendar event cancelled",
          location: null,
          cancelled: true,
          attendees: [],
        },
        "event_cancelled",
        input.observedAt,
      ),
    );
  }
  const reminded = new Set(input.previous.reminded);
  const nextReminded: string[] = [];
  for (const event of current.values()) {
    const revision = eventRevision(event);
    const prior = previous.get(event.key);
    if (facts.length < input.maxFacts && (event.cancelled || prior !== revision)) {
      const visible = event.cancelled || overlapsWindow(event, input.window) || prior !== undefined;
      if (visible) facts.push(factFor(event, factKind(event, prior), observedInstant(event.startsAt)));
    }
    if (!event.cancelled && reminderDue(event, input.window)) {
      const reminder = factFor(event, "upcoming_reminder", observedInstant(event.startsAt));
      nextReminded.push(reminder.dedupeKey);
      if (!reminded.has(reminder.dedupeKey) && facts.length < input.maxFacts) facts.push(reminder);
    }
  }
  const known = [...current.values()]
    .filter((event) => !event.cancelled)
    .slice(0, MAX_TRACKED)
    .map((event) => ({ key: event.key, revision: eventRevision(event) }));
  const hrefs = input.read.events.flatMap((event) =>
    event.href === undefined || event.cancelled ? [] : [{ href: event.href, key: event.key }],
  );
  const gapReason =
    input.read.gap === "sync_token_gone"
      ? "sync_token_gone"
      : input.previous.trimmed
        ? "cursor_bounded"
        : null;
  const baseline =
    input.read.mode === "snapshot"
      ? {
          baselineId: `calendar:${sha256(`${input.observedAt}:${known.length}`).slice(0, 24)}`,
          capturedAt: input.observedAt,
          replacesPriorBaseline: previous.size > 0 || input.read.gap !== null,
          entities: known.slice(0, 24).map((item) => {
            const event = current.get(item.key);
            return {
              entityKey: `calendar:${sha256(item.key).slice(0, 48)}`,
              state: {
                uid: event?.uid ?? item.key,
                startsAt: event?.startsAt ?? null,
                endsAt: event?.endsAt ?? null,
                revision: item.revision,
              },
              observedAt: input.observedAt,
            };
          }),
        }
      : undefined;
  return {
    facts,
    cursor: {
      sync: input.read.sync,
      etag: input.read.etag,
      modified: input.read.modified,
      ctag: input.read.ctag,
      known,
      reminded: nextReminded.slice(0, MAX_TRACKED),
      hrefs: hrefs.slice(0, MAX_TRACKED),
      trimmed: known.length < [...current.values()].filter((event) => !event.cancelled).length,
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
