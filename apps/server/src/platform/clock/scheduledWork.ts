import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";

import { forkParked } from "../lifecycle/serverActivation.ts";
import * as DueHint from "./DueHint.ts";
import * as Scheduler from "./Scheduler.ts";

export const HOUR_MS = 60 * 60 * 1000;

const reportFailure = (name: string, cause: Cause.Cause<unknown>) =>
  Effect.logWarning("scheduled work failed", { source: name, cause });

/**
 * One scheduler source for a fixed interval.
 * A layer built without `Scheduler` keeps a single fiber so partial tests still run;
 * the server always installs `Scheduler`, and that path does not start the fiber.
 */
export const registerInterval = Effect.fn("scheduledWork.registerInterval")(function* <
  E,
  R,
>(input: {
  readonly name: string;
  readonly intervalMs: number;
  /** Wait before the first run. The default runs on the first tick. */
  readonly firstDelayMs?: number;
  readonly run: Effect.Effect<void, E, R>;
}) {
  const firstDelayMs = input.firstDelayMs ?? 0;
  const found = yield* Effect.serviceOption(Scheduler.Scheduler);
  if (Option.isNone(found)) {
    yield* forkParked(
      input.run.pipe(
        Effect.delay(Duration.millis(firstDelayMs)),
        Effect.repeat(Schedule.spaced(Duration.millis(input.intervalMs))),
        Effect.asVoid,
      ),
    );
    return;
  }
  const hint = yield* DueHint.acquire();
  const now = yield* Clock.currentTimeMillis;
  yield* hint.record(yield* hint.version, now + firstDelayMs, now);
  yield* found.value.register(
    input.name,
    Effect.gen(function* () {
      const tickNow = yield* Clock.currentTimeMillis;
      const peek = hint.peekDueAtMs();
      if (peek !== null && peek > tickNow) return;
      const version = yield* hint.version;
      yield* input.run.pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => reportFailure(input.name, cause),
        ),
      );
      const after = yield* Clock.currentTimeMillis;
      yield* hint.record(version, after + input.intervalMs, after);
    }),
  );
});

/** Runs when `initialDueAtMs` is reached; `run` returns the next epoch millis. */
export const registerDue = Effect.fn("scheduledWork.registerDue")(function* <E, R>(input: {
  readonly name: string;
  readonly initialDueAtMs: number;
  readonly run: Effect.Effect<number, E, R>;
}) {
  const found = yield* Effect.serviceOption(Scheduler.Scheduler);
  if (Option.isNone(found)) return;
  const hint = yield* DueHint.acquire();
  const now = yield* Clock.currentTimeMillis;
  yield* hint.record(yield* hint.version, input.initialDueAtMs, now);
  yield* found.value.register(
    input.name,
    Effect.gen(function* () {
      const tickNow = yield* Clock.currentTimeMillis;
      const peek = hint.peekDueAtMs();
      if (peek !== null && peek > tickNow) return;
      const version = yield* hint.version;
      const nextDueAtMs = yield* input.run.pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => reportFailure(input.name, cause).pipe(Effect.as(tickNow + 60_000)),
        ),
      );
      const after = yield* Clock.currentTimeMillis;
      yield* hint.record(version, nextDueAtMs, after);
    }),
  );
});

/**
 * Repeats `sweep` every `intervalMs` while it returns true, then sleeps until `noteActive`.
 * Without `Scheduler`, repeats forever so existing layers keep their trigger.
 */
export const registerIdle = Effect.fn("scheduledWork.registerIdle")(function* <E, R>(input: {
  readonly name: string;
  readonly intervalMs: number;
  readonly firstDelayMs?: number;
  readonly sweep: Effect.Effect<boolean, E, R>;
  /** `none` leaves the caller to keep its previous fiber when no Scheduler is installed. */
  readonly fallback?: "repeat" | "none";
  readonly park?: <A, PE, PR>(
    effect: Effect.Effect<A, PE, PR>,
  ) => Effect.Effect<void, never, Scope.Scope | PR>;
}) {
  const firstDelayMs = input.firstDelayMs ?? 0;
  const park = input.park ?? forkParked;
  const found = yield* Effect.serviceOption(Scheduler.Scheduler);
  if (Option.isNone(found)) {
    if (input.fallback !== "none") {
      yield* park(
        input.sweep.pipe(
          Effect.delay(Duration.millis(firstDelayMs)),
          Effect.repeat(Schedule.spaced(Duration.millis(input.intervalMs))),
          Effect.asVoid,
        ),
      );
    }
    return { noteActive: Effect.void, installed: false as const };
  }
  const hint = yield* DueHint.acquire();
  const now = yield* Clock.currentTimeMillis;
  yield* hint.record(yield* hint.version, now + firstDelayMs, now);
  yield* found.value.register(
    input.name,
    Effect.gen(function* () {
      const tickNow = yield* Clock.currentTimeMillis;
      const peek = hint.peekDueAtMs();
      if (peek !== null && peek > tickNow) return;
      const version = yield* hint.version;
      const active = yield* input.sweep.pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => reportFailure(input.name, cause).pipe(Effect.as(true)),
        ),
      );
      const after = yield* Clock.currentTimeMillis;
      yield* hint.record(
        version,
        active ? after + input.intervalMs : Number.POSITIVE_INFINITY,
        after,
      );
    }),
  );
  return { noteActive: hint.invalidate, installed: true as const };
});
