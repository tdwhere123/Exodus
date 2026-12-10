import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as ServerActivation from "../../../src/platform/lifecycle/serverActivation.ts";
import * as DueHint from "../../../src/platform/clock/DueHint.ts";
import { DUE_HINT_MAX_AGE_MS } from "../../../src/platform/clock/DueHint.ts";
import * as Scheduler from "../../../src/platform/clock/Scheduler.ts";

it.effect("keeps other sources running after a source defects", () =>
  Effect.gen(function* () {
    const scheduler = yield* Scheduler.Scheduler;
    const receipts = yield* Queue.unbounded<string>();
    yield* scheduler.register(
      "broken",
      Queue.offer(receipts, "broken").pipe(Effect.andThen(Effect.die("fixture failure"))),
    );
    yield* scheduler.register("healthy", Queue.offer(receipts, "healthy").pipe(Effect.asVoid));
    for (let tick = 0; tick < 3; tick += 1) {
      if (tick > 0) yield* TestClock.adjust(`${DUE_HINT_MAX_AGE_MS} millis`);
      assert.deepEqual([yield* Queue.take(receipts), yield* Queue.take(receipts)].sort(), [
        "broken",
        "healthy",
      ]);
    }
  }).pipe(Effect.provide(Scheduler.layer)),
);

it.effect("does not overlap slow work or hold up another source", () =>
  Effect.gen(function* () {
    const scheduler = yield* Scheduler.Scheduler;
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const runs = yield* Ref.make(0);
    const secondPass = yield* Deferred.make<void>();
    const receipts = yield* Queue.unbounded<void>();
    yield* scheduler.register(
      "slow",
      Ref.updateAndGet(runs, (n) => n + 1).pipe(
        Effect.flatMap((n) =>
          n === 1
            ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release)))
            : Deferred.succeed(secondPass, undefined).pipe(Effect.asVoid),
        ),
      ),
    );
    yield* scheduler.register("healthy", Queue.offer(receipts, undefined).pipe(Effect.asVoid));
    yield* Deferred.await(started);
    yield* Queue.take(receipts);
    yield* TestClock.adjust(`${DUE_HINT_MAX_AGE_MS} millis`);
    yield* Queue.take(receipts);
    yield* Queue.take(receipts);
    assert.equal(yield* Ref.get(runs), 1);
    yield* Deferred.succeed(release, undefined);
    yield* Deferred.await(secondPass);
    assert.equal(yield* Ref.get(runs), 2);
  }).pipe(Effect.provide(Scheduler.layer)),
);

it.effect("replays a wake that arrives while a source is running", () =>
  Effect.gen(function* () {
    const scheduler = yield* Scheduler.Scheduler;
    const hint = yield* DueHint.acquire();
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const reran = yield* Deferred.make<void>();
    const ticks = yield* Queue.unbounded<void>();
    let passes = 0;
    yield* scheduler.register(
      "busy",
      Effect.gen(function* () {
        const version = yield* hint.version;
        if (passes++ === 0) {
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
        } else if (version > 0) {
          yield* Deferred.succeed(reran, undefined);
        }
        const now = yield* Clock.currentTimeMillis;
        yield* hint.record(version, Infinity, now);
      }),
    );
    yield* scheduler.register("witness", Queue.offer(ticks, undefined).pipe(Effect.asVoid));
    yield* Deferred.await(started);
    while ((yield* Queue.size(ticks)) > 0) yield* Queue.take(ticks);
    yield* hint.invalidate;
    yield* Queue.take(ticks);
    yield* Deferred.succeed(release, undefined);
    yield* Deferred.await(reran);
  }).pipe(Effect.provide(Scheduler.layer)),
);

