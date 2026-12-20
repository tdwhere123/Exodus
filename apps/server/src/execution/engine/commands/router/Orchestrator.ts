import {
  InternalCommandWrites,
  DelegatedTaskRequests,
  RemoteTaskWrites,
  AccessRequestWrites,
  QueueRecoveryWrites,
  type WriteOwner,
} from "../../../kernel/writeAuthority.ts";
import type { CommandJournal } from "../../../kernel/commandJournal.ts";
import type { BindingExecution, WorkOriginNoticeWrites } from "../../../kernel/BindingExecution.ts";
import { executeCommand, makeCommandWriter } from "../../../kernel/commandWrite.ts";
import { makeAcceptedQueueStart } from "../../../kernel/queue/queueReceipts.ts";
import { CommandId, type ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ServerCommand,
} from "@exodus/contracts/execution";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@exodus/provider-core/server/ProviderContinuationRequests";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Ref from "effect/Ref";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as SourceAuthorization from "../../../../access/disclosure/SourceAuthorization.ts";
import {
  prepareExecutionDispatch,
  provideDispatchContext,
} from "../../../binding/executionDispatch.ts";
import { OrdinaryMainReturn } from "../../../binding/DispatchEffect.ts";
import {
  BindingSend,
  bindingPorts,
  prepareBindingOpen,
  type OpenThread,
} from "../dispatch/bindingSend.ts";
import {
  IdleCompactionSink,
  makeCompactOnReturn,
} from "../../sessions/IdleCompactionMaintenance.ts";
import { withCommandMetrics } from "../../../../platform/observability/Metrics.ts";
import * as ServerSettings from "../../../../host/settings/serverSettings.ts";
import * as TaskFolderStore from "../../../../workspace/files/fs/TaskFolderStore.ts";
import { CommandPolicyV2 } from "../../policy/CommandPolicy.ts";
import { hasUserStopHold } from "../../../kernel/queue/queuePolicy.ts";
import { CommandReceipts } from "../../../kernel/CommandReceiptStore.ts";
import { ContextHandoffServiceV2 } from "../../continuity/ContextHandoffService.ts";
import * as EffectOutbox from "../../../outbox/EffectOutbox.ts";
import type { PendingExecutionEffect } from "../../../outbox/EffectOutbox.ts";
import { EventSinkV2 } from "../../commit/EventSink.ts";
import * as ProjectStore from "../../../../workspace/project/store/ProjectStore.ts";
import {
  type ProjectionRecordFilter,
  ProjectionStoreV2,
} from "../../projection/ProjectionStore.ts";
import { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import { ProviderSessionManagerV2 } from "../../sessions/ProviderSessionManager.ts";
import { ProviderSwitchServiceV2 } from "../../sessions/ProviderSwitchService.ts";
import { ExecutionPolicy } from "../../../binding/executionStart.ts";
import * as WorktreeSetupTracker from "../../../../workspace/project/worktrees/WorktreeSetupTracker.ts";
import * as ThreadCommandExecutor from "../../../kernel/ThreadCommandExecutor.ts";
import { ThreadForkServiceV2 } from "../../continuity/ThreadForkService.ts";
import {
  getProjectionWithPendingCommandEvents,
  nextTurnItemOrdinalForProjection,
  readCommandProjectionRecords,
} from "./context.ts";
import { makeContextTransferCommands } from "../thread/contextTransfer.ts";
import {
  delegatedCompletionWakeDetail,
  makeCompletionCohort,
  type WriteSystemEvents,
} from "../delegation/completionCohort.ts";
import {
  appOwnedSubagentParentThreadId,
  makeDelegatedDeliveryOffers,
  makeDelegationRequestCommands,
  refuseNativeSubagentMessage,
} from "../delegation/delegationRequests.ts";
import { makeRemoteDelegationCommands } from "../delegation/remoteDelegation.ts";
import {
  makeSubagentFinalization,
  type SubagentFinalizationDeps,
} from "../delegation/subagentFinalization.ts";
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
import {
  commandThreadId,
  DispatchModeLimit,
  DispatchTargetProject,
  refuseAboveDispatchModeLimit,
} from "../../../kernel/commandScope.ts";
import { ThreadLinkWrites } from "../thread/threadLinks.ts";
import { ThreadOrganizationWrites } from "../thread/threadOrganization.ts";
import { ThreadTitleWrites } from "../title/threadTitle.ts";
import { ThreadRetentionWrites } from "../thread/retention/ThreadRetention.ts";
import { withThreadWrites, type ThreadWritePlan } from "./threadWritePorts.ts";
import { DelegationRecovery } from "../../../recovery/DelegationRecovery.ts";
import { makeDelegationRecovery } from "../delegation/delegationRecovery.ts";
import {
  makeWritePlanner,
  commandSpanAttributes,
  type CommandDispatchPlan,
} from "../../../kernel/commandPlan.ts";
import type { OrchestratorV2DispatchResult } from "../../../kernel/writeAuthority.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  type OrchestratorV2Error,
} from "../../../kernel/commandErrors.ts";
import { makeChildSettlement } from "../delegation/childSettlement.ts";
import { startBindingQueueLifecycle } from "../../../kernel/queue/bindingQueueLifecycle.ts";

