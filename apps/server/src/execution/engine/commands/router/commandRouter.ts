import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as Ref from "effect/Ref";

import type { ServerSettingsService } from "../../../../host/settings/serverSettings.ts";
import type { TaskFolderStore } from "../../../../workspace/files/fs/TaskFolderStore.ts";
import type { CommandPolicyV2 } from "../../policy/CommandPolicy.ts";
import type { ContextHandoffServiceV2 } from "../../continuity/ContextHandoffService.ts";
import type { EffectOutboxV2 } from "../../journal/EffectOutbox.ts";
import type { EventSinkV2 } from "../../commit/EventSink.ts";
import type { ProjectStoreV2 } from "../../../../workspace/project/store/ProjectStore.ts";
import type {
  ProjectionRecordFilter,
  ProjectionStoreV2,
} from "../../projection/ProjectionStore.ts";
import type { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import type { ProviderSessionManagerV2 } from "../../sessions/ProviderSessionManager.ts";
import type { ProviderSwitchServiceV2 } from "../../sessions/ProviderSwitchService.ts";
import type { RuntimePolicyV2 } from "../../projects/RuntimePolicy.ts";
import type { ThreadCommandExecutor } from "../../commit/ThreadCommandExecutor.ts";
import type { ThreadForkServiceV2 } from "../../continuity/ThreadForkService.ts";
import {
  createCommandDispatchContext,
  finalizeCommandDispatchPlan,
  getProjectionWithPendingCommandEvents,
  nextTurnItemOrdinalForProjection,
  readCommandProjectionRecords,
} from "./context.ts";
import {
  type ContextTransferCommandDeps,
  makeContextTransferCommands,
} from "../thread/contextTransfer.ts";
import {
  delegatedCompletionWakeDetail,
  makeCompletionCohort,
  type WriteSystemEvents,
} from "../delegation/completionCohort.ts";
import {
  makeDelegatedDeliveryOffers,
  makeDelegationRequestCommands,
  refuseNativeSubagentMessage,
  writeAppOwnedTask,
} from "../delegation/delegationRequests.ts";
import { makeRemoteDelegationCommands } from "../delegation/remoteDelegation.ts";
import {
  makeSubagentFinalization,
  type SubagentFinalizationDeps,
} from "../delegation/subagentFinalization.ts";
import {
  type CancelUnsettledEffectsSpec,
  type CommandDispatchPlan,
  type RunControlCommand,
  type RuntimeRequestCommand,
  isRuntimeRequestCommand,
  isRunControlCommand,
  commandSpanAttributes,
  metadataUpdateContinuation,
  threadCreateInitialMessage,
} from "./dispatchPlan.ts";
import { mapDispatchError, OrchestratorDispatchError, type OrchestratorV2Error } from "./errors.ts";
import { makeMessageDispatchCommands } from "../dispatch/messageDispatch.ts";
import { FRESH_CONTEXT_DETACH_REASON, makeQueuedRunContext } from "../queue/queuedRunContext.ts";
import { makeQueuedRunRecovery } from "../queue/queuedRunRecovery.ts";
import { queuedRunModelSelection } from "../../policy/QueuedRunOrder.ts";
import { makeQueuedRunStart } from "../queue/queuedRunStart.ts";
import { makeSteerDispatch } from "../dispatch/steerDispatch.ts";
import { makePreparedRunCommands } from "../queue/preparedRuns.ts";
import { makeQueueMutationCommands } from "../queue/queueMutations.ts";
import { makeRecordCommands } from "../thread/recordCommands.ts";
import { makeRuntimeRequestCommands } from "../thread/runtimeRequests.ts";
import { makeCheckpointRollbackCommands } from "../stop/checkpointRollback.ts";
import { alreadySettledForceStop } from "../stop/runInterrupt.ts";
import { isLiveRun, makeStopCommands } from "../stop/threadStop.ts";
import { makeThreadLifecycleCommands } from "../thread/threadLifecycle.ts";
import { makeThreadLinkCommands } from "../thread/threadLinks.ts";
import {
  makeThreadMetadataCommands,
  sessionHasBackgroundWork as checkSessionHasBackgroundWork,
} from "../thread/threadMetadata.ts";
import { makeThreadOrganizationCommands } from "../thread/threadOrganization.ts";

const dispatchUnsupported = (command: OrchestrationV2ServerCommand) =>
  Effect.fail(
    new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
    }),
  );

