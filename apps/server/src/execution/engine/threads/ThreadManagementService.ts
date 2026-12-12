import { AgentScope } from "@exodus/shared/AgentScope";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as CommandReceiptStore from "../journal/CommandReceiptStore.ts";
import * as Orchestrator from "../commands/router/Orchestrator.ts";
import * as ProviderSessionManager from "../sessions/ProviderSessionManager.ts";
import * as ThreadCommandExecutor from "../commit/ThreadCommandExecutor.ts";
import { EventSinkV2 } from "../commit/EventSink.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import { ThreadWorktreeRestore } from "../../../workspace/files/leases/restoreMissingWorktree.ts";
import { mapProjectionError } from "../commands/router/errors.ts";
import * as ProjectionStore from "../projection/ProjectionStore.ts";
import type { ThreadManagementServiceShape } from "./management/threadManagementTypes.ts";
import { makeThreadQueries } from "./management/ThreadQueryService.ts";
import { makeThreadDispatch } from "./management/threadDispatch.ts";
import { makeThreadMessageCommands } from "./management/threadMessageCommands.ts";
import { makeThreadCommandWaiter } from "./management/ThreadCommandWaiter.ts";
import { makeThreadBackgroundTasks, makeStopThread } from "./management/threadBackgroundTasks.ts";
import {
  makeThreadDelegation,
  ThreadManagementDelegatedTaskError,
} from "./management/threadDelegation.ts";
export {
  type ThreadManagementSendMode,
  type ThreadManagementProvenance,
  withCreationProvenance,
  type ThreadManagementTerminalRunStatus,
  type ThreadManagementSendInput,
  type ThreadManagementSendResult,
  type ThreadManagementWaitInput,
  type ThreadManagementWaitResult,
  type ThreadManagementInterruptInput,
  type ThreadManagementInterruptResult,
  ThreadManagementThreadNotFoundError,
  ThreadManagementRunNotFoundError,
  ThreadManagementThreadArchivedError,
  ThreadManagementNoSteerableRunError,
  ThreadManagementRunOutputRejectedError,
  ThreadManagementThreadNotInterruptibleError,
  ThreadManagementProjectionLoadError,
  ThreadManagementProjectThreadsListError,
  ThreadManagementDurableRunProjectionError,
  ThreadManagementWorktreeRestoreError,
  ThreadManagementProviderInstanceDisabledError,
  ThreadManagementBackgroundWaitError,
  ThreadManagementSiblingCreateError,
  ThreadManagementError,
  type ThreadManagementServiceShape,
} from "./management/threadManagementTypes.ts";
export {
  ACTIVE_RUN_STATUSES,
  isTerminalRunStatus,
  latestRun,
  latestActiveRun,
} from "./management/threadManagementProjection.ts";
export { ThreadManagementDelegatedTaskError };

export class ThreadManagementService extends Context.Service<
  ThreadManagementService,
  ThreadManagementServiceShape
>()("@exodus/server/execution/engine/threads/ThreadManagementService") {}

