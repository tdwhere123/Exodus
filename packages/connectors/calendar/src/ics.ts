// @effect-diagnostics globalDate:off -- Recurrence expansion steps UTC calendar fields.
import {
  addCivilDays,
  hostTimeZone,
  ianaCivilToUtc,
  observanceOffsetMs,
  parseCivil,
  parseOffset,
  parseWeekdayOrdinal,
  type Civil,
  type ZoneObservance,
} from "./civilTime.ts";
import { sanitizeCalendarText } from "./text.ts";
import { eventKey, type CalendarEvent, type CalendarWindow } from "./event.ts";

const DAY_MS = 86_400_000;
const MAX_STEPS = 512;
const MAX_EVENTS = 64;
const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

interface RawEvent {
  readonly uid: string;
  readonly recurrenceId: string | null;
  readonly startMs: number;
  readonly endMs: number;
  readonly allDay: boolean;
  readonly summary: string;
  readonly location: string | null;
  readonly cancelled: boolean;
  readonly attendees: ReadonlyArray<{ readonly name: string }>;
  readonly rrule: string | null;
  readonly exdates: ReadonlyArray<number>;
  readonly sequence: number;
  readonly civil: Civil | null;
  readonly toUtc: ((civil: Civil) => number | undefined) | null;
}

interface RecurrenceRule {
  readonly freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  readonly interval: number;
  readonly count: number | undefined;
  readonly untilMs: number | undefined;
  readonly byDay: ReadonlyArray<(typeof WEEKDAYS)[number]>;
}

function unescapeText(value: string): string {
  let out = "";
  for (let index = 0; index < value.length; index += 1) {
    const current = value[index];
    if (current !== "\\" || index + 1 >= value.length) {
      out += current ?? "";
      continue;
    }
    const next = value[index + 1];
    if (next === "n" || next === "N") out += "\n";
    else if (next === "\\") out += "\\";
    else if (next === ";") out += ";";
    else if (next === ",") out += ",";
    else out += next ?? "";
    index += 1;
  }
  return out;
}

function unfold(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
}

function splitProperty(
  line: string,
): { readonly name: string; readonly params: string; readonly value: string } | undefined {
  let colon = -1;
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] === "\\") {
      index += 1;
      continue;
    }
    if (line[index] === ":") {
      colon = index;
      break;
    }
  }
  if (colon <= 0) return undefined;
  const left = line.slice(0, colon);
  const semi = left.indexOf(";");
  const name = (semi === -1 ? left : left.slice(0, semi)).toUpperCase();
  return { name, params: semi === -1 ? "" : left.slice(semi + 1), value: line.slice(colon + 1) };
}

function param(params: string, key: string): string | undefined {
  const parts = params.split(";");
  const prefix = `${key.toUpperCase()}=`;
  for (const part of parts) {
    if (part.toUpperCase().startsWith(prefix)) return part.slice(prefix.length);
  }
  return undefined;
}

function unquote(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim().replace(/^"(.*)"$/, "$1");
  return trimmed.length === 0 ? undefined : trimmed;
}

interface PlacedStamp {
  readonly ms: number;
  readonly allDay: boolean;
  readonly civil: Civil | null;
  readonly toUtc: ((civil: Civil) => number | undefined) | null;
}

function utcMillis(match: RegExpMatchArray): number {
  return Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4] ?? "0"),
    Number(match[5] ?? "0"),
    Number(match[6] ?? "0"),
  );
}

/** UNTIL and legacy UTC stamps. Local and TZID forms are placed by parseStamp. */
function parseUtcStamp(raw: string): { readonly ms: number } | undefined {
  const value = raw.trim();
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);
  if (match === null) return undefined;
  const ms = utcMillis(match);
  return Number.isFinite(ms) ? { ms } : undefined;
}

/**
 * RFC 5545 3.3.5. UTC keeps a fixed offset. Floating time uses the host zone.
 * TZID uses the file's VTIMEZONE, then an IANA zone. Neither form is dropped.
 */
