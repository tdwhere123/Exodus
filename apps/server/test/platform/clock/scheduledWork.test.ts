import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import {
  HOUR_MS,
  registerDue,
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

it.effect(
  "propagates fiber interruption instead of swallowing it across interval, due, and idle work",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const afterInterrupt = yield* Ref.make(0);
      const registered: Array<Effect.Effect<void>> = [];
      const capturingScheduler: Scheduler.Scheduler["Service"] = {
        register: <E, R>(_name: string, runDueWork: Effect.Effect<void, E, R>) =>
          Effect.gen(function* () {
            const ctx = yield* Effect.context<R>();
            registered.push(runDueWork.pipe(Effect.provideContext(ctx), Effect.ignore));
          }),
      };

      const runAndInterrupt = (work: Effect.Effect<void>) =>
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(
            work.pipe(Effect.andThen(Ref.update(afterInterrupt, (n) => n + 1))),
          );
          yield* Deferred.await(started);
          yield* Fiber.interrupt(fiber);
          const exit = yield* Fiber.await(fiber);
          assert.isTrue(Exit.isFailure(exit));
        });

      yield* Effect.provideService(
        Effect.gen(function* () {
          yield* registerInterval({
            name: "interrupt-interval",
            intervalMs: 1_000,
            run: Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
          });
          yield* runAndInterrupt(registered.pop()!);

          const startedDue = yield* Deferred.make<void>();
          yield* registerDue({
            name: "interrupt-due",
            initialDueAtMs: 0,
            run: Deferred.succeed(startedDue, undefined).pipe(Effect.andThen(Effect.never)),
          });
          const dueFiber = yield* Effect.forkChild(
            registered.pop()!.pipe(Effect.andThen(Ref.update(afterInterrupt, (n) => n + 1))),
          );
          yield* Deferred.await(startedDue);
          yield* Fiber.interrupt(dueFiber);
          assert.isTrue(Exit.isFailure(yield* Fiber.await(dueFiber)));

          const startedIdle = yield* Deferred.make<void>();
          yield* registerIdle({
            name: "interrupt-idle",
            intervalMs: 1_000,
            sweep: Deferred.succeed(startedIdle, undefined).pipe(Effect.andThen(Effect.never)),
          });
          const idleFiber = yield* Effect.forkChild(
            registered.pop()!.pipe(Effect.andThen(Ref.update(afterInterrupt, (n) => n + 1))),
          );
          yield* Deferred.await(startedIdle);
          yield* Fiber.interrupt(idleFiber);
          assert.isTrue(Exit.isFailure(yield* Fiber.await(idleFiber)));
        }),
        Scheduler.Scheduler,
        capturingScheduler,
      );

      // None of the interrupted scheduled callbacks may continue past interruption.
      assert.equal(yield* Ref.get(afterInterrupt), 0);
    }),
);

it.effect("still catches non-interrupt failures so scheduled work keeps running", () =>
  Effect.gen(function* () {
    const attempts = yield* Ref.make(0);
    yield* registerInterval({
      name: "failing-interval",
      intervalMs: 60_000,
      run: Ref.updateAndGet(attempts, (n) => n + 1).pipe(
        Effect.flatMap((n) => (n === 1 ? Effect.fail("transient") : Effect.void)),
      ),
    });
    yield* Effect.yieldNow;
    assert.equal(yield* Ref.get(attempts), 1);
    yield* TestClock.adjust("1 minute");
    assert.equal(yield* Ref.get(attempts), 2);
  }).pipe(Effect.provide(Scheduler.layer)),
);
