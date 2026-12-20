import { commandThreadId, makeCommandWriter } from "../../../kernel/commandScope.ts";
import type { CommandJournal } from "../../../kernel/commandJournal.ts";
import type { BindingExecution, WorkOriginNoticeWrites } from "../../../kernel/BindingExecution.ts";
import { executeCommand } from "../../../kernel/commandWrite.ts";
import { makeAcceptedQueueStart } from "../../../kernel/queue/queueReceipts.ts";
import {
  CommandId,
  type NodeId,
  type RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  ExecutionSnapshotId,
  OrchestrationV2DomainEvent,
  OrchestrationV2LimitRecoveryUpdate,
  OrchestrationV2ServerCommand,
} from "@exodus/contracts/execution";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@exodus/provider-core/server/ProviderContinuationRequests";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as SourceAuthorization from "../../../../access/disclosure/SourceAuthorization.ts";
import { prepareExecutionDispatch } from "../../../binding/executionDispatch.ts";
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
import { DispatchExecutionSnapshot } from "../../../binding/executionSnapshots.ts";
import { withCommandMetrics } from "../../../../platform/observability/Metrics.ts";
import * as ServerSettings from "../../../../host/settings/serverSettings.ts";
import * as TaskFolderStore from "../../../../workspace/files/fs/TaskFolderStore.ts";
import { CommandPolicyV2 } from "../../policy/CommandPolicy.ts";
import { hasUserStopHold } from "../../../kernel/queue/queuePolicy.ts";
import { CommandReceipts } from "../../../kernel/CommandReceiptStore.ts";
import { ContextHandoffServiceV2 } from "../../continuity/ContextHandoffService.ts";
import { DispatchModeLimit } from "../../policy/DispatchModeLimit.ts";
import * as EffectOutbox from "../../../outbox/EffectOutbox.ts";
import type { PendingExecutionEffect } from "../../../outbox/EffectOutbox.ts";
import { EventSinkV2 } from "../../commit/EventSink.ts";
import * as ProjectStore from "../../../../workspace/project/store/ProjectStore.ts";
import { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import { ProviderSessionManagerV2 } from "../../sessions/ProviderSessionManager.ts";
import { ProviderSwitchServiceV2 } from "../../sessions/ProviderSwitchService.ts";
import { ExecutionPolicy } from "../../../binding/executionStart.ts";
import * as WorktreeSetupTracker from "../../../../workspace/project/worktrees/WorktreeSetupTracker.ts";
import * as ThreadCommandExecutor from "../../../kernel/ThreadCommandExecutor.ts";
import { ThreadForkServiceV2 } from "../../continuity/ThreadForkService.ts";
import { makeCommandRouter } from "./commandRouter.ts";
import { DispatchTargetProject, refuseAboveDispatchModeLimit } from "./context.ts";
import { ThreadLinkWrites, type ThreadLinkMutationCommand } from "../thread/threadLinks.ts";
import {
  ThreadOrganizationWrites,
  type ThreadOrganizationWrite,
} from "../thread/threadOrganization.ts";
import { ThreadTitleWrites } from "../title/threadTitle.ts";
import {
  ThreadRetentionWrites,
  type ThreadRetentionCommand,
} from "../thread/retention/ThreadRetention.ts";
import { withThreadWrites } from "./threadWritePorts.ts";
import { appOwnedSubagentParentThreadId } from "../delegation/delegationRequests.ts";
import type { RemoteTaskMutationCommand } from "../delegation/remoteDelegation.ts";
import {
  makeAccessRequestWriter,
  type AccessRequestRecordCommand,
} from "../thread/recordCommands.ts";
import { makeDelegationRecovery } from "../delegation/delegationRecovery.ts";
import {
  commandSpanAttributes,
  type CommandDispatchPlan,
  type RuntimeRequestCommand,
  type OrchestratorV2DispatchResult,
} from "../../../kernel/commandPlan.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  OrchestratorProjectionError,
  type OrchestratorV2Error,
} from "../../../kernel/commandErrors.ts";
import { makeChildSettlement } from "../delegation/childSettlement.ts";
import { startBindingQueueLifecycle } from "../queue/bindingQueueLifecycle.ts";

export { DispatchTargetProject } from "./context.ts";
export { providerTurnForRun } from "../thread/contextTransferState.ts";
export type { OrchestratorV2DispatchResult } from "../../../kernel/commandPlan.ts";
export {
  OrchestratorCommandPreviouslyRejectedError,
  OrchestratorCommandRejectedError,
  OrchestratorDispatchError,
  OrchestratorProjectionError,
  OrchestratorProviderSelectionBusyError,
  OrchestratorThreadAboveModeLimitError,
  OrchestratorV2Error,
} from "../../../kernel/commandErrors.ts";

