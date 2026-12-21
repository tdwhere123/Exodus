import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlError from "effect/sql/SqlError";
import {
  increment,
  metricAttributes,
  orchestrationEffectClaimsTotal,
  orchestrationEffectQueueWait,
} from "../../platform/observability/Metrics.ts";
import * as EffectOutbox from "../outbox/EffectOutbox.ts";
import * as ProviderTurnStartService from "../runs/ProviderTurnStartService.ts";
import {
  isOrchestrationEffectExecutionError,
  OrchestrationEffectExecutorV2,
  boundExecution,
  type OrchestrationEffectExecutorV2Shape,
} from "./EffectExecutor.ts";
import { EFFECT_RECOVERY_CLASS } from "../outbox/effectRequests.ts";
export {
  OrchestrationEffectExecutionError,
  OrchestrationEffectExecutorV2,
  type OrchestrationEffectExecutorV2Shape,
  layerExecutor,
} from "./EffectExecutor.ts";

const cannotSettleRun = (cause: Cause.Cause<unknown>) =>
  Cause.findErrorOption(cause).pipe(
    Option.exists(
      (error) =>
        isOrchestrationEffectExecutionError(error) &&
        ProviderTurnStartService.isProviderTurnStartRunStateMissingError(error.cause),
    ),
  );

