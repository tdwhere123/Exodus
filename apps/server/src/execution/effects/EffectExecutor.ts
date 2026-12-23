import { DelegationRecovery } from "../recovery/DelegationRecovery.ts";
import { QueueRecoveryWrites } from "../kernel/writeAuthority.ts";
import { CommandId, type RunId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as RunFinalizationService from "../runs/RunFinalizationService.ts";
import * as ResourceCleanupService from "../reactions/ResourceCleanupService.ts";
import type * as EffectOutbox from "../outbox/EffectOutbox.ts";
import * as ProjectionStore from "../projection/ProjectionStore.ts";
import * as CheckpointRollbackService from "../checkpoints/CheckpointRollbackService.ts";
import * as ProviderSessionManager from "../sessions/ProviderSessionManager.ts";
import * as ProviderTurnControlService from "../runs/ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "../runs/ProviderTurnStartService.ts";
import { refusedBeforePrompt } from "../runs/turn-start/turnStartTypes.ts";
import {
  ProviderCompactionUnsupportedError,
  ProviderResumeUnsupportedError,
} from "../policy/runtime/providerRuntimeErrors.ts";
import * as RuntimeRequestService from "../runs/RuntimeRequestService.ts";
import * as ThreadTitleRegenerationService from "../reactions/ThreadTitleRegenerationService.ts";
import * as ThreadManagementService from "../threads/ThreadManagementService.ts";
import * as ServerSettings from "../../host/settings/serverSettings.ts";
import { dispatchDelegatedCompletion } from "../reactions/ProviderContinuationService.ts";
import { continueRestartedRun } from "../reactions/RestartContinuation.ts";
import { dispatchExodusEffect } from "../binding/DispatchEffect.ts";
import { BindingSend } from "../commands/dispatch/bindingSend.ts";
import {
  isRoomDeliveryMessage,
  workerAnswerCommand,
} from "../../protocol/command/DispatchEffect.ts";
import { RuntimeRequestActor } from "../commands/thread/runtimeRequests.ts";
import { ReturnUnreadSteer } from "../binding/executionDispatch.ts";
import { reconcileInterruptedSteers } from "./EffectWorkerSteerClear.ts";

import { OutboxEffectHandlers } from "./outboxEffectHandlers.ts";
import { EFFECT_RECOVERY_CLASS } from "../outbox/effectRequests.ts";
import {
  OrchestratorCommandRejectedError,
  OrchestratorCommandPreviouslyRejectedError,
} from "../kernel/commandErrors.ts";

const isProviderTurnControlError = Schema.is(ProviderTurnControlService.ProviderTurnControlError);
const isRejected = Schema.is(
  Schema.Union([OrchestratorCommandRejectedError, OrchestratorCommandPreviouslyRejectedError]),
);
const isResumeUnsupported = Schema.is(ProviderResumeUnsupportedError);
const isCompactionUnsupported = Schema.is(ProviderCompactionUnsupportedError);
const causeChainHas = (cause: unknown, matches: (value: unknown) => boolean): boolean =>
  matches(cause) || (Predicate.hasProperty(cause, "cause") && causeChainHas(cause.cause, matches));
// invariant: provider-turn.start wraps launch failures; classify the cause chain, not only the outer error.
const isDeterministicStartRejection = (cause: unknown): boolean =>
  refusedBeforePrompt(cause) ||
  causeChainHas(
    cause,
    (value) => isRejected(value) || isResumeUnsupported(value) || isCompactionUnsupported(value),
  );

export class OrchestrationEffectExecutionError extends Schema.TaggedError<OrchestrationEffectExecutionError>()(
  "OrchestrationEffectExecutionError",
  {
    effectId: Schema.String,
    effectType: Schema.String,
    failureClass: Schema.Literals(["denied", "retryable", "unknown"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const isOrchestrationEffectExecutionError = Schema.is(OrchestrationEffectExecutionError);
const failureWillBeRetried = (
  willRetry: boolean,
  cause: Cause.Cause<OrchestrationEffectExecutionError>,
): boolean => {
  if (!willRetry) return false;
  const failure = Option.getOrUndefined(Cause.findErrorOption(cause));
  return isOrchestrationEffectExecutionError(failure) && failure.failureClass === "retryable";
};
const mapEffectFailure = (effect: EffectOutbox.ExecutionEffect) => (cause: unknown) => {
  const type = effect.request.type;
  // A missing session is detected before dispatch. A failed provider call may have taken effect.
  const waitingForSession =
    type === "runtime-request.respond" &&
    RuntimeRequestService.isRuntimeRequestResponseExecutionError(cause) &&
    cause.reason === "provider-session-not-active";
  const retryable =
    waitingForSession ||
    EFFECT_RECOVERY_CLASS[type] === "replay_safe" ||
    type === "provider-turn.start";
  const denied =
    isRejected(cause) || (type === "provider-turn.start" && isDeterministicStartRejection(cause));
  return new OrchestrationEffectExecutionError({
    effectId: effect.id,
    effectType: type,
    failureClass: denied ? "denied" : retryable ? "retryable" : "unknown",
    cause,
  });
};

export const OUTBOX_EFFECT_TIMEOUT = Duration.seconds(30);

export interface OrchestrationEffectExecutorV2Shape {
  readonly execute: (
    effect: EffectOutbox.ExecutionEffect,
    options?: { readonly willRetry: boolean },
  ) => Effect.Effect<void, OrchestrationEffectExecutionError>;
}

export class OrchestrationEffectExecutorV2 extends Context.Service<
  OrchestrationEffectExecutorV2,
  OrchestrationEffectExecutorV2Shape
>()("@exodus/server/execution/effects/EffectExecutor/OrchestrationEffectExecutorV2") {}

const executorDependencies = Effect.fn("EffectExecutor.dependencies")(function* () {
  const runFinalization = yield* RunFinalizationService.RunFinalizationService;
  const queueRecovery = yield* QueueRecoveryWrites;
  const send = yield* BindingSend;
  const resourceCleanup = yield* ResourceCleanupService.ResourceCleanupService;
  const checkpointRollback = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const providerTurnControl = yield* ProviderTurnControlService.ProviderTurnControlServiceV2;
  const providerTurnStart = yield* ProviderTurnStartService.ProviderTurnStartServiceV2;
  const runtimeRequests = yield* RuntimeRequestService.RuntimeRequestServiceV2;
  const threadTitleRegeneration =
    yield* ThreadTitleRegenerationService.ThreadTitleRegenerationService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const recovery = yield* DelegationRecovery;
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const reconcileSteers = reconcileInterruptedSteers.bind(
    undefined,
    queueRecovery,
    projectionStore,
  );
  const settings = yield* ServerSettings.ServerSettingsService;
  const { dispatchWorker, dispatchRoom, dispatchRichContinuation } = yield* OutboxEffectHandlers;
  return {
    runFinalization,
    queueRecovery,
    send,
    resourceCleanup,
    checkpointRollback,
    providerSessions,
    providerTurnControl,
    providerTurnStart,
    runtimeRequests,
    threads,
    recovery,
    projectionStore,
    settings,
    threadTitleRegeneration,
    reconcileSteers,
    dispatchWorker,
    dispatchRoom,
    dispatchRichContinuation,
  };
});
type ExecutorDependencies = Effect.Success<ReturnType<typeof executorDependencies>>;
type RequestedEffect<T extends EffectOutbox.ExecutionEffect["request"]["type"]> = Omit<
  EffectOutbox.ExecutionEffect,
  "request"
> & { readonly request: Extract<EffectOutbox.ExecutionEffect["request"], { type: T }> };

const startRun = (
  deps: ExecutorDependencies,
  effect: EffectOutbox.ExecutionEffect,
  runId: RunId,
  willRetry: boolean,
) =>
  deps.providerTurnStart.start({ threadId: effect.threadId, runId, willRetry }).pipe(
    Effect.catchCauseIf(
      (cause) => !willRetry && !Cause.hasInterruptsOnly(cause),
      (cause) =>
        Effect.logWarning(
          "Last run start attempt failed",
          { effectId: effect.id, effectType: effect.request.type, runId },
          cause,
        ).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              const failure = Option.getOrUndefined(Cause.findErrorOption(cause));
              // A failed read cannot identify the attempt. Keep retry ownership
              // rather than settling whichever attempt happens to be current.
              if (
                !ProviderTurnStartService.isProviderTurnStartError(failure) ||
                failure.attemptId === undefined ||
                failure.rootNodeId === undefined
              ) {
                return Effect.failCause(cause);
              }
              return deps.providerTurnStart.failStartingRun({
                threadId: effect.threadId,
                runId,
                attemptId: failure.attemptId,
                rootNodeId: failure.rootNodeId,
              });
            }),
          ),
        ),
    ),
  );
type Continuation = Extract<
  EffectOutbox.ExecutionEffect["request"],
  { type: "provider-runtime.continue" }
>;
function deliverCompletion(
  deps: ExecutorDependencies,
  effect: EffectOutbox.ExecutionEffect,
  sourceRunId: Continuation["sourceRunId"],
  completion: NonNullable<Continuation["delegatedCompletion"]>,
) {
  const { providerThreadId, ...delegatedCompletion } = completion;
  return dispatchDelegatedCompletion({
    threadId: effect.threadId,
    providerThreadId,
    delegatedCompletion: {
      ...delegatedCompletion,
      parentRunId: sourceRunId,
    },
  }).pipe(
    Effect.provideService(ThreadManagementService.ThreadManagementService, deps.threads),
    Effect.mapError(mapEffectFailure(effect)),
  );
}

const continueRuntime = Effect.fn("EffectExecutor.continueRuntime")(function (
  deps: ExecutorDependencies,
  effect: RequestedEffect<"provider-runtime.continue">,
  willRetry: boolean,
) {
  const { threads, recovery, settings } = deps;
  const { sourceRunId, delegatedCompletion, processLossCount, cause } = effect.request;
  if (delegatedCompletion !== undefined)
    return deliverCompletion(deps, effect, sourceRunId, delegatedCompletion);
  return continueRestartedRun({
    threadId: effect.threadId,
    sourceRunId,
    ...(processLossCount === undefined ? {} : { processLossCount }),
    ...(cause === undefined ? {} : { cause }),
  }).pipe(
    Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
    Effect.provideService(DelegationRecovery, recovery),
    Effect.provideService(ServerSettings.ServerSettingsService, settings),
    Effect.tapError(() =>
      willRetry ? Effect.void : recovery.recoverDelegatedTask(effect.threadId, { sourceRunId }),
    ),
    Effect.mapError(mapEffectFailure(effect)),
  );
});

const interruptTurn = Effect.fn("EffectExecutor.interruptTurn")(function (
  deps: ExecutorDependencies,
  effect: RequestedEffect<"provider-turn.interrupt">,
) {
  const { providerTurnControl, threads, reconcileSteers } = deps;
  const request = effect.request;
  return providerTurnControl
    .interrupt({
      threadId: effect.threadId,
      providerSessionId: request.providerSessionId,
      providerThreadId: request.providerThreadId,
      providerTurnId: request.providerTurnId,
      interruptCommandId: effect.commandId,
    })
    .pipe(
      Effect.map((outcome) => ({ unresponsive: false, outcome }) as const),
      // A timeout does not establish that the provider stopped.
      Effect.catchIf(
        (cause) => cause.unresponsive === true,
        () => Effect.succeed({ unresponsive: true, outcome: undefined } as const),
      ),
      Effect.catchIf(
        (cause) => cause.turnCompleted === true,
        () => Effect.succeed({ unresponsive: false, outcome: undefined } as const),
      ),
      Effect.tap(({ outcome }) =>
        reconcileSteers(
          effect,
          request,
          outcome && (outcome.status === "cleared" || outcome.status === "unknown")
            ? outcome
            : undefined,
        ),
      ),
      Effect.andThen(({ unresponsive }) =>
        unresponsive
          ? threads.dispatch({
              type: "thread.interrupt.unresponsive",
              commandId: CommandId.make(`${effect.id}:unresponsive`),
              threadId: effect.threadId,
              providerThreadId: request.providerThreadId,
              providerTurnId: request.providerTurnId,
            })
          : threads.dispatch({
              type: "thread.background-work.settle",
              commandId: CommandId.make(`${effect.id}:background-work-settled`),
              threadId: effect.threadId,
              providerThreadId: request.providerThreadId,
              providerTurnId: request.providerTurnId,
            }),
      ),
      Effect.mapError(mapEffectFailure(effect)),
    );
});

const steerTurn = Effect.fn("EffectExecutor.steerTurn")(function (
  deps: ExecutorDependencies,
  effect: RequestedEffect<"provider-turn.steer">,
) {
  const { providerTurnControl, threads } = deps;
  return providerTurnControl
    .steer({
      threadId: effect.threadId,
      providerSessionId: effect.request.providerSessionId,
      providerThreadId: effect.request.providerThreadId,
      providerTurnId: effect.request.providerTurnId,
      messageId: effect.request.messageId,
    })
    .pipe(
      Effect.tap(() =>
        Effect.gen(function* () {
          if (effect.request.type !== "provider-turn.steer") return;
          const messageId = effect.request.messageId;
          const projection = yield* threads.getThreadRecords(
            effect.threadId,
            ["messages", "runs"],
            { messageIds: [effect.request.messageId] },
          );
          const message = projection.messages.find((row) => row.id === messageId);
          if (message?.delegatedCompletion === undefined) return;
          yield* threads.dispatch({
            type: "notification.delivery.accept",
            commandId: CommandId.make(`command:mailbox-accepted:${effect.id}`),
            threadId: effect.threadId,
            messageId: message.id,
          });
        }),
      ),
      Effect.catch((error) =>
        Effect.gen(function* () {
          if (
            !isProviderTurnControlError(error) ||
            (!error.turnCompleted && !error.steerDeclined) ||
            effect.request.type !== "provider-turn.steer"
          ) {
            return yield* error;
          }
          const projection = yield* threads.getThreadRecords(
            effect.threadId,
            ["messages", "runs"],
            { messageIds: [effect.request.messageId] },
          );
          const messageId = effect.request.messageId;
          const message = projection.messages.find((item) => item.id === messageId);
          const run = projection.runs.find((item) => item.id === message?.runId);
          if (message === undefined || run === undefined) return yield* error;
          // Reuse message ids and receipts so retries cannot duplicate messages or follow-ups.
          // Always queue after active with ReturnUnreadSteer so protected Exodus threads derive
          // and authorize their frozen follow-up snapshot from the steered run.
          yield* threads
            .dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`command:steer-follow-up:${effect.id}`),
              threadId: effect.threadId,
              messageId: message.id,
              steerFollowUpOfRunId: run.id,
              text: message.text,
              ...(message.context ? { context: message.context } : {}),
              attachments: message.attachments,
              modelSelection: run.modelSelection,
              dispatchMode: {
                type: "queue_after_active",
              },
              createdBy: message.createdBy,
              creationSource: message.creationSource,
              ...(message.delegatedCompletion === undefined
                ? {}
                : { delegatedCompletion: message.delegatedCompletion }),
              ...(message.notification === undefined ? {} : { notification: message.notification }),
              ...(message.senderThreadId === undefined
                ? {}
                : { senderThreadId: message.senderThreadId }),
              ...(message.linkedSender === undefined ? {} : { linkedSender: message.linkedSender }),
            })
            .pipe(
              Effect.provideService(ReturnUnreadSteer, {
                runId: run.id,
                interruptCommandId: undefined,
              }),
              // A disabled instance cannot retry this completed turn; its result stands.
              Effect.catchTags({
                ThreadManagementProviderInstanceDisabledError: (disabledError) =>
                  Effect.logInfo("orchestration-v2.effect-worker.steer-follow-up-disabled", {
                    threadId: effect.threadId,
                    messageId: message.id,
                    projectId: disabledError.projectId,
                    instanceId: disabledError.instanceId,
                  }),
              }),
            );
        }),
      ),
      Effect.mapError(mapEffectFailure(effect)),
    );
});