it.effect("unregisters closed sources and interrupts their in-flight work", () =>
  Effect.gen(function* () {
    const scheduler = yield* Scheduler.Scheduler;
    const started = yield* Deferred.make<void>();
    const stopped = yield* Deferred.make<void>();
    const runs = yield* Ref.make(0);
    const registration = yield* Effect.scoped(
      scheduler
        .register(
          "scoped",
          Ref.update(runs, (n) => n + 1).pipe(
            Effect.andThen(Deferred.succeed(started, undefined)),
            Effect.andThen(Effect.never),
            Effect.ensuring(Deferred.succeed(stopped, undefined)),
          ),
        )
        .pipe(Effect.andThen(Effect.never)),
    ).pipe(Effect.forkChild);
    yield* Deferred.await(started);
    yield* Fiber.interrupt(registration);
    yield* Deferred.await(stopped);
    const receipts = yield* Queue.unbounded<void>();
    yield* scheduler.register("remaining", Queue.offer(receipts, undefined).pipe(Effect.asVoid));
    yield* Queue.take(receipts);
    yield* TestClock.adjust(`${DUE_HINT_MAX_AGE_MS} millis`);
    yield* Queue.take(receipts);
    assert.equal(yield* Ref.get(runs), 1);
  }).pipe(Effect.provide(Scheduler.layer)),
);

it.effect("holds due work and the clock until startup recovery activates the server", () =>
  Effect.gen(function* () {
    const activation = yield* Deferred.make<void>();
    const runs = yield* Ref.make(0);
    const ran = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const scheduler = yield* Scheduler.Scheduler;
      yield* scheduler.register(
        "due",
        Ref.update(runs, (n) => n + 1).pipe(Effect.andThen(Deferred.succeed(ran, undefined))),
      );
      yield* TestClock.adjust("10 seconds");
      assert.equal(yield* Ref.get(runs), 0);
      yield* Deferred.succeed(activation, undefined);
      yield* Deferred.await(ran);
    }).pipe(
      Effect.provide(Scheduler.layer),
      Effect.provideService(ServerActivation.ServerActivation, Deferred.await(activation)),
    );
    assert.isAtLeast(yield* Ref.get(runs), 1);
  }),
);

it.effect("does not 0ms-spin on a consumed due while other sources still wake", () =>
  Effect.gen(function* () {
    const scheduler = yield* Scheduler.Scheduler;
    const stale = yield* DueHint.acquire();
    const otherDue = yield* DueHint.acquire();
    const now = yield* Clock.currentTimeMillis;
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const slowRuns = yield* Ref.make(0);
    const otherReceipts = yield* Queue.unbounded<void>();
    yield* scheduler.register(
      "slow",
      Ref.update(slowRuns, (n) => n + 1).pipe(
        Effect.andThen(Deferred.succeed(started, undefined)),
        Effect.andThen(Deferred.await(release)),
      ),
    );
    yield* scheduler.register("other", Queue.offer(otherReceipts, undefined).pipe(Effect.asVoid));
    yield* Deferred.await(started);
    yield* Queue.take(otherReceipts);
    assert.equal(yield* Ref.get(slowRuns), 1);
    yield* stale.record(0, now, now);
    yield* otherDue.record(0, now + 1_000, now);
    yield* TestClock.adjust("1 second");
    yield* Queue.take(otherReceipts);
    while ((yield* Queue.size(otherReceipts)) > 0) yield* Queue.take(otherReceipts);
    assert.equal(yield* Ref.get(slowRuns), 1);
    yield* TestClock.adjust("10 millis");
    yield* TestClock.adjust("10 millis");
    assert.equal(yield* Queue.size(otherReceipts), 0);
    assert.equal(yield* Ref.get(slowRuns), 1);
    yield* Deferred.succeed(release, undefined);
  }).pipe(Effect.provide(Scheduler.layer)),
);

