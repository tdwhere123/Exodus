import { makeAcceptedQueueStart, queueResultProof } from "./Orchestrator.queueReceipts.ts";
import { validateSteerClearReceipt } from "./steerClear.ts";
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
  OrchestrationV2Run,
  OrchestrationV2ServerCommand,
  OrchestrationV2StoredEvent,
  OrchestrationV2Subagent,
} from "@exodus/contracts/execution";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@exodus/provider-core/server/ProviderContinuationRequests";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as SourceAuthorization from "../../../../access/disclosure/SourceAuthorization.ts";
import {
  prepareExecutionDispatch,
  workerOverrideMessageId,
} from "../../../binding/executionDispatch.ts";
import { OrdinaryMainReturn } from "../../../binding/DispatchEffect.ts";
import {
  BindingSend,
  makeOwnedBindingSend,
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
import { hasUserStopHold } from "../../policy/QueuedRunExecutability.ts";
import { CommandReceiptStoreV2, type CommandReceiptV2 } from "../../journal/CommandReceiptStore.ts";
import { ContextHandoffServiceV2 } from "../../continuity/ContextHandoffService.ts";
import { DispatchModeLimit } from "../../policy/DispatchModeLimit.ts";
import * as EffectOutbox from "../../journal/EffectOutbox.ts";
import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import { EventSinkV2 } from "../../commit/EventSink.ts";
import * as ProjectStore from "../../../../workspace/project/store/ProjectStore.ts";
import { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import { ProviderSessionManagerV2 } from "../../sessions/ProviderSessionManager.ts";
import { ProviderSwitchServiceV2 } from "../../sessions/ProviderSwitchService.ts";
import { RuntimePolicyV2 } from "../../projects/RuntimePolicy.ts";
import * as WorktreeSetupTracker from "../../../../workspace/project/worktrees/WorktreeSetupTracker.ts";
import * as ThreadCommandExecutor from "../../commit/ThreadCommandExecutor.ts";
import { ThreadForkServiceV2 } from "../../continuity/ThreadForkService.ts";
import { makeCommandRouter } from "./commandRouter.ts";
import { DispatchTargetProject, refuseAboveDispatchModeLimit } from "./context.ts";
import { ThreadLinkWrites, type ThreadLinkMutationCommand } from "../thread/threadLinks.ts";
import {
  ThreadOrganizationWrites,
  type ThreadOrganizationWrite,
} from "../thread/threadOrganization.ts";
import { ThreadTitleWrites } from "../title/threadTitle.ts";
import { withThreadWrites } from "./threadWritePorts.ts";
import { appOwnedSubagentParentThreadId } from "../delegation/delegationRequests.ts";
import {
  makeRemoteTaskWrites,
  type RemoteTaskMutationCommand,
} from "../delegation/remoteDelegation.ts";
import {
  makeAccessRequestWriter,
  type AccessRequestRecordCommand,
} from "../thread/recordCommands.ts";
import { makeDelegationRecovery } from "../delegation/delegationRecovery.ts";
import {
  buildCommandCommitInput,
  commandSpanAttributes,
  commandThreadId,
  isReceiptOnlyDispatchPlan,
  type BindingControlCommand,
  type RuntimeRequestCommand,
  type OrchestratorV2DispatchResult,
  planPostCommitFollowUps,
  resolveCommandDispatchLockStrategy,
  resolveExecutionRunAttachment,
  shouldFlushQueueBeforeMessageDispatch,
  recordDispatchPlanRejection,
  shouldSkipForkSourceLock,
  validateDispatchPlan,
  validateThreadCommandReceipt,
} from "./dispatchPlan.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  OrchestratorProjectionError,
  type OrchestratorV2Error,
} from "./errors.ts";
import { startOrchestratorReactions } from "./reactions.ts";
import { makeOrchestratorReadFacade, type OrchestratorV2ReadShape } from "./readFacade.ts";

export { DispatchTargetProject } from "./context.ts";
export { providerTurnForRun } from "../thread/contextTransferState.ts";
export type { OrchestratorV2DispatchResult } from "./dispatchPlan.ts";
export {
  OrchestratorCommandPreviouslyRejectedError,
  OrchestratorCommandRejectedError,
  OrchestratorDispatchError,
  OrchestratorProjectionError,
  OrchestratorProviderSelectionBusyError,
  OrchestratorThreadAboveModeLimitError,
  OrchestratorV2Error,
} from "./errors.ts";

export interface OrchestratorV2Shape extends OrchestratorV2ReadShape {
  readonly resumeQueuedRuns: Effect.Effect<number, OrchestratorV2Error>;
  readonly recoverDelegatedTasks: Effect.Effect<void>;
  readonly recoverDelegatedTask: (
    threadId: ThreadId,
    options?: { readonly sourceRunId?: RunId; readonly completedRunId?: RunId },
  ) => Effect.Effect<void, OrchestratorProjectionError>;
  /** Commits cancellation with the child's Stop after descendants accept stopping. */
  readonly cancelDelegatedTask: <E, R>(input: {
    readonly parentThreadId: ThreadId;
    readonly taskId: NodeId;
    readonly command: Extract<OrchestrationV2ServerCommand, { readonly type: "thread.stop" }>;
    readonly stopDescendants: (
      mutateRemoteTask: OrchestratorV2Shape["mutateRemoteTask"],
    ) => Effect.Effect<void, E, R>;
  }) => Effect.Effect<void, E | OrchestratorV2Error, R>;
  readonly delegatedTaskResultPending: (
    childThreadId: ThreadId,
    taskId?: NodeId,
  ) => Effect.Effect<boolean, OrchestratorProjectionError>;
  readonly restartContinuationPending: (
    run: OrchestrationV2Run,
  ) => Effect.Effect<boolean, OrchestratorProjectionError>;
  /** Declined continuations emit no thread event; this still wakes waiters. */
  readonly awaitRestartContinuation: (run: OrchestrationV2Run) => Effect.Effect<void>;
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
      | AccessRequestRecordCommand
    >,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
  readonly mutateRemoteTask: (
    command: RemoteTaskMutationCommand,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
  readonly recordAccessRequest: ReturnType<typeof makeAccessRequestWriter>;
  readonly dispatchBindingControl: (
    command: BindingControlCommand,
  ) => Effect.Effect<void, OrchestratorV2Error>;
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
      effects: ReadonlyArray<PendingOrchestrationEffectV2> = [],
      options: { readonly updateDelegatedCompletionOnly?: boolean } = {},
    ) {
      const withIds = yield* Effect.forEach(events, (event) => makeSystemEvent(event));
      yield* eventSink.writeWithEffects({ events: withIds, effects, ...options });
    });

  return { makeSystemEvent, writeSystemEvents };
};