function makeMessagePlanner(
  projectionStore: ProjectionStoreV2["Service"],
  dispatchThreadCreate: ReturnType<typeof makeThreadLifecycleCommands>["dispatchThreadCreate"],
  dispatchMessage: ReturnType<typeof makeMessageDispatchCommands>["dispatchMessage"],
  recordSubagentFollowup: ReturnType<
    typeof makeDelegationRequestCommands
  >["recordSubagentFollowup"],
) {
  // Opening a binding and admitting its first message share one pending projection,
  // one execution attachment and one commit. A failure cannot leave an idle shell.
  return Effect.fn("Execution.planMessage")(function* (
    command: Extract<OrchestrationV2ServerCommand, { type: "message.dispatch" }>,
    opening: Extract<OrchestrationV2ServerCommand, { type: "thread.create" }> | null,
  ) {
    const context = yield* createCommandDispatchContext();
    const { events, effects } = context;
    if (opening === null) yield* refuseNativeSubagentMessage(projectionStore, command);
    else yield* dispatchThreadCreate(opening, events);
    const cancelUnsettledEffects = yield* dispatchMessage(command, events, effects);
    if (opening === null)
      yield* recordSubagentFollowup(command, events).pipe(mapDispatchError(command));
    return yield* finalizeCommandDispatchPlan(context, { cancelUnsettledEffects });
  });
}

const makeRunControlPlanner = ({
  projectionStore,
  dispatchUserRunInterrupt,
  dispatchThreadStop,
  dispatchQueuedMessagePromoteToSteer,
  dispatchQueueDisposition,
  dispatchQueuedRunCancel,
  dispatchQueuedRunEdit,
}: {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly dispatchUserRunInterrupt: ReturnType<
    typeof makeStopCommands
  >["dispatchUserRunInterrupt"];
  readonly dispatchThreadStop: ReturnType<typeof makeStopCommands>["dispatchThreadStop"];
  readonly dispatchQueuedMessagePromoteToSteer: ReturnType<
    typeof makeQueueMutationCommands
  >["dispatchQueuedMessagePromoteToSteer"];
  readonly dispatchQueueDisposition: ReturnType<
    typeof makeQueueMutationCommands
  >["dispatchQueueDisposition"];
  readonly dispatchQueuedRunCancel: ReturnType<
    typeof makeQueueMutationCommands
  >["dispatchQueuedRunCancel"];
  readonly dispatchQueuedRunEdit: ReturnType<
    typeof makeQueueMutationCommands
  >["dispatchQueuedRunEdit"];
}) =>
  // Receipt commit owns the span; all Stop/queue transitions share this planner.
  Effect.fnUntraced(function* (
    command: RunControlCommand,
  ): Effect.fn.Return<CommandDispatchPlan, OrchestratorV2Error> {
    const dispatchContext = yield* createCommandDispatchContext();
    const { events, effects } = dispatchContext;
    let cancelUnsettledEffects: CancelUnsettledEffectsSpec | undefined;
    switch (command.type) {
      case "run.interrupt":
        if (yield* alreadySettledForceStop(projectionStore, command)) {
          return { ...(yield* finalizeCommandDispatchPlan(dispatchContext)), idempotentNoop: true };
        }
        cancelUnsettledEffects = yield* dispatchUserRunInterrupt(command, events, effects);
        break;
      case "thread.stop":
        cancelUnsettledEffects = yield* dispatchThreadStop(command, events, effects);
        break;
      case "queued-message.promote-to-steer":
        yield* dispatchQueuedMessagePromoteToSteer(command, events, effects);
        break;
      case "queue.reconcile-steer-clear":
      case "queued-run.start":
      case "queue.resume":
      case "queue.clear":
        yield* dispatchQueueDisposition(command, events);
        break;
      case "queued-run.cancel":
        yield* dispatchQueuedRunCancel(command, events);
        break;
      case "queued-run.edit":
        yield* dispatchQueuedRunEdit(command, events);
        break;
    }
    return yield* finalizeCommandDispatchPlan(dispatchContext, { cancelUnsettledEffects });
  });