it.effect("backs off a failing source without spinning other dues", () =>
  Effect.gen(function* () {
    const scheduler = yield* Scheduler.Scheduler;
    const stale = yield* DueHint.acquire();
    const otherDue = yield* DueHint.acquire();
    const now = yield* Clock.currentTimeMillis;
    const failures = yield* Ref.make(0);
    const otherReceipts = yield* Queue.unbounded<void>();
    yield* scheduler.register(
      "broken",
      Ref.update(failures, (n) => n + 1).pipe(Effect.andThen(Effect.fail("fixture failure"))),
    );
    yield* scheduler.register("other", Queue.offer(otherReceipts, undefined).pipe(Effect.asVoid));
    yield* Queue.take(otherReceipts);
    assert.equal(yield* Ref.get(failures), 1);
    yield* stale.record(0, now, now);
    yield* otherDue.record(0, now + Scheduler.SCHEDULER_FAILURE_BACKOFF_MIN_MS, now);
    yield* TestClock.adjust(`${Scheduler.SCHEDULER_FAILURE_BACKOFF_MIN_MS} millis`);
    yield* Queue.take(otherReceipts);
    assert.equal(yield* Ref.get(failures), 2);
    yield* TestClock.adjust(`${Scheduler.SCHEDULER_FAILURE_BACKOFF_MIN_MS} millis`);
    yield* Queue.take(otherReceipts);
    assert.equal(yield* Ref.get(failures), 3);
    while ((yield* Queue.size(otherReceipts)) > 0) yield* Queue.take(otherReceipts);
    yield* TestClock.adjust("10 millis");
    yield* TestClock.adjust("10 millis");
    assert.equal(yield* Ref.get(failures), 3);
    assert.equal(yield* Queue.size(otherReceipts), 0);
  }).pipe(Effect.provide(Scheduler.layer)),
);

it.effect(
  "retries a due crossed during another source's tick instead of waiting the max age",
  () =>
    Effect.gen(function* () {
      const late = yield* DueHint.acquire();
      const start = yield* Clock.currentTimeMillis;
      yield* late.record(0, start + 1_000, start);
      DueHint.consumePastDue(start, [late]);
      assert.equal(
        DueHint.earliestDueAtMs(
          start + 2_000,
          DUE_HINT_MAX_AGE_MS,
          Scheduler.SCHEDULER_FAILURE_BACKOFF_MIN_MS,
          [late],
        ),
        start + 2_000 + Scheduler.SCHEDULER_FAILURE_BACKOFF_MIN_MS,
      );

      const scheduler = yield* Scheduler.Scheduler;
      const latePulses = yield* Queue.unbounded<void>();
      const crossed = yield* Deferred.make<void>();
      const crossRuns = yield* Ref.make(0);
      yield* scheduler.register(
        "late",
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          if (yield* late.isIdle(now)) return;
          const version = yield* late.version;
          yield* Queue.offer(latePulses, undefined);
          yield* late.record(version, Number.POSITIVE_INFINITY, now);
        }),
      );
      yield* scheduler.register(
        "cross",
        Ref.updateAndGet(crossRuns, (n) => n + 1).pipe(
          Effect.flatMap((n) =>
            n === 1
              ? Effect.void
              : TestClock.adjust("2 seconds").pipe(
                  Effect.andThen(Deferred.succeed(crossed, undefined)),
                ),
          ),
        ),
      );

      const now = yield* Clock.currentTimeMillis;
      const version = yield* late.version;
      yield* late.record(version, now + 1_000, now);
      yield* Deferred.await(crossed);
      yield* TestClock.adjust(`${Scheduler.SCHEDULER_FAILURE_BACKOFF_MIN_MS} millis`);
      yield* Queue.take(latePulses).pipe(Effect.timeout("2 seconds"));
      while ((yield* Queue.size(latePulses)) > 0) yield* Queue.take(latePulses);
      yield* TestClock.adjust("10 millis");
      assert.equal(yield* Queue.size(latePulses), 0);
    }).pipe(Effect.provide(Scheduler.layer)),
);

