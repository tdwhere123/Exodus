import { DelegationRecovery } from "../../../src/execution/recovery/DelegationRecovery.ts";
import { QueueRecoveryWrites } from "../../../src/execution/kernel/writeAuthority.ts";
import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { VcsProcessExitError } from "@exodus/contracts/workspace";
import type { ExecutionThreadProjection } from "@exodus/contracts/execution";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SqlError from "effect/sql/SqlError";
import * as TestClock from "effect/testing/TestClock";

import * as CheckpointRollbackService from "../../../src/execution/checkpoints/CheckpointRollbackService.ts";
import { CheckpointRestoreError } from "../../../src/workspace/source-control/git/gitCheckpointRestore.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import * as EffectOutbox from "../../../src/execution/outbox/EffectOutbox.ts";
import * as EffectWorker from "../../../src/execution/effects/EffectWorker.ts";
import * as ProjectionStore from "../../../src/execution/projection/ProjectionStore.ts";
import { BindingSend } from "../../../src/execution/commands/dispatch/bindingSend.ts";
import * as RunFinalizationService from "../../../src/execution/runs/RunFinalizationService.ts";
import * as ProviderSessionManager from "../../../src/execution/sessions/ProviderSessionManager.ts";
import * as ProviderTurnControlService from "../../../src/execution/runs/ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "../../../src/execution/runs/ProviderTurnStartService.ts";
import * as RuntimeRequestService from "../../../src/execution/runs/RuntimeRequestService.ts";
import * as ThreadTitleRegenerationService from "../../../src/execution/reactions/ThreadTitleRegenerationService.ts";
import * as ThreadManagementService from "../../../src/execution/threads/ThreadManagementService.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { ReturnUnreadSteer } from "../../../src/execution/binding/executionDispatch.ts";

const threadId = ThreadId.make("thread:effect-worker");
const oldSessionId = ProviderSessionId.make("provider-session:effect-worker:old");
const providerThreadId = ProviderThreadId.make("provider-thread:effect-worker");
const providerTurnId = ProviderTurnId.make("provider-turn:effect-worker");
const runId = RunId.make("run:effect-worker");

function interruptEffect(now: DateTime.Utc): EffectOutbox.ExecutionEffect {
  const timestamp = DateTime.formatIso(now);
  return {
    id: "effect:interrupt",
    commandId: CommandId.make("command:interrupt"),
    threadId,
    request: {
      type: "provider-turn.interrupt",
      providerSessionId: oldSessionId,
      providerThreadId,
      providerTurnId,
    },
    status: "running",
    attemptCount: 1,
    availableAt: timestamp,
    leaseOwner: "test-worker",
    createdAt: timestamp,
    updatedAt: timestamp,
    completedAt: null,
    lastError: null,
    outcomeCode: null,
  };
}

