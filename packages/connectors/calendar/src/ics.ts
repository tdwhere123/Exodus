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
  readonly byMonthDay: ReadonlyArray<number>;
  readonly wkst: (typeof WEEKDAYS)[number];
}

const SUPPORTED_RULE_KEYS = new Set([
  "FREQ",
  "INTERVAL",
  "COUNT",
  "UNTIL",
  "BYDAY",
  "BYMONTHDAY",
  "WKST",
]);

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

/** A civil stamp whose calendar date exists (leap-aware) and whose clock fields are in range. */
function parseRealCivil(value: string): Civil | undefined {
  const civil = parseCivil(value);
  if (civil === undefined) return undefined;
  if (civil.day > daysInCivilMonth(civil.year, civil.month)) return undefined;
  if (civil.second > 59) return undefined;
  return civil;
}

/**
 * RFC 5545 §3.3.10 UNTIL: UTC DATE-TIME, DATE (through day end), or floating DATE-TIME in the
 * event's own zone. Floating UNTIL needs a TZID/floating DTSTART; UTC and all-day DATE DTSTART
 * reject it. Non-existent dates and unknown formats return "unsupported".
 */
function parseUntil(raw: string, toUtc: RawEvent["toUtc"]): number | "unsupported" {
  const value = raw.trim();
  const utc = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);
  if (utc !== null) {
    if (parseRealCivil(value.slice(0, 15)) === undefined) return "unsupported";
    const ms = utcMillis(utc);
    return Number.isFinite(ms) ? ms : "unsupported";
  }
  if (/^\d{8}$/.test(value)) {
    const civil = parseRealCivil(value);
    if (civil === undefined) return "unsupported";
    const ms = Date.UTC(civil.year, civil.month - 1, civil.day, 23, 59, 59, 999);
    return Number.isFinite(ms) ? ms : "unsupported";
  }
  if (/^\d{8}T\d{6}$/.test(value)) {
    const civil = parseRealCivil(value);
    if (civil === undefined || toUtc === null) return "unsupported";
    const ms = toUtc(civil);
    return ms !== undefined && Number.isFinite(ms) ? ms : "unsupported";
  }
  return "unsupported";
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

function parseRule(raw: string, toUtc: RawEvent["toUtc"]): RecurrenceRule | "unsupported" {
  const parts = new Map<string, string>();
  for (const segment of raw.split(";")) {
    const part = segment.trim();
    if (part.length === 0) continue;
    const eq = part.indexOf("=");
    if (eq <= 0 || eq === part.length - 1) return "unsupported";
    const key = part.slice(0, eq).trim().toUpperCase();
    const value = part
      .slice(eq + 1)
      .trim()
      .toUpperCase();
    if (!SUPPORTED_RULE_KEYS.has(key) || value.length === 0) return "unsupported";
    parts.set(key, value);
  }
  const freq = parts.get("FREQ");
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY" && freq !== "YEARLY")
    return "unsupported";
  const interval = Number(parts.get("INTERVAL") ?? "1");
  if (!Number.isInteger(interval) || interval < 1 || interval > 366) return "unsupported";
  const countRaw = parts.get("COUNT");
  const count = countRaw === undefined ? undefined : Number(countRaw);
  if (count !== undefined && (!Number.isInteger(count) || count < 1 || count > 10_000))
    return "unsupported";
  const untilRaw = parts.get("UNTIL");
  const untilMs = untilRaw === undefined ? undefined : parseUntil(untilRaw, toUtc);
  if (untilMs === "unsupported") return "unsupported";
  const byDayRaw = parts.get("BYDAY");
  const byDay: Array<(typeof WEEKDAYS)[number]> = [];
  if (byDayRaw !== undefined) {
    if (freq !== "WEEKLY") return "unsupported";
    for (const token of byDayRaw.split(",")) {
      const weekday = WEEKDAYS.find((item) => item === token);
      if (weekday === undefined) return "unsupported";
      byDay.push(weekday);
    }
    if (byDay.length === 0) return "unsupported";
  }
  const byMonthDayRaw = parts.get("BYMONTHDAY");
  const byMonthDay: number[] = [];
  if (byMonthDayRaw !== undefined) {
    if (freq === "WEEKLY" || freq === "YEARLY") return "unsupported";
    for (const token of byMonthDayRaw.split(",")) {
      if (!/^[+-]?\d+$/.test(token)) return "unsupported";
      const day = Number(token);
      if (!Number.isInteger(day) || day === 0 || day < -31 || day > 31) return "unsupported";
      byMonthDay.push(day);
    }
    if (byMonthDay.length === 0) return "unsupported";
  }
  const wkstRaw = parts.get("WKST");
  const wkst = WEEKDAYS.find((item) => item === (wkstRaw ?? "MO"));
  if (wkst === undefined) return "unsupported";
  return {
    freq,
    interval,
    count,
    untilMs,
    byDay,
    byMonthDay,
    wkst,
  };
}

