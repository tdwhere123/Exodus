import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  isMissedFixedTimeRun,
  isSameSchedule,
  nextScheduledRunAt,
  parseTimeOfDay,
  planScheduledOccurrences,
  scheduledOccurrenceCoverage,
  type TimedSchedule,
} from "../../../src/host/perception/scheduleClockPrimitives.ts";

const utc = (iso: string) => DateTime.makeZonedUnsafe(iso, { timeZone: "UTC" });
const eastern = (iso: string) => DateTime.makeZonedUnsafe(iso, { timeZone: "America/New_York" });

describe("scheduleClockPrimitives", () => {
  it("parses 24-hour time strings and rejects invalid inputs", () => {
    expect(parseTimeOfDay("09:30")).toEqual({ hour: 9, minute: 30 });
    expect(parseTimeOfDay(" 9:05 ")).toEqual({ hour: 9, minute: 5 });
    expect(parseTimeOfDay("00:00")).toEqual({ hour: 0, minute: 0 });
    expect(parseTimeOfDay("23:59")).toEqual({ hour: 23, minute: 59 });
    expect(parseTimeOfDay("24:00")).toBeNull();
    expect(parseTimeOfDay("12:60")).toBeNull();
    expect(parseTimeOfDay("9:5")).toBeNull();
    expect(parseTimeOfDay("")).toBeNull();
  });

  it("computes nextScheduledRunAt across once, interval, fixed_time, and webhook schedules", () => {
    const start = utc("2026-11-26T00:00:00.000Z");
    expect(nextScheduledRunAt({ type: "webhook", signature: null }, start)).toBeNull();

    expect(nextScheduledRunAt({ type: "once", runAt: "2026-11-26T00:05:00.000Z" }, start)).toEqual(
      DateTime.makeUnsafe("2026-11-26T00:05:00.000Z"),
    );
    expect(
      nextScheduledRunAt({ type: "once", runAt: "2026-11-26T00:00:00.000Z" }, start),
    ).toBeNull();

    const intervalNext = nextScheduledRunAt({ type: "interval", everyMs: 1_000 }, start);
    expect(intervalNext).not.toBeNull();
    expect(DateTime.formatIso(DateTime.toUtc(intervalNext!))).toBe("2026-11-26T00:01:00.000Z");

    const dstNext = nextScheduledRunAt(
      { type: "interval", everyMs: 86_400_000 },
      eastern("2026-03-07T14:00:00Z"),
    );
    expect(DateTime.formatIso(DateTime.toUtc(dstNext!))).toBe("2026-03-08T14:00:00.000Z");

    const fixedNext = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
      DateTime.makeZonedUnsafe(
        {
          year: 2026,
          month: 7,
          day: 3,
          hour: 10,
          minute: 0,
          second: 0,
          millisecond: 0,
        },
        { timeZone: "America/Los_Angeles", adjustForTimeZone: true },
      ),
    );
    const parts = fixedNext ? DateTime.toParts(fixedNext) : null;
    expect(parts?.weekDay).toBe(1);
    expect(parts?.hour).toBe(9);
    expect(parts?.minute).toBe(0);
  });

  it("compares schedules structurally", () => {
    expect(
      isSameSchedule(
        { type: "once", runAt: "2026-11-01T03:00:00-05:00" },
        { type: "once", runAt: "2026-11-01T08:00:00.000Z" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 60_000 }),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 30_000 }),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "webhook", signature: null },
        { type: "webhook", signature: { header: "x-sig", encoding: "hex", prefix: "sha256=" } },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "9:00", weekdays: [5, 1, 5] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 5] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 3] },
      ),
    ).toBe(false);
  });

  it("detects missed fixed-time runs only past the ten-minute grace window", () => {
    const due = utc("2026-11-26T09:00:00.000Z");
    const fixed: TimedSchedule = { type: "fixed_time", timeOfDay: "09:00" };
    expect(isMissedFixedTimeRun(fixed, due, utc("2026-11-26T09:10:00.000Z"))).toBe(false);
    expect(isMissedFixedTimeRun(fixed, due, utc("2026-11-26T09:10:00.001Z"))).toBe(true);
    expect(
      isMissedFixedTimeRun(
        { type: "interval", everyMs: 60_000 },
        due,
        utc("2026-11-26T12:00:00.000Z"),
      ),
    ).toBe(false);
    expect(
      isMissedFixedTimeRun(
        { type: "once", runAt: "2026-11-26T09:00:00.000Z" },
        due,
        utc("2026-11-26T12:00:00.000Z"),
      ),
    ).toBe(false);
  });

  it("plans full catchup, latest_snapshot, and history_gap coverage bounds", () => {
    const schedule: TimedSchedule = { type: "interval", everyMs: 60_000 };
    const first = utc("2026-11-26T00:01:00.000Z");
    const third = utc("2026-11-26T00:03:00.000Z");
    const fourth = utc("2026-11-26T00:04:00.000Z");

    const normal = planScheduledOccurrences(schedule, first, third, "full_catchup", 5);
    expect(normal.due.map((d) => DateTime.formatIso(DateTime.toUtc(d)))).toEqual([
      "2026-11-26T00:01:00.000Z",
      "2026-11-26T00:02:00.000Z",
      "2026-11-26T00:03:00.000Z",
    ]);
    expect(DateTime.formatIso(DateTime.toUtc(normal.next!))).toBe("2026-11-26T00:04:00.000Z");
    expect(normal.coverageMode).toBe("full_catchup");
    expect(normal.gapReason).toBeNull();
    expect(scheduledOccurrenceCoverage(normal, "2026-11-26T00:03:00.000Z")).toEqual({
      cursorValue: "2026-11-26T00:03:00.000Z",
      coverageMode: "full_catchup",
      coveredFromAt: "2026-11-26T00:01:00.000Z",
      coveredThroughAt: "2026-11-26T00:03:00.000Z",
      gapReason: null,
    });

    const snapshot = planScheduledOccurrences(schedule, first, fourth, "latest_snapshot", 5);
    expect(snapshot.due.map((d) => DateTime.formatIso(DateTime.toUtc(d)))).toEqual([
      "2026-11-26T00:04:00.000Z",
    ]);
    expect(DateTime.formatIso(DateTime.toUtc(snapshot.next!))).toBe("2026-11-26T00:05:00.000Z");
    expect(snapshot.coverageMode).toBe("latest_snapshot");
    expect(snapshot.gapReason).toBeNull();

    const gapped = planScheduledOccurrences(schedule, first, fourth, "full_catchup", 2);
    expect(gapped.due.map((d) => DateTime.formatIso(DateTime.toUtc(d)))).toEqual([
      "2026-11-26T00:04:00.000Z",
    ]);
    expect(DateTime.formatIso(DateTime.toUtc(gapped.next!))).toBe("2026-11-26T00:05:00.000Z");
    expect(gapped.coverageMode).toBe("history_gap");
    expect(gapped.gapReason).toContain("exceeded 2 occurrences");
    expect(scheduledOccurrenceCoverage(gapped, "2026-11-26T00:04:00.000Z")).toEqual({
      cursorValue: "2026-11-26T00:04:00.000Z",
      coverageMode: "history_gap",
      coveredFromAt: "2026-11-26T00:04:00.000Z",
      coveredThroughAt: "2026-11-26T00:04:00.000Z",
      gapReason: gapped.gapReason,
    });

    const oncePlan = planScheduledOccurrences(
      { type: "once", runAt: "2026-11-26T00:01:00.000Z" },
      first,
      fourth,
    );
    expect(oncePlan.next).toBeNull();
    expect(oncePlan.due).toHaveLength(1);
  });
});