export interface OrchestratorV2Shape {
  readonly recoverDelegatedTasks: Effect.Effect<void>;
  readonly recoverDelegatedTask: (
    threadId: ThreadId,
    options?: { readonly sourceRunId?: RunId; readonly completedRunId?: RunId },
  ) => Effect.Effect<void, OrchestratorProjectionError>;
  readonly delegatedTaskResultPending: (
    childThreadId: ThreadId,
    taskId?: NodeId,
  ) => Effect.Effect<boolean, OrchestratorProjectionError>;
  readonly requestDelegatedTask: (
    command: Extract<OrchestrationV2ServerCommand, { type: "delegated_task.request" }>,
    snapshotId?: ExecutionSnapshotId,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
  readonly dispatch: (
    command: Exclude<
      OrchestrationV2ServerCommand,
      | { type: "delegated_task.request" | "thread.title.regeneration.complete" }
      | ThreadLinkMutationCommand
      | RemoteTaskMutationCommand
      | ThreadOrganizationWrite
      | ThreadRetentionCommand
      | AccessRequestRecordCommand
    >,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
  readonly mutateRemoteTask: (
    command: RemoteTaskMutationCommand,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
  readonly recordAccessRequest: ReturnType<typeof makeAccessRequestWriter>;
  readonly dispatchRuntimeRequest: (
    command: RuntimeRequestCommand,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
  /** Record the native clear outcome, with original application message ids in delivery order when known. */
  readonly reconcileSteerClear: (input: {
    readonly threadId: ThreadId;
    readonly interruptCommandId: CommandId;
    readonly outcome: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "queue.reconcile-steer-clear" }
    >["outcome"];
  }) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
  readonly autoArmLimitRecovery: (input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly limitRecovery: OrchestrationV2LimitRecoveryUpdate;
  }) => Effect.Effect<void, OrchestratorV2Error>;
}

export class OrchestratorV2 extends Context.Service<OrchestratorV2, OrchestratorV2Shape>()(
  "@exodus/server/execution/engine/commands/router/Orchestrator/OrchestratorV2",
) {}

const provideDispatchContext =
  (
    command: OrchestrationV2ServerCommand,
    sql: Option.Option<SqlClient.SqlClient>,
    snapshotId: typeof DispatchExecutionSnapshot.Service,
  ) =>
  <A, E>(dispatch: Effect.Effect<A, E>) => {
    const withSnapshot = Effect.provideService(dispatch, DispatchExecutionSnapshot, snapshotId);
    return (command.type === "thread.stop" ||
      command.type === "runtime-request.respond" ||
      command.type === "thread.user-input.dismiss") &&
      Option.isSome(sql)
      ? Effect.provideService(withSnapshot, SqlClient.SqlClient, sql.value)
      : withSnapshot;
  };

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

const makeOrchestrator = Effect.fn("orchestrationV2.Orchestrator.layer")(function* () {
  const executionSql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const sourceAuthorization = Option.getOrUndefined(
    yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization),
  );
  const commandPolicy = yield* CommandPolicyV2;
  const contextHandoffService = yield* ContextHandoffServiceV2;
  const eventSink = yield* EventSinkV2;
  const commandReceipts = yield* CommandReceipts;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const taskFolderStore = yield* TaskFolderStore.TaskFolderStore;
  const projectionStore = yield* ProjectionStoreV2;
  const effectOutbox = yield* EffectOutbox.ExecutionOutbox;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const providerAdapters = yield* ProviderAdapterRegistryV2;
  const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
  const providerSessions = yield* ProviderSessionManagerV2;
  const providerSwitchService = yield* ProviderSwitchServiceV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const compactionSink = Option.getOrUndefined(yield* Effect.serviceOption(IdleCompactionSink));
  const compactOnReturn = makeCompactOnReturn(
    serverSettings,
    projectionStore,
    providerSessions,
    compactionSink?.persistCompleted,
  );
  const runtimePolicy = yield* ExecutionPolicy;
  const threadForkService = yield* ThreadForkServiceV2;
  const worktreeSetupTracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
  const threadDispatch = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const writeSystemEvents = createSystemEventWriter(idAllocator, eventSink);

  const router = makeCommandRouter({
    ...(Option.isSome(executionSql) ? { executionSql: executionSql.value } : {}),
    workspaceIsHeld: worktreeSetupTracker.workspaceIsHeld,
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
    dispatchWithReceiptEffect: (command) => dispatchWithReceiptEffect(command),
    dispatchWithReceipt: (command) => writer.dispatch(command),
  });
  const { findThread, queue, offerDelegatedCompletionDeliveries, stopReachedRun } = router;

  const startAcceptedQueue = makeAcceptedQueueStart({ projectionStore, queue });

  const commitWithReceipt = Effect.fn("orchestrationV2.dispatch.withReceipt")(function* (
    command: OrchestrationV2ServerCommand,
    preparePlan: typeof router.plan,
    bindingOpen?: OpenThread | null,
  ): Effect.fn.Return<OrchestratorV2DispatchResult, OrchestratorV2Error> {
    yield* Effect.annotateCurrentSpan(commandSpanAttributes(command));
    yield* checkDispatchProject(projectionStore, command);
    return yield* executeCommand({
      command,
      journal: eventSink,
      receipts: commandReceipts,
      startAcceptedQueue,
      catchUpBeforeSend: (threadId) =>
        queue.catchUpBeforeSend(threadId).pipe(mapDispatchError(command)),
      offerDeliveries: (threadId) =>
        offerDelegatedCompletionDeliveries(threadId).pipe(mapDispatchError(command)),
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
          plan: preparePlan(command, opening).pipe(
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

  const dispatchWithReceiptEffect = (
    command: OrchestrationV2ServerCommand,
    bindingOpen?: OpenThread | null,
  ) => commitWithReceipt(command, router.plan, bindingOpen);

  const writer = makeCommandWriter(
    threadDispatch,
    findThread,
    (threadId) =>
      appOwnedSubagentParentThreadId(projectionStore, threadId).pipe(mapProjectionError(threadId)),
    dispatchWithReceiptEffect,
  );

  const childSettlement = yield* makeChildSettlement({
    projectionStore,
    threadDispatch,
    finalizeAppOwnedSubagent: router.finalizeAppOwnedSubagent,
    offerChildTaskDeliveries: router.offerChildTaskDeliveries,
    finalizeDelegatedCompletionDelivery: router.finalizeDelegatedCompletionDelivery,
  });
  yield* startBindingQueueLifecycle({
    projectionStore,
    eventSink,
    threadDispatch,
    queue,
    retryContinuationStart: router.retryContinuationStart,
    childSettlement,
    commitSteer: (command) => commitWithReceipt(command, () => router.planRunControl(command)),
  });

  const { reconcileWorkerCompletion, ...recovery } = makeDelegationRecovery({
    ...(Option.isSome(executionSql) ? { executionSql: executionSql.value } : {}),
    projectionStore,
    threadDispatch,
    router,
  });
  const controls = OrchestratorV2.of({
    ...recovery,
    dispatch: writer.dispatch,
    mutateRemoteTask: Effect.fn("Orchestrator.mutateRemoteTask")((command) =>
      threadDispatch.withLock(
        command.parentThreadId,
        commitWithReceipt(command, () => router.planRemoteTaskMutation(command)),
      ),
    ),
    recordAccessRequest: makeAccessRequestWriter(threadDispatch, (command) =>
      commitWithReceipt(command, () => router.planAccessRequestRecord(command)),
    ),
    requestDelegatedTask: writer.requestDelegatedTask,
    dispatchRuntimeRequest: writer.dispatch,
    reconcileSteerClear: Effect.fn("OrchestratorV2.reconcileSteerClear")((input) =>
      writer.dispatch({
        type: "queue.reconcile-steer-clear",
        commandId: CommandId.make(`command:steer-clear:${input.interruptCommandId}`),
        ...input,
      }),
    ),
    autoArmLimitRecovery: Effect.fn("OrchestratorV2.autoArmLimitRecovery")(function (input) {
      return threadDispatch.withLock(
        input.threadId,
        Effect.gen(function* () {
          const thread = yield* projectionStore
            .getThread(input.threadId)
            .pipe(
              Effect.mapError(
                (cause) => new OrchestratorProjectionError({ threadId: input.threadId, cause }),
              ),
            );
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
  return Context.make(OrchestratorV2, controls).pipe(
    Context.merge(bindingPorts(projectionStore, writer, reconcileWorkerCompletion)),
    withThreadWrites({
      projectionStore,
      threadDispatch,
      projects,
      idAllocator,
      eventSink,
      retention: router.retentionParticipants,
      commit: (command, plan) => commitWithReceipt(command, () => plan),
    }),
  );
});

export const layer: Layer.Layer<
  | OrchestratorV2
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