function utcCivil(ms: number): Civil {
  const date = new Date(ms);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
  };
}

function civilToUtcMs(civil: Civil): number {
  return Date.UTC(civil.year, civil.month - 1, civil.day, civil.hour, civil.minute, civil.second);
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

/** Day number of the first day of the WKST-aligned week containing the civil date. */
function civilWeekStartDayNumber(civil: Civil, wkst: (typeof WEEKDAYS)[number]): number {
  const dayMs = Date.UTC(civil.year, civil.month - 1, civil.day);
  const dow = new Date(dayMs).getUTCDay();
  const offset = (dow - WEEKDAYS.indexOf(wkst) + 7) % 7;
  return Math.floor(dayMs / DAY_MS) - offset;
}

function civilWeekIndex(start: Civil, cursor: Civil, wkst: (typeof WEEKDAYS)[number]): number {
  return Math.round(
    (civilWeekStartDayNumber(cursor, wkst) - civilWeekStartDayNumber(start, wkst)) / 7,
  );
}

function periodYearMonth(
  anchor: Civil,
  months: number,
): { readonly year: number; readonly month: number } {
  const monthIndex = anchor.month - 1 + months;
  const year = anchor.year + Math.floor(monthIndex / 12);
  const month = (((monthIndex % 12) + 12) % 12) + 1;
  return { year, month };
}

function daysInCivilMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function resolveMonthDays(
  year: number,
  month: number,
  specs: ReadonlyArray<number>,
): ReadonlyArray<number> {
  const last = daysInCivilMonth(year, month);
  const unique = new Set<number>();
  for (const spec of specs) {
    const day = spec > 0 ? spec : last + 1 + spec;
    if (day >= 1 && day <= last) unique.add(day);
  }
  return [...unique].sort((a, b) => a - b);
}

/**
 * Shared RFC 5545 §3.3.10 recurrence expansion for both UTC/all-day and TZID/floating events.
 * MONTHLY and YEARLY step by period from the fixed start year/month/day anchor; non-existent
 * dates (e.g. Feb 31, Apr 31, non-leap Feb 29) are skipped without consuming COUNT.
 */
function expandOccurrences(
  master: RawEvent,
  rule: RecurrenceRule,
  window: CalendarWindow,
): ReadonlyArray<number> | "unsupported" | "incomplete" {
  const anchor = master.civil ?? utcCivil(master.startMs);
  const toUtc = master.toUtc ?? civilToUtcMs;
  const duration = Math.max(0, master.endMs - master.startMs);
  const points: number[] = [];
  const excluded = new Set(master.exdates);
  let seen = 0;
  let steps = 0;

  if (rule.freq === "MONTHLY" || rule.freq === "YEARLY") {
    const monthsPerPeriod = rule.freq === "YEARLY" ? rule.interval * 12 : rule.interval;
    const monthDaySpecs = rule.byMonthDay.length > 0 ? rule.byMonthDay : [anchor.day];
    let period = 0;
    const lookbackMs = Math.max(14 * DAY_MS, duration + 2 * DAY_MS);
    if (rule.count === undefined && master.startMs < window.startMs - lookbackMs) {
      const targetCivil = utcCivil(window.startMs - lookbackMs);
      const totalMonths =
        (targetCivil.year - anchor.year) * 12 + (targetCivil.month - anchor.month);
      if (totalMonths > 0) period = Math.floor(totalMonths / monthsPerPeriod);
    }
    for (; ; period += 1) {
      if (steps++ >= MAX_STEPS) return "incomplete";
      const offsetMonths = period * monthsPerPeriod;
      const { year, month } = periodYearMonth(anchor, offsetMonths);
      const days = resolveMonthDays(year, month, monthDaySpecs);
      if (days.length === 0) {
        const monthStartMs = toUtc({ ...anchor, year, month, day: 1 });
        if (
          monthStartMs !== undefined &&
          (monthStartMs >= window.endMs ||
            (rule.untilMs !== undefined && monthStartMs > rule.untilMs))
        ) {
          return points;
        }
        continue;
      }
      for (const day of days) {
        const ms = toUtc({ ...anchor, year, month, day });
        if (ms === undefined) return "unsupported";
        if (ms < master.startMs) continue;
        if (ms >= window.endMs || (rule.untilMs !== undefined && ms > rule.untilMs)) return points;
        seen += 1;
        if (ms + Math.max(duration, 1) > window.startMs && !excluded.has(ms)) {
          if (points.length === MAX_EVENTS) return "incomplete";
          points.push(ms);
        }
        if (rule.count !== undefined && seen >= rule.count) return points;
      }
    }
  }

  let cursor = anchor;
  const lookbackMs = Math.max(14 * DAY_MS, duration + 2 * DAY_MS);
  if (rule.count === undefined && master.startMs < window.startMs - lookbackMs) {
    if (rule.freq === "DAILY") {
      const days = Math.floor((window.startMs - lookbackMs - master.startMs) / DAY_MS);
      const aligned = Math.floor(days / rule.interval) * rule.interval;
      if (aligned > 0) cursor = addCivilDays(anchor, aligned);
    } else {
      const weeks = Math.floor((window.startMs - lookbackMs - master.startMs) / (7 * DAY_MS));
      const aligned = Math.floor(weeks / rule.interval) * rule.interval;
      if (aligned > 0) cursor = addCivilDays(anchor, aligned * 7);
    }
  }
  for (;;) {
    const ms = toUtc(cursor);
    if (ms === undefined) return "unsupported";
    if (ms >= window.endMs || (rule.untilMs !== undefined && ms > rule.untilMs)) return points;
    if (steps++ >= MAX_STEPS) return "incomplete";
    const monthDayHit =
      rule.byMonthDay.length === 0 ||
      resolveMonthDays(cursor.year, cursor.month, rule.byMonthDay).includes(cursor.day);
    const weekdayHit =
      rule.freq !== "WEEKLY" ||
      rule.byDay.length === 0 ||
      (rule.byDay.some((day) => day === weekdayName(cursor)) &&
        civilWeekIndex(anchor, cursor, rule.wkst) % rule.interval === 0);
    if (weekdayHit && monthDayHit) {
      seen += 1;
      if (ms + Math.max(duration, 1) > window.startMs && !excluded.has(ms)) {
        if (points.length === MAX_EVENTS) return "incomplete";
        points.push(ms);
      }
      if (rule.count !== undefined && seen >= rule.count) return points;
    }
    cursor = addCivilDays(
      cursor,
      rule.freq === "DAILY" ? rule.interval : rule.byDay.length > 0 ? 1 : rule.interval * 7,
    );
  }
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
  let exdateLines: Array<{ readonly params: string; readonly value: string }> = [];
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
        exdateLines = [];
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
        const raw = finishRaw(fields, exdateLines, attendees, calendarMethod === "CANCEL", zones);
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
    if (property.name === "EXDATE") {
      exdateLines.push({ params: property.params, value: property.value });
      continue;
    }
    if (!fields.has(property.name)) {
      fields.set(property.name, property);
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
  exdateLines: ReadonlyArray<{ readonly params: string; readonly value: string }>,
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
  for (const exdate of exdateLines) {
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
    const rule = master.rrule === null ? undefined : parseRule(master.rrule, master.toUtc);
    if (rule === "unsupported") return { _tag: "unsupported_datetime" };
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