const createSystemEventWriter = (
  idAllocator: IdAllocator.IdAllocatorV2["Service"],
  eventSink: EventSinkV2["Service"],
) => {
  const makeSystemEvent =
    /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
    Effect.fnUntraced(function* <Event extends OrchestrationV2DomainEvent>(
      event: Omit<Event, "id">,
    ) {
      const eventId = yield* idAllocator.allocate.event({ threadId: event.threadId });
      return { ...event, id: eventId } as Event;
    });

  const writeSystemEvents =
    /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
    Effect.fnUntraced(function* (
      events: ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">>,
      effects: ReadonlyArray<PendingExecutionEffect> = [],
      options: { readonly updateDelegatedCompletionOnly?: boolean } = {},
    ) {
      const withIds = yield* Effect.forEach(events, (event) => makeSystemEvent(event));
      yield* eventSink.writeWithEffects({ events: withIds, effects, ...options });
    });

  return writeSystemEvents;
};

const checkDispatchProject = Effect.fnUntraced(function* (
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThread">,
  command: OrchestrationV2ServerCommand,
) {
  if (command.type !== "message.dispatch") return;
  const targetProject = yield* DispatchTargetProject;
  if (targetProject === undefined) return;
  const thread = yield* projectionStore.getThread(command.threadId).pipe(mapDispatchError(command));
  if (targetProject !== thread.projectId) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: "The destination thread belongs to a different project.",
    });
  }
});

const prepareTarget = Effect.fn("Execution.prepareTarget")(function* (
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadShell" | "findThread">,
  settings: ServerSettings.ServerSettingsService["Service"],
  command: OrchestrationV2ServerCommand,
  bindingOpen?: OpenThread | null,
) {
  const opening = yield* prepareBindingOpen(projectionStore, settings, command, bindingOpen);
  // Recheck under the lock because the user may have raised modes since sender preflight.
  if ((yield* DispatchModeLimit) === undefined) return opening;
  const threadId = commandThreadId(command);
  const modes =
    opening ?? (yield* projectionStore.getThreadShell(threadId).pipe(mapProjectionError(threadId)));
  if (modes !== null) yield* refuseAboveDispatchModeLimit(command, threadId, modes);
  return opening;
});

