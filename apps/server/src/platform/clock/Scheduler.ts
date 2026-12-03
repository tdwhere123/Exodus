import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";

import { forkParked } from "../lifecycle/serverActivation.ts";
import {
  bindDueWorkWake,
  consumePastDue,
  DUE_HINT_MAX_AGE_MS,
  earliestDueAtMs,
  setCurrentSleepUntilMs,
  unbindDueWorkWake,
} from "./DueHint.ts";

/** Floor for failed-source retries so a due-now hint cannot 0ms-spin the scheduler. */
export const SCHEDULER_FAILURE_BACKOFF_MIN_MS = 1_000;

export class Scheduler extends Context.Service<
  Scheduler,
  {
    readonly register: <E, R>(
      name: string,
      runDueWork: Effect.Effect<void, E, R>,
    ) => Effect.Effect<void, never, R | Scope.Scope>;
  }
>()("@exodus/server/platform/clock/Scheduler") {}

const make = Effect.gen(function* () {
  const sources = yield* Ref.make(new Map<symbol, Effect.Effect<void>>());
  const wakes = yield* Queue.sliding<void>(1);
  const wake = Queue.offer(wakes, undefined).pipe(
    Effect.catchCause(() => Effect.void),
    Effect.asVoid,
  );
  bindDueWorkWake(wake);
  yield* Effect.addFinalizer(() => Effect.sync(() => unbindDueWorkWake(wake)));

  const register: Scheduler["Service"]["register"] = Effect.fn("Scheduler.register")(function* <
    E,
    R,
  >(name: string, runDueWork: Effect.Effect<void, E, R>) {
    const scope = yield* Effect.scope;
    const context = yield* Effect.context<R>();
    let running = false;
    let pending = false;
    const work = runDueWork.pipe(
      Effect.provideContext(context),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("Scheduler source failed", { source: name, cause }).pipe(
            Effect.andThen(Effect.sleep(Duration.millis(SCHEDULER_FAILURE_BACKOFF_MIN_MS))),
            Effect.andThen(wake),
          ),
      ),
    );
    const run = Effect.uninterruptible(
      Effect.gen(function* () {
        if (running) {
          pending = true;
          return;
        }
        running = true;
        yield* Effect.gen(function* () {
          while (true) {
            yield* work;
            // A tick while this source was busy still needs a fresh pass.
            const again = yield* Effect.sync(() => {
              if (!pending) {
                running = false;
                return false;
              }
              pending = false;
              return true;
            });
            if (!again) return;
          }
        }).pipe(
          Effect.onError(() =>
            Effect.sync(() => {
              running = false;
              pending = false;
            }),
          ),
          Effect.interruptible,
          Effect.forkIn(scope, { startImmediately: true }),
          Effect.asVoid,
        );
      }),
    );
    const id = Symbol(name);
    yield* Effect.acquireRelease(
      Ref.update(sources, (current) => new Map(current).set(id, run)),
      () =>
        Ref.update(sources, (current) => {
          const next = new Map(current);
          next.delete(id);
          return next;
        }),
    );
    // Due work waits for startup recovery, which would cancel runs it started.
    yield* forkParked(run);
  });
  const tick = Ref.get(sources).pipe(
    Effect.flatMap((current) => Effect.forEach(current.values(), (run) => run, { discard: true })),
  );
  yield* forkParked(
    Effect.forever(
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        consumePastDue(nowMs);
        yield* tick;
        const afterMs = yield* Clock.currentTimeMillis;
        const dueAtMs = earliestDueAtMs(
          afterMs,
          DUE_HINT_MAX_AGE_MS,
          SCHEDULER_FAILURE_BACKOFF_MIN_MS,
        );
        setCurrentSleepUntilMs(dueAtMs);
        const delayMs = Math.max(0, dueAtMs - afterMs);
        yield* Queue.take(wakes).pipe(
          Effect.timeout(Duration.millis(delayMs)),
          Effect.orElseSucceed(() => undefined),
        );
      }),
    ),
  );
  return Scheduler.of({ register });
});

export const layer = Layer.effect(Scheduler, make);
