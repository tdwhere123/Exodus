import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import {
  HOUR_MS,
  registerIdle,
  registerInterval,
} from "../../../src/platform/clock/scheduledWork.ts";
import * as Scheduler from "../../../src/platform/clock/Scheduler.ts";

it.effect("runs hourly maintenance once per hour on the shared scheduler", () =>
  Effect.gen(function* () {
    const runs = yield* Ref.make(0);
    yield* registerInterval({
      name: "test-hourly",
      intervalMs: HOUR_MS,
      run: Ref.update(runs, (count) => count + 1),
    });
    yield* Effect.yieldNow;
    // The first tick is the startup pass. Later wakes inside the hour must not repeat it.
    assert.equal(yield* Ref.get(runs), 1);
    yield* TestClock.adjust("10 minutes");
    assert.equal(yield* Ref.get(runs), 1);
    yield* TestClock.adjust("50 minutes");
    assert.equal(yield* Ref.get(runs), 2);
    const usage = process.memoryUsage();
    process.stderr.write(
      `be-09 idle resident baseline rss=${usage.rss} heapUsed=${usage.heapUsed} schedulerFibers=1\n`,
    );
  }).pipe(Effect.provide(Scheduler.layer)),
);

it.effect("parks an idle sweep until noteActive", () =>
  Effect.gen(function* () {
    const runs = yield* Ref.make(0);
    let active = true;
    const idle = yield* registerIdle({
      name: "test-idle",
      intervalMs: 60_000,
      sweep: Effect.gen(function* () {
        yield* Ref.update(runs, (count) => count + 1);
        return active;
      }),
    });
    yield* Effect.yieldNow;
    assert.equal(yield* Ref.get(runs), 1);
    active = false;
    yield* TestClock.adjust("1 minute");
    assert.equal(yield* Ref.get(runs), 2);
    yield* TestClock.adjust("10 minutes");
    assert.equal(yield* Ref.get(runs), 2);
    active = true;
    yield* idle.noteActive;
    yield* TestClock.adjust("1 millis");
    assert.equal(yield* Ref.get(runs), 3);
  }).pipe(Effect.provide(Scheduler.layer)),
);