export class OrchestrationEffectWorkerError extends Schema.TaggedError<OrchestrationEffectWorkerError>()(
  "OrchestrationEffectWorkerError",
  {
    operation: Schema.String,
    effectId: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isOrchestrationEffectWorkerError = Schema.is(OrchestrationEffectWorkerError);

// Only the claiming worker settles its row, and a running row blocks every later effect on its
// thread until the server restarts. onError masks interruption, so retries must restore it.
const isLockTimeout = (error: EffectOutbox.EffectOutboxError) =>
  SqlError.isSqlError(error.cause) && error.cause.reason._tag === "LockTimeoutError";
const lockRetrySchedule = Schedule.spaced(Duration.millis(100));
const retryWhileLocked = <A>(settlement: Effect.Effect<A, EffectOutbox.EffectOutboxError>) =>
  Effect.interruptible(
    Effect.retry(settlement, { schedule: lockRetrySchedule, while: isLockTimeout }),
  );

type ClaimFilter = Omit<Parameters<EffectOutbox.ExecutionOutboxShape["claimNext"]>[0], "workerId">;

export interface OrchestrationEffectWorkerV2Shape {
  readonly awaitWork: Effect.Effect<void>;
  readonly runOnce: (input?: {
    readonly maxRunningTitleGenerations?: number;
  }) => Effect.Effect<boolean, OrchestrationEffectWorkerError>;
  readonly runRecoveryOnce: Effect.Effect<boolean, OrchestrationEffectWorkerError>;
  readonly nextClaimableAt: (input?: {
    readonly maxRunningTitleGenerations?: number;
  }) => Effect.Effect<Option.Option<DateTime.Utc>, OrchestrationEffectWorkerError>;
  readonly drain: (maxEffects?: number) => Effect.Effect<number, OrchestrationEffectWorkerError>;
}

export class OrchestrationEffectWorkerV2 extends Context.Service<
  OrchestrationEffectWorkerV2,
  OrchestrationEffectWorkerV2Shape
>()("@exodus/server/execution/effects/EffectWorker/OrchestrationEffectWorkerV2") {}

export interface OrchestrationEffectWorkerOptions {
  readonly workerId?: string;
  readonly maxAttempts?: number;
}

function makeClaimRecovery(outbox: EffectOutbox.ExecutionOutboxShape, workerId: string) {
  const requeueClaim = (
    effect: EffectOutbox.ExecutionEffect,
    cause: Cause.Cause<unknown>,
    notExecuted = false,
  ) =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.void
      : outbox
          .retry({
            effectId: effect.id,
            workerId,
            error: `Worker failed before settling the claimed effect: ${Cause.pretty(cause)}`,
            delayMs: 0,
            ...(notExecuted ? { notExecuted: true as const } : {}),
          })
          .pipe(
            retryWhileLocked,
            Effect.flatMap((requeued) =>
              requeued
                ? Effect.logWarning("Requeued effect after unexpected worker failure", {
                    effectId: effect.id,
                    effectType: effect.request.type,
                  })
                : Effect.logWarning("Could not requeue effect after worker lost its lease", {
                    effectId: effect.id,
                    effectType: effect.request.type,
                  }),
            ),
            Effect.catchCause((requeueCause) =>
              Effect.logError("Failed to requeue effect after unexpected worker failure", {
                effectId: effect.id,
                effectType: effect.request.type,
                error: Cause.pretty(requeueCause),
              }),
            ),
          );
  const holdUnsettledClaim = (
    effect: EffectOutbox.ExecutionEffect,
    cause: Cause.Cause<unknown>,
  ) => {
    if (Cause.hasInterruptsOnly(cause)) return Effect.void;
    return outbox
      .holdUnknown({
        effectId: effect.id,
        workerId,
        error: `Worker failed to settle a process-bound effect after execution started: ${Cause.pretty(cause)}`,
      })
      .pipe(
        retryWhileLocked,
        Effect.flatMap((failed) =>
          failed
            ? Effect.logError("Held effect outcome unknown after settlement failure", {
                effectId: effect.id,
                effectType: effect.request.type,
              })
            : Effect.logWarning("Could not hold effect outcome after worker lost its lease", {
                effectId: effect.id,
                effectType: effect.request.type,
              }),
        ),
        Effect.catchCause((failCause) =>
          Effect.logError("Failed to hold effect outcome after settlement failure", {
            effectId: effect.id,
            effectType: effect.request.type,
            error: Cause.pretty(failCause),
          }),
        ),
      );
  };
  const recoverPostSuccessSettlement = (
    effect: EffectOutbox.ExecutionEffect,
    cause: Cause.Cause<unknown>,
  ) =>
    EFFECT_RECOVERY_CLASS[effect.request.type] === "reconcile_before_retry"
      ? outbox.reconcileClaim({ effectId: effect.id, workerId }).pipe(
          retryWhileLocked,
          Effect.asVoid,
          Effect.catchCause((failure) =>
            Effect.logError("Failed to reconcile effect after settlement failure", {
              effectId: effect.id,
              error: Cause.pretty(failure),
            }),
          ),
        )
      : EFFECT_RECOVERY_CLASS[effect.request.type] === "replay_safe"
        ? requeueClaim(effect, cause)
        : holdUnsettledClaim(effect, cause);

  return { requeueClaim, holdUnsettledClaim, recoverPostSuccessSettlement };
}

const makeFailureSettlement = (
  outbox: EffectOutbox.ExecutionOutboxShape,
  workerId: string,
  maxAttempts: number,
) => {
  const { requeueClaim, holdUnsettledClaim } = makeClaimRecovery(outbox, workerId);
  return Effect.fn("EffectWorker.settleFailure")(function* (
    effect: EffectOutbox.ExecutionEffect,
    cause: Cause.Cause<unknown>,
  ) {
    const error = Cause.pretty(cause);
    const failure = Option.getOrUndefined(Cause.findErrorOption(cause));
    const failureClass = isOrchestrationEffectExecutionError(failure)
      ? failure.failureClass
      : "unknown";
    yield* Effect.logWarning("Orchestration effect execution failed", {
      effectId: effect.id,
      effectType: effect.request.type,
      attemptCount: effect.attemptCount,
      failureClass,
      error,
    });
    // Native commands may have committed before any transport, timeout or settlement
    // failure. Only durable evidence can decide their outcome; attempts are not proof.
    if (EFFECT_RECOVERY_CLASS[effect.request.type] === "reconcile_before_retry") {
      yield* outbox.reconcileClaim({ effectId: effect.id, workerId }).pipe(retryWhileLocked);
      return true;
    }
    const updated =
      failureClass === "denied"
        ? yield* outbox
            .fail({ effectId: effect.id, workerId, error, outcomeCode: "denied" })
            .pipe(Effect.onError((cause) => holdUnsettledClaim(effect, cause)))
        : failureClass === "unknown" &&
            EFFECT_RECOVERY_CLASS[effect.request.type] !== "replay_safe" &&
            effect.request.type !== "provider-turn.start"
          ? yield* outbox
              .holdUnknown({ effectId: effect.id, workerId, error })
              .pipe(retryWhileLocked)
          : effect.attemptCount >= maxAttempts &&
              (effect.request.type !== "provider-turn.start" || cannotSettleRun(cause))
            ? yield* outbox
                .fail({ effectId: effect.id, workerId, error })
                .pipe(Effect.onError((cause) => holdUnsettledClaim(effect, cause)))
            : yield* outbox
                .retry({
                  effectId: effect.id,
                  workerId,
                  error,
                  delayMs: Math.min(30_000, 100 * 2 ** Math.max(0, effect.attemptCount - 1)),
                })
                .pipe(Effect.onError((cause) => requeueClaim(effect, cause)));
    return updated;
  });
};

const isCancelled = (outbox: EffectOutbox.ExecutionOutboxShape, effectId: string) =>
  outbox
    .get(effectId)
    .pipe(
      Effect.map(
        Option.match({ onNone: () => false, onSome: (effect) => effect.status === "cancelled" }),
      ),
    );
const cancelledBeforeExecution = Effect.fn("EffectWorker.cancelledBeforeExecution")(function* (
  outbox: EffectOutbox.ExecutionOutboxShape,
  effect: EffectOutbox.ExecutionEffect,
) {
  const claimedAt = DateTime.toEpochMillis(yield* DateTime.now);
  const eligibleAt = Math.max(
    DateTime.toEpochMillis(DateTime.makeUnsafe(effect.createdAt)),
    DateTime.toEpochMillis(DateTime.makeUnsafe(effect.availableAt)),
  );
  yield* Metric.update(
    Metric.withAttributes(
      orchestrationEffectQueueWait,
      metricAttributes({ effect_type: effect.request.type }),
    ),
    Duration.millis(Math.max(0, claimedAt - eligibleAt)),
  );
  // Recheck durable cancellation after registering the Deferred; cancellation may have committed after claim.
  if (yield* isCancelled(outbox, effect.id)) {
    yield* outbox.clearCancellation(effect.id);
    return true;
  }
  return false;
});

const makeRunOnce = (
  outbox: EffectOutbox.ExecutionOutboxShape,
  executor: OrchestrationEffectExecutorV2Shape,
  workerId: string,
  maxAttempts: number,
) => {
  const wasCancelled = (effectId: string) => isCancelled(outbox, effectId);
  const { requeueClaim, recoverPostSuccessSettlement } = makeClaimRecovery(outbox, workerId);
  const settleFailure = makeFailureSettlement(outbox, workerId, maxAttempts);
  // The worker probes for work repeatedly, including when the outbox is empty.
  const runOnce = Effect.fnUntraced(
    function* (filter: ClaimFilter = {}) {
      const claimExit = yield* Effect.exit(outbox.claimNext({ workerId, ...filter }));
      yield* increment(orchestrationEffectClaimsTotal, {
        result: Exit.isFailure(claimExit)
          ? "error"
          : Option.isNone(claimExit.value)
            ? "empty"
            : "claimed",
      });
      if (Exit.isFailure(claimExit)) return yield* Effect.failCause(claimExit.cause);
      const claimed = claimExit.value;
      if (Option.isNone(claimed)) {
        return false;
      }
      const effect = claimed.value;
      // Arm cancellation before rereading durable state to close the read-to-registration race.
      const cancellation = outbox
        .awaitCancellation(effect.id)
        .pipe(Effect.as("cancelled" as const));
      const cancelled = yield* cancelledBeforeExecution(outbox, effect).pipe(
        Effect.onError((cause) => requeueClaim(effect, cause, true)),
      );
      if (cancelled) return true;

      const execution = executor
        .execute(effect, { willRetry: effect.attemptCount < maxAttempts })
        .pipe(boundExecution(effect), Effect.as("executed" as const));
      const exit = yield* Effect.exit(Effect.raceFirst(execution, cancellation)).pipe(
        Effect.ensuring(outbox.clearCancellation(effect.id)),
      );
      if (Exit.isSuccess(exit) && exit.value === "cancelled") {
        return true;
      }
      if (Exit.isSuccess(exit)) {
        return yield* Effect.gen(function* () {
          const completed = yield* outbox.succeed({ effectId: effect.id, workerId });
          if (!completed) {
            if (yield* wasCancelled(effect.id)) return true;
            return yield* new OrchestrationEffectWorkerError({
              operation: "complete",
              effectId: effect.id,
              cause: "The worker no longer owns the effect lease.",
            });
          }
          return true;
        }).pipe(Effect.onError((cause) => recoverPostSuccessSettlement(effect, cause)));
      }

      const updated = yield* settleFailure(effect, exit.cause);
      if (!updated) {
        if (yield* wasCancelled(effect.id)) return true;
        return yield* new OrchestrationEffectWorkerError({
          operation: "reschedule",
          effectId: effect.id,
          cause: "The worker no longer owns the effect lease.",
        });
      }
      return true;
    },
    (effect, _filter?: ClaimFilter) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isOrchestrationEffectWorkerError(cause)
            ? cause
            : new OrchestrationEffectWorkerError({ operation: "run", cause }),
        ),
      ),
  );

  return runOnce;
};