it.effect("wakes from sleep when a hint is invalidated or recorded earlier", () =>
  Effect.gen(function* () {
    const scheduler = yield* Scheduler.Scheduler;
    const hint = yield* DueHint.acquire();
    const pulses = yield* Queue.unbounded<void>();
    const runs = yield* Ref.make(0);
    yield* scheduler.register(
      "due",
      Ref.update(runs, (n) => n + 1).pipe(
        Effect.andThen(Queue.offer(pulses, undefined)),
        Effect.asVoid,
      ),
    );
    yield* Queue.take(pulses);
    while ((yield* Queue.size(pulses)) > 0) yield* Queue.take(pulses);

    const now = yield* Clock.currentTimeMillis;
    yield* hint.record(0, now + 30_000, now);
    yield* Queue.take(pulses);
    while ((yield* Queue.size(pulses)) > 0) yield* Queue.take(pulses);
    const afterFar = yield* Ref.get(runs);
    yield* TestClock.adjust("10 millis");
    assert.equal(yield* Queue.size(pulses), 0);
    yield* hint.invalidate;
    yield* Queue.take(pulses);
    assert.equal(yield* Ref.get(runs), afterFar + 1);
    while ((yield* Queue.size(pulses)) > 0) yield* Queue.take(pulses);
    yield* TestClock.adjust("10 millis");
    assert.equal(yield* Queue.size(pulses), 0);
    assert.equal(yield* Ref.get(runs), afterFar + 1);

    const version = yield* hint.version;
    assert.isAtLeast(version, 1);
    const later = yield* Clock.currentTimeMillis;
    yield* hint.record(version, later + 30_000, later);
    yield* Queue.take(pulses);
    while ((yield* Queue.size(pulses)) > 0) yield* Queue.take(pulses);
    const afterSecondFar = yield* Ref.get(runs);
    yield* TestClock.adjust("10 millis");
    assert.equal(yield* Queue.size(pulses), 0);
    assert.equal(yield* Ref.get(runs), afterSecondFar);
    yield* hint.record(version, later + 1_000, later);
    yield* Queue.take(pulses);
    assert.equal(yield* Ref.get(runs), afterSecondFar + 1);
  }).pipe(Effect.provide(Scheduler.layer)),
);

it.effect("isolates DueHint tracking and wakes across concurrent Scheduler instances", () =>
  Effect.gen(function* () {
    const contextA = yield* Layer.build(Scheduler.layer);
    const contextB = yield* Layer.build(Scheduler.layer);

    const setupInstance = (name: string) =>
      Effect.gen(function* () {
        const scheduler = yield* Scheduler.Scheduler;
        const hint = yield* DueHint.acquire();
        const pulses = yield* Queue.unbounded<void>();
        const runs = yield* Ref.make(0);
        yield* scheduler.register(
          name,
          Ref.update(runs, (n) => n + 1).pipe(
            Effect.andThen(Queue.offer(pulses, undefined)),
            Effect.asVoid,
          ),
        );
        yield* Queue.take(pulses);
        while ((yield* Queue.size(pulses)) > 0) yield* Queue.take(pulses);
        return { hint, pulses, runs };
      });

    const a = yield* setupInstance("instance-a").pipe(Effect.provide(contextA));
    const b = yield* setupInstance("instance-b").pipe(Effect.provide(contextB));

    const now = yield* Clock.currentTimeMillis;
    yield* a.hint.record(0, now + 60_000, now).pipe(Effect.provide(contextA));
    yield* b.hint.record(0, now + 60_000, now).pipe(Effect.provide(contextB));
    yield* Queue.take(a.pulses);
    yield* Queue.take(b.pulses);
    while ((yield* Queue.size(a.pulses)) > 0) yield* Queue.take(a.pulses);
    while ((yield* Queue.size(b.pulses)) > 0) yield* Queue.take(b.pulses);

    const aRunsBefore = yield* Ref.get(a.runs);
    const bRunsBefore = yield* Ref.get(b.runs);

    // Invalidating B's hint must wake B without waking A.
    yield* b.hint.invalidate.pipe(Effect.provide(contextB));
    yield* Queue.take(b.pulses);
    assert.equal(yield* Ref.get(b.runs), bRunsBefore + 1);
    assert.equal(yield* Queue.size(a.pulses), 0);
    assert.equal(yield* Ref.get(a.runs), aRunsBefore);

    // Recording a near due in B wakes B immediately from its 10m sleep (without waking A) and again at +1s.
    yield* b.hint.record(1, now + 1_000, now).pipe(Effect.provide(contextB));
    yield* Queue.take(b.pulses);
    assert.equal(yield* Ref.get(b.runs), bRunsBefore + 2);
    assert.equal(yield* Queue.size(a.pulses), 0);
    yield* TestClock.adjust("1 second");
    yield* Queue.take(b.pulses);
    assert.equal(yield* Ref.get(b.runs), bRunsBefore + 3);
    assert.equal(yield* Ref.get(a.runs), aRunsBefore);

    // Advancing to A's 60s due wakes A independently.
    yield* TestClock.adjust("59 seconds");
    yield* Queue.take(a.pulses);
    assert.equal(yield* Ref.get(a.runs), aRunsBefore + 1);
  }).pipe(Effect.scoped),
);