function parseStamp(
  raw: string,
  params: string,
  zones: ReadonlyMap<string, ReadonlyArray<ZoneObservance>>,
): PlacedStamp | "unsupported" | undefined {
  const value = raw.trim();
  if (value.length === 0) return undefined;
  if (/^\d{8}$/.test(value)) {
    const civil = parseCivil(value);
    if (civil === undefined) return "unsupported";
    const ms = Date.UTC(civil.year, civil.month - 1, civil.day);
    return Number.isFinite(ms) ? { ms, allDay: true, civil: null, toUtc: null } : "unsupported";
  }
  const utc = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);
  if (utc !== null) {
    const ms = utcMillis(utc);
    return Number.isFinite(ms) ? { ms, allDay: false, civil: null, toUtc: null } : "unsupported";
  }
  const civil = parseCivil(value);
  if (civil === undefined || !value.includes("T")) return "unsupported";
  const tzid = unquote(param(params, "TZID"));
  if (tzid === undefined) {
    const host = hostTimeZone();
    if (host === undefined) return "unsupported";
    const ms = ianaCivilToUtc(host, civil);
    if (ms === undefined) return "unsupported";
    return { ms, allDay: false, civil, toUtc: (item) => ianaCivilToUtc(host, item) };
  }
  const observances = zones.get(tzid);
  if (observances !== undefined && observances.length > 0) {
    const offset = observanceOffsetMs(observances, civil);
    if (offset === undefined) return "unsupported";
    const toUtc = (item: Civil) => {
      const next = observanceOffsetMs(observances, item);
      if (next === undefined) return undefined;
      return (
        Date.UTC(item.year, item.month - 1, item.day, item.hour, item.minute, item.second) - next
      );
    };
    const ms = toUtc(civil);
    if (ms === undefined) return "unsupported";
    return { ms, allDay: false, civil, toUtc };
  }
  const ms = ianaCivilToUtc(tzid, civil);
  if (ms === undefined) return "unsupported";
  return { ms, allDay: false, civil, toUtc: (item) => ianaCivilToUtc(tzid, item) };
}

function instantIso(ms: number): string {
  return new Date(ms).toISOString();
}

function parseRule(raw: string): RecurrenceRule | undefined {
  const parts = new Map<string, string>();
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    parts.set(part.slice(0, eq).toUpperCase(), part.slice(eq + 1).toUpperCase());
  }
  const freq = parts.get("FREQ");
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY" && freq !== "YEARLY")
    return undefined;
  const interval = Number(parts.get("INTERVAL") ?? "1");
  if (!Number.isInteger(interval) || interval < 1 || interval > 366) return undefined;
  const countRaw = parts.get("COUNT");
  const count = countRaw === undefined ? undefined : Number(countRaw);
  if (count !== undefined && (!Number.isInteger(count) || count < 1 || count > 10_000))
    return undefined;
  const until = parts.get("UNTIL");
  const untilParsed = until === undefined ? undefined : parseUtcStamp(until);
  const byDay = (parts.get("BYDAY") ?? "")
    .split(",")
    .map((day) => day.replace(/^[+-]?\d+/, ""))
    .filter((day): day is (typeof WEEKDAYS)[number] => WEEKDAYS.some((item) => item === day));
  return {
    freq,
    interval,
    count,
    untilMs: untilParsed?.ms,
    byDay,
  };
}

function addMonths(ms: number, months: number): number | undefined {
  const date = new Date(ms);
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = date.getUTCSeconds();
  const millis = date.getUTCMilliseconds();
  const monthIndex = date.getUTCMonth() + months;
  const year = date.getUTCFullYear() + Math.floor(monthIndex / 12);
  const month = ((monthIndex % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  if (day > last) return undefined;
  return Date.UTC(year, month, day, hours, minutes, seconds, millis);
}

function weekday(ms: number): (typeof WEEKDAYS)[number] {
  return WEEKDAYS[new Date(ms).getUTCDay()] ?? "SU";
}

function sundayStart(ms: number): number {
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - date.getUTCDay());
}

function weekIndex(startMs: number, cursorMs: number): number {
  return Math.round((sundayStart(cursorMs) - sundayStart(startMs)) / (7 * DAY_MS));
}

function step(ms: number, rule: RecurrenceRule): number | undefined {
  if (rule.freq === "DAILY") return ms + rule.interval * DAY_MS;
  if (rule.freq === "WEEKLY" && rule.byDay.length > 0) return ms + DAY_MS;
  if (rule.freq === "WEEKLY") return ms + rule.interval * 7 * DAY_MS;
  const months = rule.freq === "YEARLY" ? rule.interval * 12 : rule.interval;
  let cursor = ms;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const next = addMonths(cursor, months);
    if (next === undefined) {
      cursor += DAY_MS;
      continue;
    }
    return next;
  }
  return undefined;
}