function layerExecutorFor(input: {
  readonly events: Ref.Ref<ReadonlyArray<string>>;
  readonly threads?: Partial<ThreadManagementService.ThreadManagementService["Service"]>;
  readonly recovery?: Pick<DelegationRecovery["Service"], "recoverDelegatedTask">;
  readonly continueAfterRestart?: boolean;
  readonly interrupt?: ProviderTurnControlService.ProviderTurnControlServiceV2Shape["interrupt"];
  readonly steer?: ProviderTurnControlService.ProviderTurnControlServiceV2Shape["steer"];
  readonly rollback?: CheckpointRollbackService.CheckpointRollbackServiceV2Shape["execute"];
  readonly respond?: RuntimeRequestService.RuntimeRequestServiceV2["Service"]["respond"];
}) {
  const record = (event: string) => Ref.update(input.events, (events) => [...events, event]);
  const layerDependencies = Layer.mergeAll(
    Layer.succeed(
      ProviderTurnControlService.ProviderTurnControlServiceV2,
      ProviderTurnControlService.ProviderTurnControlServiceV2.of({
        interrupt: input.interrupt ?? (() => Effect.void),
        steer: input.steer ?? (() => Effect.void),
        applyModelSelection: () => Effect.void,
      }),
    ),
    Layer.succeed(
      ProviderSessionManager.ProviderSessionManagerV2,
      ProviderSessionManager.ProviderSessionManagerV2.of({
        shutdown: Effect.void,
        open: () => Effect.die("unused open"),
        get: () => Effect.succeedNone,
        isLive: () => Effect.succeed(false),
        close: () => Effect.void,
        closeInstance: () => Effect.void,
        release: () => record("release"),
        detach: () => record("detach"),
        forgetLoadedProviderThread: () => Effect.void,
      }),
    ),
    Layer.succeed(
      ProviderTurnStartService.ProviderTurnStartServiceV2,
      ProviderTurnStartService.ProviderTurnStartServiceV2.of({
        failStartingRun: () => Effect.void,
        start: () => record("start"),
      }),
    ),
    Layer.succeed(
      RunFinalizationService.RunFinalizationService,
      RunFinalizationService.RunFinalizationService.of({ finalize: () => Effect.void }),
    ),
    Layer.succeed(
      CheckpointRollbackService.CheckpointRollbackServiceV2,
      CheckpointRollbackService.CheckpointRollbackServiceV2.of({
        execute: input.rollback ?? (() => Effect.void),
      }),
    ),
    Layer.succeed(
      RuntimeRequestService.RuntimeRequestServiceV2,
      RuntimeRequestService.RuntimeRequestServiceV2.of({
        respond: input.respond ?? (() => Effect.void),
      }),
    ),
    Layer.succeed(
      ThreadTitleRegenerationService.ThreadTitleRegenerationService,
      ThreadTitleRegenerationService.ThreadTitleRegenerationService.of({
        execute: () => Effect.void,
      }),
    ),
  );
  return EffectWorker.layerExecutor.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerDependencies,
        Layer.mock(QueueRecoveryWrites)({}),
        Layer.mock(DelegationRecovery)(input.recovery ?? {}),
        Layer.succeed(BindingSend, () => Effect.die("Unexpected binding send.")),
        Layer.mock(ThreadManagementService.ThreadManagementService)(input.threads ?? {}),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          findThread: () => Effect.succeed(null),
        }),
        ServerSettings.layerTest(
          input.continueAfterRestart === true ? { continueThreadsAfterServerUpdate: true } : {},
        ),
      ),
    ),
  );
}

it.effect.each([
  {
    name: "settles a stopped run when its adapter has already lost the native turn",
    unresponsive: false,
    unknownClear: false,
    dispatched: ["thread.background-work.settle"],
  },
  {
    name: "leaves the run running and flags the Stop when the provider never confirms it",
    unresponsive: true,
    unknownClear: false,
    dispatched: ["thread.interrupt.unresponsive"],
  },
  {
    name: "settles the Stop without a matching pause to reconcile",
    unresponsive: false,
    unknownClear: true,
    dispatched: ["thread.background-work.settle"],
  },
])("$name", ({ unresponsive, unknownClear, dispatched }) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const effect = interruptEffect(now);
    const events = yield* Ref.make<ReadonlyArray<string>>([]);
    const layer = layerExecutorFor({
      events,
      interrupt: ({ interruptCommandId }) => {
        assert.equal(interruptCommandId, effect.commandId);
        if (unknownClear) return Effect.succeed({ status: "unknown" as const });
        return new ProviderTurnControlService.ProviderTurnControlError({
          threadId,
          operation: "interrupt",
          providerTurnId,
          ...(unresponsive ? { unresponsive } : { turnCompleted: true }),
          cause: unresponsive ? "Timed out." : "Provider turn is not active.",
        });
      },
      threads: {
        dispatch: (command) =>
          Ref.update(events, (current) => [...current, command.type]).pipe(
            Effect.as({ sequence: 1, storedEvents: [] }),
          ),
      },
    });
    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      yield* executor.execute(effect);
    }).pipe(Effect.provide(layer));
    assert.deepEqual(yield* Ref.get(events), dispatched);
  }),
);

const lockedIndexMessage =
  "Git's index is locked. Wait for other Git operations to finish, then try again.";
const rollbackCheckpointId = CheckpointId.make("checkpoint:effect-worker-rollback");
const rollbackScopeId = CheckpointScopeId.make("checkpoint-scope:effect-worker-rollback");
const restoreFailure = (detail: string) =>
  new CheckpointRollbackService.CheckpointRollbackExecutionError({
    reason: "unexpected-failure",
    threadId,
    providerThreadId,
    checkpointId: rollbackCheckpointId,
    cause: new CheckpointRestoreError({
      scopeId: rollbackScopeId,
      checkpointId: rollbackCheckpointId,
      cause: new VcsProcessExitError({
        operation: "GitVcsDriverCore.restoreCheckpoint",
        command: "git",
        cwd: "/private/repo",
        exitCode: 128,
        detail,
        failureKind: "command-failed",
      }),
    }),
  });