const resolveCommandExecutionAttachment = Effect.fn("Orchestrator.resolveExecutionAttachment")(
  function* (
    command: OrchestrationV2ServerCommand,
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
    snapshotId: ExecutionSnapshotId | undefined,
  ) {
    if (command.type === "runtime-request.respond" && snapshotId !== undefined) {
      const messageId = workerOverrideMessageId(command.commandId);
      const run = events.find(
        (event) =>
          event.type === "run.created" &&
          event.threadId === command.threadId &&
          event.payload.userMessageId === messageId,
      );
      if (run?.type === "run.created")
        return { snapshotId, runId: run.payload.id, threadId: run.threadId };
    }
    return yield* resolveExecutionRunAttachment(command, events, snapshotId);
  },
);

const makeRestartContinuationReader = (
  awaitsRestartContinuation: ReturnType<typeof makeCommandRouter>["awaitsRestartContinuation"],
  effectOutbox: Pick<EffectOutbox.EffectOutboxV2["Service"], "awaitSettled">,
): Pick<OrchestratorV2Shape, "restartContinuationPending" | "awaitRestartContinuation"> => ({
  restartContinuationPending: Effect.fn("OrchestratorV2.restartContinuationPending")(
    function (run) {
      return awaitsRestartContinuation(run).pipe(mapProjectionError(run.threadId));
    },
  ),
  awaitRestartContinuation: Effect.fn("OrchestratorV2.awaitRestartContinuation")(function (run) {
    return effectOutbox.awaitSettled(`effect:restart-continuation:${run.id}`).pipe(Effect.ignore);
  }),
});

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

const checkDispatchModes = Effect.fnUntraced(function* (
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadShell">,
  command: OrchestrationV2ServerCommand,
  opening: OpenThread | null,
) {
  // Recheck under the lock; the user may have raised modes since sender preflight.
  if ((yield* DispatchModeLimit) === undefined) return;
  const threadId = commandThreadId(command);
  const modes =
    opening ?? (yield* projectionStore.getThreadShell(threadId).pipe(mapProjectionError(threadId)));
  if (modes !== null) yield* refuseAboveDispatchModeLimit(command, threadId, modes);
});

