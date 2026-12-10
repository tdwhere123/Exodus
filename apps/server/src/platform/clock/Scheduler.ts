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
  attachToCoordinator,
  consumePastDue,
  detachFromCoordinator,
  DUE_HINT_MAX_AGE_MS,
  DueHintCoordinator,
  earliestDueAtMs,
  type DueHint,
  type DueHintCoordinator as DueHintCoordinatorShape,
} from "./DueHint.ts";
import {
  ObservationExecutionDueHint,
  ObservationPollDueHint,
  WorkflowWaitDueHint,
} from "./SchedulerDueHints.ts";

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
  const hints = yield* Ref.make<ReadonlySet<DueHint>>(new Set());
  const sleepUntilMs = yield* Ref.make(Number.POSITIVE_INFINITY);
  const wakes = yield* Queue.sliding<void>(1);
  const wake = Queue.offer(wakes, undefined).pipe(
    Effect.catchCause(() => Effect.void),
    Effect.asVoid,
  );
  const coordinator: DueHintCoordinatorShape = {
    hints,
    sleepUntilMs,
    wake,
  };
  for (const tag of [
    ObservationPollDueHint,
    WorkflowWaitDueHint,
    ObservationExecutionDueHint,
  ] as const) {
    const prebound = yield* tag;
    if (prebound !== undefined) {
      attachToCoordinator(prebound, coordinator);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => detachFromCoordinator(prebound, coordinator)),
      );
    }
  }

  const register: Scheduler["Service"]["register"] = Effect.fn("Scheduler.register")(function* <
    E,
    R,
  >(name: string, runDueWork: Effect.Effect<void, E, R>) {
    const scope = yield* Effect.scope;
    const context = yield* Effect.context<R>();
    const runState = yield* Ref.make({ running: false, pending: false });
    const work = runDueWork.pipe(
      Effect.provideContext(context),
      Effect.provideService(DueHintCoordinator, coordinator),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("Scheduler source failed", { source: name, cause }).pipe(
            Effect.andThen(Effect.sleep(Duration.millis(SCHEDULER_FAILURE_BACKOFF_MIN_MS))),
            Effect.andThen(wake),
          ),
      ),
    );
    const drain: Effect.Effect<void, E> = work.pipe(
      Effect.andThen(
        Ref.modify(runState, (current) =>
          current.pending
            ? ([true, { running: true, pending: false }] as const)
            : ([false, { running: false, pending: false }] as const),
        ),
      ),
      Effect.flatMap((again) => (again ? drain : Effect.void)),
    );
    const run = Effect.uninterruptible(
      Ref.modify(runState, (current) =>
        current.running
          ? ([false, { running: true, pending: true }] as const)
          : ([true, { running: true, pending: false }] as const),
      ).pipe(
        Effect.flatMap((start) =>
          start
            ? drain.pipe(
                Effect.onError(() => Ref.set(runState, { running: false, pending: false })),
                Effect.interruptible,
                Effect.forkIn(scope, { startImmediately: true }),
                Effect.asVoid,
              )
            : Effect.void,
        ),
      ),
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
        consumePastDue(nowMs, yield* Ref.get(hints));
        yield* tick;
        const afterMs = yield* Clock.currentTimeMillis;
        const dueAtMs = earliestDueAtMs(
          afterMs,
          DUE_HINT_MAX_AGE_MS,
          SCHEDULER_FAILURE_BACKOFF_MIN_MS,
          yield* Ref.get(hints),
        );
        yield* Ref.set(sleepUntilMs, dueAtMs);
        const delayMs = Math.max(0, dueAtMs - afterMs);
        yield* Queue.take(wakes).pipe(
          Effect.timeout(Duration.millis(delayMs)),
          Effect.orElseSucceed(() => undefined),
        );
      }),
    ),
  );
  return Context.make(Scheduler, Scheduler.of({ register })).pipe(
    Context.add(DueHintCoordinator, coordinator),
  );
});

export const layer = Layer.effectContext(make);
