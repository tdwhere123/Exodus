import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";

import * as DueHint from "../../../platform/clock/DueHint.ts";
import * as Scheduler from "../../../platform/clock/Scheduler.ts";
import { forkParked } from "../../../platform/lifecycle/serverActivation.ts";

const RETRY_AFTER_FAILURE_MS = 60_000;

export interface DueSweepController {
  readonly wakeNow: Effect.Effect<void>;
  readonly reschedule: (dueAtMs: number) => Effect.Effect<void>;
  readonly installed: boolean;
}

/**
 * Registers a due-driven sweep backed by `Scheduler` + `DueHint` when present, or a
 * standalone `Queue.sliding(1)` wakeup loop sleeping indefinitely with zero timer wakeups
 * whenever `run` returns `Number.POSITIVE_INFINITY`.
 */
export const registerDueSweep = Effect.fn("execution.registerDueSweep")(function* <E, R>(input: {
  readonly name: string;
  readonly firstDelayMs?: number;
  readonly errorMessage: string;
  readonly park?: <A, PE, PR>(
    effect: Effect.Effect<A, PE, PR>,
  ) => Effect.Effect<void, never, Scope.Scope | PR>;
  readonly run: Effect.Effect<number, E, R>;
}): Effect.fn.Return<DueSweepController, never, Scope.Scope | R> {
  const firstDelayMs = input.firstDelayMs ?? 0;
  const park = input.park ?? forkParked;
  const safeRun = input.run.pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) =>
        Effect.logWarning(input.errorMessage, { source: input.name, cause }).pipe(
          Effect.andThen(Clock.currentTimeMillis),
          Effect.map((nowMs) => nowMs + RETRY_AFTER_FAILURE_MS),
        ),
    ),
  );
  const found = yield* Effect.serviceOption(Scheduler.Scheduler);
  if (Option.isSome(found)) {
    const hint = yield* DueHint.acquire();
    const now = yield* Clock.currentTimeMillis;
    let currentDueAtMs = now + firstDelayMs;
    let overrideDueAtMs: number | null = null;
    yield* hint.record(yield* hint.version, currentDueAtMs, now);
    yield* found.value.register(
      input.name,
      Effect.gen(function* () {
        const tickNow = yield* Clock.currentTimeMillis;
        const version = yield* hint.version;
        if (overrideDueAtMs !== null) {
          const override = overrideDueAtMs;
          overrideDueAtMs = null;
          if (override > tickNow) {
            currentDueAtMs = override;
            yield* hint.record(version, override, tickNow);
            return;
          }
        }
        const peek = hint.peekDueAtMs();
        if (peek !== null && peek > tickNow) return;
        const nextDueAtMs = yield* safeRun;
        const after = yield* Clock.currentTimeMillis;
        currentDueAtMs = nextDueAtMs;
        yield* hint.record(version, nextDueAtMs, after);
      }),
    );
    const reschedule = Effect.fn("registerDueSweep.reschedule")(function* (dueAtMs: number) {
      const prev = currentDueAtMs;
      currentDueAtMs = dueAtMs;
      if (dueAtMs < prev) {
        overrideDueAtMs = dueAtMs;
        yield* hint.invalidate;
      }
    });
    return {
      wakeNow: Effect.suspend(() => {
        overrideDueAtMs = 0;
        currentDueAtMs = 0;
        return hint.invalidate;
      }),
      reschedule,
      installed: true,
    };
  }

  const wakes = yield* Queue.sliding<void>(1);
  let targetDueAtMs = firstDelayMs;
  let started = false;
  yield* park(
    Effect.gen(function* () {
      if (firstDelayMs > 0 && Number.isFinite(firstDelayMs)) {
        yield* Queue.take(wakes).pipe(Effect.timeoutOption(Duration.millis(firstDelayMs)));
      }
      started = true;
      while (true) {
        yield* Queue.clear(wakes);
        const nowMs = yield* Clock.currentTimeMillis;
        if (!Number.isFinite(targetDueAtMs)) {
          yield* Queue.take(wakes);
          continue;
        }
        if (targetDueAtMs > nowMs) {
          yield* Queue.take(wakes).pipe(
            Effect.timeoutOption(Duration.millis(Math.max(0, targetDueAtMs - nowMs))),
          );
          continue;
        }
        targetDueAtMs = yield* safeRun;
      }
    }),
  );
  const reschedule = (dueAtMs: number) =>
    Effect.suspend(() => {
      const prev = targetDueAtMs;
      targetDueAtMs = dueAtMs;
      return started && dueAtMs < prev
        ? Queue.offer(wakes, undefined).pipe(Effect.asVoid)
        : Effect.void;
    });
  return {
    wakeNow: Effect.suspend(() => {
      targetDueAtMs = 0;
      return started ? Queue.offer(wakes, undefined).pipe(Effect.asVoid) : Effect.void;
    }),
    reschedule,
    installed: false,
  };
});