const respondRuntimeRequest = Effect.fn("EffectExecutor.respondRuntimeRequest")(function (
  deps: ExecutorDependencies,
  effect: RequestedEffect<"runtime-request.respond">,
  willRetry: boolean,
) {
  const { runtimeRequests, threads } = deps;
  const requestId = effect.request.requestId;
  return runtimeRequests
    .respond({
      threadId: effect.threadId,
      providerSessionId: effect.request.providerSessionId,
      requestId: effect.request.requestId,
      ...(effect.request.decision === undefined ? {} : { decision: effect.request.decision }),
      ...(effect.request.feedback === undefined ? {} : { feedback: effect.request.feedback }),
      ...(effect.request.answers === undefined ? {} : { answers: effect.request.answers }),
    })
    .pipe(
      Effect.mapError(mapEffectFailure(effect)),
      Effect.tapCause((cause) =>
        failureWillBeRetried(willRetry, cause) || Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : threads
              .dispatch({
                type: "runtime-request.delivery.fail",
                commandId: CommandId.make(`${effect.commandId}:delivery-failed`),
                threadId: effect.threadId,
                requestId,
              })
              .pipe(
                Effect.catchCause((recordCause) =>
                  Effect.logWarning("Failed to record answer delivery failure", {
                    effectId: effect.id,
                    cause: recordCause,
                  }),
                ),
              ),
      ),
    );
});