// Answers and dismissals reuse request identity and the receipt's own transaction.
const makeRuntimeRequestPlanner = ({
  dispatchRuntimeRequestRespond,
  dispatchThreadUserInputDismiss,
  dispatchRuntimeRequestDeliveryFail,
}: ReturnType<typeof makeRuntimeRequestCommands>) =>
  Effect.fnUntraced(function* (
    command: RuntimeRequestCommand,
  ): Effect.fn.Return<CommandDispatchPlan, OrchestratorV2Error> {
    const dispatchContext = yield* createCommandDispatchContext();
    const { events, effects } = dispatchContext;
    switch (command.type) {
      case "runtime-request.respond":
        if (yield* dispatchRuntimeRequestRespond(command, events, effects)) {
          const plan = yield* finalizeCommandDispatchPlan(dispatchContext);
          return { ...plan, idempotentNoop: true };
        }
        break;
      case "thread.user-input.dismiss":
        yield* dispatchThreadUserInputDismiss(command, events, effects);
        break;
      case "runtime-request.delivery.fail":
        yield* dispatchRuntimeRequestDeliveryFail(command, events);
        break;
    }
    return yield* finalizeCommandDispatchPlan(dispatchContext);
  });

export function makeCommandRouter({
  workspaceIsHeld,
  commandPolicy,
  contextHandoffService,
  effectOutbox,
  eventSink,
  idAllocator,
  projects,
  taskFolderStore,
  projectionStore,
  fileSystem,
  path,
  providerAdapters,
  continuationRequests,
  providerSessions,
  providerSwitchService,
  serverSettings,
  runtimePolicy,
  threadForkService,
  threadDispatch,
  writeSystemEvents,
  dispatchWithReceiptEffect,
  dispatchWithReceipt,
}: {
  readonly workspaceIsHeld: ContextTransferCommandDeps["workspaceIsHeld"];
  readonly commandPolicy: CommandPolicyV2["Service"];
  readonly contextHandoffService: ContextHandoffServiceV2["Service"];
  readonly effectOutbox: EffectOutboxV2["Service"];
  readonly eventSink: EventSinkV2["Service"];
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly projects: ProjectStoreV2["Service"];
  readonly taskFolderStore: TaskFolderStore["Service"];
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly providerAdapters: ProviderAdapterRegistryV2["Service"];
  readonly continuationRequests: Parameters<
    typeof makeDelegatedDeliveryOffers
  >[0]["continuationRequests"];
  readonly providerSessions: ProviderSessionManagerV2["Service"];
  readonly providerSwitchService: ProviderSwitchServiceV2["Service"];
  readonly serverSettings: ServerSettingsService["Service"];
  readonly runtimePolicy: RuntimePolicyV2["Service"];
  readonly threadForkService: ThreadForkServiceV2["Service"];
  readonly threadDispatch: ThreadCommandExecutor["Service"];
  readonly writeSystemEvents: WriteSystemEvents;
  readonly dispatchWithReceiptEffect: SubagentFinalizationDeps["dispatchWithReceiptEffect"];
  readonly dispatchWithReceipt: SubagentFinalizationDeps["dispatchWithReceipt"];
}) {
  const {
    prepareQueuedRunContext,
    nextRunOrdinal,
    wakeWorkStartedAt,
    goalDriverFor,
    providerSessionIdFor,
    notificationTasks,
    readHandoffItems,
    readInheritedItems,
  } = makeQueuedRunContext({
    commandPolicy,
    contextHandoffService,
    idAllocator,
    projectionStore,
    providerAdapters,
    runtimePolicy,
  });

  const nextTurnItemOrdinal = (
    projection: Pick<OrchestrationV2ThreadProjection, "thread"> &
      Partial<Pick<OrchestrationV2ThreadProjection, "turnItems">>,
  ) => nextTurnItemOrdinalForProjection(projectionStore, projection);

  const sessionHasBackgroundWork = (
    detaching: OrchestrationV2ThreadProjection["providerSessions"][number],
    providerThreads: OrchestrationV2ThreadProjection["providerThreads"],
  ) => checkSessionHasBackgroundWork(providerSessions, detaching, providerThreads);

  const getProjectionWithPendingEvents = (
    threadId: ThreadId,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    recent?: ProjectionRecordFilter["sinceLastCompaction"],
  ) => getProjectionWithPendingCommandEvents(projectionStore, threadId, events, recent);

  const {
    claimQueuedRun,
    retryContinuationStart,
    releaseUnattendedHolds,
    requeueUnreadSteers,
    reconcileSteerClear,
    resumeQueuedRuns,
  } = makeQueuedRunRecovery({
    projectionStore,
    effectOutbox,
    idAllocator,
    threadDispatch,
    prepareQueuedRunContext,
    wakeWorkStartedAt,
    notificationTasks,
    freshContextDetachReason: FRESH_CONTEXT_DETACH_REASON,
    writeSystemEvents,
    dispatchQueuedSteer: dispatchWithReceiptEffect,
  });
  const { emitQueuedRunCancellation, isStaleQuestionWake, startNextQueuedRun } = makeQueuedRunStart(
    {
      projectionStore,
      idAllocator,
      providerAdapters,
      providerSwitchService,
      serverSettings,
      providerSessions,
      nextRunOrdinal,
      readCommandProjection: (threadId) => readCommandProjectionRecords(projectionStore, threadId),
      nextTurnItemOrdinal,
      writeSystemEvents,
      claimQueuedRun,
    },
  );
  const {
    offerDelegatedCompletionDelivery,
    offerDelegatedCompletionDeliveries,
    offerChildTaskDeliveries,
  } = makeDelegatedDeliveryOffers({ projectionStore, continuationRequests });
  const {
    planDelegatedCompletionDelivery,
    acceptDelegatedCompletionDelivery,
    dispatchDelegatedTaskCompletionDeliveryResolution,
    disposeDelegatedCompletionCohort,
    disposeAllDelegatedCompletionCohorts,
    finalizeDelegatedCompletionDelivery,
  } = makeCompletionCohort({
    projectionStore,
    idAllocator,
    writeSystemEvents,
    offerDelegatedCompletionDelivery,
    emitQueuedRunCancellation,
  });
  const { awaitsRestartContinuation, childAwaitsRestartContinuation, finalizeAppOwnedSubagent } =
    makeSubagentFinalization({
      projectionStore,
      idAllocator,
      effectOutbox,
      threadDispatch,
      writeSystemEvents,
      planDelegatedCompletionDelivery,
      offerDelegatedCompletionDelivery,
      dispatchWithReceiptEffect,
      dispatchWithReceipt,
    });

  const {
    stopReachedRun,
    stopRunForQueuedCommand,
    dispatchUserRunInterrupt,
    dispatchSubagentStop,
    dispatchThreadStop,
    dispatchInterruptUnresponsive,
    dispatchBackgroundWorkSettle,
  } = makeStopCommands({
    idAllocator,
    projectionStore,
    providerSessions,
    commandPolicy,
    disposeDelegatedCompletionCohort,
    writeAppOwnedTask: (input) => writeAppOwnedTask(idAllocator, input),
    awaitsRestartContinuation,
    dispatchQueuedRunCancel: (...args) => dispatchQueuedRunCancel(...args),
    closePendingLinkRequests: (input) => closePendingLinkRequests(input),
  });
  const { dispatchCheckpointRollback, dispatchCheckpointRollbackFail } =
    makeCheckpointRollbackCommands({
      idAllocator,
      projectionStore,
      providerAdapters,
      commandPolicy,
      taskFolderStore,
      projects,
      path,
      fileSystem,
    });

  const dispatchSteerIntoRun = makeSteerDispatch({
    idAllocator,
    providerSessions,
    providerAdapters,
    providerSwitchService,
    commandPolicy,
    contextHandoffService,
    runtimePolicy,
    nextTurnItemOrdinal,
    stopReachedRun,
    notificationTasks,
    readHandoffItems,
    providerSessionIdFor,
    acceptDelegatedCompletionDelivery,
  });
  const {
    releaseUserStopPause,
    dispatchQueueDisposition,
    dispatchQueuedMessagePromoteToSteer,
    dispatchQueuedRunCancel,
    dispatchRunOutputSubmit,
    dispatchQueuedRunEdit,
  } = makeQueueMutationCommands({
    projectionStore,
    idAllocator,
    queuedRunModelSelection,
    reconcileSteerClear,
    stopReachedRun,
    steerQueuedMessage: ({
      command,
      events,
      effects,
      projection,
      modelSelection,
      message: queuedMessage,
    }) =>
      dispatchSteerIntoRun({
        command,
        events,
        effects,
        projection,
        modelSelection,
        targetRunId: command.targetRunId,
        messageId: queuedMessage.id,
        text: queuedMessage.text,
        attachments: queuedMessage.attachments,
        ...(queuedMessage.context ? { context: queuedMessage.context } : {}),
        createdBy: queuedMessage.createdBy,
        creationSource: queuedMessage.creationSource,
        ...(queuedMessage.scheduledTaskId === undefined
          ? {}
          : { scheduledTaskId: queuedMessage.scheduledTaskId }),
        ...(queuedMessage.senderThreadId === undefined
          ? {}
          : { senderThreadId: queuedMessage.senderThreadId }),
        ...(queuedMessage.linkedSender === undefined
          ? {}
          : { linkedSender: queuedMessage.linkedSender }),
        ...(queuedMessage.idleCompaction === undefined
          ? {}
          : { idleCompaction: queuedMessage.idleCompaction }),
        forceRestart: false,
      }),
    disposeDelegatedCompletionCohort,
    emitQueuedRunCancellation,
  });
  const { dispatchMessage } = makeMessageDispatchCommands({
    idAllocator,
    projectionStore,
    providerAdapters,
    providerSessions,
    providerSwitchService,
    commandPolicy,
    contextHandoffService,
    runtimePolicy,
    dispatchSteerIntoRun,
    releaseUserStopPause,
    goalDriverFor,
    isLiveRun,
    isStaleQuestionWake,
    stopReachedRun,
    stopRunForQueuedCommand,
    delegatedCompletionWakeDetail,
    getProjectionWithPendingEvents,
    nextRunOrdinal,
    nextTurnItemOrdinal,
    sessionHasBackgroundWork,
    readHandoffItems,
    readInheritedItems,
    providerSessionIdFor,
    notificationTasks,
    wakeWorkStartedAt,
    freshContextDetachReason: FRESH_CONTEXT_DETACH_REASON,
  });
  const { planDelegatedTaskRequest, recordSubagentFollowup, dispatchDelegatedTaskWakePolicy } =
    makeDelegationRequestCommands({
      projectionStore,
      idAllocator,
      providerAdapters,
      stopReachedRun,
      dispatchMessage,
      planDelegatedCompletionDelivery,
    });
  const {
    dispatchRemoteDelegatedTaskRequest,
    dispatchRemoteDelegatedTaskComplete,
    dispatchRemoteDelegatedTaskStop,
  } = makeRemoteDelegationCommands({
    projectionStore,
    idAllocator,
    stopReachedRun,
    planDelegatedCompletionDelivery,
  });
  const { dispatchThreadLinkMutation } = makeThreadLinkCommands({
    projects,
    eventSink,
    idAllocator,
  });
  const { dispatchProviderSessionDetach, dispatchThreadMetadataMutation } =
    makeThreadMetadataCommands({
      projectionStore,
      idAllocator,
      providerAdapters,
      providerSessions,
      providerSwitchService,
    });
  const { dispatchThreadFork, dispatchThreadMergeBack, dispatchNotificationAccepted } =
    makeContextTransferCommands({
      workspaceIsHeld,
      projectionStore,
      idAllocator,
      threadForkService,
      contextHandoffService,
      acceptDelegatedCompletionDelivery,
    });
  const {
    dispatchCreatedThreadRecord,
    dispatchSecretRequestRecord,
    dispatchLinkRequestRecord,
    closePendingLinkRequests,
  } = makeRecordCommands({
    projectionStore,
    idAllocator,
    dispatchMessage,
  });
  const runtimeRequests = makeRuntimeRequestCommands({
    projectionStore,
    idAllocator,
    providerSessions,
    serverSettings,
    dispatchMessage,
    cancelQueuedRun: dispatchQueuedRunCancel,
    recordSubagentFollowup: (dispatchCommand, events) =>
      recordSubagentFollowup(dispatchCommand, events).pipe(mapDispatchError(dispatchCommand)),
  });
  const planRuntimeRequest = makeRuntimeRequestPlanner(runtimeRequests);
  const {
    dispatchPreparedRunProgress,
    dispatchPreparedRunRelease,
    dispatchPreparedRunFail,
    dispatchPreparedRunRetry,
  } = makePreparedRunCommands({ projectionStore, idAllocator, runtimePolicy });
  const { dispatchThreadVisit, dispatchThreadOrganizationMutation } =
    makeThreadOrganizationCommands({
      projectionStore,
      idAllocator,
      dispatchRuntimeRequestRespond: (...args) =>
        runtimeRequests.dispatchRuntimeRequestRespond(...args).pipe(Effect.asVoid),
      dispatchQueuedRunCancel,
      closePendingLinkRequests,
    });
  const {
    findThread,
    liveSideChatIds,
    dispatchThreadAutoSettle,
    dispatchThreadDelete,
    dispatchThreadArchiveCascade,
    dispatchThreadCreate,
    dispatchThreadProjectAdoptFolder,
    dispatchThreadMutation,
  } = makeThreadLifecycleCommands({
    projectionStore,
    projects,
    idAllocator,
    dispatchThreadLinkMutation,
    dispatchThreadOrganizationMutation,
    dispatchThreadMetadataMutation,
    closePendingLinkRequests,
    disposeAllDelegatedCompletionCohorts,
  });
  const planRunControl = makeRunControlPlanner({
    projectionStore,
    dispatchUserRunInterrupt,
    dispatchThreadStop,
    dispatchQueuedMessagePromoteToSteer,
    dispatchQueueDisposition,
    dispatchQueuedRunCancel,
    dispatchQueuedRunEdit,
  });
  const dispatchOnce = Effect.fn("orchestrationV2.dispatch.once")(function* (
    command: Exclude<
      OrchestrationV2ServerCommand,
      { type: "message.dispatch" | "delegated_task.request" }
    >,
    sideChatIds: ReadonlyArray<ThreadId>,
  ): Effect.fn.Return<CommandDispatchPlan, OrchestratorV2Error> {
    yield* Effect.annotateCurrentSpan(commandSpanAttributes(command));

    const dispatchContext = yield* createCommandDispatchContext();
    const { events, effects } = dispatchContext;
    let cancelUnsettledEffects: CancelUnsettledEffectsSpec | undefined;
    let updateDelegatedCompletionOnlyRunId: RunId | undefined;
    switch (command.type) {
      case "thread.create": {
        yield* dispatchThreadCreate(command, events);
        const initialMessage = threadCreateInitialMessage(command);
        if (initialMessage !== undefined) {
          cancelUnsettledEffects = yield* dispatchMessage(initialMessage, events, effects);
        }
        break;
      }
      case "thread.visit":
        yield* dispatchThreadVisit(command, events);
        break;
      case "thread.auto-settle":
        yield* dispatchThreadAutoSettle(command, events, effects);
        break;
      case "thread.delete":
        return yield* dispatchThreadDelete(command, sideChatIds);
      case "thread.archive":
      case "thread.unarchive":
        yield* dispatchThreadArchiveCascade(command, events, effects, sideChatIds);
        break;
      case "thread.settle":
      case "thread.unsettle":
      case "thread.snooze":
      case "thread.unsnooze":
      case "thread.auto-settle.set":
      case "thread.pin":
      case "thread.unpin":
      case "thread.pin.reorder":
      case "thread.active.reorder":
      case "thread.tag.set":
      case "thread.mark-unread":
      case "thread.pull-request.link":
      case "thread.pull-request.unlink":
      case "thread.pull-request-link.sync":
      case "thread.issue.link":
      case "thread.issue.unlink":
      case "thread.pull-request.sync":
      case "thread.title.regeneration.complete":
      case "thread.runtime-mode.set":
      case "thread.interaction-mode.set":
      case "thread.model-selection.set":
      case "provider.switch":
        yield* dispatchThreadMutation(command, events, effects);
        break;
      case "thread.metadata.update": {
        const continuation = metadataUpdateContinuation(command);
        if (continuation !== undefined)
          yield* refuseNativeSubagentMessage(projectionStore, command);
        yield* dispatchThreadMutation(command, events, effects);
        if (continuation !== undefined) {
          cancelUnsettledEffects = yield* dispatchMessage(continuation, events, effects);
          yield* recordSubagentFollowup(continuation, events).pipe(mapDispatchError(command));
        }
        break;
      }
      case "provider-session.detach":
        yield* dispatchProviderSessionDetach(command, events, effects);
        break;
      case "thread.project.adopt-folder":
        yield* dispatchThreadProjectAdoptFolder(command, events);
        break;
      case "notification.delivery.accept":
        updateDelegatedCompletionOnlyRunId = yield* dispatchNotificationAccepted(command, events);
        break;
      case "prepared-run.release":
        yield* dispatchPreparedRunRelease(command, events, effects);
        break;
      case "prepared-run.progress":
        yield* dispatchPreparedRunProgress(command, events);
        break;
      case "prepared-run.fail":
        yield* dispatchPreparedRunFail(command, events);
        break;
      case "prepared-run.retry":
        yield* dispatchPreparedRunRetry(command, events);
        break;
      case "subagent.stop":
        yield* dispatchSubagentStop(command, events, effects);
        break;
      case "run.output.submit":
        yield* dispatchRunOutputSubmit(command, events);
        break;
      case "checkpoint.rollback":
        yield* dispatchCheckpointRollback(command, events, effects);
        break;
      case "checkpoint.rollback.fail":
        yield* dispatchCheckpointRollbackFail(command, events);
        break;
      case "thread.background-work.settle":
        yield* dispatchBackgroundWorkSettle(command, events, effects);
        break;
      case "thread.interrupt.unresponsive":
        yield* dispatchInterruptUnresponsive(command, events);
        break;
      case "thread.fork":
        yield* dispatchThreadFork(command, events);
        break;
      case "thread.merge_back":
        yield* dispatchThreadMergeBack(command, events);
        break;
      case "delegated_task.remote.request":
        yield* dispatchRemoteDelegatedTaskRequest(command, events);
        break;
      case "delegated_task.remote.complete":
        yield* dispatchRemoteDelegatedTaskComplete(command, events);
        break;
      case "delegated_task.remote.stop":
        yield* dispatchRemoteDelegatedTaskStop(command, events);
        break;
      case "delegated_task.wake-policy":
        updateDelegatedCompletionOnlyRunId = yield* dispatchDelegatedTaskWakePolicy(
          command,
          events,
        );
        break;
      case "delegated_task.completion-delivery.acknowledge":
      case "delegated_task.completion-delivery.dispose":
        updateDelegatedCompletionOnlyRunId =
          yield* dispatchDelegatedTaskCompletionDeliveryResolution(command, events);
        break;
      case "thread.created.record":
        yield* dispatchCreatedThreadRecord(command, events);
        break;
      case "secret_request.record":
        yield* dispatchSecretRequestRecord(command, events);
        break;
      case "link_request.record":
        yield* dispatchLinkRequestRecord(command, events, effects);
        break;
      default:
        return yield* dispatchUnsupported(command);
    }
    return yield* finalizeCommandDispatchPlan(dispatchContext, {
      cancelUnsettledEffects,
      updateDelegatedCompletionOnlyRunId,
    });
  });

  const planMessage = makeMessagePlanner(
    projectionStore,
    dispatchThreadCreate,
    dispatchMessage,
    recordSubagentFollowup,
  );
  return {
    plan: (
      command: OrchestrationV2ServerCommand,
      opening: Parameters<typeof planMessage>[1],
      sideChatIds: ReadonlyArray<ThreadId>,
    ) =>
      command.type === "message.dispatch"
        ? planMessage(command, opening)
        : command.type === "delegated_task.request"
          ? planDelegatedTaskRequest(command)
          : isRunControlCommand(command)
            ? planRunControl(command)
            : isRuntimeRequestCommand(command)
              ? planRuntimeRequest(command)
              : dispatchOnce(command, sideChatIds),
    findThread,
    liveSideChatIds,
    startNextQueuedRun,
    requeueUnreadSteers,
    resumeQueuedRuns,
    retryContinuationStart,
    releaseUnattendedHolds,
    awaitsRestartContinuation,
    childAwaitsRestartContinuation,
    finalizeAppOwnedSubagent,
    finalizeDelegatedCompletionDelivery,
    offerDelegatedCompletionDelivery,
    offerDelegatedCompletionDeliveries,
    offerChildTaskDeliveries,
    stopReachedRun,
  };
}
