import { AgentScope } from "@exodus/shared/AgentScope";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as CommandReceiptStore from "../journal/CommandReceiptStore.ts";
import * as Orchestrator from "../commands/router/Orchestrator.ts";
import * as ProviderSessionManager from "../sessions/ProviderSessionManager.ts";
import * as ThreadCommandExecutor from "../../kernel/ThreadCommandExecutor.ts";
import { ThreadRetentionWrites } from "../commands/thread/retention/ThreadRetention.ts";
import { ThreadOrganizationWrites } from "../commands/thread/threadOrganization.ts";
import { EventSinkV2 } from "../commit/EventSink.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import { ThreadWorktreeRestore } from "../../../workspace/files/leases/restoreMissingWorktree.ts";
import { mapProjectionError, shellProjectionError } from "../commands/router/errors.ts";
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
  const getThreadRecords: ThreadManagementServiceShape["getThreadRecords"] = (
    threadId,
    fields,
    filter,
  ) => projections.getThreadRecords(threadId, fields, filter).pipe(mapProjectionError(threadId));
  const getThreadShell: ThreadManagementServiceShape["getThreadShell"] = (threadId, options) =>
    projections.getThreadShell(threadId, options).pipe(mapProjectionError(threadId));
  const getShellSnapshot: ThreadManagementServiceShape["getShellSnapshot"] = (options) =>
    projections.getShellSnapshot(options).pipe(Effect.mapError(shellProjectionError));
  const listActiveShellIndex: ThreadManagementServiceShape["listActiveShellIndex"] = () =>
    projections.listActiveShellIndex().pipe(Effect.mapError(shellProjectionError));
  const writeThreadOrganization = yield* ThreadOrganizationWrites;
  const writeThreadRetention = yield* ThreadRetentionWrites;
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
  } = makeThreadQueries({
    getThreadRecords,
    getThreadShell,
    getShellSnapshot,
    listActiveShellIndex,
    getRunCount,
    delegatedTaskResultPending: orchestrator.delegatedTaskResultPending,
    projections,
    eventSink,
  });
  const {
    assertProviderInstanceEnabled,
    isProviderInstanceEnabledForProject,
    hasReceipt,
    dispatch,
    requestDelegatedTask,
    createSiblingThread,
  } = makeThreadDispatch({ orchestrator, getThreadRecords, receipts, serverSettings });
  const { sendToThread, submitRunOutput } = makeThreadMessageCommands({
    getThreadRecords,
    getProjectThreadRecords,
    hasReceipt,
    dispatch,
    orchestrator,
    receipts,
    worktreeRestore,
  });
  const { waitForThread, settleAfterRun, settleThread, interruptThread, forceStopThread } =
    makeThreadCommandWaiter({
      getThreadRecords,
      getThreadShell,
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
    getThreadRecords,
    mutateRemoteTask: orchestrator.mutateRemoteTask,
    sessions,
  });
  const stopThread = makeStopThread({ dispatch, stopDelegatedTasks });
  const { cancelAppOwnedDelegatedTask, waitForDelegatedTask } = makeThreadDelegation({
    dispatch,
    orchestrator: {
      getThreadRecords,
      getThreadShell,
      listAppOwnedChildThreadIds,
      cancelDelegatedTask: orchestrator.cancelDelegatedTask,
    },
    loadDelegatedTaskView,
    waitForDelegatedTask: waitDelegatedQuery,
  });
  return ThreadManagementService.of({
    dispatch,
    mutateRemoteTask: orchestrator.mutateRemoteTask,
    writeThreadOrganization,
    writeThreadRetention,
    recordAccessRequest: orchestrator.recordAccessRequest,
    dispatchBindingControl: orchestrator.dispatchBindingControl,
    dispatchRuntimeRequest: orchestrator.dispatchRuntimeRequest,
    getRunCount,
    getThreadRecords,
    getThreadProjection: Effect.fn("ThreadManagementService.getThreadProjection")((threadId) =>
      projections.getThreadProjection(threadId).pipe(mapProjectionError(threadId)),
    ),
    getProjectThreadRecords,
    getShellSnapshot,
    listActiveShellIndex,
    getThreadShell,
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
  | ThreadOrganizationWrites
  | ThreadRetentionWrites
  | ProviderSessionManager.ProviderSessionManagerV2
  | ProjectionStore.ProjectionStoreV2
  | EventSinkV2
  | ServerSettings.ServerSettingsService
  | CommandReceiptStore.CommandReceiptStoreV2
> = Layer.effect(ThreadManagementService, make).pipe(Layer.provide(ThreadCommandExecutor.layer));

export const layer = layerWithWorktreeRestore.pipe(Layer.provide(layerThreadWorktreeRestoreNoop));
