import {
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  type ScheduledTaskSchedule,
} from "@exodus/contracts/observation";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

const MINUTE_MS = 60_000;
const MISSED_FIXED_TIME_GRACE_MS = 10 * MINUTE_MS;
const DEFAULT_CATCHUP_LIMIT = 64;

const iso = (time: DateTime.DateTime): string => DateTime.formatIso(DateTime.toUtc(time));

export type TimedSchedule = Exclude<ScheduledTaskSchedule, { type: "webhook" }>;

export function parseTimeOfDay(value: string): { hour: number; minute: number } | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

export function nextScheduledRunAt(
  schedule: ScheduledTaskSchedule,
  from: DateTime.DateTime,
): DateTime.DateTime | null {
  if (schedule.type === "webhook") return null;
  if (schedule.type === "once") {
    const runAt = DateTime.make(schedule.runAt);
    return Option.isSome(runAt) &&
      DateTime.toEpochMillis(runAt.value) > DateTime.toEpochMillis(from)
      ? runAt.value
      : null;
  }
  if (schedule.type === "interval") {
    // Intervals advance elapsed time, including across daylight-saving changes.
    return DateTime.addDuration(from, Math.max(schedule.everyMs, MIN_SCHEDULED_TASK_INTERVAL_MS));
  }

  const time = parseTimeOfDay(schedule.timeOfDay);
  if (time === null) return null;
  const weekdays =
    schedule.weekdays && schedule.weekdays.length > 0 ? new Set(schedule.weekdays) : null;
  for (let offset = 0; offset <= 7; offset += 1) {
    const candidate = DateTime.setParts(DateTime.add(from, { days: offset }), {
      hour: time.hour,
      minute: time.minute,
      second: 0,
      millisecond: 0,
    });
    if (DateTime.toEpochMillis(candidate) <= DateTime.toEpochMillis(from)) continue;
    if (weekdays !== null && !weekdays.has(DateTime.toParts(candidate).weekDay)) continue;
    return candidate;
  }
  return null;
}

function weekdayKey(weekdays: ReadonlyArray<number> | undefined): string {
  const unique = [...new Set(weekdays ?? [])].toSorted((x, y) => x - y);
  if (unique.length === 0 || unique.length === 7) return "daily";
  return unique.join(",");
}

export function isSameSchedule(a: ScheduledTaskSchedule, b: ScheduledTaskSchedule): boolean {
  if (a.type === "interval") {
    return b.type === "interval" && a.everyMs === b.everyMs;
  }
  if (a.type === "webhook") return b.type === "webhook";
  if (a.type === "once") return b.type === "once" && Date.parse(a.runAt) === Date.parse(b.runAt);
  if (b.type !== "fixed_time") return false;
  // Compare parsed times so padded-hour edits do not reschedule pending runs.
  const aTime = parseTimeOfDay(a.timeOfDay);
  const bTime = parseTimeOfDay(b.timeOfDay);
  return (
    aTime !== null &&
    bTime !== null &&
    aTime.hour === bTime.hour &&
    aTime.minute === bTime.minute &&
    weekdayKey(a.weekdays) === weekdayKey(b.weekdays)
  );
}

export function isMissedFixedTimeRun(
  schedule: ScheduledTaskSchedule,
  dueAt: DateTime.DateTime,
  now: DateTime.DateTime,
): boolean {
  if (schedule.type !== "fixed_time") return false;
  return DateTime.toEpochMillis(now) - DateTime.toEpochMillis(dueAt) > MISSED_FIXED_TIME_GRACE_MS;
}

function latestOccurrence(
  schedule: TimedSchedule,
  first: DateTime.DateTime,
  now: DateTime.DateTime,
) {
  if (schedule.type === "once") return first;
  if (schedule.type === "interval") {
    const firstMs = DateTime.toEpochMillis(first);
    const step = DateTime.toEpochMillis(nextScheduledRunAt(schedule, first)!) - firstMs;
    const elapsed = DateTime.toEpochMillis(now) - firstMs;
    return DateTime.addDuration(first, Math.floor(elapsed / step) * step);
  }
  // A fixed-time schedule recurs at least weekly. Search the final local week, including DST.
  const searchFrom = DateTime.subtract(now, { days: 8 });
  let latest = first;
  let next = nextScheduledRunAt(
    schedule,
    DateTime.isGreaterThan(searchFrom, first) ? searchFrom : first,
  );
  while (next !== null && !DateTime.isGreaterThan(next, now)) {
    latest = next;
    next = nextScheduledRunAt(schedule, latest);
  }
  return latest;
}

export function planScheduledOccurrences(
  schedule: TimedSchedule,
  first: DateTime.DateTime,
  now: DateTime.DateTime,
  catchup: "full_catchup" | "latest_snapshot" = "full_catchup",
  limit = DEFAULT_CATCHUP_LIMIT,
) {
  const due: DateTime.DateTime[] = [];
  let next: DateTime.DateTime | null = first;
  const budget = catchup === "latest_snapshot" ? 1 : limit;
  while (next !== null && !DateTime.isGreaterThan(next, now)) {
    if (due.length === budget) {
      const latest = latestOccurrence(schedule, first, now);
      return {
        due: [latest],
        next: nextScheduledRunAt(schedule, latest),
        coverageMode: catchup === "latest_snapshot" ? "latest_snapshot" : "history_gap",
        gapReason:
          catchup === "latest_snapshot"
            ? null
            : `Scheduled catchup exceeded ${limit} occurrences from ${iso(first)}`,
      } as const;
    }
    due.push(next);
    next = schedule.type === "once" ? null : nextScheduledRunAt(schedule, next);
  }
  return { due, next, coverageMode: catchup, gapReason: null } as const;
}

export const scheduledOccurrenceCoverage = (
  plan: ReturnType<typeof planScheduledOccurrences>,
  occurredAt: string,
) => ({
  cursorValue: occurredAt,
  coverageMode: plan.coverageMode,
  coveredFromAt: plan.due[0] === undefined ? occurredAt : iso(plan.due[0]),
  coveredThroughAt: occurredAt,
  gapReason: plan.gapReason,
});