it.effect.each([
  {
    name: "a held Git index lock",
    failure: restoreFailure(lockedIndexMessage),
    message: lockedIndexMessage,
  },
  {
    name: "raw Git output",
    failure: restoreFailure("error: could not clean /private/repo/secret.txt"),
    message: CheckpointRollbackService.ROLLBACK_FAILED_MESSAGE,
  },
])("reports a rollback blocked by $name only after the last attempt", ({ failure, message }) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const failures = yield* Ref.make<ReadonlyArray<string>>([]);
    const layer = layerExecutorFor({
      events: yield* Ref.make<ReadonlyArray<string>>([]),
      rollback: () => Effect.fail(failure),
      threads: {
        dispatch: (command) =>
          Ref.update(failures, (current) =>
            command.type === "checkpoint.rollback.fail" ? [...current, command.message] : current,
          ).pipe(Effect.as({ sequence: 1, storedEvents: [] })),
      },
    });
    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      const rollback: EffectOutbox.ExecutionEffect = {
        ...interruptEffect(now),
        request: {
          type: "provider-thread.rollback",
          providerThreadId,
          checkpointId: rollbackCheckpointId,
          scopeId: rollbackScopeId,
          restoreFiles: true,
        },
      };
      yield* Effect.flip(executor.execute(rollback, { willRetry: true }));
      assert.deepEqual(yield* Ref.get(failures), []);
      yield* Effect.flip(executor.execute(rollback, { willRetry: false }));
    }).pipe(Effect.provide(layer));
    assert.deepEqual(yield* Ref.get(failures), [message]);
  }),
);

it.effect("does not report an answer whose last delivery attempt is interrupted", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const reported = yield* Ref.make(0);
    const layer = layerExecutorFor({
      events: yield* Ref.make<ReadonlyArray<string>>([]),
      respond: () => Effect.interrupt,
      threads: {
        dispatch: (command) =>
          Ref.update(reported, (count) =>
            command.type === "runtime-request.delivery.fail" ? count + 1 : count,
          ).pipe(Effect.as({ sequence: 1, storedEvents: [] })),
      },
    });
    const exit = yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      return yield* Effect.exit(
        executor.execute(
          {
            ...interruptEffect(now),
            request: {
              type: "runtime-request.respond",
              providerSessionId: oldSessionId,
              requestId: RuntimeRequestId.make("runtime-request:effect-worker-interrupted"),
              answers: { next: "Ship it" },
            },
          },
          { willRetry: false },
        ),
      );
    }).pipe(Effect.provide(layer));
    assert.isTrue(Exit.hasInterrupts(exit));
    assert.equal(yield* Ref.get(reported), 0);
  }),
);

it.effect("requeues a claim when a pre-execution worker check fails", () =>
  Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const effectId = "effect:worker-pre-execution-failure";
    const workerId = "worker-pre-execution-failure";
    const claimedEffect: EffectOutbox.ExecutionEffect = {
      id: effectId,
      commandId: CommandId.make("command:worker-pre-execution-failure"),
      threadId: ThreadId.make("thread:worker-pre-execution-failure"),
      request: { type: "terminal.cleanup" },
      status: "running",
      attemptCount: 1,
      availableAt: now,
      leaseOwner: workerId,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      lastError: null,
      outcomeCode: null,
    };
    const retries = yield* Ref.make<
      ReadonlyArray<{
        readonly effectId: string;
        readonly workerId: string;
        readonly error: string;
        readonly delayMs: number;
      }>
    >([]);
    const executionCount = yield* Ref.make(0);
    const layerOutbox = Layer.mock(EffectOutbox.ExecutionOutbox)({
      claimNext: () => Effect.succeedSome(claimedEffect),
      get: () =>
        Effect.fail(
          new EffectOutbox.EffectOutboxError({
            operation: "get",
            effectId,
            cause: "simulated cancellation-state read failure",
          }),
        ),
      retry: (input) =>
        Ref.update(retries, (existing) => [...existing, input]).pipe(Effect.as(true)),
    });
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () => Ref.update(executionCount, (count) => count + 1),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const exit = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce()),
      Effect.provide(layerWorker),
      Effect.exit,
    );

    assert.isTrue(Exit.isFailure(exit));
    if (Exit.isFailure(exit)) {
      assert.include(Cause.pretty(exit.cause), "simulated cancellation-state read failure");
    }
    assert.equal(yield* Ref.get(executionCount), 0);
    const retry = (yield* Ref.get(retries))[0];
    assert.isDefined(retry);
    assert.equal(retry.effectId, effectId);
    assert.equal(retry.workerId, workerId);
    assert.equal(retry.delayMs, 0);
    assert.include(retry.error, "simulated cancellation-state read failure");
  }),
);