export const layerWithOptions = (
  options: OrchestrationEffectWorkerOptions = {},
): Layer.Layer<
  OrchestrationEffectWorkerV2,
  never,
  EffectOutbox.ExecutionOutbox | OrchestrationEffectExecutorV2
> =>
  Layer.effect(
    OrchestrationEffectWorkerV2,
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.ExecutionOutbox;
      const executor = yield* OrchestrationEffectExecutorV2;
      const workerId = options.workerId ?? `orchestration-v2:${process.pid}`;
      const maxAttempts = Math.max(1, options.maxAttempts ?? 5);
      const runOnce = makeRunOnce(outbox, executor, workerId, maxAttempts);

      return OrchestrationEffectWorkerV2.of({
        awaitWork: outbox.awaitAvailable,
        runOnce,
        runRecoveryOnce: runOnce({ excludeRestartContinuations: true }),
        // Idle workers poll this; a span per poll would bury useful traces.
        nextClaimableAt: Effect.fnUntraced(
          function* (input) {
            return yield* outbox.nextClaimableAt(input);
          },
          Effect.mapError(
            (cause) =>
              new OrchestrationEffectWorkerError({
                operation: "next-claimable",
                cause,
              }),
          ),
        ),
        drain: Effect.fn("EffectWorker.drain")(function* (maxEffects = Number.MAX_SAFE_INTEGER) {
          let completed = 0;
          while (completed < maxEffects && (yield* runOnce())) {
            completed += 1;
          }
          return completed;
        }),
      });
    }),
  );