function matches(ms: number, startMs: number, rule: RecurrenceRule): boolean {
  if (rule.freq !== "WEEKLY" || rule.byDay.length === 0) return true;
  if (!rule.byDay.some((day) => day === weekday(ms))) return false;
  return weekIndex(startMs, ms) % rule.interval === 0;
}

function expand(
  master: RawEvent,
  rule: RecurrenceRule,
  window: CalendarWindow,
): ReadonlyArray<number> | "incomplete" {
  const duration = Math.max(0, master.endMs - master.startMs);
  const points: number[] = [];
  let cursor = master.startMs;
  if (
    rule.count === undefined &&
    rule.freq === "WEEKLY" &&
    rule.byDay.length > 0 &&
    cursor < window.startMs - 14 * DAY_MS
  ) {
    const weeks = Math.floor((window.startMs - cursor) / (7 * DAY_MS));
    const aligned = Math.floor(weeks / rule.interval) * rule.interval;
    cursor += aligned * 7 * DAY_MS;
  }
  let seen = 0;
  let steps = 0;
  const excluded = new Set(master.exdates);
  while (cursor < window.endMs) {
    if (rule.untilMs !== undefined && cursor > rule.untilMs) return points;
    if (steps++ >= MAX_STEPS) return "incomplete";
    const hit = matches(cursor, master.startMs, rule);
    if (hit) {
      seen += 1;
      if (cursor + Math.max(duration, 1) > window.startMs && !excluded.has(cursor)) {
        if (points.length === MAX_EVENTS) return "incomplete";
        points.push(cursor);
      }
      if (rule.count !== undefined && seen >= rule.count) return points;
    }
    const next = step(cursor, rule);
    if (next === undefined || next <= cursor) break;
    cursor = next;
  }
  return points;
}

function attendeeName(raw: string, params: string): string | undefined {
  const common = param(params, "CN");
  const source = common ?? raw.replace(/^mailto:/i, "");
  const name = sanitizeCalendarText(unescapeText(source), 80);
  return name.length === 0 ? undefined : name;
}

function weekdayName(civil: Civil): (typeof WEEKDAYS)[number] {
  return WEEKDAYS[new Date(Date.UTC(civil.year, civil.month - 1, civil.day)).getUTCDay()] ?? "SU";
}

