import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as Ref from "effect/Ref";
import type * as SqlClient from "effect/sql/SqlClient";

import type { ServerSettingsService } from "../../../../host/settings/serverSettings.ts";
import type { TaskFolderStore } from "../../../../workspace/files/fs/TaskFolderStore.ts";
import type { CommandPolicyV2 } from "../../policy/CommandPolicy.ts";
import type { ContextHandoffServiceV2 } from "../../continuity/ContextHandoffService.ts";
import type { ExecutionOutbox } from "../../../outbox/EffectOutbox.ts";
import type { ProjectStoreV2 } from "../../../../workspace/project/store/ProjectStore.ts";
import type {
  ProjectionRecordFilter,
  ProjectionStoreV2,
} from "../../projection/ProjectionStore.ts";
import type { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import type { ProviderSessionManagerV2 } from "../../sessions/ProviderSessionManager.ts";
import type { ProviderSwitchServiceV2 } from "../../sessions/ProviderSwitchService.ts";
import type { ExecutionPolicy } from "../../../binding/executionStart.ts";
import type { ThreadCommandExecutor } from "../../../kernel/ThreadCommandExecutor.ts";
import type { ThreadForkServiceV2 } from "../../continuity/ThreadForkService.ts";
import {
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
} from "../delegation/delegationRequests.ts";
import { makeRemoteDelegationCommands } from "../delegation/remoteDelegation.ts";
import {
  makeSubagentFinalization,
  type SubagentFinalizationDeps,
} from "../delegation/subagentFinalization.ts";
import { makeWritePlanner } from "../../../kernel/commandPlanning.ts";
import { mapDispatchError } from "../../../kernel/commandErrors.ts";
import { makeMessageDispatchCommands } from "../dispatch/messageDispatch.ts";
import { FRESH_CONTEXT_DETACH_REASON, makeQueuedRunContext } from "../queue/queuedRunContext.ts";
import { makeQueuedRunRecovery } from "../queue/queuedRunRecovery.ts";
import { queuedRunModelSelection } from "../../../kernel/queue/queueOrder.ts";
import { makeQueuedRunStart } from "../queue/queuedRunStart.ts";
import { makeSteerDispatch } from "../dispatch/steerDispatch.ts";
import { makePreparedRunCommands } from "../queue/preparedRuns.ts";
import { makeQueueMutationCommands } from "../queue/queueMutations.ts";
import { makeRecordCommands } from "../thread/recordCommands.ts";
import { makeRuntimeRequestCommands } from "../thread/runtimeRequests.ts";
import { makeCheckpointRollbackCommands } from "../stop/checkpointRollback.ts";
import { isLiveRun, makeStopCommands } from "../stop/threadStop.ts";
import { makeThreadLifecycleCommands } from "../thread/threadLifecycle.ts";
import {
  makeThreadMetadataCommands,
  sessionHasBackgroundWork as checkSessionHasBackgroundWork,
} from "../thread/threadMetadata.ts";
import { makeThreadOrganizationCommands } from "../thread/threadOrganization.ts";

export function makeCommandRouter({
  executionSql,
  workspaceIsHeld,
  commandPolicy,
  contextHandoffService,
  effectOutbox,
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
  readonly executionSql?: SqlClient.SqlClient;
  readonly workspaceIsHeld: ContextTransferCommandDeps["workspaceIsHeld"];
  readonly commandPolicy: CommandPolicyV2["Service"];
  readonly contextHandoffService: ContextHandoffServiceV2["Service"];
  readonly effectOutbox: ExecutionOutbox["Service"];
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
  readonly runtimePolicy: ExecutionPolicy["Service"];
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

  const queueRecovery = makeQueuedRunRecovery({
    projectionStore,
    effectOutbox,
    idAllocator,
    prepareQueuedRunContext,
    wakeWorkStartedAt,
    notificationTasks,
    freshContextDetachReason: FRESH_CONTEXT_DETACH_REASON,
    writeSystemEvents,
    dispatchQueuedSteer: dispatchWithReceiptEffect,
  });
  const { retryContinuationStart, requeueUnreadSteers, reconcileSteerClear } = queueRecovery;
  const { emitQueuedRunCancellation, isStaleQuestionWake, queue } = makeQueuedRunStart({
    projectionStore,
    idAllocator,
    providerAdapters,
    providerSwitchService,
    serverSettings,
    providerSessions,
    readCommandProjection: (threadId) => readCommandProjectionRecords(projectionStore, threadId),
    nextTurnItemOrdinal,
    writeSystemEvents,
    recovery: queueRecovery,
  });
  const {
    offerDelegatedCompletionDelivery,
    offerDelegatedCompletionDeliveries,
    offerChildTaskDeliveries,
  } = makeDelegatedDeliveryOffers({ projectionStore, continuationRequests });
  const completions = makeCompletionCohort({
    ...(executionSql === undefined ? {} : { executionSql }),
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
      planDelegatedCompletionDelivery: completions.planDelegatedCompletionDelivery,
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
    disposeDelegatedCompletionCohort: completions.disposeDelegatedCompletionCohort,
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
    commandPolicy,
    nextTurnItemOrdinal,
    stopReachedRun,
    notificationTasks,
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
      }),
    disposeDelegatedCompletionCohort: completions.disposeDelegatedCompletionCohort,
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
      planDelegatedCompletionDelivery: completions.planDelegatedCompletionDelivery,
    });
  const {
    dispatchRemoteDelegatedTaskRequest,
    dispatchRemoteDelegatedTaskComplete,
    dispatchRemoteDelegatedTaskStop,
  } = makeRemoteDelegationCommands({
    projectionStore,
    idAllocator,
    stopReachedRun,
    planDelegatedCompletionDelivery: completions.planDelegatedCompletionDelivery,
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
      acceptDelegatedCompletionDelivery: completions.acceptDelegatedCompletionDelivery,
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
  const {
    dispatchPreparedRunProgress,
    dispatchPreparedRunRelease,
    dispatchPreparedRunFail,
    dispatchPreparedRunRetry,
  } = makePreparedRunCommands({ projectionStore, idAllocator, runtimePolicy });
  const dispatchThreadAvailabilityMutation = makeThreadOrganizationCommands({
    projectionStore,
    idAllocator,
    dispatchRuntimeRequestRespond: (...args) =>
      runtimeRequests.dispatchRuntimeRequestRespond(...args).pipe(Effect.asVoid),
    dispatchQueuedRunCancel,
    closePendingLinkRequests,
  });
  const {
    findThread,
    dispatchThreadAutoSettle,
    dispatchThreadCreate,
    dispatchThreadProjectAdoptFolder,
    dispatchThreadMutation,
  } = makeThreadLifecycleCommands({
    projectionStore,
    projects,
    idAllocator,
    dispatchThreadAvailabilityMutation,
    dispatchThreadMetadataMutation,
  });
  const { plan, planRecord } = makeWritePlanner({
    checkRecipient: (command) => refuseNativeSubagentMessage(projectionStore, command),
    recordFollowup: (message, events, command) =>
      recordSubagentFollowup(message, events).pipe(mapDispatchError(command)),
    planDelegatedTaskRequest,
    dispatchThreadCreate,
    dispatchMessage,
    dispatchThreadMutation,
    dispatchUserRunInterrupt,
    dispatchThreadStop,
    dispatchRuntimeRequestRespond: runtimeRequests.dispatchRuntimeRequestRespond,
    dispatchNotificationAccepted,
    dispatchDelegatedTaskWakePolicy,
    resolveCompletion: completions.dispatchDelegatedTaskCompletionDeliveryResolution,
    mutations: {
      "secret_request.record": dispatchSecretRequestRecord,
      "link_request.record": dispatchLinkRequestRecord,
      "delegated_task.remote.request": dispatchRemoteDelegatedTaskRequest,
      "delegated_task.remote.complete": dispatchRemoteDelegatedTaskComplete,
      "delegated_task.remote.stop": dispatchRemoteDelegatedTaskStop,
      "queued-message.promote-to-steer": dispatchQueuedMessagePromoteToSteer,
      "queue.reconcile-steer-clear": dispatchQueueDisposition,
      "queued-run.start": dispatchQueueDisposition,
      "queue.resume": dispatchQueueDisposition,
      "queue.clear": dispatchQueueDisposition,
      "queued-run.cancel": (command, events) => dispatchQueuedRunCancel(command, events),
      "queued-run.edit": dispatchQueuedRunEdit,
      "thread.user-input.dismiss": runtimeRequests.dispatchThreadUserInputDismiss,
      "runtime-request.delivery.fail": runtimeRequests.dispatchRuntimeRequestDeliveryFail,
      "thread.auto-settle": dispatchThreadAutoSettle,
      "thread.settle": dispatchThreadMutation,
      "thread.unsettle": dispatchThreadMutation,
      "thread.snooze": dispatchThreadMutation,
      "thread.unsnooze": dispatchThreadMutation,
      "thread.auto-settle.set": dispatchThreadMutation,
      "thread.runtime-mode.set": dispatchThreadMutation,
      "thread.interaction-mode.set": dispatchThreadMutation,
      "thread.model-selection.set": dispatchThreadMutation,
      "provider.switch": dispatchThreadMutation,
      "provider-session.detach": dispatchProviderSessionDetach,
      "thread.project.adopt-folder": dispatchThreadProjectAdoptFolder,
      "prepared-run.release": dispatchPreparedRunRelease,
      "prepared-run.progress": dispatchPreparedRunProgress,
      "prepared-run.fail": dispatchPreparedRunFail,
      "prepared-run.retry": dispatchPreparedRunRetry,
      "subagent.stop": dispatchSubagentStop,
      "run.output.submit": dispatchRunOutputSubmit,
      "checkpoint.rollback": dispatchCheckpointRollback,
      "checkpoint.rollback.fail": dispatchCheckpointRollbackFail,
      "thread.background-work.settle": dispatchBackgroundWorkSettle,
      "thread.interrupt.unresponsive": dispatchInterruptUnresponsive,
      "thread.fork": dispatchThreadFork,
      "thread.merge_back": dispatchThreadMergeBack,
      "thread.created.record": dispatchCreatedThreadRecord,
    },
  });

  return {
    planRecord,
    retentionParticipants: {
      closePendingLinkRequests,
      disposeAllDelegatedCompletionCohorts: completions.disposeAllDelegatedCompletionCohorts,
    },
    plan,
    findThread,
    queue,
    requeueUnreadSteers,
    retryContinuationStart,
    childAwaitsRestartContinuation,
    finalizeAppOwnedSubagent,
    finalizeDelegatedCompletionDelivery: completions.finalizeDelegatedCompletionDelivery,
    reserveWorkerCompletions: completions.reserveWorkerCompletions,
    offerDelegatedCompletionDelivery,
    offerDelegatedCompletionDeliveries,
    offerChildTaskDeliveries,
    stopReachedRun,
  };
}