const makeRunLifecycle = Effect.fn("Execution.runLifecycle")(function* ({
  dispatchWithReceipt,
  dispatchWithReceiptEffect,
  writeSystemEvents,
}: {
  readonly dispatchWithReceipt: SubagentFinalizationDeps["dispatchWithReceipt"];
  readonly dispatchWithReceiptEffect: SubagentFinalizationDeps["dispatchWithReceiptEffect"];
  readonly writeSystemEvents: WriteSystemEvents;
}) {
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projectionStore = yield* ProjectionStoreV2;
  const commandPolicy = yield* CommandPolicyV2;
  const contextHandoffService = yield* ContextHandoffServiceV2;
  const providerAdapters = yield* ProviderAdapterRegistryV2;
  const runtimePolicy = yield* ExecutionPolicy;
  const effectOutbox = yield* EffectOutbox.ExecutionOutbox;
  const providerSwitchService = yield* ProviderSwitchServiceV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const providerSessions = yield* ProviderSessionManagerV2;
  const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
  const threadDispatch = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const executionSql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  const context = makeQueuedRunContext({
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

  const queueRecovery = makeQueuedRunRecovery({
    projectionStore,
    effectOutbox,
    idAllocator,
    prepareQueuedRunContext: context.prepareQueuedRunContext,
    wakeWorkStartedAt: context.wakeWorkStartedAt,
    notificationTasks: context.notificationTasks,
    freshContextDetachReason: FRESH_CONTEXT_DETACH_REASON,
    writeSystemEvents,
    dispatchQueuedSteer: dispatchWithReceiptEffect,
  });
  const start = makeQueuedRunStart({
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
  const offers = makeDelegatedDeliveryOffers({ projectionStore, continuationRequests });
  const completions = makeCompletionCohort({
    ...(executionSql === undefined ? {} : { executionSql }),
    projectionStore,
    idAllocator,
    writeSystemEvents,
    offerDelegatedCompletionDelivery: offers.offerDelegatedCompletionDelivery,
    emitQueuedRunCancellation: start.emitQueuedRunCancellation,
  });
  const settlement = makeSubagentFinalization({
    projectionStore,
    idAllocator,
    effectOutbox,
    threadDispatch,
    writeSystemEvents,
    planDelegatedCompletionDelivery: completions.planDelegatedCompletionDelivery,
    offerDelegatedCompletionDelivery: offers.offerDelegatedCompletionDelivery,
    dispatchWithReceiptEffect,
    dispatchWithReceipt,
  });

  return { context, start, queueRecovery, settlement, offers, completions, nextTurnItemOrdinal };
});

type RunLifecycle = Effect.Success<ReturnType<typeof makeRunLifecycle>>;
const makeRunWrites = Effect.fn("Execution.runWrites")(function* ({
  context,
  start,
  queueRecovery,
  settlement,
  completions,
  nextTurnItemOrdinal,
}: RunLifecycle) {
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projectionStore = yield* ProjectionStoreV2;
  const commandPolicy = yield* CommandPolicyV2;
  const contextHandoffService = yield* ContextHandoffServiceV2;
  const providerAdapters = yield* ProviderAdapterRegistryV2;
  const runtimePolicy = yield* ExecutionPolicy;
  const providerSwitchService = yield* ProviderSwitchServiceV2;
  const providerSessions = yield* ProviderSessionManagerV2;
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
    notificationTasks,
    goalDriverFor,
    nextRunOrdinal,
    readHandoffItems,
    readInheritedItems,
    wakeWorkStartedAt,
  } = context;
  const { emitQueuedRunCancellation, isStaleQuestionWake } = start;
  const stop = makeStopCommands({
    idAllocator,
    projectionStore,
    providerSessions,
    commandPolicy,
    disposeDelegatedCompletionCohort: completions.disposeDelegatedCompletionCohort,
    awaitsRestartContinuation: settlement.awaitsRestartContinuation,
    dispatchQueuedRunCancel: (...args) => mutations.dispatchQueuedRunCancel(...args),
    closePendingLinkRequests: (input) => records.closePendingLinkRequests(input),
  });
  const { stopReachedRun, stopRunForQueuedCommand } = stop;
  const dispatchSteerIntoRun = makeSteerDispatch({
    idAllocator,
    providerSessions,
    commandPolicy,
    nextTurnItemOrdinal,
    stopReachedRun,
    notificationTasks,
  });
  const mutations = makeQueueMutationCommands({
    projectionStore,
    idAllocator,
    queuedRunModelSelection,
    reconcileSteerClear: queueRecovery.reconcileSteerClear,
    stopReachedRun,
    dispatchSteerIntoRun,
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
    releaseUserStopPause: mutations.releaseUserStopPause,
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
  const records = makeRecordCommands({ projectionStore, idAllocator, dispatchMessage });
  const prepared = makePreparedRunCommands({ projectionStore, idAllocator, runtimePolicy });
  return { stop, mutations, records, dispatchMessage, prepared };
});

type RunWrites = Effect.Success<ReturnType<typeof makeRunWrites>>;
const makeThreadActions = Effect.fn("Execution.threadActions")(function* (
  {
    stop: { stopReachedRun },
    records: { closePendingLinkRequests },
    dispatchMessage,
    mutations: { dispatchQueuedRunCancel },
  }: RunWrites,
  { completions }: RunLifecycle,
) {
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projectionStore = yield* ProjectionStoreV2;
  const providerAdapters = yield* ProviderAdapterRegistryV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const providerSessions = yield* ProviderSessionManagerV2;
  const providerSwitchService = yield* ProviderSwitchServiceV2;
  const threadForkService = yield* ThreadForkServiceV2;
  const contextHandoffService = yield* ContextHandoffServiceV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const commandPolicy = yield* CommandPolicyV2;
  const taskFolderStore = yield* TaskFolderStore.TaskFolderStore;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const worktreeSetupTracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
  const workspaceIsHeld = worktreeSetupTracker.workspaceIsHeld;
  const checkpoints = makeCheckpointRollbackCommands({
    idAllocator,
    projectionStore,
    providerAdapters,
    commandPolicy,
    taskFolderStore,
    projects,
    path,
    fileSystem,
  });

  const delegation = makeDelegationRequestCommands({
    projectionStore,
    idAllocator,
    providerAdapters,
    stopReachedRun,
    dispatchMessage,
    planDelegatedCompletionDelivery: completions.planDelegatedCompletionDelivery,
  });
  const remote = makeRemoteDelegationCommands({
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
  const transfer = makeContextTransferCommands({
    workspaceIsHeld,
    projectionStore,
    idAllocator,
    threadForkService,
    contextHandoffService,
    acceptDelegatedCompletionDelivery: completions.acceptDelegatedCompletionDelivery,
  });
  const runtimeRequests = makeRuntimeRequestCommands({
    projectionStore,
    idAllocator,
    providerSessions,
    serverSettings,
    dispatchMessage,
    cancelQueuedRun: dispatchQueuedRunCancel,
    recordSubagentFollowup: (dispatchCommand, events) =>
      delegation
        .recordSubagentFollowup(dispatchCommand, events)
        .pipe(mapDispatchError(dispatchCommand)),
  });
  const dispatchThreadAvailabilityMutation = makeThreadOrganizationCommands({
    projectionStore,
    idAllocator,
    dispatchRuntimeRequestRespond: (...args) =>
      runtimeRequests.dispatchRuntimeRequestRespond(...args).pipe(Effect.asVoid),
    dispatchQueuedRunCancel,
    closePendingLinkRequests,
  });
  const thread = makeThreadLifecycleCommands({
    projectionStore,
    projects,
    idAllocator,
    dispatchThreadAvailabilityMutation,
    dispatchThreadMetadataMutation,
  });
  return {
    checkpoints,
    delegation,
    remote,
    transfer,
    dispatchProviderSessionDetach,
    runtimeRequests,
    thread,
  };
});

function bindWritePlan(
  projectionStore: ProjectionStoreV2["Service"],
  { completions }: RunLifecycle,
  { stop, mutations, records, dispatchMessage, prepared }: RunWrites,
  {
    checkpoints,
    delegation,
    remote,
    transfer,
    dispatchProviderSessionDetach,
    runtimeRequests,
    thread,
  }: Effect.Success<ReturnType<typeof makeThreadActions>>,
) {
  return makeWritePlanner({
    checkRecipient: (command) => refuseNativeSubagentMessage(projectionStore, command),
    recordFollowup: (message, events, command) =>
      delegation.recordSubagentFollowup(message, events).pipe(mapDispatchError(command)),
    planDelegatedTaskRequest: delegation.planDelegatedTaskRequest,
    dispatchThreadCreate: thread.dispatchThreadCreate,
    dispatchMessage,
    dispatchThreadMutation: thread.dispatchThreadMutation,
    dispatchUserRunInterrupt: stop.dispatchUserRunInterrupt,
    dispatchThreadStop: stop.dispatchThreadStop,
    dispatchRuntimeRequestRespond: runtimeRequests.dispatchRuntimeRequestRespond,
    dispatchNotificationAccepted: transfer.dispatchNotificationAccepted,
    dispatchDelegatedTaskWakePolicy: delegation.dispatchDelegatedTaskWakePolicy,
    resolveCompletion: completions.dispatchDelegatedTaskCompletionDeliveryResolution,
    mutations: {
      "secret_request.record": records.dispatchSecretRequestRecord,
      "link_request.record": records.dispatchLinkRequestRecord,
      "delegated_task.remote.request": remote.dispatchRemoteDelegatedTaskRequest,
      "delegated_task.remote.complete": remote.dispatchRemoteDelegatedTaskComplete,
      "delegated_task.remote.stop": remote.dispatchRemoteDelegatedTaskStop,
      "queued-message.promote-to-steer": mutations.dispatchQueuedMessagePromoteToSteer,
      "queue.reconcile-steer-clear": mutations.dispatchQueueDisposition,
      "queued-run.start": mutations.dispatchQueueDisposition,
      "queue.resume": mutations.dispatchQueueDisposition,
      "queue.clear": mutations.dispatchQueueDisposition,
      "queued-run.cancel": (command, events) => mutations.dispatchQueuedRunCancel(command, events),
      "queued-run.edit": mutations.dispatchQueuedRunEdit,
      "thread.user-input.dismiss": runtimeRequests.dispatchThreadUserInputDismiss,
      "runtime-request.delivery.fail": runtimeRequests.dispatchRuntimeRequestDeliveryFail,
      "thread.auto-settle": thread.dispatchThreadAutoSettle,
      "thread.settle": thread.dispatchThreadMutation,
      "thread.unsettle": thread.dispatchThreadMutation,
      "thread.snooze": thread.dispatchThreadMutation,
      "thread.unsnooze": thread.dispatchThreadMutation,
      "thread.auto-settle.set": thread.dispatchThreadMutation,
      "thread.runtime-mode.set": thread.dispatchThreadMutation,
      "thread.interaction-mode.set": thread.dispatchThreadMutation,
      "thread.model-selection.set": thread.dispatchThreadMutation,
      "provider.switch": thread.dispatchThreadMutation,
      "provider-session.detach": dispatchProviderSessionDetach,
      "thread.project.adopt-folder": thread.dispatchThreadProjectAdoptFolder,
      "prepared-run.release": prepared.dispatchPreparedRunRelease,
      "prepared-run.progress": prepared.dispatchPreparedRunProgress,
      "prepared-run.fail": prepared.dispatchPreparedRunFail,
      "prepared-run.retry": prepared.dispatchPreparedRunRetry,
      "subagent.stop": stop.dispatchSubagentStop,
      "run.output.submit": mutations.dispatchRunOutputSubmit,
      "checkpoint.rollback": checkpoints.dispatchCheckpointRollback,
      "checkpoint.rollback.fail": checkpoints.dispatchCheckpointRollbackFail,
      "thread.background-work.settle": stop.dispatchBackgroundWorkSettle,
      "thread.interrupt.unresponsive": stop.dispatchInterruptUnresponsive,
      "thread.fork": transfer.dispatchThreadFork,
      "thread.merge_back": transfer.dispatchThreadMergeBack,
      "thread.created.record": records.dispatchCreatedThreadRecord,
    },
  });
}

const makeOrchestrator = Effect.fn("orchestrationV2.Orchestrator.layer")(function* () {
  const executionSql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const sourceAuthorization = Option.getOrUndefined(
    yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization),
  );
  const eventSink = yield* EventSinkV2;
  const commandReceipts = yield* CommandReceipts;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const projectionStore = yield* ProjectionStoreV2;
  const providerSessions = yield* ProviderSessionManagerV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const compactionSink = Option.getOrUndefined(yield* Effect.serviceOption(IdleCompactionSink));
  const compactOnReturn = makeCompactOnReturn(
    serverSettings,
    projectionStore,
    providerSessions,
    compactionSink?.persistCompleted,
  );
  const threadDispatch = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const writeSystemEvents = createSystemEventWriter(idAllocator, eventSink);

  const lifecycle: RunLifecycle = yield* makeRunLifecycle({
    writeSystemEvents,
    dispatchWithReceiptEffect: (command) => dispatchWithReceiptEffect(command),
    dispatchWithReceipt: (command) => writer.dispatch(command),
  });
  const runs = yield* makeRunWrites(lifecycle);
  const actions = yield* makeThreadActions(runs, lifecycle);
  const plan = bindWritePlan(projectionStore, lifecycle, runs, actions);
  const {
    start: { queue },
    offers,
    settlement,
    completions,
    queueRecovery: queueActions,
  } = lifecycle;
  const { stopReachedRun } = runs.stop;
  const { findThread } = actions.thread;

  const startAcceptedQueue = makeAcceptedQueueStart({ projectionStore, queue });

  const commitWithReceipt = Effect.fn("orchestrationV2.dispatch.withReceipt")(function* (
    command: OrchestrationV2ServerCommand,
    source: WriteOwner | ThreadWritePlan,
    bindingOpen?: OpenThread | null,
  ): Effect.fn.Return<OrchestratorV2DispatchResult, OrchestratorV2Error> {
    yield* Effect.annotateCurrentSpan(commandSpanAttributes(command));
    yield* checkDispatchProject(projectionStore, command);
    return yield* executeCommand({
      owner: typeof source === "string" ? source : source.owner,
      command,
      journal: eventSink,
      receipts: commandReceipts,
      startAcceptedQueue,
      catchUpBeforeSend: (threadId) =>
        queue.catchUpBeforeSend(threadId).pipe(mapDispatchError(command)),
      offerDeliveries: (threadId) =>
        offers.offerDelegatedCompletionDeliveries(threadId).pipe(mapDispatchError(command)),
      advanceAfterSteer: (threadId) =>
        queue.advanceAfterSteer(threadId).pipe(mapDispatchError(command)),
      prepare: Effect.gen(function* () {
        const execution = yield* prepareExecutionDispatch(
          command,
          Option.getOrUndefined(executionSql),
          sourceAuthorization,
        ).pipe(mapDispatchError(command));
        command = execution.command;
        const opening = yield* prepareTarget(projectionStore, serverSettings, command, bindingOpen);
        return {
          command,
          opening: opening !== null,
          snapshotId: execution.snapshotId,
          ...("protectedSteer" in execution ? { protectedSteer: execution.protectedSteer } : {}),
          plan: (typeof source === "string" ? plan(command, opening, source) : source.plan).pipe(
            provideDispatchContext(command, executionSql, execution.snapshotId),
          ),
          beforeCommit: Effect.fn("Execution.compactBeforeCommit")(function* (
            attachment: Parameters<CommandJournal["commitCommand"]>[0]["execution"],
            plan: CommandDispatchPlan,
          ) {
            if (
              command.type === "message.dispatch" &&
              command.dispatchMode.type === "start_immediately" &&
              attachment !== undefined &&
              Option.isSome(executionSql) &&
              (yield* OrdinaryMainReturn)
            ) {
              const draft = plan.events.find(
                (event) => event.type === "run.created" && event.runId === attachment.runId,
              );
              if (draft?.type === "run.created") {
                yield* compactOnReturn(attachment.snapshotId, draft.payload).pipe(
                  Effect.provideService(SqlClient.SqlClient, executionSql.value),
                );
              }
            }
          }),
        };
      }),
    });
  }, withCommandMetrics);

  const dispatchWithReceiptEffect = (command: OrchestrationV2ServerCommand) =>
    commitWithReceipt(command, "internal");

  const writer = makeCommandWriter(
    threadDispatch,
    findThread,
    (threadId) =>
      appOwnedSubagentParentThreadId(projectionStore, threadId).pipe(mapProjectionError(threadId)),
    commitWithReceipt,
  );

  yield* startBindingQueueLifecycle({
    readSteerRuns: (threadId) =>
      projectionStore
        .getThreadRecords(threadId, ["runs"], { runStatuses: ["queued", "running"] })
        .pipe(Effect.map(({ runs }) => runs)),
    eventSink,
    locks: threadDispatch,
    queue,
    retryContinuationStart: queueActions.retryContinuationStart,
    childSettlement: yield* makeChildSettlement({
      projectionStore,
      threadDispatch,
      finalizeAppOwnedSubagent: settlement.finalizeAppOwnedSubagent,
      offerChildTaskDeliveries: offers.offerChildTaskDeliveries,
      finalizeDelegatedCompletionDelivery: completions.finalizeDelegatedCompletionDelivery,
    }),
    commitSteer: (command) => dispatchWithReceiptEffect(command),
  });

  const { reconcileWorkerCompletion, ...recovery } = makeDelegationRecovery({
    ...(Option.isSome(executionSql) ? { executionSql: executionSql.value } : {}),
    projectionStore,
    threadDispatch,
    settlement,
    offers,
    completions,
    requeueUnreadSteers: queueActions.requeueUnreadSteers,
  });
  const queueRecovery = QueueRecoveryWrites.of({
    reconcileSteerClear: Effect.fn("QueueRecovery.reconcileSteerClear")((input) =>
      writer.reconcileSteerClear({
        type: "queue.reconcile-steer-clear",
        commandId: CommandId.make(`command:steer-clear:${input.interruptCommandId}`),
        ...input,
      }),
    ),
    autoArmLimitRecovery: Effect.fn("QueueRecovery.autoArmLimitRecovery")(function (input) {
      return threadDispatch.withLock(
        input.threadId,
        Effect.gen(function* () {
          const thread = yield* projectionStore
            .getThread(input.threadId)
            .pipe(mapProjectionError(input.threadId));
          // Stop or an explicit recovery choice can commit after the sweep reads its candidate.
          if (
            hasUserStopHold(thread) ||
            (thread.limitRecovery?.runId === input.limitRecovery.runId &&
              thread.limitRecovery.resetAt === input.limitRecovery.resetAt)
          )
            return;
          const command = { type: "thread.metadata.update", ...input } as const;
          // A Stop that reached the run before its limit failure landed had nothing to disarm.
          const stopped = yield* stopReachedRun(command, input.threadId, input.limitRecovery.runId);
          yield* dispatchWithReceiptEffect(
            stopped
              ? {
                  ...command,
                  limitRecovery: { ...input.limitRecovery, autoResume: false, snooze: false },
                }
              : command,
          );
        }),
      );
    }),
  });
  return Context.make(InternalCommandWrites, writer.dispatch).pipe(
    Context.add(DelegatedTaskRequests, writer.requestDelegatedTask),
    Context.add(RemoteTaskWrites, writer.mutateRemoteTask),
    Context.add(AccessRequestWrites, writer.recordAccessRequest),
    Context.add(QueueRecoveryWrites, queueRecovery),
    Context.add(DelegationRecovery, recovery),
    Context.merge(bindingPorts(projectionStore, writer, reconcileWorkerCompletion)),
    withThreadWrites({
      projectionStore,
      threadDispatch,
      projects,
      idAllocator,
      eventSink,
      retention: {
        closePendingLinkRequests: runs.records.closePendingLinkRequests,
        disposeAllDelegatedCompletionCohorts: completions.disposeAllDelegatedCompletionCohorts,
      },
      commit: commitWithReceipt,
    }),
  );
});

export const layer: Layer.Layer<
  | InternalCommandWrites
  | DelegatedTaskRequests
  | RemoteTaskWrites
  | AccessRequestWrites
  | QueueRecoveryWrites
  | DelegationRecovery
  | BindingSend
  | BindingExecution
  | WorkOriginNoticeWrites
  | ThreadLinkWrites
  | ThreadOrganizationWrites
  | ThreadTitleWrites
  | ThreadRetentionWrites,
  never,
  | FileSystem.FileSystem
  | Path.Path
  | CommandPolicyV2
  | CommandReceipts
  | ContextHandoffServiceV2
  | EffectOutbox.ExecutionOutbox
  | EventSinkV2
  | IdAllocator.IdAllocatorV2
  | ProjectStore.ProjectStoreV2
  | ProviderAdapterRegistryV2
  | ProviderSessionManagerV2
  | ProviderSwitchServiceV2
  | ProjectionStoreV2
  | ExecutionPolicy
  | ServerSettings.ServerSettingsService
  | TaskFolderStore.TaskFolderStore
  | ThreadForkServiceV2
> = Layer.effectContext(makeOrchestrator()).pipe(
  Layer.provide(Layer.merge(ThreadCommandExecutor.layer, WorktreeSetupTracker.layer)),
);