function addCivilMonths(civil: Civil, months: number): Civil | undefined {
  const monthIndex = civil.month - 1 + months;
  const year = civil.year + Math.floor(monthIndex / 12);
  const month = ((monthIndex % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  if (civil.day > last) return undefined;
  return { ...civil, year, month: month + 1 };
}

function expandOccurrences(
  master: RawEvent,
  rule: RecurrenceRule,
  window: CalendarWindow,
): ReadonlyArray<number> | "unsupported" | "incomplete" {
  if (master.civil === null || master.toUtc === null) return expand(master, rule, window);
  const toUtc = master.toUtc;
  const duration = Math.max(0, master.endMs - master.startMs);
  const points: number[] = [];
  let cursor = master.civil;
  if (rule.count === undefined && master.startMs < window.startMs - 14 * DAY_MS) {
    const days = Math.floor((window.startMs - master.startMs) / DAY_MS) - 2;
    if (days > 0) cursor = addCivilDays(master.civil, days);
  }
  let seen = 0;
  let steps = 0;
  const excluded = new Set(master.exdates);
  for (;;) {
    const ms = toUtc(cursor);
    if (ms === undefined) return "unsupported";
    if (ms >= window.endMs || (rule.untilMs !== undefined && ms > rule.untilMs)) return points;
    if (steps++ >= MAX_STEPS) return "incomplete";
    const weekdayHit =
      rule.freq !== "WEEKLY" ||
      rule.byDay.length === 0 ||
      (rule.byDay.some((day) => day === weekdayName(cursor)) &&
        weekIndex(master.startMs, ms) % rule.interval === 0);
    if (weekdayHit) {
      seen += 1;
      if (ms + Math.max(duration, 1) > window.startMs && !excluded.has(ms)) {
        if (points.length === MAX_EVENTS) return "incomplete";
        points.push(ms);
      }
      if (rule.count !== undefined && seen >= rule.count) return points;
    }
    const next =
      rule.freq === "DAILY"
        ? addCivilDays(cursor, rule.interval)
        : rule.freq === "WEEKLY"
          ? addCivilDays(cursor, rule.byDay.length > 0 ? 1 : rule.interval * 7)
          : addCivilMonths(cursor, rule.freq === "YEARLY" ? rule.interval * 12 : rule.interval);
    if (next === undefined) break;
    cursor = next;
  }
  return points;
}

interface ZoneDraft {
  id: string;
  observances: ZoneObservance[];
  current:
    | {
        offsetToMs?: number;
        start?: Civil;
        byMonth?: number;
        byDay?: ZoneObservance["byDay"];
      }
    | undefined;
}

function observanceFrom(current: NonNullable<ZoneDraft["current"]>): ZoneObservance | undefined {
  if (current.offsetToMs === undefined || current.start === undefined) return undefined;
  return {
    offsetToMs: current.offsetToMs,
    start: current.start,
    byMonth: current.byMonth,
    byDay: current.byDay,
  };
}

function readObservanceRule(raw: string): {
  byMonth: number | undefined;
  byDay: ZoneObservance["byDay"];
} {
  const parts = new Map<string, string>();
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0) parts.set(part.slice(0, eq).toUpperCase(), part.slice(eq + 1).toUpperCase());
  }
  const month = Number(parts.get("BYMONTH"));
  const byDay = parseWeekdayOrdinal((parts.get("BYDAY") ?? "").split(",")[0] ?? "");
  return {
    byMonth: Number.isInteger(month) && month >= 1 && month <= 12 ? month : undefined,
    byDay,
  };
}

type RawCollect =
  | { readonly _tag: "incomplete" }
  | { readonly _tag: "malformed" }
  | { readonly _tag: "unsupported" }
  | { readonly _tag: "events"; readonly events: ReadonlyArray<RawEvent> };