const make = Effect.gen(function* () {
  const threadDispatch = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSinkV2;
  const getRunCount: ThreadManagementServiceShape["getRunCount"] = (threadId) =>
    projections.getRunCount(threadId).pipe(mapProjectionError(threadId));
  const listAppOwnedChildThreadIds: ThreadManagementServiceShape["listAppOwnedChildThreadIds"] = (
    threadId,
  ) => projections.listAppOwnedChildThreadIds(threadId).pipe(mapProjectionError(threadId));
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const layerScope = yield* Effect.scope;
  const agentScope = yield* AgentScope;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const worktreeRestore = yield* ThreadWorktreeRestore;
  const {
    getProjectThreadRecords,
    listProjectThreads,
    listProjectThreadPage,
    getReadableThread,
    getTimelineMessages,
    workerRuntimeRequestSourceIds,
    loadDelegatedTaskView,
    waitForDelegatedTask: waitDelegatedQuery,
  } = makeThreadQueries({ orchestrator, projections, getRunCount, eventSink });
  const {
    assertProviderInstanceEnabled,
    isProviderInstanceEnabledForProject,
    hasReceipt,
    dispatch,
    requestDelegatedTask,
    createSiblingThread,
  } = makeThreadDispatch({ orchestrator, receipts, serverSettings });
  const { sendToThread, submitRunOutput } = makeThreadMessageCommands({
    getProjectThreadRecords,
    hasReceipt,
    dispatch,
    orchestrator,
    receipts,
    worktreeRestore,
  });
  const { waitForThread, settleAfterRun, settleThread, interruptThread, forceStopThread } =
    makeThreadCommandWaiter({
      getProjectThreadRecords,
      dispatch,
      orchestrator,
      eventSink,
      threadDispatch,
      layerScope,
      agentScope,
      sessions,
    });
  const { awaitBackgroundTasks, stopDelegatedTasks } = makeThreadBackgroundTasks({
    dispatch,
    orchestrator,
    sessions,
  });
  const stopThread = makeStopThread({ dispatch, stopDelegatedTasks });
  const { cancelAppOwnedDelegatedTask, waitForDelegatedTask } = makeThreadDelegation({
    dispatch,
    orchestrator: {
      getThreadRecords: orchestrator.getThreadRecords,
      getThreadShell: orchestrator.getThreadShell,
      listAppOwnedChildThreadIds,
      cancelDelegatedTask: orchestrator.cancelDelegatedTask,
    },
    loadDelegatedTaskView,
    waitForDelegatedTask: waitDelegatedQuery,
  });
  return ThreadManagementService.of({
    dispatch,
    mutateRemoteTask: orchestrator.mutateRemoteTask,
    dispatchBindingControl: orchestrator.dispatchBindingControl,
    dispatchRuntimeRequest: orchestrator.dispatchRuntimeRequest,
    getRunCount,
    getThreadRecords: orchestrator.getThreadRecords,
    getThreadProjection: orchestrator.getThreadProjection,
    getProjectThreadRecords,
    getShellSnapshot: orchestrator.getShellSnapshot,
    listActiveShellIndex: orchestrator.listActiveShellIndex,
    getThreadShell: orchestrator.getThreadShell,
    listAppOwnedChildThreadIds,
    listProjectThreads,
    listProjectThreadPage,
    getReadableThread,
    getTimelineMessages,
    workerRuntimeRequestSourceIds,
    loadDelegatedTaskView,
    waitForDelegatedTask,
    requestDelegatedTask,
    cancelAppOwnedDelegatedTask,
    createSiblingThread,
    stopThread,
    sendToThread,
    submitRunOutput,
    assertProviderInstanceEnabled,
    isProviderInstanceEnabledForProject,
    hasReceipt,
    waitForThread,
    settleAfterRun,
    settleThread,
    interruptThread,
    stopDelegatedTasks,
    forceStopThread,
    awaitBackgroundTasks,
    recoverDelegatedTask: orchestrator.recoverDelegatedTask,
    cancelDelegatedTask: orchestrator.cancelDelegatedTask,
    delegatedTaskResultPending: orchestrator.delegatedTaskResultPending,
    streamDomainEvents: orchestrator.streamDomainEvents,
  });
});

const layerThreadWorktreeRestoreNoop = Layer.succeed(ThreadWorktreeRestore, {
  restore: Effect.fn("ThreadWorktreeRestore.restore")(function () {
    return Effect.void;
  }),
});

export const layerWithWorktreeRestore: Layer.Layer<
  ThreadManagementService,
  never,
  | ThreadWorktreeRestore
  | Orchestrator.OrchestratorV2
  | ProviderSessionManager.ProviderSessionManagerV2
  | ProjectionStore.ProjectionStoreV2
  | EventSinkV2
  | ServerSettings.ServerSettingsService
  | CommandReceiptStore.CommandReceiptStoreV2
> = Layer.effect(ThreadManagementService, make).pipe(Layer.provide(ThreadCommandExecutor.layer));

export const layer = layerWithWorktreeRestore.pipe(Layer.provide(layerThreadWorktreeRestoreNoop));