it.effect("keeps requeueing a failed claim while the database is locked", () =>
  Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const effectId = "effect:worker-requeue-lock-timeout";
    const workerId = "worker-requeue-lock-timeout";
    const claimedEffect: EffectOutbox.ExecutionEffect = {
      id: effectId,
      commandId: CommandId.make("command:worker-requeue-lock-timeout"),
      threadId,
      request: { type: "provider-runtime.continue", sourceRunId: runId },
      status: "running",
      attemptCount: 1,
      availableAt: now,
      leaseOwner: workerId,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      lastError: null,
      outcomeCode: null,
    };
    const lockedWrites = yield* Ref.make(3);
    const requeued = yield* Ref.make(false);
    const firstLockTimeout = yield* Deferred.make<void>();
    const layerOutbox = Layer.mock(EffectOutbox.ExecutionOutbox)({
      claimNext: () => Effect.succeedSome(claimedEffect),
      get: () => Effect.succeedSome(claimedEffect),
      awaitCancellation: () => Effect.never,
      clearCancellation: () => Effect.void,
      retry: () =>
        Effect.gen(function* () {
          if ((yield* Ref.getAndUpdate(lockedWrites, (count) => count - 1)) > 0) {
            yield* Deferred.succeed(firstLockTimeout, undefined);
            return yield* new EffectOutbox.EffectOutboxError({
              operation: "retry",
              effectId,
              cause: new SqlError.SqlError({
                reason: new SqlError.LockTimeoutError({ cause: null }),
              }),
            });
          }
          yield* Ref.set(requeued, true);
          return true;
        }),
    });
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () =>
          Effect.fail(
            new EffectWorker.OrchestrationEffectExecutionError({
              effectId,
              effectType: "provider-runtime.continue",
              failureClass: "retryable",
              cause: "simulated database is locked",
            }),
          ),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const workerFiber = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce()),
      Effect.provide(layerWorker),
      Effect.forkChild,
    );
    yield* Deferred.await(firstLockTimeout);
    yield* TestClock.adjust(Duration.millis(99));
    assert.isFalse(yield* Ref.get(requeued));
    yield* TestClock.adjust(Duration.seconds(1));
    yield* Effect.exit(Fiber.join(workerFiber));

    assert.isTrue(yield* Ref.get(requeued));
  }),
);

it.effect.each([
  { name: "requeue", request: { type: "provider-runtime.continue", sourceRunId: runId } },
  { name: "terminalize", request: { type: "provider-turn.start", runId } },
] as const)("interrupts $name settlement retries when the worker shuts down", ({ request }) =>
  Effect.gen(function* () {
    const claimedEffect: EffectOutbox.ExecutionEffect = {
      ...interruptEffect(yield* DateTime.now),
      request,
    };
    const settlementStarted = yield* Deferred.make<void>();
    const releaseLock = yield* Ref.make(false);
    const lockedWrite = Effect.gen(function* () {
      yield* Deferred.succeed(settlementStarted, undefined);
      // An in-flight database write can finish its own wait before noticing shutdown.
      yield* Effect.sleep(Duration.millis(1));
      if (yield* Ref.get(releaseLock)) return true;
      return yield* new EffectOutbox.EffectOutboxError({
        operation: "settlement",
        effectId: claimedEffect.id,
        cause: new SqlError.SqlError({ reason: new SqlError.LockTimeoutError({ cause: null }) }),
      });
    });
    const layerOutbox = Layer.mock(EffectOutbox.ExecutionOutbox)({
      claimNext: () => Effect.succeedSome(claimedEffect),
      get: () => Effect.succeedSome(claimedEffect),
      awaitCancellation: () => Effect.never,
      clearCancellation: () => Effect.void,
      succeed: () => Effect.fail(new EffectOutbox.EffectOutboxError({ operation: "succeed" })),
      retry: () => lockedWrite,
      holdUnknown: () => lockedWrite,
    });
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({ execute: () => Effect.void }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId: "test-worker" }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const daemon = yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(
      Effect.provide(layerWorker),
      Effect.forkChild,
    );
    yield* Deferred.await(settlementStarted);
    const shutdown = yield* Fiber.interrupt(daemon).pipe(
      Effect.timeoutOption(Duration.millis(100)),
      Effect.forkChild,
    );
    yield* TestClock.adjust(Duration.millis(100));
    const stopped = yield* Fiber.join(shutdown);
    yield* Ref.set(releaseLock, true);
    yield* TestClock.adjust(Duration.seconds(1));
    yield* Fiber.await(daemon);
    assert.isTrue(Option.isSome(stopped));
  }),
);

