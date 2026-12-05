// @effect-diagnostics globalDate:off -- Recurrence expansion steps UTC calendar fields.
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

function splitProperty(line: string): { readonly name: string; readonly params: string; readonly value: string } | undefined {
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

function parseInstant(raw: string, params: string): { readonly ms: number; readonly allDay: boolean } | undefined {
  const value = raw.trim();
  const allDay = param(params, "VALUE")?.toUpperCase() === "DATE" || /^\d{8}$/.test(value);
  if (/^\d{8}$/.test(value)) {
    const year = Number(value.slice(0, 4));
    const month = Number(value.slice(4, 6));
    const day = Number(value.slice(6, 8));
    const ms = Date.UTC(year, month - 1, day);
    return Number.isFinite(ms) ? { ms, allDay: true } : undefined;
  }
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);
  if (match === null) return undefined;
  const ms = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
  );
  return Number.isFinite(ms) ? { ms, allDay } : undefined;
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
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY" && freq !== "YEARLY") return undefined;
  const interval = Number(parts.get("INTERVAL") ?? "1");
  if (!Number.isInteger(interval) || interval < 1 || interval > 366) return undefined;
  const countRaw = parts.get("COUNT");
  const count = countRaw === undefined ? undefined : Number(countRaw);
  if (count !== undefined && (!Number.isInteger(count) || count < 1 || count > 10_000)) return undefined;
  const until = parts.get("UNTIL");
  const untilParsed = until === undefined ? undefined : parseInstant(until, "");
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

function expand(master: RawEvent, rule: RecurrenceRule, window: CalendarWindow): ReadonlyArray<number> {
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
  while (cursor < window.endMs && steps < MAX_STEPS && points.length < MAX_EVENTS) {
    steps += 1;
    const hit = matches(cursor, master.startMs, rule);
    if (hit) {
      seen += 1;
      if (rule.count !== undefined && seen > rule.count) break;
      if (rule.untilMs !== undefined && cursor > rule.untilMs) break;
      if (cursor + Math.max(duration, 1) > window.startMs && cursor < window.endMs && !excluded.has(cursor)) {
        points.push(cursor);
      }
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

function collectRaw(text: string): ReadonlyArray<RawEvent> | undefined {
  if (text.includes("<!DOCTYPE") || text.includes("<!ENTITY")) return undefined;
  const events: RawEvent[] = [];
  let depth = 0;
  let fields: Map<string, { readonly params: string; readonly value: string }> | undefined;
  let attendees: Array<{ readonly name: string }> = [];
  let calendarMethod = "";
  for (const line of unfold(text).split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const property = splitProperty(trimmed);
    if (property === undefined) continue;
    if (property.name === "BEGIN") {
      depth += 1;
      if (depth > 8) return undefined;
      if (property.value.toUpperCase() === "VEVENT") {
        fields = new Map();
        attendees = [];
      }
      continue;
    }
    if (property.name === "END") {
      if (property.value.toUpperCase() === "VEVENT" && fields !== undefined) {
        const raw = finishRaw(fields, attendees, calendarMethod === "CANCEL");
        if (raw !== undefined) events.push(raw);
        if (events.length > MAX_EVENTS * 2) return events.slice(0, MAX_EVENTS * 2);
        fields = undefined;
      }
      depth = Math.max(0, depth - 1);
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
              value: previous === undefined ? property.value : `${previous.value},${property.value}`,
            }
          : property,
      );
    }
  }
  return events;
}

function finishRaw(
  fields: ReadonlyMap<string, { readonly params: string; readonly value: string }>,
  attendees: ReadonlyArray<{ readonly name: string }>,
  forceCancelled: boolean,
): RawEvent | undefined {
  const uid = sanitizeCalendarText(unescapeText(fields.get("UID")?.value ?? ""), 180);
  const start = fields.get("DTSTART");
  if (uid.length === 0 || start === undefined) return undefined;
  const parsedStart = parseInstant(start.value, start.params);
  if (parsedStart === undefined) return undefined;
  const endField = fields.get("DTEND");
  const parsedEnd = endField === undefined ? undefined : parseInstant(endField.value, endField.params);
  const endMs = parsedEnd?.ms ?? parsedStart.ms + (parsedStart.allDay ? DAY_MS : 0);
  const recurrence = fields.get("RECURRENCE-ID");
  const recurrenceParsed =
    recurrence === undefined ? undefined : parseInstant(recurrence.value, recurrence.params);
  const exdates: number[] = [];
  const exdate = fields.get("EXDATE");
  if (exdate !== undefined) {
    for (const part of exdate.value.split(",")) {
      const parsed = parseInstant(part, exdate.params);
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
    summary: sanitizeCalendarText(unescapeText(fields.get("SUMMARY")?.value ?? ""), 256) || "Calendar event",
    location: blankToNull(sanitizeCalendarText(unescapeText(fields.get("LOCATION")?.value ?? ""), 160)),
    cancelled: forceCancelled || status === "CANCELLED",
    attendees,
    rrule: fields.get("RRULE")?.value ?? null,
    exdates,
    sequence: Number.isInteger(sequence) ? sequence : 0,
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

/**
 * Parses a bounded RFC 5545 window. Recurrence expansion stops at the window and a fixed step cap.
 * Floating times and unknown time zones are read as UTC.
 */
export function parseIcsDocument(text: string, window: CalendarWindow): ReadonlyArray<CalendarEvent> | undefined {
  const rawEvents = collectRaw(text);
  if (rawEvents === undefined) return undefined;
  const byUid = new Map<string, { master?: RawEvent; overrides: RawEvent[] }>();
  for (const raw of rawEvents) {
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
        events.push(toEvent(override, override.startMs, override.recurrenceId));
      }
      continue;
    }
    const rule = master.rrule === null ? undefined : parseRule(master.rrule);
    const starts = rule === undefined ? [master.startMs] : expand(master, rule, window);
    const overrides = new Map(group.overrides.map((override) => [override.recurrenceId, override]));
    for (const startMs of starts) {
      const recurrenceId = rule === undefined ? null : instantIso(startMs);
      const override = recurrenceId === null ? undefined : overrides.get(recurrenceId);
      const source = override ?? master;
      if (source.startMs >= window.endMs || (override === undefined && startMs >= window.endMs)) continue;
      const event = override === undefined ? toEvent(master, startMs, recurrenceId) : toEvent(override, override.startMs, override.recurrenceId);
      if (event.startsAt >= instantIso(window.endMs)) continue;
      const end = Date.parse(event.endsAt);
      if (Number.isFinite(end) && end <= window.startMs) continue;
      events.push(event);
      if (events.length >= MAX_EVENTS) return events;
    }
  }
  return events;
}
