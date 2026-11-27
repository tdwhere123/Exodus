import { assert, it } from "@effect/vitest";
import { PositiveInt } from "@exodus/contracts";
import { EntityVersion, ObservationSubscriptionId } from "@exodus/contracts/exodus";
import {
  ObservationFactBatch,
  type ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import { ObservationChangeFeed, ObservationTruthQuery } from "@exodus/observation-core/feed";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  computeNextScheduleOccurrence,
  makeScheduleCollectorDriver,
  planDueScheduleOccurrences,
  scheduleSourceDefinition,
  ScheduleSubscriptionConfig,
} from "../../../src/host/perception/scheduleClockCollector.ts";
import {
  memoryLedger,
  readCounts,
  seedSubscription,
} from "../../exodus/observation/core/observationLedger.testkit.ts";

const utc = (at: string) => DateTime.makeZonedUnsafe(at, { timeZone: "UTC" });
const eastern = (at: string) => DateTime.makeZonedUnsafe(at, { timeZone: "America/New_York" });
const decodeBatch = Schema.decodeUnknownSync(ObservationFactBatch);
const decodeConfig = Schema.decodeUnknownSync(ScheduleSubscriptionConfig);
const config = {
  schedule: { type: "interval", everyMs: 60_000 },
  startsAt: "2026-11-26T00:00:00.000Z",
  catchup: "full_catchup",
  maxCatchupOccurrences: 4,
} as const satisfies ScheduleSubscriptionConfig;
const first = "2026-11-26T00:01:00.000Z";
const second = "2026-11-26T00:02:00.000Z";
const third = "2026-11-26T00:03:00.000Z";
const fourth = "2026-11-26T00:04:00.000Z";
const fifth = "2026-11-26T00:05:00.000Z";
const sixth = "2026-11-26T00:06:00.000Z";

it("uses elapsed interval time, a stable start, and an inclusive due boundary", () => {
  assert.deepEqual(planDueScheduleOccurrences(config, null, utc(config.startsAt)), {
    due: [],
    next: first,
    historyGap: null,
  });
  assert.deepEqual(planDueScheduleOccurrences(config, null, utc(first)), {
    due: [first],
    next: second,
    historyGap: null,
  });
  assert.deepEqual(planDueScheduleOccurrences(config, null, utc(fourth), 2), {
    due: [first, second],
    next: third,
    historyGap: null,
  });
  assert.deepEqual(planDueScheduleOccurrences(config, second, utc(fourth), 2), {
    due: [third, fourth],
    next: fifth,
    historyGap: null,
  });
  assert.equal(
    computeNextScheduleOccurrence({ type: "interval", everyMs: 1 }, utc(config.startsAt)),
    first,
  );
  assert.equal(
    computeNextScheduleOccurrence(
      { type: "interval", everyMs: 86_400_000 },
      eastern("2026-03-07T14:00:00Z"),
    ),
    "2026-03-08T14:00:00.000Z",
  );
  assert.isNull(computeNextScheduleOccurrence(config.schedule, utc("9999-12-31T23:59:59.999Z")));
});

it("uses local weekdays and handles both daylight-saving transitions once per civil day", () => {
  const weekdayMorning = { type: "fixed_time", timeOfDay: "9:00", weekdays: [1, 3, 5] } as const;
  assert.equal(
    computeNextScheduleOccurrence(weekdayMorning, eastern("2026-03-06T14:00:00Z")),
    "2026-03-09T13:00:00.000Z",
  );
  const spring = { type: "fixed_time", timeOfDay: "02:30", weekdays: [0] } as const;
  assert.equal(
    computeNextScheduleOccurrence(spring, eastern("2026-03-08T06:59:59Z")),
    "2026-03-08T07:30:00.000Z",
  );
  const fall = { type: "fixed_time", timeOfDay: "01:30", weekdays: [0] } as const;
  const beforeFold = eastern("2026-11-01T05:00:00Z");
  const firstFold = eastern("2026-11-01T05:30:00Z");
  assert.equal(computeNextScheduleOccurrence(fall, beforeFold), "2026-11-01T05:30:00.000Z");
  assert.equal(computeNextScheduleOccurrence(fall, firstFold), "2026-11-08T06:30:00.000Z");
  assert.equal(
    computeNextScheduleOccurrence(
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [5] },
      DateTime.makeZonedUnsafe("2011-12-23T19:00:00Z", { timeZone: "Pacific/Apia" }),
    ),
    "2012-01-05T19:00:00.000Z",
  );
});

it("validates once instants using existing schedule semantics and emits a due one only once", () => {
  const once = { ...config, schedule: { type: "once", runAt: "2026-11-26T08:03+08:00" } } as const;
  const decoded = decodeConfig(once);
  assert.deepEqual(planDueScheduleOccurrences(decoded, null, utc(fifth)), {
    due: [third],
    next: null,
    historyGap: null,
  });
  assert.deepEqual(planDueScheduleOccurrences(decoded, third, utc(fifth)), {
    due: [],
    next: null,
    historyGap: null,
  });
  assert.throws(() =>
    decodeConfig({
      ...once,
      schedule: { type: "once", runAt: "2026-02-30T22:00Z" },
    }),
  );
  assert.throws(() =>
    decodeConfig({
      ...config,
      maxCatchupOccurrences: 257,
    }),
  );
  assert.throws(() =>
    decodeConfig({
      ...config,
      schedule: { type: "webhook", signature: null },
    }),
  );
});

