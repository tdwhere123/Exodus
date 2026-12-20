import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as CommandReceiptStore from "../../kernel/CommandReceiptStore.ts";
import {
  InternalCommandWrites,
  DelegatedTaskRequests,
  RemoteTaskWrites,
  AccessRequestWrites,
} from "../commands/router/commandWrites.ts";
import { DelegationRecovery } from "../../recovery/DelegationRecovery.ts";
import { ThreadRetentionWrites } from "../commands/thread/retention/ThreadRetention.ts";
import { ThreadOrganizationWrites } from "../commands/thread/threadOrganization.ts";
import { EventSinkV2 } from "../commit/EventSink.ts";
import { ExecutionOutbox } from "../../outbox/EffectOutbox.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import { ThreadWorktreeRestore } from "../../../workspace/files/leases/restoreMissingWorktree.ts";
import { mapProjectionError, shellProjectionError } from "../../kernel/commandErrors.ts";
import * as ProjectionStore from "../projection/ProjectionStore.ts";
import type { ThreadManagementServiceShape } from "./management/threadManagementTypes.ts";
import { makeThreadQueries } from "./management/ThreadQueryService.ts";
import { makeThreadDispatch } from "./management/threadDispatch.ts";
import { makeThreadMessageCommands } from "./management/threadMessageCommands.ts";
import { makeThreadCommandWaiter } from "./management/ThreadCommandWaiter.ts";
import { makeStopDelegatedTasks, makeStopThread } from "./management/threadBackgroundTasks.ts";
import { withDelegatedTaskWakePolicy } from "./management/threadDelegation.ts";
export {
  type ThreadManagementSendMode,
  type ThreadManagementProvenance,
  withCreationProvenance,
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
  ThreadManagementSiblingCreateError,
  ThreadManagementError,
  type ThreadManagementServiceShape,
} from "./management/threadManagementTypes.ts";
export {
  ACTIVE_RUN_STATUSES,
  latestRun,
  latestActiveRun,
} from "./management/threadManagementProjection.ts";

export class ThreadManagementService extends Context.Service<
  ThreadManagementService,
  ThreadManagementServiceShape
>()("@exodus/server/execution/engine/threads/ThreadManagementService") {}

const make = Effect.gen(function* () {
  const writeCommand = yield* InternalCommandWrites;
  const delegateTask = yield* DelegatedTaskRequests;
  const mutateRemoteTask = yield* RemoteTaskWrites;
  const recordAccessRequest = yield* AccessRequestWrites;
  const recovery = yield* DelegationRecovery;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSinkV2;
  const outbox = yield* ExecutionOutbox;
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
  const layerScope = yield* Effect.scope;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const receipts = yield* CommandReceiptStore.CommandReceipts;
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
    delegatedTaskResultPending: recovery.delegatedTaskResultPending,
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
  } = makeThreadDispatch({
    writeCommand,
    delegateTask,
    getThreadRecords,
    receipts,
    serverSettings,
  });
  const { sendToThread, submitRunOutput } = makeThreadMessageCommands({
    getThreadRecords,
    getProjectThreadRecords,
    hasReceipt,
    dispatch,
    writeCommand,
    receipts,
    worktreeRestore,
  });
  const { waitForThread, settleAfterRun, settleThread, interruptThread } = makeThreadCommandWaiter({
    getThreadRecords,
    getThreadShell,
    getProjectThreadRecords,
    dispatch,
    writeCommand,
    delegatedTaskResultPending: recovery.delegatedTaskResultPending,
    eventSink,
    outbox,
    layerScope,
  });
  const stopDelegatedTasks = makeStopDelegatedTasks({
    dispatch,
    getThreadRecords,
    mutateRemoteTask,
  });
  const stopThread = makeStopThread({ dispatch, stopDelegatedTasks });
  const waitForDelegatedTask = withDelegatedTaskWakePolicy(
    { dispatch, orchestrator: { getThreadRecords } },
    waitDelegatedQuery,
  );
  return ThreadManagementService.of({
    dispatch,
    mutateRemoteTask,
    writeThreadOrganization,
    writeThreadRetention,
    recordAccessRequest,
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
    recoverDelegatedTask: recovery.recoverDelegatedTask,
    delegatedTaskResultPending: recovery.delegatedTaskResultPending,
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
  | InternalCommandWrites
  | DelegatedTaskRequests
  | RemoteTaskWrites
  | AccessRequestWrites
  | DelegationRecovery
  | ThreadOrganizationWrites
  | ThreadRetentionWrites
  | ProjectionStore.ProjectionStoreV2
  | EventSinkV2
  | ExecutionOutbox
  | ServerSettings.ServerSettingsService
  | CommandReceiptStore.CommandReceipts
> = Layer.effect(ThreadManagementService, make);

export const layer = layerWithWorktreeRestore.pipe(Layer.provide(layerThreadWorktreeRestoreNoop));