const rollbackThread = Effect.fn("EffectExecutor.rollbackThread")(function (
  deps: ExecutorDependencies,
  effect: RequestedEffect<"provider-thread.rollback">,
  willRetry: boolean,
) {
  const { checkpointRollback, threads } = deps;
  return checkpointRollback
    .execute({
      threadId: effect.threadId,
      providerThreadId: effect.request.providerThreadId,
      checkpointId: effect.request.checkpointId,
      scopeId: effect.request.scopeId,
      requestId: effect.commandId,
      ...(effect.request.restoreFiles === undefined
        ? {}
        : { restoreFiles: effect.request.restoreFiles }),
    })
    .pipe(
      Effect.tapCause((cause) =>
        willRetry || Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : threads
              .dispatch({
                type: "checkpoint.rollback.fail",
                commandId: CommandId.make(`${effect.commandId}:rollback-failed`),
                threadId: effect.threadId,
                requestId: effect.commandId,
                message: Option.match(Cause.findErrorOption(cause), {
                  onNone: () => CheckpointRollbackService.ROLLBACK_FAILED_MESSAGE,
                  onSome: CheckpointRollbackService.rollbackFailureClientMessage,
                }),
              })
              .pipe(
                Effect.catchCause((recordCause) =>
                  Effect.logWarning("Failed to record rollback failure", {
                    effectId: effect.id,
                    cause: recordCause,
                  }),
                ),
              ),
      ),
      Effect.mapError(mapEffectFailure(effect)),
    );
});