it.effect("arms cancellation before the durable pre-execution check", () =>
  Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const effectId = "effect:worker-cancellation-registration-race";
    const workerId = "worker-cancellation-registration-race";
    const claimedEffect: EffectOutbox.ExecutionEffect = {
      id: effectId,
      commandId: CommandId.make("command:worker-cancellation-registration-race"),
      threadId: ThreadId.make("thread:worker-cancellation-registration-race"),
      request: { type: "terminal.cleanup" },
      status: "running",
      attemptCount: 1,
      availableAt: now,
      leaseOwner: workerId,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      lastError: null,
      outcomeCode: null,
    };
    const signal = yield* Deferred.make<void>();
    let cancellationArmed = false;
    const executionCount = yield* Ref.make(0);
    const settlementCount = yield* Ref.make(0);
    const layerOutbox = Layer.mock(EffectOutbox.ExecutionOutbox)({
      claimNext: () => Effect.succeedSome(claimedEffect),
      awaitCancellation: () => {
        cancellationArmed = true;
        return Deferred.await(signal);
      },
      get: () =>
        Effect.gen(function* () {
          if (cancellationArmed) {
            yield* Deferred.succeed(signal, undefined);
          }
          return Option.some(claimedEffect);
        }),
      clearCancellation: () => Effect.void,
      succeed: () => Ref.update(settlementCount, (count) => count + 1).pipe(Effect.as(true)),
    });
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () =>
          Effect.yieldNow.pipe(Effect.andThen(Ref.update(executionCount, (count) => count + 1))),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const exit = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce()),
      Effect.provide(layerWorker),
      Effect.exit,
    );

    if (Exit.isFailure(exit)) {
      assert.fail(Cause.pretty(exit.cause));
    }
    assert.equal(yield* Ref.get(executionCount), 0);
    assert.equal(yield* Ref.get(settlementCount), 0);
  }),
);

it.effect("holds a process-bound outcome unknown when success settlement fails", () =>
  Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const effectId = "effect:worker-process-bound-settlement-failure";
    const workerId = "worker-process-bound-settlement-failure";
    const claimedEffect: EffectOutbox.ExecutionEffect = {
      id: effectId,
      commandId: CommandId.make("command:worker-process-bound-settlement-failure"),
      threadId: ThreadId.make("thread:worker-process-bound-settlement-failure"),
      request: {
        type: "provider-turn.start",
        runId: RunId.make("run:worker-process-bound-settlement-failure"),
      },
      status: "running",
      attemptCount: 1,
      availableAt: now,
      leaseOwner: workerId,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      lastError: null,
      outcomeCode: null,
    };
    const retries = yield* Ref.make(0);
    const terminalErrors = yield* Ref.make<ReadonlyArray<string>>([]);
    const executionCount = yield* Ref.make(0);
    const layerOutbox = Layer.mock(EffectOutbox.ExecutionOutbox)({
      claimNext: () => Effect.succeedSome(claimedEffect),
      get: () => Effect.succeedSome(claimedEffect),
      awaitCancellation: () => Effect.never,
      clearCancellation: () => Effect.void,
      succeed: () =>
        Effect.fail(
          new EffectOutbox.EffectOutboxError({
            operation: "succeed",
            effectId,
            cause: "simulated success settlement failure",
          }),
        ),
      retry: () => Ref.update(retries, (count) => count + 1).pipe(Effect.as(true)),
      holdUnknown: ({ error }) =>
        Ref.update(terminalErrors, (existing) => [...existing, error]).pipe(Effect.as(true)),
    });
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () => Ref.update(executionCount, (count) => count + 1),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const exit = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce()),
      Effect.provide(layerWorker),
      Effect.exit,
    );

    assert.isTrue(Exit.isFailure(exit));
    assert.equal(yield* Ref.get(executionCount), 1);
    assert.equal(yield* Ref.get(retries), 0);
    const terminalError = (yield* Ref.get(terminalErrors))[0];
    assert.isDefined(terminalError);
    assert.include(terminalError, "after execution started");
    assert.include(terminalError, "simulated success settlement failure");
  }),
);

