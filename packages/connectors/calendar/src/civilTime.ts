// @effect-diagnostics globalDate:off -- Civil DATE-TIME conversion uses UTC calendar fields and IANA offsets.

export interface Civil {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

export interface WeekdayOrdinal {
  readonly ordinal: number;
  readonly weekday: number;
}

/** One STANDARD or DAYLIGHT observance from a VTIMEZONE. */
export interface ZoneObservance {
  readonly offsetToMs: number;
  readonly start: Civil;
  readonly byMonth: number | undefined;
  readonly byDay: WeekdayOrdinal | undefined;
}

const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

export function parseOffset(value: string): number | undefined {
  const match = /^([+-])(\d{2})(\d{2})?$/.exec(value.trim());
  if (match === null) return undefined;
  const hours = Number(match[2]);
  const minutes = Number(match[3] ?? "0");
  if (hours > 14 || minutes > 59) return undefined;
  const magnitude = (hours * 60 + minutes) * 60_000;
  return match[1] === "-" ? -magnitude : magnitude;
}

export function parseCivil(value: string): Civil | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2}))?$/.exec(value.trim());
  if (match === null) return undefined;
  const civil = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4] ?? "0"),
    minute: Number(match[5] ?? "0"),
    second: Number(match[6] ?? "0"),
  };
  if (civil.month < 1 || civil.month > 12 || civil.day < 1 || civil.day > 31) return undefined;
  if (civil.hour > 23 || civil.minute > 59 || civil.second > 60) return undefined;
  return civil;
}

export function civilUtcMs(civil: Civil): number {
  return Date.UTC(civil.year, civil.month - 1, civil.day, civil.hour, civil.minute, civil.second);
}

export function compareCivil(left: Civil, right: Civil): number {
  return civilUtcMs(left) - civilUtcMs(right);
}

export function addCivilDays(civil: Civil, days: number): Civil {
  const shifted = new Date(
    civilUtcMs({ ...civil, hour: 0, minute: 0, second: 0 }) + days * 86_400_000,
  );
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: civil.hour,
    minute: civil.minute,
    second: civil.second,
  };
}

export function weekdayOf(civil: Civil): number {
  return new Date(Date.UTC(civil.year, civil.month - 1, civil.day)).getUTCDay();
}

export function parseWeekdayOrdinal(value: string): WeekdayOrdinal | undefined {
  const match = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(value.toUpperCase());
  if (match === null) return undefined;
  const weekday = WEEKDAYS.indexOf(match[2] as (typeof WEEKDAYS)[number]);
  const ordinal = match[1] === undefined ? 1 : Number(match[1]);
  if (weekday < 0 || !Number.isInteger(ordinal) || ordinal === 0 || ordinal > 5 || ordinal < -5) {
    return undefined;
  }
  return { ordinal, weekday };
}

function nthWeekday(year: number, month: number, ordinal: WeekdayOrdinal): number | undefined {
  if (ordinal.ordinal > 0) {
    const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    const day = 1 + ((ordinal.weekday - first + 7) % 7) + (ordinal.ordinal - 1) * 7;
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return day <= last ? day : undefined;
  }
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lastWeekday = new Date(Date.UTC(year, month - 1, last)).getUTCDay();
  const day = last - ((lastWeekday - ordinal.weekday + 7) % 7);
  return day >= 1 ? day : undefined;
}

function onset(observance: ZoneObservance, year: number): Civil | undefined {
  if (observance.byMonth === undefined || observance.byDay === undefined) {
    return observance.start.year === year ? observance.start : undefined;
  }
  const day = nthWeekday(year, observance.byMonth, observance.byDay);
  if (day === undefined) return undefined;
  return {
    year,
    month: observance.byMonth,
    day,
    hour: observance.start.hour,
    minute: observance.start.minute,
    second: observance.start.second,
  };
}

/** TZOFFSETTO of the latest observance that has already started at this civil time. */
export function observanceOffsetMs(
  observances: ReadonlyArray<ZoneObservance>,
  civil: Civil,
): number | undefined {
  let best: Civil | undefined;
  let offset: number | undefined;
  for (const observance of observances) {
    for (const year of [civil.year - 1, civil.year]) {
      const candidate = onset(observance, year);
      if (candidate === undefined || compareCivil(candidate, civil) > 0) continue;
      if (best === undefined || compareCivil(candidate, best) > 0) {
        best = candidate;
        offset = observance.offsetToMs;
      }
    }
  }
  return offset;
}

export function hostTimeZone(): string | undefined {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone.length > 0 ? zone : undefined;
  } catch {
    return undefined;
  }
}

function zoneOffsetAt(timeZone: string, utcMs: number): number | undefined {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(new Date(utcMs));
  } catch {
    return undefined;
  }
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  const year = read("year");
  const month = read("month");
  const day = read("day");
  let hour = read("hour");
  const minute = read("minute");
  const second = read("second");
  if (![year, month, day, hour, minute, second].every(Number.isFinite)) return undefined;
  if (hour === 24) hour = 0;
  return Date.UTC(year, month - 1, day, hour, minute, second) - utcMs;
}

/** Converts a civil clock time in an IANA zone to UTC, including DST. */
export function ianaCivilToUtc(timeZone: string, civil: Civil): number | undefined {
  const desired = civilUtcMs(civil);
  let utc = desired;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const offset = zoneOffsetAt(timeZone, utc);
    if (offset === undefined) return undefined;
    const next = desired - offset;
    if (next === utc) return utc;
    utc = next;
  }
  for (const candidate of [utc - 3_600_000, utc, utc + 3_600_000]) {
    const offset = zoneOffsetAt(timeZone, candidate);
    if (offset !== undefined && candidate + offset === desired) return candidate;
  }
  return undefined;
}