it("keeps the latest occurrence on overflow and records exactly the skipped occurrence bounds", () => {
  const overflow = planDueScheduleOccurrences(config, null, utc(fifth));
  assert.deepEqual(overflow, {
    due: [fifth],
    next: sixth,
    historyGap: {
      reason: "Scheduled catchup exceeded 4 occurrences",
      gapFromAt: first,
      gapThroughAt: fourth,
      detectedAt: fifth,
    },
  });
  const latest = { ...config, catchup: "latest_snapshot" } as const;
  assert.isNotNull(overflow.historyGap);
  assert.deepEqual(planDueScheduleOccurrences(latest, null, utc(fifth)), {
    ...overflow,
    historyGap: {
      ...overflow.historyGap!,
      reason: "Latest snapshot skipped earlier scheduled occurrences",
    },
  });
  assert.isNull(planDueScheduleOccurrences(latest, fourth, utc(fifth)).historyGap);
  const weekly = {
    ...latest,
    startsAt: "2026-10-15T00:00:00.000Z",
    schedule: { type: "fixed_time", timeOfDay: "1:30", weekdays: [0] },
  } as const;
  const afterFall = eastern("2026-11-08T07:00:00Z");
  assert.deepEqual(planDueScheduleOccurrences(weekly, null, afterFall), {
    due: ["2026-11-08T06:30:00.000Z"],
    next: "2026-11-15T06:30:00.000Z",
    historyGap: {
      reason: "Latest snapshot skipped earlier scheduled occurrences",
      gapFromAt: "2026-10-18T05:30:00.000Z",
      gapThroughAt: "2026-11-01T05:30:00.000Z",
      detectedAt: "2026-11-08T07:00:00.000Z",
    },
  });
});

const subscriptionId = ObservationSubscriptionId.make("local-clock");
const sourceKind = scheduleSourceDefinition.kind;
const subscription = {
  hostScope: {
    owner: { kind: "user_private" },
    credentialScopeKey: "local",
    projectId: null,
    exclusiveBotId: null,
  },
  subscriptionId,
  sourceKind,
  trustTier: "host_local",
  configVersion: PositiveInt.make(1),
  config,
  normalizedTarget: scheduleSourceDefinition.normalizeTarget(config),
  normalizedFilter: scheduleSourceDefinition.normalizeFilter(config),
  audience: { kind: "user_private" },
  cursor: null,
  version: EntityVersion.make(1),
} satisfies ScopedObservationSubscription;
const budget = { maxFacts: PositiveInt.make(2), timeoutMs: PositiveInt.make(100) };

it.effect("commits a schedule gap and fact to SQLite, then resumes from its durable cursor", () =>
  Effect.gen(function* () {
    yield* seedSubscription(subscriptionId, "schedule");
    const sink = yield* ObservationFactSink;
    const feed = yield* ObservationChangeFeed;
    const truth = yield* ObservationTruthQuery;
    const driver = makeScheduleCollectorDriver(Effect.succeed(utc(fifth)));
    assert.equal(driver.definition.trustTier, "host_local");
    const batch = yield* driver.collect(subscription, null, budget);
    assert.deepEqual(decodeBatch(batch), batch);
    assert.deepEqual(yield* driver.collect(subscription, null, budget), batch);

    yield* sink.commit(batch, null);
    const stored = yield* truth.readTruthSnapshot({ subscriptionId });
    const replay = yield* driver.collect(subscription, stored.cursor, budget);
    assert.deepEqual(replay.facts, []);
    assert.equal(replay.nextCursor.cursorToken, fifth);
    assert.isNull(replay.coverageInterval.historyGap);
    const before = yield* readCounts;
    assert.equal((yield* Effect.flip(sink.commit(batch, null)))._tag, "cursor_version_conflict");
    assert.deepEqual(yield* readCounts, before);

    const nextDriver = makeScheduleCollectorDriver(Effect.succeed(utc(sixth)));
    const next = yield* nextDriver.collect(subscription, stored.cursor, budget);
    assert.deepEqual(
      next.facts.map((fact) => fact.dedupeKey),
      [sixth],
    );
    yield* sink.commit(next, stored.cursor!.version);
    const page = yield* feed.readAfter(
      { consumer: "automation", consumerId: "schedule-test-reader", subscriptionId, sourceKind },
      null,
      PositiveInt.make(20),
    );
    assert.deepEqual(
      page.facts.map((fact) => fact.dedupeKey),
      [fifth, sixth],
    );
    assert.isTrue(page.facts.every((fact) => fact.trustTier === "host_local"));
    assert.isNotNull(batch.coverageInterval.historyGap);
    assert.deepEqual(page.coverage.gaps, [batch.coverageInterval.historyGap!]);
    assert.isTrue(page.coverage.hasHistoryGap);
  }).pipe(Effect.provide(memoryLedger)),
);

it.effect("rejects an untrusted subscription and a malformed cursor", () =>
  Effect.gen(function* () {
    const driver = makeScheduleCollectorDriver(Effect.succeed(utc(first)));
    const denied = yield* Effect.flip(
      driver.collect({ ...subscription, trustTier: "external_untrusted" }, null, budget),
    );
    assert.deepEqual(denied, {
      _tag: "invalid_config",
      sourceKind,
      configVersion: 1,
      field: "trustTier",
    });
    const batch = yield* driver.collect(subscription, null, budget);
    const invalidCursor = { ...batch.nextCursor, cursorToken: "invalid" };
    const invalid = yield* Effect.flip(driver.collect(subscription, invalidCursor, budget));
    assert.deepEqual(invalid, {
      _tag: "invalid_config",
      sourceKind,
      configVersion: 1,
      field: "cursor",
    });
  }),
);