it.effect("settles a delegated child once its restart continuation fails for good", () =>
  Effect.gen(function* () {
    const timestamp = DateTime.formatIso(yield* DateTime.now);
    const events = yield* Ref.make<ReadonlyArray<string>>([]);
    const recovered = yield* Ref.make<ReadonlyArray<ThreadId>>([]);
    const layer = layerExecutorFor({
      events,
      continueAfterRestart: true,
      threads: {
        getThreadRecords: () => Effect.fail(new Error("provider instance removed") as never),
      },
      recovery: {
        recoverDelegatedTask: (childThreadId) =>
          Ref.update(recovered, (ids) => [...ids, childThreadId]),
      },
    });
    const effect: EffectOutbox.ExecutionEffect = {
      id: `effect:restart-continuation:${runId}`,
      commandId: CommandId.make("command:restart-continuation-failure"),
      threadId,
      request: { type: "provider-runtime.continue", sourceRunId: runId },
      status: "running",
      attemptCount: 1,
      availableAt: timestamp,
      leaseOwner: "test-worker",
      createdAt: timestamp,
      updatedAt: timestamp,
      completedAt: null,
      lastError: null,
      outcomeCode: null,
    };
    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(executor.execute(effect, { willRetry: true }))),
      );
      assert.deepEqual(yield* Ref.get(recovered), []);
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(executor.execute(effect, { willRetry: false }))),
      );
      assert.deepEqual(yield* Ref.get(recovered), [threadId]);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect.each([3, 4])(
  "enforces process-loss count %s after 22 minutes through the executor",
  (processLossCount) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const instanceId = ProviderInstanceId.make("codex");
      const events = yield* Ref.make<ReadonlyArray<string>>([]);
      const layer = layerExecutorFor({
        events,
        continueAfterRestart: true,
        threads: {
          getThreadRecords: () =>
            Effect.succeed({
              thread: {
                id: threadId,
                projectId: ProjectId.make("project:executor-recovery"),
                providerInstanceId: instanceId,
                archivedAt: null,
                deletedAt: null,
                lineage: { parentThreadId: null, relationshipToParent: null },
              },
              runs: [
                {
                  id: runId,
                  providerInstanceId: instanceId,
                  status: "cancelled",
                  requestedAt: DateTime.subtract(now, { minutes: 22 }),
                  completedAt: now,
                  ordinal: 1,
                },
              ],
              messages: [],
              providerTurns: [],
              runtimeRequests: [],
              turnItems: [],
              attempts: [],
            } as unknown as ExecutionThreadProjection),
          dispatch: () =>
            Ref.update(events, (entries) => [...entries, "dispatch"]).pipe(Effect.as({} as never)),
        },
        recovery: {
          recoverDelegatedTask: () =>
            Ref.update(events, (entries) => [...entries, "recover-child"]),
        },
      });
      yield* Effect.gen(function* () {
        const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
        yield* executor.execute({
          ...interruptEffect(now),
          request: { type: "provider-runtime.continue", sourceRunId: runId, processLossCount },
        });
      }).pipe(Effect.provide(layer));
      assert.deepEqual(
        yield* Ref.get(events),
        processLossCount > 3 ? ["recover-child"] : ["dispatch", "recover-child"],
      );
    }),
);

