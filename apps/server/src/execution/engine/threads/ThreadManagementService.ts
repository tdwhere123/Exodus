import { AgentScope } from "@exodus/shared/AgentScope";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as CommandReceiptStore from "../journal/CommandReceiptStore.ts";
import * as Orchestrator from "../commands/router/Orchestrator.ts";
import * as ProviderSessionManager from "../sessions/ProviderSessionManager.ts";
import * as ThreadCommandExecutor from "../commit/ThreadCommandExecutor.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import { ThreadWorktreeRestore } from "../../../workspace/files/leases/restoreMissingWorktree.ts";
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
  ThreadTranscriptTooLargeError,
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
  listedShellStatus,
  isHumanRuntimeRequestItem,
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
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const layerScope = yield* Effect.scope;
  const agentScope = yield* AgentScope;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const worktreeRestore = yield* ThreadWorktreeRestore;
  const {
    getThreadTranscript,
    getProjectThreadRecords,
    listProjectThreads,
    getTurnItem,
    listProjectThreadPage,
    getReadableThread,
    getTimelineMessages,
    workerRuntimeRequestSourceIds,
    loadDelegatedTaskView,
    waitForDelegatedTask: waitDelegatedQuery,
  } = yield* makeThreadQueries({ orchestrator });
  const {
    assertProviderInstanceEnabled,
    isProviderInstanceEnabledForProject,
    hasReceipt,
    dispatch,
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
  const { requestDelegatedTask, cancelAppOwnedDelegatedTask, waitForDelegatedTask } =
    makeThreadDelegation({
      dispatch,
      orchestrator,
      loadDelegatedTaskView,
      waitForDelegatedTask: waitDelegatedQuery,
    });
  return ThreadManagementService.of({
    searchThreadStream: orchestrator.searchThreadStream,
    searchThread: orchestrator.searchThread,
    dispatch,
    getThreadHistoryPage: orchestrator.getThreadHistoryPage,
    getTimelinePage: orchestrator.getTimelinePage,
    getMessageCount: orchestrator.getMessageCount,
    getRunCount: orchestrator.getRunCount,
    getMessagesById: orchestrator.getMessagesById,
    getTurnItem,
    getThreadRecords: orchestrator.getThreadRecords,
    getThreadProjection: orchestrator.getThreadProjection,
    getCheckpointContext: orchestrator.getCheckpointContext,
    getThreadSnapshot: orchestrator.getThreadSnapshot,
    getThreadTranscript,
    getThreadSnapshotWindow: orchestrator.getThreadSnapshotWindow,
    getProjectThreadRecords,
    getAgentAwarenessSnapshot: orchestrator.getAgentAwarenessSnapshot,
    getShellSnapshot: orchestrator.getShellSnapshot,
    listActiveSubagentThreadIds: orchestrator.listActiveSubagentThreadIds,
    countThreads: orchestrator.countThreads,
    listActiveShellIndex: orchestrator.listActiveShellIndex,
    listOlderSettledThreads: orchestrator.listOlderSettledThreads,
    readShellSnapshot: orchestrator.readShellSnapshot,
    getThreadShell: orchestrator.getThreadShell,
    findThreadLineage: orchestrator.findThreadLineage,
    listAppOwnedChildThreadIds: orchestrator.listAppOwnedChildThreadIds,
    getThreadTitles: orchestrator.getThreadTitles,
    getThreadLinkMetadata: orchestrator.getThreadLinkMetadata,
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
    getThreadEventSequence: orchestrator.getThreadEventSequence,
    recoverDelegatedTask: orchestrator.recoverDelegatedTask,
    cancelDelegatedTask: orchestrator.cancelDelegatedTask,
    delegatedTaskResultPending: orchestrator.delegatedTaskResultPending,
    streamStoredEvents: orchestrator.streamStoredEvents,
    streamStoredEventsFrom: orchestrator.streamStoredEventsFrom,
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
  | ServerSettings.ServerSettingsService
  | CommandReceiptStore.CommandReceiptStoreV2
> = Layer.effect(ThreadManagementService, make).pipe(Layer.provide(ThreadCommandExecutor.layer));

export const layer = layerWithWorktreeRestore.pipe(Layer.provide(layerThreadWorktreeRestoreNoop));