function collectRaw(text: string): RawCollect {
  if (text.includes("<!DOCTYPE") || text.includes("<!ENTITY")) return { _tag: "malformed" };
  const events: RawEvent[] = [];
  const zones = new Map<string, ReadonlyArray<ZoneObservance>>();
  let depth = 0;
  let fields: Map<string, { readonly params: string; readonly value: string }> | undefined;
  let attendees: Array<{ readonly name: string }> = [];
  let calendarMethod = "";
  let zone: ZoneDraft | undefined;
  for (const line of unfold(text).split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const property = splitProperty(trimmed);
    if (property === undefined) continue;
    const marker = property.value.toUpperCase();
    if (property.name === "BEGIN") {
      depth += 1;
      if (depth > 8) return { _tag: "malformed" };
      if (marker === "VEVENT") {
        fields = new Map();
        attendees = [];
      } else if (marker === "VTIMEZONE") {
        zone = { id: "", observances: [], current: undefined };
      } else if ((marker === "STANDARD" || marker === "DAYLIGHT") && zone !== undefined) {
        zone.current = {};
      }
      continue;
    }
    if (property.name === "END") {
      if (marker === "VEVENT" && fields !== undefined) {
        const raw = finishRaw(fields, attendees, calendarMethod === "CANCEL", zones);
        if (raw === "unsupported") return { _tag: "unsupported" };
        if (raw !== undefined) {
          if (events.length === MAX_EVENTS * 2) return { _tag: "incomplete" };
          events.push(raw);
        }
        fields = undefined;
      } else if ((marker === "STANDARD" || marker === "DAYLIGHT") && zone?.current !== undefined) {
        const observance = observanceFrom(zone.current);
        if (observance !== undefined) zone.observances.push(observance);
        zone.current = undefined;
      } else if (marker === "VTIMEZONE" && zone !== undefined) {
        if (zone.id.length > 0) zones.set(zone.id, zone.observances);
        zone = undefined;
      }
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (zone !== undefined && fields === undefined) {
      if (property.name === "TZID" && zone.current === undefined) zone.id = property.value.trim();
      if (zone.current !== undefined && property.name === "DTSTART") {
        const start = parseCivil(property.value);
        if (start !== undefined) zone.current.start = start;
      }
      if (zone.current !== undefined && property.name === "TZOFFSETTO") {
        const offset = parseOffset(property.value);
        if (offset !== undefined) zone.current.offsetToMs = offset;
      }
      if (zone.current !== undefined && property.name === "RRULE") {
        const rule = readObservanceRule(property.value);
        if (rule.byMonth !== undefined) zone.current.byMonth = rule.byMonth;
        if (rule.byDay !== undefined) zone.current.byDay = rule.byDay;
      }
      continue;
    }
    if (fields === undefined) {
      if (property.name === "METHOD") calendarMethod = property.value.toUpperCase();
      continue;
    }
    if (property.name === "ATTENDEE") {
      if (attendees.length < 8) {
        const name = attendeeName(property.value, property.params);
        if (name !== undefined) attendees.push({ name });
      }
      continue;
    }
    if (!fields.has(property.name) || property.name === "EXDATE") {
      const previous = fields.get(property.name);
      fields.set(
        property.name,
        property.name === "EXDATE" || property.name === "ATTENDEE"
          ? {
              params: property.params,
              value:
                previous === undefined ? property.value : `${previous.value},${property.value}`,
            }
          : property,
      );
    }
  }
  return { _tag: "events", events };
}

function placed(
  raw: string,
  params: string,
  zones: ReadonlyMap<string, ReadonlyArray<ZoneObservance>>,
): PlacedStamp | "unsupported" | undefined {
  return parseStamp(raw, params, zones);
}

function finishRaw(
  fields: ReadonlyMap<string, { readonly params: string; readonly value: string }>,
  attendees: ReadonlyArray<{ readonly name: string }>,
  forceCancelled: boolean,
  zones: ReadonlyMap<string, ReadonlyArray<ZoneObservance>>,
): RawEvent | "unsupported" | undefined {
  const uid = sanitizeCalendarText(unescapeText(fields.get("UID")?.value ?? ""), 180);
  const start = fields.get("DTSTART");
  if (uid.length === 0 || start === undefined) return undefined;
  const parsedStart = placed(start.value, start.params, zones);
  if (parsedStart === "unsupported") return "unsupported";
  if (parsedStart === undefined) return undefined;
  const endField = fields.get("DTEND");
  const parsedEnd =
    endField === undefined ? undefined : placed(endField.value, endField.params, zones);
  if (parsedEnd === "unsupported") return "unsupported";
  const endMs = parsedEnd?.ms ?? parsedStart.ms + (parsedStart.allDay ? DAY_MS : 0);
  const recurrence = fields.get("RECURRENCE-ID");
  const recurrenceParsed =
    recurrence === undefined ? undefined : placed(recurrence.value, recurrence.params, zones);
  if (recurrenceParsed === "unsupported") return "unsupported";
  const exdates: number[] = [];
  const exdate = fields.get("EXDATE");
  if (exdate !== undefined) {
    for (const part of exdate.value.split(",")) {
      const parsed = placed(part, exdate.params, zones);
      if (parsed === "unsupported") return "unsupported";
      if (parsed !== undefined) exdates.push(parsed.ms);
    }
  }
  const sequence = Number(fields.get("SEQUENCE")?.value ?? "0");
  const status = (fields.get("STATUS")?.value ?? "").toUpperCase();
  return {
    uid,
    recurrenceId: recurrenceParsed === undefined ? null : instantIso(recurrenceParsed.ms),
    startMs: parsedStart.ms,
    endMs: Math.max(parsedStart.ms, endMs),
    allDay: parsedStart.allDay,
    summary:
      sanitizeCalendarText(unescapeText(fields.get("SUMMARY")?.value ?? ""), 256) ||
      "Calendar event",
    location: blankToNull(
      sanitizeCalendarText(unescapeText(fields.get("LOCATION")?.value ?? ""), 160),
    ),
    cancelled: forceCancelled || status === "CANCELLED",
    attendees,
    rrule: fields.get("RRULE")?.value ?? null,
    exdates,
    sequence: Number.isInteger(sequence) ? sequence : 0,
    civil: parsedStart.civil,
    toUtc: parsedStart.toUtc,
  };
}

function blankToNull(value: string): string | null {
  return value.length === 0 ? null : value;
}

function toEvent(raw: RawEvent, startMs: number, recurrenceId: string | null): CalendarEvent {
  const duration = raw.endMs - raw.startMs;
  const endMs = startMs + duration;
  return {
    key: eventKey(raw.uid, recurrenceId),
    uid: raw.uid,
    recurrenceId,
    startsAt: instantIso(startMs),
    endsAt: instantIso(endMs),
    allDay: raw.allDay,
    summary: raw.summary,
    location: raw.location,
    cancelled: raw.cancelled,
    attendees: raw.attendees,
  };
}

export type IcsDocumentResult =
  | { readonly _tag: "events"; readonly events: ReadonlyArray<CalendarEvent> }
  | { readonly _tag: "unsupported_datetime" }
  | { readonly _tag: "incomplete" }
  | { readonly _tag: "malformed" };

/**
 * Parses a bounded RFC 5545 window. UTC, floating, and TZID DATE-TIME values are placed
 * absolutely, including VTIMEZONE daylight rules. An unplaced form fails the document
 * instead of returning the remaining events as a snapshot.
 */
export function parseIcsDocument(text: string, window: CalendarWindow): IcsDocumentResult {
  const rawEvents = collectRaw(text);
  if (rawEvents._tag === "malformed" || rawEvents._tag === "incomplete") return rawEvents;
  if (rawEvents._tag === "unsupported") return { _tag: "unsupported_datetime" };
  const byUid = new Map<string, { master?: RawEvent; overrides: RawEvent[] }>();
  for (const raw of rawEvents.events) {
    const group = byUid.get(raw.uid) ?? { overrides: [] };
    if (raw.recurrenceId === null) {
      if (group.master === undefined || raw.sequence >= group.master.sequence) group.master = raw;
    } else {
      group.overrides.push(raw);
    }
    byUid.set(raw.uid, group);
  }
  const events: CalendarEvent[] = [];
  for (const group of byUid.values()) {
    const master = group.master;
    if (master === undefined) {
      for (const override of group.overrides) {
        if (override.startMs >= window.endMs || override.endMs <= window.startMs) continue;
        if (events.length === MAX_EVENTS) return { _tag: "incomplete" };
        events.push(toEvent(override, override.startMs, override.recurrenceId));
      }
      continue;
    }
    const rule = master.rrule === null ? undefined : parseRule(master.rrule);
    const starts = rule === undefined ? [master.startMs] : expandOccurrences(master, rule, window);
    if (starts === "unsupported") return { _tag: "unsupported_datetime" };
    if (starts === "incomplete") return { _tag: "incomplete" };
    const overrides = new Map(group.overrides.map((override) => [override.recurrenceId, override]));
    for (const startMs of starts) {
      const recurrenceId = rule === undefined ? null : instantIso(startMs);
      const override = recurrenceId === null ? undefined : overrides.get(recurrenceId);
      const source = override ?? master;
      if (source.startMs >= window.endMs || (override === undefined && startMs >= window.endMs))
        continue;
      const event =
        override === undefined
          ? toEvent(master, startMs, recurrenceId)
          : toEvent(override, override.startMs, override.recurrenceId);
      if (event.startsAt >= instantIso(window.endMs)) continue;
      const end = Date.parse(event.endsAt);
      if (Number.isFinite(end) && end <= window.startMs) continue;
      if (events.length === MAX_EVENTS) return { _tag: "incomplete" };
      events.push(event);
    }
  }
  return { _tag: "events", events };
}