it.effect.each(["turnCompleted", "steerDeclined"] as const)(
  "queues steer fallback after active with ReturnUnreadSteer and steerFollowUpOfRunId on %s",
  (failureKind) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const instanceId = ProviderInstanceId.make("pi");
      const messageId = MessageId.make(`msg:steer-fallback:${failureKind}`);
      const events = yield* Ref.make<ReadonlyArray<string>>([]);
      const captured = yield* Ref.make<{
        readonly command?: unknown;
        readonly unreadSteer?:
          | { readonly runId: RunId; readonly interruptCommandId: CommandId | undefined }
          | undefined;
      }>({});
      const layer = layerExecutorFor({
        events,
        steer: () =>
          Effect.fail(
            new ProviderTurnControlService.ProviderTurnControlError({
              threadId,
              operation: "steer",
              providerTurnId,
              ...(failureKind === "turnCompleted"
                ? { turnCompleted: true }
                : { steerDeclined: true }),
              cause: failureKind,
            }),
          ),
        threads: {
          getThreadRecords: () =>
            Effect.succeed({
              thread: {
                id: threadId,
                projectId: ProjectId.make("project:steer-fallback"),
                providerInstanceId: instanceId,
              },
              runs: [
                {
                  id: runId,
                  providerInstanceId: instanceId,
                  modelSelection: { instanceId, model: "local/fixture" },
                  status: "running",
                  ordinal: 1,
                },
              ],
              messages: [
                {
                  id: messageId,
                  threadId,
                  runId,
                  role: "user",
                  text: "Follow up on protected thread",
                  attachments: [],
                  createdBy: "user",
                  creationSource: "web",
                },
              ],
            } as unknown as ExecutionThreadProjection),
          dispatch: (command) =>
            Effect.gen(function* () {
              const unreadSteer = yield* Effect.serviceOption(ReturnUnreadSteer);
              yield* Ref.set(captured, {
                command,
                unreadSteer: Option.getOrUndefined(unreadSteer),
              });
              return { sequence: 1, storedEvents: [] } as never;
            }),
        },
      });
      yield* Effect.gen(function* () {
        const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
        yield* executor.execute({
          ...interruptEffect(now),
          id: `effect:steer:${failureKind}`,
          request: {
            type: "provider-turn.steer",
            providerSessionId: oldSessionId,
            providerThreadId,
            providerTurnId,
            messageId,
          },
        });
      }).pipe(Effect.provide(layer));
      const observed = yield* Ref.get(captured);
      assert.deepEqual(observed.unreadSteer, { runId, interruptCommandId: undefined });
      assert.deepInclude(observed.command as Record<string, unknown>, {
        type: "message.dispatch",
        threadId,
        messageId,
        steerFollowUpOfRunId: runId,
        dispatchMode: { type: "queue_after_active" },
      });
    }),
);

it.effect.each(["unexpected-failure", "request-not-resumable"] as const)(
  "dispatches runtime-request.delivery.fail on first-attempt %s via real SQLite outbox and holds unknown without retrying",
  (reason) =>
    Effect.gen(function* () {
      const requestId = RuntimeRequestId.make(`runtime-request:sqlite-${reason}`);
      const effectId = `effect:sqlite-respond-${reason}`;
      const commandId = CommandId.make(`command:sqlite-respond-${reason}`);
      const dispatched = yield* Ref.make<ReadonlyArray<Record<string, unknown>>>([]);
      const respondCalls = yield* Ref.make(0);

      const executorLayer = layerExecutorFor({
        events: yield* Ref.make<ReadonlyArray<string>>([]),
        respond: () =>
          Ref.update(respondCalls, (n) => n + 1).pipe(
            Effect.andThen(
              Effect.fail(
                new RuntimeRequestService.RuntimeRequestResponseExecutionError({
                  threadId,
                  providerSessionId: oldSessionId,
                  requestId,
                  reason,
                  cause: `simulated ${reason}`,
                }),
              ),
            ),
          ),
        threads: {
          dispatch: (command) =>
            Ref.update(dispatched, (list) => [...list, command as Record<string, unknown>]).pipe(
              Effect.as({ sequence: 1, storedEvents: [] }),
            ),
        },
      });
      const outboxLayer = EffectOutbox.layer.pipe(Layer.provideMerge(Sqlite.layerMemory));
      const workerLayer = EffectWorker.layerWithOptions({
        workerId: `worker:sqlite-${reason}`,
        maxAttempts: 5,
      }).pipe(Layer.provideMerge(outboxLayer), Layer.provideMerge(executorLayer));

      yield* Effect.gen(function* () {
        const outbox = yield* EffectOutbox.ExecutionOutbox;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* outbox.enqueue([
          {
            id: effectId,
            commandId,
            threadId,
            request: {
              type: "runtime-request.respond",
              providerSessionId: oldSessionId,
              requestId,
              answers: { next: "Ship it" },
            },
          },
        ]);

        const handled = yield* worker.runOnce();
        assert.isTrue(handled);
        assert.equal(yield* Ref.get(respondCalls), 1);

        const deliveryFailures = (yield* Ref.get(dispatched)).filter(
          (cmd) => cmd["type"] === "runtime-request.delivery.fail",
        );
        assert.equal(deliveryFailures.length, 1);
        assert.equal(deliveryFailures[0]?.["requestId"], requestId);
        assert.equal(deliveryFailures[0]?.["threadId"], threadId);

        const stored = Option.getOrUndefined(yield* outbox.get(effectId));
        assert.isDefined(stored);
        assert.equal(stored?.status, "cancelled");
        assert.equal(stored?.outcomeCode, "unknown_native_effect");
        assert.equal(stored?.attemptCount, 1);

        // Process-bound effect must never be blind-retried after holdUnknown.
        yield* TestClock.adjust(Duration.seconds(60));
        assert.isFalse(yield* worker.runOnce());
        assert.equal(yield* Ref.get(respondCalls), 1);
      }).pipe(Effect.provide(workerLayer));
    }),
);

