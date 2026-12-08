import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { GOOGLE_PAGE_SIZE } from "./googleProgress.ts";
import { sanitizeCalendarText } from "./text.ts";
import { eventKey, type CalendarEvent } from "./event.ts";

export interface GoogleEventPage {
  readonly items: ReadonlyArray<CalendarEvent>;
  readonly nextPageToken: string | null;
  readonly nextSyncToken: string | null;
}

function text(value: unknown, maxLength: number): string {
  return typeof value === "string" ? sanitizeCalendarText(value, maxLength) : "";
}

function nextDay(iso: string): string {
  const parsed = DateTime.make(`${iso.slice(0, 10)}T00:00:00.000Z`);
  if (Option.isNone(parsed)) return iso;
  return DateTime.formatIso(DateTime.add(parsed.value, { days: 1 }));
}

function instant(value: unknown): { readonly iso: string; readonly allDay: boolean } | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const record = value as { readonly dateTime?: unknown; readonly date?: unknown };
  if (typeof record.dateTime === "string") {
    const ms = Date.parse(record.dateTime);
    if (!Number.isFinite(ms)) return undefined;
    const parsed = DateTime.make(ms);
    return {
      iso: Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : record.dateTime,
      allDay: false,
    };
  }
  if (typeof record.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(record.date)) {
    return { iso: `${record.date}T00:00:00.000Z`, allDay: true };
  }
  return undefined;
}

function token(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength || /[\r\n]/.test(trimmed)) return null;
  return trimmed;
}

function eventFromItem(value: unknown): CalendarEvent | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const item = value as {
    readonly id?: unknown;
    readonly iCalUID?: unknown;
    readonly status?: unknown;
    readonly summary?: unknown;
    readonly location?: unknown;
    readonly start?: unknown;
    readonly end?: unknown;
    readonly recurringEventId?: unknown;
    readonly originalStartTime?: unknown;
    readonly attendees?: unknown;
  };
  const sourceId = token(item.id, 256);
  const uid = text(item.iCalUID ?? item.id, 180);
  const cancelled = item.status === "cancelled";
  const start = instant(item.start);
  if (
    (uid.length === 0 && sourceId === null) ||
    (start === undefined && (!cancelled || sourceId === null))
  ) {
    return undefined;
  }
  const end =
    start === undefined
      ? { iso: "1970-01-01T00:00:00.000Z", allDay: false }
      : (instant(item.end) ?? {
          iso: start.allDay ? nextDay(start.iso) : start.iso,
          allDay: start.allDay,
        });
  const original = instant(item.originalStartTime);
  const recurrenceId =
    typeof item.recurringEventId === "string" && original !== undefined ? original.iso : null;
  const identity = uid.length > 0 ? uid : (sourceId ?? "");
  const attendees: Array<{ readonly name: string }> = [];
  if (Array.isArray(item.attendees)) {
    for (const attendee of item.attendees) {
      if (attendees.length >= 8 || attendee === null || typeof attendee !== "object") continue;
      const record = attendee as { readonly displayName?: unknown; readonly email?: unknown };
      const name = text(record.displayName ?? record.email, 80);
      if (name.length > 0) attendees.push({ name });
    }
  }
  const summary = text(item.summary, 256) || "Calendar event";
  const location = text(item.location, 160);
  return {
    key: eventKey(identity, recurrenceId),
    uid: identity,
    recurrenceId,
    ...(sourceId === null ? {} : { sourceId }),
    startsAt: start?.iso ?? end.iso,
    endsAt: end.iso,
    allDay: start?.allDay === true,
    summary,
    location: location.length === 0 ? null : location,
    cancelled,
    attendees,
  };
}

/** Reads one Google Calendar events page. Unknown fields are ignored. */
export function parseGoogleEventPage(
  body: Uint8Array,
  strict = false,
): GoogleEventPage | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body)) as unknown;
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const record = parsed as {
    readonly items?: unknown;
    readonly nextPageToken?: unknown;
    readonly nextSyncToken?: unknown;
  };
  if (
    strict &&
    record.items !== undefined &&
    (!Array.isArray(record.items) || record.items.length > GOOGLE_PAGE_SIZE)
  )
    return undefined;
  const items = Array.isArray(record.items)
    ? record.items.flatMap((item) => {
        const event = eventFromItem(item);
        return event === undefined ? [] : [event];
      })
    : [];
  const nextPageToken = token(record.nextPageToken, 1024);
  const nextSyncToken = token(record.nextSyncToken, 2048);
  if (
    strict &&
    ((Array.isArray(record.items) && items.length !== record.items.length) ||
      items.some(
        (item) =>
          item.sourceId === undefined ||
          !Number.isFinite(Date.parse(item.startsAt)) ||
          !Number.isFinite(Date.parse(item.endsAt)),
      ) ||
      (record.nextPageToken !== undefined && nextPageToken === null) ||
      (record.nextSyncToken !== undefined && nextSyncToken === null) ||
      (nextPageToken === null) === (nextSyncToken === null))
  )
    return undefined;
  return { items, nextPageToken, nextSyncToken };
}
