import {
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  ScheduledTaskSchedule,
} from "@exodus/contracts/observation";
import { PositiveInt, EntityVersion, Revision } from "@exodus/contracts/protocol/identity";
import { ObservationInstant } from "@exodus/contracts/observation";
import {
  defineObservationCollectorDriver,
  makeSubscriptionConfigDecoder,
  type NormalizedObservationFactInput,
  type ObservationFactBatch,
} from "@exodus/observation-core/collector";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  defineEnvironmentSource,
  type ObservationCursor,
  type ObservationHistoryGap,
} from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const {
  interval,
  fixed_time: fixedTime,
  once,
} = ScheduledTaskSchedule.pipe(Schema.toTaggedUnion("type")).cases;
const ClockSchedule = Schema.Union([interval, fixedTime, once]);
type ClockSchedule = typeof ClockSchedule.Type;

export const ScheduleSubscriptionConfig = Schema.Struct({
  schedule: ClockSchedule,
  startsAt: ObservationInstant,
  catchup: Schema.Literals(["full_catchup", "latest_snapshot"]),
  maxCatchupOccurrences: PositiveInt.check(Schema.isLessThanOrEqualTo(256)),
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type ScheduleSubscriptionConfig = typeof ScheduleSubscriptionConfig.Type;

const isObservationInstant = Schema.is(ObservationInstant);
const dayMs = 86_400_000;
const minimumInstant = Date.parse("0000-01-01T00:00:00.000Z");
const maximumInstant = Date.parse("9999-12-31T23:59:59.999Z");
const intervalMs = (schedule: typeof interval.Type) =>
  Math.max(schedule.everyMs, MIN_SCHEDULED_TASK_INTERVAL_MS);

function instantAt(epochMs: number): ObservationInstant | null {
  return epochMs >= minimumInstant && epochMs <= maximumInstant
    ? DateTime.formatIso(DateTime.makeUnsafe(epochMs))
    : null;
}

function normalizeScheduleTarget({ schedule, startsAt }: ScheduleSubscriptionConfig): string {
  switch (schedule.type) {
    case "interval":
      return `interval:${startsAt}:${intervalMs(schedule)}`;
    case "once":
      return `once:${startsAt}:${instantAt(Date.parse(schedule.runAt))}`;
    case "fixed_time": {
      const weekdays = [...new Set(schedule.weekdays)].toSorted((a, b) => a - b);
      const days = weekdays.length === 0 || weekdays.length === 7 ? "daily" : weekdays.join(",");
      return `fixed_time:${startsAt}:${schedule.timeOfDay.padStart(5, "0")}:${days}`;
    }
  }
}

export const scheduleSourceDefinition = defineEnvironmentSource({
  kind: BUILTIN_OBSERVATION_SOURCE_KINDS.schedule,
  trustTier: "host_local",
  configVersion: 1,
  configSchema: ScheduleSubscriptionConfig,
  supportedCoverageModes: ["full_catchup", "latest_snapshot"],
  normalizeTarget: normalizeScheduleTarget,
  normalizeFilter: ({ catchup, maxCatchupOccurrences }) => `${catchup}:${maxCatchupOccurrences}`,
});

function findFixedOccurrence(
  schedule: typeof fixedTime.Type,
  pivot: DateTime.Zoned,
  direction: 1 | -1,
): ObservationInstant | null {
  const { year, month, day } = DateTime.toParts(pivot);
  const calendarDay = DateTime.toEpochMillis(DateTime.makeUnsafe({ year, month, day }));
  const hour = Number(schedule.timeOfDay.slice(0, -3));
  const minute = Number(schedule.timeOfDay.slice(-2));
  const pivotMs = DateTime.toEpochMillis(pivot);
  // Traverse calendar dates independently so skipped civil days and DST folds cannot repeat a run.
  for (let offset = 0; offset <= 14; offset++) {
    const date = DateTime.makeUnsafe(calendarDay + direction * offset * dayMs);
    const parts = DateTime.toParts(date);
    if (schedule.weekdays?.length && !schedule.weekdays.includes(parts.weekDay)) continue;
    const candidate = DateTime.makeZoned(
      { year: parts.year, month: parts.month, day: parts.day, hour, minute },
      { timeZone: pivot.zone, adjustForTimeZone: true },
    );
    if (Option.isNone(candidate) || DateTime.toParts(candidate.value).day !== parts.day) continue;
    const at = DateTime.toEpochMillis(candidate.value);
    if (direction === 1 ? at > pivotMs : at <= pivotMs) {
      const instant = instantAt(at);
      if (instant !== null) return instant;
    }
  }
  return null;
}

export function computeNextScheduleOccurrence(
  schedule: ClockSchedule,
  after: DateTime.Zoned,
): ObservationInstant | null {
  const afterMs = DateTime.toEpochMillis(after);
  switch (schedule.type) {
    case "interval":
      return instantAt(afterMs + intervalMs(schedule));
    case "once": {
      const at = Date.parse(schedule.runAt);
      return at > afterMs ? instantAt(at) : null;
    }
    case "fixed_time":
      return findFixedOccurrence(schedule, after, 1);
  }
}

function findSkippedOccurrences(
  schedule: Exclude<ClockSchedule, { type: "once" }>,
  first: ObservationInstant,
  now: DateTime.Zoned,
  overflow: ObservationInstant,
): { latest: ObservationInstant; previous: ObservationInstant } {
  if (schedule.type === "interval") {
    const step = intervalMs(schedule);
    const firstMs = Date.parse(first);
    const latestMs = firstMs + Math.floor((DateTime.toEpochMillis(now) - firstMs) / step) * step;
    return {
      latest: DateTime.formatIso(DateTime.makeUnsafe(latestMs)),
      previous: DateTime.formatIso(DateTime.makeUnsafe(latestMs - step)),
    };
  }
  const latest = findFixedOccurrence(schedule, now, -1) ?? overflow;
  const beforeLatest = DateTime.makeZonedUnsafe(Date.parse(latest) - 1, { timeZone: now.zone });
  return { latest, previous: findFixedOccurrence(schedule, beforeLatest, -1) ?? first };
}

interface ScheduleOccurrencePlan {
  readonly due: ReadonlyArray<ObservationInstant>;
  readonly next: ObservationInstant | null;
  readonly historyGap: ObservationHistoryGap | null;
}

export function planDueScheduleOccurrences(
  config: ScheduleSubscriptionConfig,
  after: ObservationInstant | null,
  now: DateTime.Zoned,
  maxFacts: number = config.maxCatchupOccurrences,
): ScheduleOccurrencePlan {
  const { schedule, startsAt, catchup, maxCatchupOccurrences } = config;
  const observedAt = DateTime.formatIso(DateTime.toUtc(now));
  const nextAfter = (at: ObservationInstant) =>
    computeNextScheduleOccurrence(schedule, DateTime.makeZonedUnsafe(at, { timeZone: now.zone }));
  const first = nextAfter(after ?? startsAt);
  const limit = catchup === "latest_snapshot" ? 1 : maxCatchupOccurrences;
  const due: ObservationInstant[] = [];
  let next = first;
  while (next !== null && next <= observedAt && due.length < limit) {
    due.push(next);
    next = nextAfter(next);
  }
  if (first !== null && next !== null && next <= observedAt && schedule.type !== "once") {
    const { latest, previous } = findSkippedOccurrences(schedule, first, now, next);
    return {
      due: [latest],
      next: nextAfter(latest),
      historyGap: {
        reason:
          catchup === "latest_snapshot"
            ? "Latest snapshot skipped earlier scheduled occurrences"
            : `Scheduled catchup exceeded ${limit} occurrences`,
        gapFromAt: first,
        gapThroughAt: previous,
        detectedAt: observedAt,
      },
    };
  }
  return { due: due.slice(0, maxFacts), next: due[maxFacts] ?? next, historyGap: null };
}

function occurrenceFact(occurredAt: ObservationInstant): NormalizedObservationFactInput {
  return {
    dedupeKey: occurredAt,
    occurredAt,
    summary: "Scheduled observation due",
    payload: { scheduledDueAt: occurredAt },
  };
}

function occurrenceBatch(
  subscriptionId: ObservationCursor["subscriptionId"],
  cursor: ObservationCursor | null,
  config: ScheduleSubscriptionConfig,
  plan: ScheduleOccurrencePlan,
  recordedAt: ObservationInstant,
): ObservationFactBatch {
  const coveredFromAt = plan.due[0] ?? null;
  const coveredThroughAt = plan.due.at(-1) ?? null;
  const coverage = {
    subscriptionId,
    coverageMode: config.catchup,
    coveredFromAt,
    coveredThroughAt,
    historyGap: plan.historyGap,
  };
  const version = (cursor?.version ?? 0) + 1;
  const continuesCoverage = plan.historyGap === null && config.catchup === "full_catchup";
  return {
    subscriptionId,
    sourceKind: scheduleSourceDefinition.kind,
    facts: plan.due.map(occurrenceFact),
    nextCursor: {
      ...coverage,
      coveredFromAt:
        (continuesCoverage ? cursor?.coveredFromAt : coveredFromAt) ??
        coveredFromAt ??
        cursor?.coveredFromAt ??
        null,
      coveredThroughAt: coveredThroughAt ?? cursor?.coveredThroughAt ?? null,
      historyGap: plan.historyGap ?? cursor?.historyGap ?? null,
      cursorToken: coveredThroughAt ?? cursor?.cursorToken ?? null,
      syncedAt: cursor !== null && cursor.syncedAt > recordedAt ? cursor.syncedAt : recordedAt,
      version: EntityVersion.make(version),
    },
    coverageInterval: {
      ...coverage,
      cursorVersion: Revision.make(version),
      intervalOrdinal: 0,
      recordedAt,
    },
  };
}

const decodeConfig = makeSubscriptionConfigDecoder(scheduleSourceDefinition);

export function makeScheduleCollectorDriver(
  clock = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone),
) {
  return defineObservationCollectorDriver({
    definition: scheduleSourceDefinition,
    collect: Effect.fn("ScheduleCollector.collect")(function* (subscription, cursor, budget) {
      const config = yield* decodeConfig(subscription);
      const after = cursor?.cursorToken ?? null;
      if (
        (cursor !== null && cursor.subscriptionId !== subscription.subscriptionId) ||
        (after !== null && !isObservationInstant(after))
      ) {
        return yield* Effect.fail({
          _tag: "invalid_config",
          sourceKind: scheduleSourceDefinition.kind,
          configVersion: scheduleSourceDefinition.configVersion,
          field: "cursor",
        } as const);
      }
      const now = yield* clock;
      const plan = planDueScheduleOccurrences(config, after, now, budget.maxFacts);
      return occurrenceBatch(
        subscription.subscriptionId,
        cursor,
        config,
        plan,
        DateTime.formatIso(DateTime.toUtc(now)),
      );
    }),
  });
}