it.effect(
  "retries runtime-request.respond when provider-session-not-active and dispatches delivery.fail only on final attempt via real SQLite outbox",
  () =>
    Effect.gen(function* () {
      const requestId = RuntimeRequestId.make("runtime-request:sqlite-session-not-active");
      const effectId = "effect:sqlite-respond-session-not-active";
      const commandId = CommandId.make("command:sqlite-respond-session-not-active");
      const dispatched = yield* Ref.make<ReadonlyArray<Record<string, unknown>>>([]);
      const respondCalls = yield* Ref.make(0);

      const executorLayer = layerExecutorFor({
        events: yield* Ref.make<ReadonlyArray<string>>([]),
        respond: () =>
          Ref.update(respondCalls, (n) => n + 1).pipe(
            Effect.andThen(
              Effect.fail(
                new RuntimeRequestService.RuntimeRequestResponseExecutionError({
                  threadId,
                  providerSessionId: oldSessionId,
                  requestId,
                  reason: "provider-session-not-active",
                  cause: "session not active yet",
                }),
              ),
            ),
          ),
        threads: {
          dispatch: (command) =>
            Ref.update(dispatched, (list) => [...list, command as Record<string, unknown>]).pipe(
              Effect.as({ sequence: 1, storedEvents: [] }),
            ),
        },
      });
      const outboxLayer = EffectOutbox.layer.pipe(Layer.provideMerge(Sqlite.layerMemory));
      const workerLayer = EffectWorker.layerWithOptions({
        workerId: "worker:sqlite-session-not-active",
        maxAttempts: 2,
      }).pipe(Layer.provideMerge(outboxLayer), Layer.provideMerge(executorLayer));

      yield* Effect.gen(function* () {
        const outbox = yield* EffectOutbox.ExecutionOutbox;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* outbox.enqueue([
          {
            id: effectId,
            commandId,
            threadId,
            request: {
              type: "runtime-request.respond",
              providerSessionId: oldSessionId,
              requestId,
              answers: { next: "Wait for session" },
            },
          },
        ]);

        // Attempt 1 of 2: retryable waiting-for-session must NOT dispatch delivery.fail yet.
        assert.isTrue(yield* worker.runOnce());
        assert.equal(yield* Ref.get(respondCalls), 1);
        assert.deepEqual(yield* Ref.get(dispatched), []);
        const afterFirst = Option.getOrUndefined(yield* outbox.get(effectId));
        assert.equal(afterFirst?.status, "pending");
        assert.equal(afterFirst?.attemptCount, 1);

        // Attempt 2 of 2 (final attempt): must dispatch delivery.fail and fail the effect.
        yield* TestClock.adjust(Duration.seconds(1));
        assert.isTrue(yield* worker.runOnce());
        assert.equal(yield* Ref.get(respondCalls), 2);
        const deliveryFailures = (yield* Ref.get(dispatched)).filter(
          (cmd) => cmd["type"] === "runtime-request.delivery.fail",
        );
        assert.equal(deliveryFailures.length, 1);
        assert.equal(deliveryFailures[0]?.["requestId"], requestId);
        const afterFinal = Option.getOrUndefined(yield* outbox.get(effectId));
        assert.equal(afterFinal?.status, "failed");
        assert.equal(afterFinal?.attemptCount, 2);
      }).pipe(Effect.provide(workerLayer));
    }),
);