const cleanupResources = Effect.fn("EffectExecutor.cleanupResources")(function (
  deps: ExecutorDependencies,
  effect: RequestedEffect<"terminal.cleanup" | "preview.cleanup" | "attachment.cleanup">,
) {
  const { resourceCleanup, projectionStore } = deps;
  switch (effect.request.type) {
    // Archive and delete queue this one per-thread teardown, so it also releases the
    // thread's device claims; the devices stay booted for other threads.
    case "terminal.cleanup":
      return Effect.partition(
        [
          resourceCleanup.cleanupTerminals(effect.threadId),
          resourceCleanup.cleanupDevices(effect.threadId),
        ],
        (cleanup) => cleanup,
      ).pipe(
        Effect.flatMap(([, [failure]]) =>
          failure === undefined ? Effect.void : Effect.fail(failure),
        ),
        Effect.mapError(mapEffectFailure(effect)),
      );
    case "preview.cleanup":
      return resourceCleanup
        .cleanupPreviews(effect.threadId)
        .pipe(Effect.mapError(mapEffectFailure(effect)));
    case "attachment.cleanup": {
      const request = effect.request;
      return Effect.gen(function* () {
        // Another message or answer may share the file, or a stale queued edit may restore it.
        const referenced = new Set(
          request.skipReferenced
            ? yield* projectionStore.getThreadAttachmentIds(effect.threadId, {
                includeShownByLiveFork: true,
              })
            : [],
        );
        yield* resourceCleanup.cleanupAttachments(
          request.attachmentIds.filter((id) => !referenced.has(id)),
        );
      }).pipe(Effect.mapError(mapEffectFailure(effect)));
    }
  }
});