export const layer = layerWithOptions();

export interface OrchestrationEffectDaemonOptions {
  readonly concurrency?: number;
  readonly livenessPollIntervalMs?: number;
}

const DEFAULT_EFFECT_WORKER_CONCURRENCY = 4;
const DEFAULT_EFFECT_WORKER_LIVENESS_POLL_INTERVAL_MS = 30_000;
// A provider request can go unanswered indefinitely. After this wait the slot claims other work
// while the execution keeps its running row (which blocks its own thread) and settles it later.
const EFFECT_WORKER_SLOT_WAIT = Duration.seconds(30);

export const runDaemonWithOptions = (options: OrchestrationEffectDaemonOptions = {}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const worker = yield* OrchestrationEffectWorkerV2;
      const scope = yield* Effect.scope;
      const requestedConcurrency = options.concurrency ?? DEFAULT_EFFECT_WORKER_CONCURRENCY;
      const concurrency = Number.isFinite(requestedConcurrency)
        ? Math.max(1, Math.floor(requestedConcurrency))
        : DEFAULT_EFFECT_WORKER_CONCURRENCY;
      const requestedLivenessPollIntervalMs =
        options.livenessPollIntervalMs ?? DEFAULT_EFFECT_WORKER_LIVENESS_POLL_INTERVAL_MS;
      const livenessPollIntervalMs = Number.isFinite(requestedLivenessPollIntervalMs)
        ? Math.max(1, Math.floor(requestedLivenessPollIntervalMs))
        : DEFAULT_EFFECT_WORKER_LIVENESS_POLL_INTERVAL_MS;
      // Title generation can run for minutes; leave at least one worker free for turn work.
      const claimLimits = concurrency > 1 ? { maxRunningTitleGenerations: concurrency - 1 } : {};
      // Notifications wake promptly; availableAt persists retry timing, and liveness polling recovers missed wakeups.
      const runWorker = Effect.gen(function* () {
        while (true) {
          const attempt = yield* worker.runOnce(claimLimits).pipe(
            Effect.map((worked) => (worked ? ("worked" as const) : ("idle" as const))),
            Effect.catchCause((cause) =>
              Effect.logWarning("Orchestration effect worker failed", cause).pipe(
                Effect.as("failed" as const),
              ),
            ),
            Effect.forkIn(scope),
          );
          const outcome = yield* Fiber.join(attempt).pipe(
            Effect.timeoutOption(EFFECT_WORKER_SLOT_WAIT),
            Effect.map(Option.getOrElse(() => "worked" as const)),
          );
          if (outcome === "worked") {
            yield* Effect.yieldNow;
            continue;
          }
          if (outcome === "failed") {
            // Failed claims can leave overdue rows; cool off instead of rescheduling at the one-millisecond floor.
            yield* Effect.sleep(Duration.millis(Math.min(1_000, livenessPollIntervalMs)));
            continue;
          }

          const nextClaimableAt = yield* worker
            .nextClaimableAt(claimLimits)
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "Failed to read the next orchestration effect deadline",
                  cause,
                ).pipe(Effect.as(Option.none<DateTime.Utc>())),
              ),
            );
          const now = DateTime.toEpochMillis(yield* DateTime.now);
          const sleepMs = Option.match(nextClaimableAt, {
            onNone: () => livenessPollIntervalMs,
            onSome: (availableAt) => {
              const untilAvailable = DateTime.toEpochMillis(availableAt) - now;
              return Math.min(livenessPollIntervalMs, untilAvailable > 0 ? untilAvailable : 25);
            },
          });
          yield* Effect.raceFirst(
            worker.awaitWork.pipe(Effect.as("notified" as const)),
            Effect.sleep(Duration.millis(sleepMs)).pipe(Effect.as("scheduled" as const)),
          );
        }
      });

      return yield* Effect.all(
        Array.from({ length: concurrency }, () => runWorker),
        {
          concurrency: "unbounded",
          discard: true,
        },
      );
    }),
  );

export const runDaemon = runDaemonWithOptions();
