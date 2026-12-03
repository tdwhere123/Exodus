import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import { forkParked } from "../lifecycle/serverActivation.ts";
import {
  bindDueWorkWake,
  DUE_HINT_MAX_AGE_MS,
  earliestDueAtMs,
  setCurrentSleepUntilMs,
} from "./DueHint.ts";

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
  bindDueWorkWake(Queue.offer(wakes, undefined).pipe(Effect.asVoid));

  const register: Scheduler["Service"]["register"] = Effect.fn("Scheduler.register")(function* <
    E,
    R,
  >(name: string, runDueWork: Effect.Effect<void, E, R>) {
    const scope = yield* Effect.scope;
    const context = yield* Effect.context<R>();
    const permit = yield* Semaphore.make(1);
    const run = runDueWork.pipe(
      Effect.provideContext(context),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("Scheduler source failed", { source: name, cause }),
      ),
      permit.withPermitsIfAvailable(1),
      Effect.forkIn(scope),
      Effect.asVoid,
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
        yield* tick;
        const nowMs = yield* Clock.currentTimeMillis;
        const dueAtMs = earliestDueAtMs(nowMs, DUE_HINT_MAX_AGE_MS);
        setCurrentSleepUntilMs(dueAtMs);
        const delayMs = Math.max(0, dueAtMs - nowMs);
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