export const layerExecutor = Layer.effect(
  OrchestrationEffectExecutorV2,
  Effect.gen(function* () {
    const deps = yield* executorDependencies();
    const {
      providerSessions,
      providerTurnControl,
      runFinalization,
      recovery,
      threadTitleRegeneration,
      dispatchRichContinuation,
      send,
      dispatchWorker,
      dispatchRoom,
      threads,
    } = deps;
    return OrchestrationEffectExecutorV2.of({
      execute: Effect.fn("OrchestrationEffectExecutorV2.execute")(function (effect, options) {
        const willRetry = options?.willRetry ?? false;
        switch (effect.request.type) {
          case "provider-runtime.continue":
            return continueRuntime(deps, { ...effect, request: effect.request }, willRetry);
          case "provider-session.detach":
            return providerSessions
              .detach({
                providerSessionId: effect.request.providerSessionId,
                threadId: effect.threadId,
                ...(effect.request.detail === undefined ? {} : { detail: effect.request.detail }),
                ...(effect.request.revokeMcpCredential === undefined
                  ? {}
                  : { revokeMcpCredential: effect.request.revokeMcpCredential }),
              })
              .pipe(Effect.mapError(mapEffectFailure(effect)));
          case "provider-session.apply-model-selection":
            return providerTurnControl
              .applyModelSelection({
                threadId: effect.threadId,
                providerSessionId: effect.request.providerSessionId,
                providerThreadId: effect.request.providerThreadId,
                modelSelection: effect.request.modelSelection,
              })
              .pipe(Effect.mapError(mapEffectFailure(effect)));
          case "provider-turn.start":
            return startRun(deps, effect, effect.request.runId, willRetry).pipe(
              Effect.mapError(mapEffectFailure(effect)),
            );
          case "provider-turn.interrupt":
            return interruptTurn(deps, { ...effect, request: effect.request });
          case "provider-turn.steer":
            return steerTurn(deps, { ...effect, request: effect.request });
          case "runtime-request.respond":
            return respondRuntimeRequest(deps, { ...effect, request: effect.request }, willRetry);
          case "provider-thread.rollback":
            return rollbackThread(deps, { ...effect, request: effect.request }, willRetry);
          case "checkpoint.capture":
            return runFinalization
              .finalize({
                threadId: effect.threadId,
                runId: effect.request.runId,
                scopeId: effect.request.scopeId,
              })
              .pipe(
                // Completion bookkeeping must survive a missed live run update, including capture retries.
                Effect.andThen(
                  recovery.recoverDelegatedTask(effect.threadId, {
                    completedRunId: effect.request.runId,
                  }),
                ),
                Effect.mapError(mapEffectFailure(effect)),
              );
          case "terminal.cleanup":
          case "preview.cleanup":
          case "attachment.cleanup":
            return cleanupResources(deps, { ...effect, request: effect.request });
          case "thread-title.generate":
            return threadTitleRegeneration
              .execute({
                threadId: effect.threadId,
                requestId: effect.commandId,
                kind: effect.request.kind,
              })
              .pipe(Effect.mapError(mapEffectFailure(effect)));
          case "exodus.main-question.continue":
          case "exodus.rich.continue":
            return (
              dispatchRichContinuation === undefined
                ? Effect.fail({ _tag: "configuration_unavailable" } as const)
                : dispatchRichContinuation({ ...effect, request: effect.request })
            ).pipe(Effect.mapError(mapEffectFailure(effect)));
          case "exodus.native.dispatch":
            return dispatchExodusEffect(
              { ...effect, request: effect.request },
              send,
              dispatchWorker,
              dispatchRoom,
              willRetry,
            ).pipe(Effect.mapError(mapEffectFailure(effect)));
          case "exodus.worker.answer":
            return threads
              .dispatch(workerAnswerCommand({ ...effect, request: effect.request }))
              .pipe(
                Effect.provideService(RuntimeRequestActor, "user"),
                Effect.asVoid,
                Effect.mapError(mapEffectFailure(effect)),
              );
          case "delegated-tasks.stop":
            return threads
              .stopDelegatedTasks({
                threadId: effect.threadId,
                commandId: effect.commandId,
                reason: effect.request.reason,
              })
              .pipe(Effect.mapError(mapEffectFailure(effect)));
        }
      }),
    });
  }),
);

// A running effect blocks its lane on this thread. Bound these calls so a hung operation
// reaches settlement or reconciliation instead of holding its lease indefinitely.
export const boundExecution =
  (effect: EffectOutbox.ExecutionEffect) =>
  (execution: Effect.Effect<void, OrchestrationEffectExecutionError>) =>
    effect.request.type === "delegated-tasks.stop" ||
    (effect.request.type === "exodus.native.dispatch" &&
      !isRoomDeliveryMessage(effect.request.message.messageId)) ||
    effect.request.type === "exodus.worker.answer"
      ? execution.pipe(
          Effect.timeoutOrElse({
            duration: OUTBOX_EFFECT_TIMEOUT,
            orElse: () =>
              Effect.fail(
                new OrchestrationEffectExecutionError({
                  effectId: effect.id,
                  effectType: effect.request.type,
                  failureClass: "unknown",
                  cause: `Timed out after ${Duration.format(OUTBOX_EFFECT_TIMEOUT)}.`,
                }),
              ),
          }),
        )
      : execution;