const makeScopedCommandDispatch = ({
  projectionStore,
  threadDispatch,
  messageIntake,
  findThread,
  liveSideChatIds,
  dispatchWithReceiptEffect,
}: Pick<ReturnType<typeof makeCommandRouter>, "findThread" | "liveSideChatIds"> & {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly threadDispatch: ThreadCommandExecutor.ThreadCommandExecutor["Service"];
  readonly messageIntake: KeyedLock.KeyedLock<ThreadId>;
  readonly dispatchWithReceiptEffect: (
    command: OrchestrationV2ServerCommand,
    sideChatIds?: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
}) => {
  // Follow-up intake and Stop serialize on the parent before taking the child lock.
  const withSubagentParentLock = <A, E, R>(threadId: ThreadId, dispatch: Effect.Effect<A, E, R>) =>
    appOwnedSubagentParentThreadId(projectionStore, threadId).pipe(
      mapProjectionError(threadId),
      Effect.flatMap((parentThreadId) =>
        parentThreadId === undefined ? dispatch : threadDispatch.withLock(parentThreadId, dispatch),
      ),
    );

  // dispatchWithReceiptEffect owns the dispatch span; this wrapper selects the thread locks.
  const dispatchWithReceipt = Effect.fnUntraced(function* (command: OrchestrationV2ServerCommand) {
    const lockStrategy = resolveCommandDispatchLockStrategy(command);
    const dispatch = threadDispatch.withLock(
      commandThreadId(command),
      dispatchWithReceiptEffect(command),
    );
    switch (lockStrategy.kind) {
      case "fork": {
        // A fork holds its source's lock, so a source deletion and its fork never interleave. A
        // parent's lock comes before its side chats' locks. A side chat fork from a side chat or a
        // fork onto an existing thread would invert that order; dispatch rejects both, so they skip it.
        const source = yield* findThread(lockStrategy.sourceThreadId);
        const target = yield* findThread(lockStrategy.targetThreadId);
        const skipsSourceLock = shouldSkipForkSourceLock(
          command as Extract<OrchestrationV2ServerCommand, { readonly type: "thread.fork" }>,
          source,
          target,
        );
        return yield* skipsSourceLock
          ? dispatch
          : threadDispatch.withLock(lockStrategy.sourceThreadId, dispatch);
      }
      case "side_chat_cascade": {
        const cascade = threadDispatch.withLock(
          lockStrategy.threadId,
          liveSideChatIds(lockStrategy.threadId).pipe(
            Effect.flatMap((sideChatIds) =>
              sideChatIds.reduce(
                (locked, sideChatId) => threadDispatch.withLock(sideChatId, locked),
                dispatchWithReceiptEffect(command, sideChatIds),
              ),
            ),
          ),
        );
        return yield* lockStrategy.serializeDeletions
          ? threadDispatch.withDeletionLock(cascade)
          : cascade;
      }
      case "message_intake":
        // Taken before the lineage read, so a message whose read yields keeps its
        // place ahead of later messages to the same thread.
        return yield* messageIntake.withLock(
          lockStrategy.threadId,
          lockStrategy.checkParentLock
            ? withSubagentParentLock(lockStrategy.threadId, dispatch)
            : dispatch,
        );
      case "thread":
        return yield* lockStrategy.checkParentLock
          ? withSubagentParentLock(lockStrategy.threadId, dispatch)
          : dispatch;
    }
  });

  const dispatchRuntimeRequest: OrchestratorV2Shape["dispatchRuntimeRequest"] = Effect.fn(
    "Orchestrator.dispatchRuntimeRequest",
  )((command) => {
    const dispatch = threadDispatch.withLock(command.threadId, dispatchWithReceiptEffect(command));
    return command.type === "runtime-request.respond"
      ? withSubagentParentLock(command.threadId, dispatch)
      : dispatch;
  });
  return { dispatchWithReceipt, withSubagentParentLock, dispatchRuntimeRequest };
};

function makeReceiptReplay(
  eventSink: Pick<EventSinkV2["Service"], "readByCommandId">,
  startAcceptedQueue: ReturnType<typeof makeAcceptedQueueStart>,
) {
  return Effect.fn("orchestrationV2.dispatch.replayReceipt")(function* (
    command: OrchestrationV2ServerCommand,
    receipt: CommandReceiptV2,
    committedEvents?: ReadonlyArray<OrchestrationV2StoredEvent>,
  ) {
    yield* validateThreadCommandReceipt(command, receipt);
    const storedEvents =
      committedEvents ??
      (yield* eventSink.readByCommandId({ commandId: command.commandId }).pipe(
        Stream.runCollect,
        Effect.map((events): ReadonlyArray<OrchestrationV2StoredEvent> => Array.from(events)),
        mapDispatchError(command),
      ));
    yield* validateSteerClearReceipt(command, receipt, storedEvents);
    yield* startAcceptedQueue(command, receipt, storedEvents, true);
    return {
      sequence: receipt.resultSequence,
      storedEvents,
      replayed: true,
    } satisfies OrchestratorV2DispatchResult;
  });
}

const makeOrchestrator = Effect.fn("orchestrationV2.Orchestrator.layer")(function* () {
  const executionSql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const sourceAuthorization = Option.getOrUndefined(
    yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization),
  );
  const commandPolicy = yield* CommandPolicyV2;
  const contextHandoffService = yield* ContextHandoffServiceV2;
  const eventSink = yield* EventSinkV2;
  const commandReceipts = yield* CommandReceiptStoreV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const taskFolderStore = yield* TaskFolderStore.TaskFolderStore;
  const projectionStore = yield* ProjectionStoreV2;
  const effectOutbox = yield* EffectOutbox.EffectOutboxV2;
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
  const runtimePolicy = yield* RuntimePolicyV2;
  const threadForkService = yield* ThreadForkServiceV2;
  const worktreeSetupTracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
  const threadDispatch = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const messageIntake = yield* KeyedLock.make<ThreadId>();
  const { makeSystemEvent, writeSystemEvents } = createSystemEventWriter(idAllocator, eventSink);

  const router = makeCommandRouter({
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
    dispatchWithReceipt: (command) => dispatchWithReceipt(command),
  });
  const {
    findThread,
    liveSideChatIds,
    startNextQueuedRun,
    requeueUnreadSteers,
    resumeQueuedRuns,
    offerDelegatedCompletionDeliveries,
    stopReachedRun,
  } = router;

  const startAcceptedQueue = makeAcceptedQueueStart({ projectionStore, startNextQueuedRun });

  const replayCommandReceipt = makeReceiptReplay(eventSink, startAcceptedQueue);

  /** `sideChatIds` are the live side chats a delete, archive, or unarchive cascades to, read under their locks. */
  const commitWithReceipt = Effect.fn("orchestrationV2.dispatch.withReceipt")(function* (
    command: OrchestrationV2ServerCommand,
    preparePlan: typeof router.plan,
    sideChatIds: ReadonlyArray<ThreadId> = [],
    cancelledTask?: OrchestrationV2Subagent,
    bindingOpen?: OpenThread | null,
  ): Effect.fn.Return<OrchestratorV2DispatchResult, OrchestratorV2Error> {
    yield* Effect.annotateCurrentSpan(commandSpanAttributes(command));

    yield* checkDispatchProject(projectionStore, command);

    const existingReceipt = yield* commandReceipts
      .getByCommandId(command.commandId)
      .pipe(mapDispatchError(command));
    if (Option.isSome(existingReceipt)) {
      return yield* replayCommandReceipt(command, existingReceipt.value);
    }

    const execution = yield* prepareExecutionDispatch(
      command,
      Option.getOrUndefined(executionSql),
      sourceAuthorization,
    ).pipe(mapDispatchError(command));
    command = execution.command;
    const opening =
      bindingOpen !== undefined && command.type === "message.dispatch"
        ? yield* prepareBindingOpen(projectionStore, serverSettings, command, bindingOpen)
        : null;

    yield* checkDispatchModes(projectionStore, command, opening);

    // The run-end release can lag behind a new send; start the queue first so the send waits behind it.
    // A steer follow-up takes its place first and starts the queue after it commits. A send that
    // beats the run-end reaction places the ended run's unread steers before it starts anything.
    if (opening === null && shouldFlushQueueBeforeMessageDispatch(command)) {
      yield* mapDispatchError(command)(
        requeueUnreadSteers(command.threadId).pipe(
          Effect.andThen(startNextQueuedRun(command.threadId, { latestRunEnded: true })),
        ),
      );
    }

    const plan = yield* preparePlan(command, opening, sideChatIds).pipe(
      provideDispatchContext(command, executionSql, execution.snapshotId),
      Effect.flatMap((planned) =>
        validateDispatchPlan(command, planned, "protectedSteer" in execution ? execution : {}),
      ),
      Effect.catch((cause) => recordDispatchPlanRejection(eventSink, command, cause)),
    );

    if (isReceiptOnlyDispatchPlan(plan, cancelledTask)) {
      // A settle that ended nothing still records its receipt: a replayed Stop
      // effect then finds it instead of settling work that appeared since.
      const { resultSequence, inserted } = yield* Effect.gen(function* () {
        const sequence = yield* eventSink.latestSequence({ threadId: commandThreadId(command) });
        const inserted = yield* commandReceipts.insertIfAbsent({
          commandId: command.commandId,
          threadId: commandThreadId(command),
          commandType: command.type,
          acceptedAt: yield* DateTime.now,
          resultSequence: sequence,
          status: "accepted",
          error: null,
        });
        return { resultSequence: sequence, inserted };
      }).pipe(mapDispatchError(command));
      if (!inserted) {
        const receipt = yield* mapDispatchError(command)(
          commandReceipts.getByCommandId(command.commandId),
        );
        if (Option.isNone(receipt)) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Conflicting receipt is not a thread command receipt.",
          });
        }
        return yield* replayCommandReceipt(command, receipt.value);
      }
      return {
        sequence: resultSequence,
        storedEvents: [],
      } satisfies OrchestratorV2DispatchResult;
    }
    const acceptedAt = plan.events.at(-1)?.occurredAt ?? (yield* DateTime.now);
    const executionAttachment = yield* resolveCommandExecutionAttachment(
      command,
      plan.events,
      execution.snapshotId,
    );
    const cancelledTaskEvent =
      cancelledTask === undefined
        ? undefined
        : yield* makeSystemEvent({
            type: "subagent.updated",
            threadId: cancelledTask.threadId,
            nodeId: cancelledTask.id,
            occurredAt: cancelledTask.updatedAt,
            payload: cancelledTask,
          }).pipe(mapDispatchError(command));
    if (
      command.type === "message.dispatch" &&
      command.dispatchMode.type === "start_immediately" &&
      executionAttachment !== undefined &&
      Option.isSome(executionSql) &&
      (yield* OrdinaryMainReturn)
    ) {
      const draft = plan.events.find(
        (event) => event.type === "run.created" && event.runId === executionAttachment.runId,
      );
      if (draft?.type === "run.created") {
        yield* compactOnReturn(executionAttachment.snapshotId, draft.payload).pipe(
          Effect.provideService(SqlClient.SqlClient, executionSql.value),
        );
      }
    }
    const committed = yield* eventSink
      .commitCommand({
        ...buildCommandCommitInput({
          command,
          plan,
          acceptedAt,
          execution: executionAttachment,
          cancelledTaskEvent,
        }),
        resultProof: queueResultProof(command, plan.events),
      })
      .pipe(mapDispatchError(command));

    const startsQueue =
      command.type === "queued-run.start" ||
      command.type === "queue.resume" ||
      (command.type === "message.dispatch" && command.heldQueueDisposition !== undefined);
    if (!committed.committed && startsQueue) {
      return yield* replayCommandReceipt(command, committed.receipt, committed.storedEvents);
    }
    yield* validateThreadCommandReceipt(command, committed.receipt);
    if (startsQueue) {
      yield* startAcceptedQueue(command, committed.receipt, committed.storedEvents);
    }
    const followUps = planPostCommitFollowUps(command, committed.storedEvents);
    if (followUps.offerDelegatedDeliveriesThreadId !== undefined) {
      yield* mapDispatchError(command)(
        offerDelegatedCompletionDeliveries(followUps.offerDelegatedDeliveriesThreadId),
      );
    }
    if (followUps.offerParentDelegatedDeliveriesThreadId !== undefined) {
      yield* mapDispatchError(command)(
        offerDelegatedCompletionDeliveries(followUps.offerParentDelegatedDeliveriesThreadId),
      );
    }
    if (followUps.advanceQueueAfterSteerFollowUpThreadId !== undefined) {
      yield* mapDispatchError(command)(
        startNextQueuedRun(followUps.advanceQueueAfterSteerFollowUpThreadId, {
          latestRunEnded: true,
        }),
      );
    }

    return {
      sequence: committed.receipt.resultSequence,
      storedEvents: committed.storedEvents,
      ...(committed.committed ? {} : { replayed: true as const }),
    } satisfies OrchestratorV2DispatchResult;
  }, withCommandMetrics);

  const dispatchWithReceiptEffect = (
    command: OrchestrationV2ServerCommand,
    sideChatIds?: ReadonlyArray<ThreadId>,
    cancelledTask?: OrchestrationV2Subagent,
    bindingOpen?: OpenThread | null,
  ) => commitWithReceipt(command, router.plan, sideChatIds, cancelledTask, bindingOpen);

  const remoteTasks = makeRemoteTaskWrites(threadDispatch, (command) =>
    commitWithReceipt(command, () => router.planRemoteTaskMutation(command)),
  );

  const { dispatchWithReceipt, withSubagentParentLock, dispatchRuntimeRequest } =
    makeScopedCommandDispatch({
      projectionStore,
      threadDispatch,
      messageIntake,
      findThread,
      liveSideChatIds,
      dispatchWithReceiptEffect,
    });

  yield* startOrchestratorReactions({
    projectionStore,
    eventSink,
    threadDispatch,
    commitSteer: (command) => commitWithReceipt(command, () => router.planRunControl(command)),
    router,
  });

  const send = makeOwnedBindingSend(
    threadDispatch,
    messageIntake,
    withSubagentParentLock,
    (message, opening) => dispatchWithReceiptEffect(message, [], undefined, opening),
  );

  const controls = OrchestratorV2.of({
    resumeQueuedRuns: resumeQueuedRuns(startNextQueuedRun),
    ...makeDelegationRecovery({
      projectionStore,
      threadDispatch,
      dispatchWithReceiptEffect,
      remoteTasks,
      router,
    }),
    ...makeRestartContinuationReader(router.awaitsRestartContinuation, effectOutbox),
    dispatch: dispatchWithReceipt,
    mutateRemoteTask: remoteTasks.mutateRemoteTask,
    recordAccessRequest: makeAccessRequestWriter(threadDispatch, (command) =>
      commitWithReceipt(command, () => router.planAccessRequestRecord(command)),
    ),
    // Delegation owns the parent lock; its child, origin task and Run commit together.
    requestDelegatedTask: Effect.fn("Execution.requestDelegatedTask")((command, snapshotId) =>
      threadDispatch
        .withLock(command.parentThreadId, dispatchWithReceiptEffect(command))
        .pipe(Effect.provideService(DispatchExecutionSnapshot, snapshotId)),
    ),
    dispatchBindingControl: Effect.fn("OrchestratorV2.dispatchBindingControl")((command) =>
      threadDispatch
        .withLock(command.threadId, dispatchWithReceiptEffect(command))
        .pipe(Effect.asVoid),
    ),
    dispatchRuntimeRequest,
    reconcileSteerClear: Effect.fn("OrchestratorV2.reconcileSteerClear")((input) =>
      dispatchWithReceipt({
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
    ...makeOrchestratorReadFacade({ projectionStore, eventSink }),
  });
  return Context.make(OrchestratorV2, controls).pipe(
    Context.add(BindingSend, send),
    withThreadWrites({
      projectionStore,
      threadDispatch,
      projects,
      idAllocator,
      eventSink,
      commit: (command, plan) => commitWithReceipt(command, () => plan),
    }),
  );
});

export const layer: Layer.Layer<
  OrchestratorV2 | BindingSend | ThreadLinkWrites | ThreadOrganizationWrites | ThreadTitleWrites,
  never,
  | FileSystem.FileSystem
  | Path.Path
  | CommandPolicyV2
  | CommandReceiptStoreV2
  | ContextHandoffServiceV2
  | EffectOutbox.EffectOutboxV2
  | EventSinkV2
  | IdAllocator.IdAllocatorV2
  | ProjectStore.ProjectStoreV2
  | ProviderAdapterRegistryV2
  | ProviderSessionManagerV2
  | ProviderSwitchServiceV2
  | ProjectionStoreV2
  | RuntimePolicyV2
  | ServerSettings.ServerSettingsService
  | TaskFolderStore.TaskFolderStore
  | ThreadForkServiceV2
> = Layer.effectContext(makeOrchestrator()).pipe(
  Layer.provide(Layer.merge(ThreadCommandExecutor.layer, WorktreeSetupTracker.layer)),
);
