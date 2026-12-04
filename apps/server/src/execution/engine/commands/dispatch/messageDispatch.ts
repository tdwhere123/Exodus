import { ReturnUnreadSteer } from "../../../binding/executionDispatch.ts";
import { isServerDelegatedWake } from "../../../binding/systemWakeSnapshot.ts";
import type { makeQueueMutationCommands } from "../queue/queueMutations.ts";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2CheckpointScope,
  OrchestrationV2ContextHandoff,
  OrchestrationV2ContextTransfer,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { RunId } from "@exodus/contracts/protocol/identity";
import { isPlaceholderThreadTitle } from "../../policy/messages/placeholderThreadTitle.ts";
import {
  DispatchExecutionSnapshot,
  readExecutionSnapshot,
} from "../../../binding/executionSnapshots.ts";
import { isolatedWorkerWorkspaceCwd } from "../../projects/RuntimePolicy.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import {
  type CommandPolicyV2,
  isActiveRun,
  isNativeMaintenanceCommand,
} from "../../policy/CommandPolicy.ts";
import { bindingQueueBarrier, hasUserStopHold } from "../../policy/QueuedRunExecutability.ts";
import { applyToProjection, type ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { type CommandDispatchContext, emitCommandEvent } from "../router/context.ts";
import type { CancelUnsettledEffectsSpec } from "../router/dispatchPlan.ts";
import { mapDispatchError, OrchestratorDispatchError } from "../router/errors.ts";
import { pendingThreadTitleGenerationEffect } from "../thread/threadMetadata.ts";
import {
  appendContextHandoffId,
  dispatchProviderThread,
  pendingMergeBackTransfersForThread,
  rootProviderThreadsForProvider,
} from "../thread/contextTransferState.ts";
import {
  isManualContinuationCurrent,
  type MessageDispatchCommand,
  planMessageQueue,
} from "./messageDispatchPlanning.ts";
import { makeMessageAdmission, type AdmittedMessage } from "./messageAdmission.ts";
import { makeMessageRunStart } from "../queue/messageRunStart.ts";
import {
  admitQueuedMergeBack,
  emitMergeBackReservation,
  makePrepareMergeBackHandoff,
} from "./messageMergeBack.ts";

// Clients seed a new thread with its first message, and empty threads start as "New thread" or
// an agent's placeholder. Any other title on a thread without messages was chosen on purpose.
// A fork or side chat starts with a title its first message replaces, so only a rename keeps it.
function hasTitleSetBeforeFirstMessage(
  thread: OrchestrationV2AppThread,
  titleSeed: string | undefined,
): boolean {
  if (thread.titleRenamed === true) return true;
  const title = thread.title.trim();
  return (
    thread.forkedFrom === null &&
    thread.lineage.sideChat !== true &&
    title.length > 0 &&
    title !== "New thread" &&
    !isPlaceholderThreadTitle(title) &&
    title !== titleSeed?.trim()
  );
}

const prepareHeldQueueDispatch = Effect.fn("Orchestrator.prepareHeldQueueDispatch")(function* (
  command: MessageDispatchCommand,
  events: CommandDispatchContext["events"],
  projection: OrchestrationV2ThreadProjection,
  releaseUserStopPause: ReturnType<typeof makeQueueMutationCommands>["releaseUserStopPause"],
) {
  const hold = projection.thread.queuePause?.hold;
  const returningStop = (yield* ReturnUnreadSteer)?.interruptCommandId;
  const isReturningSteer =
    returningStop !== undefined &&
    hold?.interruptCommandId === returningStop &&
    hold.steerClear.status === "returning" &&
    hold.steerClear.messageIds.includes(command.messageId);
  if (hold != null && !isReturningSteer) {
    if (isServerDelegatedWake(command)) {
      return {
        command: { ...command, dispatchMode: { type: "queue_after_active" } as const },
        projection,
      };
    }
    const disposition = command.heldQueueDisposition;
    if (command.createdBy !== "user" || disposition === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Choose whether to resume or clear the paused queue before sending.",
      });
    }
    const released = yield* releaseUserStopPause(
      command,
      events,
      projection,
      disposition.action === "clear_and_send",
    );
    projection = {
      ...projection,
      thread: { ...projection.thread, queuePause: released.queuePause },
      runs: projection.runs.map((run) =>
        released.cancelledRuns.has(run.id) ? { ...run, status: "cancelled" } : run,
      ),
      turnItems: projection.turnItems.filter((item) => !released.reconciledSteerIds.has(item.id)),
    };
    command = {
      ...command,
      dispatchMode: { type: "queue_after_active" },
      deliveryIntent: "auto",
    };
  } else if (command.heldQueueDisposition !== undefined) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: "The user-stop pause has already been resolved.",
    });
  }
  return { command, projection };
});

const emitQueuedRunAdmission = Effect.fnUntraced(function* ({
  idAllocator,
  events,
  command,
  modelSelection,
  now,
  runId,
  rootNodeId,
  projection,
  queuedProviderThread,
  publishProviderThread,
  mergeBackHandoff,
  pendingMergeBackTransfer,
  supersededMergeBackTransfers,
  run,
  attempt,
  rootNode,
  checkpointScope,
  message,
  completeSourcePlan,
}: Pick<CommandDispatchContext, "events"> & {
  readonly idAllocator: Parameters<typeof emitCommandEvent>[0];
  readonly command: MessageDispatchCommand;
  readonly modelSelection: AdmittedMessage["modelSelection"];
  readonly now: DateTime.Utc;
  readonly runId: RunId;
  readonly rootNodeId: OrchestrationV2ExecutionNode["id"];
  readonly projection: OrchestrationV2ThreadProjection;
  readonly queuedProviderThread: OrchestrationV2ProviderThread;
  readonly publishProviderThread: boolean;
  readonly mergeBackHandoff: OrchestrationV2ContextHandoff | null;
  readonly pendingMergeBackTransfer: OrchestrationV2ContextTransfer | undefined;
  readonly supersededMergeBackTransfers: ReadonlyArray<OrchestrationV2ContextTransfer>;
  readonly run: OrchestrationV2Run;
  readonly attempt: OrchestrationV2RunAttempt;
  readonly rootNode: OrchestrationV2ExecutionNode;
  readonly checkpointScope: OrchestrationV2CheckpointScope | null;
  readonly message: OrchestrationV2ConversationMessage;
  readonly completeSourcePlan: AdmittedMessage["completeSourcePlan"];
}) {
  const emitEvent = emitCommandEvent(idAllocator, events, command);
  const runEvent = {
    threadId: command.threadId,
    runId,
    nodeId: rootNodeId,
    providerInstanceId: modelSelection.instanceId,
    occurredAt: now,
  };
  if (publishProviderThread) {
    yield* emitEvent({
      type: "provider-thread.updated",
      threadId: command.threadId,
      providerInstanceId: modelSelection.instanceId,
      occurredAt: now,
      payload: queuedProviderThread,
    });
  }
  yield* emitMergeBackReservation({
    idAllocator,
    events,
    command,
    modelSelection,
    now,
    runId,
    pendingMergeBackTransfer,
    supersededMergeBackTransfers,
    mergeBackHandoff,
  });
  yield* emitEvent({
    type: "run.created",
    ...runEvent,
    payload: run,
  });
  yield* completeSourcePlan(now);
  yield* emitEvent({
    type: "run-attempt.created",
    ...runEvent,
    payload: attempt,
  });
  yield* emitEvent({
    type: "node.updated",
    ...runEvent,
    payload: rootNode,
  });
  if (checkpointScope !== null) {
    yield* emitEvent({
      type: "checkpoint-scope.created",
      ...runEvent,
      payload: checkpointScope,
    });
  }
  yield* emitEvent({
    type: "message.updated",
    ...runEvent,
    payload: message,
  });
  const existingItem = projection.turnItems.find(
    (item) => item.type === "user_message" && item.messageId === command.messageId,
  );
  if (existingItem?.type === "user_message") {
    yield* emitEvent({
      type: "turn-item.updated",
      ...runEvent,
      payload: {
        ...existingItem,
        runId,
        nodeId: rootNodeId,
        providerThreadId: queuedProviderThread.id,
        providerTurnId: null,
        inputIntent: "queued_turn",
        status: "pending",
        startedAt: null,
        completedAt: null,
        updatedAt: now,
      },
    });
  }
});

export function makeMessageDispatchCommands(
  dependencies: Parameters<typeof makeMessageAdmission>[0] &
    Parameters<typeof makeMessageRunStart>[0] & {
      readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getMessageCount" | "getThread">;
      readonly commandPolicy: Pick<CommandPolicyV2["Service"], "ensureQueuedMessages">;
      readonly releaseUserStopPause: ReturnType<
        typeof makeQueueMutationCommands
      >["releaseUserStopPause"];
      readonly stopRunForQueuedCommand: (
        input: CommandDispatchContext & {
          readonly command: MessageDispatchCommand;
          readonly targetRunId: RunId | undefined;
          readonly reason: string;
        },
      ) => Effect.Effect<CancelUnsettledEffectsSpec | undefined, OrchestratorDispatchError>;
    },
) {
  const {
    idAllocator,
    projectionStore,
    providerAdapters,
    commandPolicy,
    runtimePolicy,
    checkpointService,
    nextRunOrdinal,
    stopReachedRun,
    stopRunForQueuedCommand,
    releaseUserStopPause,
  } = dependencies;
  const { loadMessageProjection, admitMessage } = makeMessageAdmission(dependencies);
  const startMessageRun = makeMessageRunStart(dependencies);
  const prepareMergeBackHandoff = makePrepareMergeBackHandoff(dependencies);
  const admitQueuedMergeBackForDispatch = admitQueuedMergeBack(prepareMergeBackHandoff);
  const emit = (events: CommandDispatchContext["events"], command: MessageDispatchCommand) =>
    emitCommandEvent(idAllocator, events, command);

  // Metadata effects are part of the dispatch span and precede mode admission.
  const prepareDispatchThread = Effect.fnUntraced(function* (
    command: MessageDispatchCommand,
    { events, effects }: CommandDispatchContext,
    projection: OrchestrationV2ThreadProjection,
  ) {
    const emitEvent = emit(events, command);
    if (projection.thread.worktreePath === null) {
      const snapshotId = yield* DispatchExecutionSnapshot;
      const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
      const snapshot =
        snapshotId === undefined || Option.isNone(sql)
          ? undefined
          : yield* readExecutionSnapshot({ snapshotId }).pipe(
              Effect.provideService(SqlClient.SqlClient, sql.value),
              Effect.orElseSucceed(() => undefined),
            );
      const admittedCwd = isolatedWorkerWorkspaceCwd({
        projectId: projection.thread.projectId,
        threadWorktreePath: null,
        admittedCwd: snapshot?.workspaceIdentity.cwd ?? null,
      });
      if (admittedCwd !== null) {
        const now = yield* DateTime.now;
        const event = yield* emitEvent({
          type: "thread.metadata-updated",
          threadId: command.threadId,
          providerInstanceId: projection.thread.providerInstanceId,
          occurredAt: now,
          payload: { ...projection.thread, worktreePath: admittedCwd, updatedAt: now },
        });
        projection = applyToProjection(projection, event);
      }
    }
    if (projection.thread.lastVisitedAt === null && !isNativeMaintenanceCommand(command)) {
      const now = yield* DateTime.now;
      // Backdate the first dispatch watermark so same-millisecond completions still count as unread.
      const event = yield* emitEvent({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        providerInstanceId: projection.thread.providerInstanceId,
        occurredAt: now,
        payload: {
          ...projection.thread,
          lastVisitedAt: DateTime.subtract(now, { milliseconds: 1 }),
        },
      });
      projection = applyToProjection(projection, event);
    }

    // A run the thread queues for itself continues the task of the run that sent it.
    const continuedTaskId = projection.runs.find((run) =>
      command.restartContinuationOfRunId === undefined
        ? command.senderThreadId === command.threadId && isActiveRun(run)
        : run.id === command.restartContinuationOfRunId,
    )?.delegatedTaskId;

    if (projection.thread.settledOverride !== null) {
      const now = yield* DateTime.now;
      const thread: OrchestrationV2AppThread = {
        ...projection.thread,
        settledOverride: null,
        settledAt: null,
        unsettledAt:
          projection.thread.settledOverride === "active"
            ? (projection.thread.unsettledAt ?? null)
            : now,
        updatedAt: now,
      };
      const event = yield* emitEvent({
        type: "thread.unsettled",
        threadId: command.threadId,
        providerInstanceId: thread.providerInstanceId,
        occurredAt: now,
        payload: thread,
      });
      projection = applyToProjection(projection, event);
    }
    // Background wakes and delegated completions continue work the user already snoozed, so
    // only a message someone actually sent ends the snooze.
    const automaticWake =
      command.notification !== undefined || command.delegatedCompletion !== undefined;
    if (projection.thread.snoozedUntil != null && !automaticWake) {
      const now = yield* DateTime.now;
      const thread: OrchestrationV2AppThread = {
        ...projection.thread,
        snoozedUntil: null,
        snoozedAt: null,
        updatedAt: now,
      };
      const event = yield* emitEvent({
        type: "thread.unsnoozed",
        threadId: command.threadId,
        providerInstanceId: thread.providerInstanceId,
        occurredAt: now,
        payload: thread,
      });
      projection = applyToProjection(projection, event);
    }
    const userMessages = projection.messages.filter((message) => message.role === "user");
    // The recent runs of a compacted thread can hold only a `/compact` while an older prompt
    // exists, so when every loaded prompt is one, every user message is checked.
    const onlyMaintenanceHistory = [
      ...userMessages,
      ...projection.turnItems.flatMap((item) => (item.type === "user_message" ? [item] : [])),
    ].every(isNativeMaintenanceCommand)
      ? projectionStore
          .getThreadRecords(command.threadId, ["messages"], { messageRoles: ["user"] })
          .pipe(
            // A thread this command creates has no stored messages yet.
            Effect.catchTags({
              ProjectionStoreThreadNotFoundError: () => Effect.succeed({ messages: [] }),
            }),
            Effect.map(({ messages }) => [...messages, ...userMessages]),
            Effect.map((all) => all.length > 0 && all.every(isNativeMaintenanceCommand)),
            mapDispatchError(command),
          )
      : Effect.succeed(false);
    // A thread named before its first message (for example by an MCP launch that tracks an issue)
    // keeps that name instead of a title generated from a terse prompt such as "work on this".
    const seedsUntitledThread =
      command.titleSeed !== undefined &&
      (yield* projectionStore.getMessageCount(command.threadId).pipe(mapDispatchError(command))) ===
        0 &&
      !hasTitleSetBeforeFirstMessage(projection.thread, command.titleSeed);
    if (
      !isNativeMaintenanceCommand(command) &&
      (yield* DispatchExecutionSnapshot) === undefined &&
      (seedsUntitledThread ||
        (command.createdBy === "user" &&
          // A draft opened by `/compact` is titled after it, so only a chosen title stays here.
          projection.thread.titleRenamed !== true &&
          (yield* onlyMaintenanceHistory)))
    ) {
      const now = yield* DateTime.now;
      const thread: OrchestrationV2AppThread = {
        ...projection.thread,
        title: command.titleSeed ?? projection.thread.title,
        titleRegeneration: { requestId: command.commandId, startedAt: now },
        updatedAt: now,
      };
      const event = yield* emitEvent({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        providerInstanceId: thread.providerInstanceId,
        occurredAt: now,
        payload: thread,
      });
      yield* Ref.update(effects, (existing) => [
        ...existing,
        pendingThreadTitleGenerationEffect(command.commandId, command.threadId, {
          type: "initial",
          messageId: command.messageId,
        }),
      ]);
      projection = applyToProjection(projection, event);
    }

    return { projection, continuedTaskId };
  });

  // Queue admission and its optional Stop share the dispatch transaction and span.
  const queueMessage = Effect.fnUntraced(function* ({
    command,
    events,
    effects,
    projection,
    admitted,
    continuedTaskId,
    activeProviderThread,
    queue,
    queueBehindRun,
    modelSelection,
    pendingMergeBackTransfers,
  }: CommandDispatchContext & {
    readonly command: MessageDispatchCommand;
    readonly projection: OrchestrationV2ThreadProjection;
    readonly admitted: AdmittedMessage;
    readonly continuedTaskId: OrchestrationV2Run["delegatedTaskId"];
    readonly activeProviderThread: OrchestrationV2ProviderThread | undefined;
    readonly queue: ReturnType<typeof planMessageQueue>;
    readonly queueBehindRun: OrchestrationV2Run;
    readonly modelSelection: AdmittedMessage["modelSelection"];
    readonly pendingMergeBackTransfers: ReturnType<typeof pendingMergeBackTransfersForThread>;
  }) {
    const {
      activeRun,
      worktreeMissingRun,
      steerFollowUpSource,
      followsThreadSelection,
      worktreeSetupUnresolved,
    } = queue;
    const {
      delegatedCompletion,
      dispatchText,
      notification,
      queuedRunStop,
      steerWhenReadyRunId,
      completeSourcePlan,
      freshContext,
      output,
    } = admitted;
    const queueProviderThread =
      activeProviderThread ??
      projection.providerThreads.find(
        (candidate) => candidate.id === queueBehindRun.providerThreadId,
      );
    if (queueProviderThread === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Active run ${queueBehindRun.id} has no provider thread for queued dispatch.`,
      });
    }
    const now = yield* DateTime.now;
    const ordinal = nextRunOrdinal(projection);
    const runId = idAllocator.derive.run({ threadId: command.threadId, ordinal });
    const targetProviderThread = freshContext
      ? undefined
      : modelSelection.instanceId === queueProviderThread.providerInstanceId
        ? queueProviderThread
        : rootProviderThreadsForProvider(projection, modelSelection.instanceId)[0];
    const queuedAdapter = yield* providerAdapters
      .get(modelSelection.instanceId)
      .pipe(mapDispatchError(command));
    const selectedSessionId = targetProviderThread?.providerSessionId;
    const selectedProviderSession =
      selectedSessionId == null
        ? undefined
        : projection.providerSessions.find((candidate) => candidate.id === selectedSessionId);
    const queuedCapabilities =
      selectedProviderSession?.capabilities ??
      (yield* queuedAdapter.getCapabilities().pipe(mapDispatchError(command)));
    yield* mapDispatchError(command)(
      commandPolicy.ensureQueuedMessages({
        commandId: command.commandId,
        threadId: command.threadId,
        providerInstanceId: modelSelection.instanceId,
        capabilities: queuedCapabilities,
      }),
    );
    const reservedProviderThread: OrchestrationV2ProviderThread = targetProviderThread ?? {
      id: idAllocator.derive.providerThread({
        driver: queuedAdapter.driver,
        nativeThreadId: `pending:${runId}`,
      }),
      driver: queuedAdapter.driver,
      providerInstanceId: modelSelection.instanceId,
      providerSessionId: null,
      appThreadId: command.threadId,
      ownerNodeId: null,
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      status: "not_loaded",
      firstRunOrdinal: null,
      lastRunOrdinal: null,
      handoffIds: [],
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
    };
    const { pendingMergeBackTransfer, supersededMergeBackTransfers, mergeBackHandoff } =
      yield* admitQueuedMergeBackForDispatch({
        command,
        pendingMergeBackTransfers,
        freshContext,
        modelSelection,
        now,
        runId,
        toProviderThreadId: reservedProviderThread.id,
        capabilities: queuedCapabilities,
      });
    const handoffId = mergeBackHandoff?.id ?? null;
    const queuedProviderThread: OrchestrationV2ProviderThread = {
      ...reservedProviderThread,
      handoffIds: appendContextHandoffId(reservedProviderThread.handoffIds, handoffId),
    };
    const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
    const rootNodeId = idAllocator.derive.rootNode({ runId });
    const checkpointScope =
      queueBehindRun.status === "preparing" || worktreeMissingRun !== undefined
        ? null
        : yield* runtimePolicy.resolve({ thread: projection.thread, modelSelection }).pipe(
            Effect.flatMap((resolvedRuntimePolicy) =>
              checkpointService.prepareRootRunScope({
                threadId: command.threadId,
                runId,
                rootNodeId,
                providerThreadId: queuedProviderThread.id,
                cwd:
                  resolvedRuntimePolicy.cwd ??
                  selectedProviderSession?.cwd ??
                  projection.thread.worktreePath ??
                  process.cwd(),
                createdAt: now,
              }),
            ),
            mapDispatchError(command),
          );
    const queueIsHeld = projection.runs.some(
      (candidate) => candidate.status === "queued" && candidate.queueHeld === true,
    );
    // Buffered wakes need an Exodus run for output the CLI already started producing.
    // Stop still holds wakes that arrive before the active run settles.
    const wakeSkipsHold =
      !worktreeSetupUnresolved &&
      activeRun !== undefined &&
      queueIsHeld &&
      command.createdBy === "agent" &&
      command.creationSource === "provider" &&
      !(yield* stopReachedRun(command, command.threadId, activeRun.id));
    const run: OrchestrationV2Run = {
      id: runId,
      threadId: command.threadId,
      ordinal,
      providerInstanceId: modelSelection.instanceId,
      modelSelection,
      providerThreadId: queuedProviderThread.id,
      userMessageId: command.messageId,
      rootNodeId,
      activeAttemptId: attemptId,
      status: "queued",
      ...(steerWhenReadyRunId === undefined ? {} : { steerWhenReadyRunId }),
      // A restart cancels its run; nobody knows whether the provider read the steer, so a person decides.
      ...(worktreeMissingRun !== undefined ||
      steerFollowUpSource?.status === "cancelled" ||
      (activeRun !== undefined && queueIsHeld && !wakeSkipsHold)
        ? { queueHeld: true }
        : {}),
      queuePosition: ordinal,
      queueRevision: 0,
      requestedAt: now,
      startedAt: null,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: handoffId,
      ...(command.sourcePlanRef === undefined ? {} : { sourcePlanRef: command.sourcePlanRef }),
      ...(command.restartContinuationOfRunId === undefined
        ? {}
        : { restartContinuationOfRunId: command.restartContinuationOfRunId }),
      ...(command.manualContinuationOfRunId === undefined
        ? {}
        : { manualContinuationOfRunId: command.manualContinuationOfRunId }),
      ...(command.usageLimitContinuationOfRunId === undefined
        ? {}
        : { usageLimitContinuationOfRunId: command.usageLimitContinuationOfRunId }),
      ...(continuedTaskId === undefined ? {} : { delegatedTaskId: continuedTaskId }),
      ...(freshContext ? { freshContext: true } : {}),
      ...output,
    };
    const attempt: OrchestrationV2RunAttempt = {
      id: attemptId,
      runId,
      attemptOrdinal: 1,
      rootNodeId,
      providerInstanceId: modelSelection.instanceId,
      providerThreadId: queuedProviderThread.id,
      providerTurnId: null,
      reason: "initial",
      status: "pending",
      startedAt: null,
      completedAt: null,
    };
    const rootNode: OrchestrationV2ExecutionNode = {
      id: rootNodeId,
      threadId: command.threadId,
      runId,
      parentNodeId: null,
      rootNodeId,
      kind: "root_turn",
      status: "pending",
      countsForRun: true,
      providerThreadId: queuedProviderThread.id,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: checkpointScope?.id ?? null,
      startedAt: null,
      completedAt: null,
    };
    const message: OrchestrationV2ConversationMessage = {
      createdBy: command.createdBy,
      creationSource: command.creationSource,
      ...(command.scheduledTaskId === undefined
        ? {}
        : { scheduledTaskId: command.scheduledTaskId }),
      ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
      ...(command.linkedSender === undefined ? {} : { linkedSender: command.linkedSender }),
      ...(command.idleCompaction === undefined ? {} : { idleCompaction: command.idleCompaction }),
      ...(followsThreadSelection ? { followsThreadSelection: true as const } : {}),
      id: command.messageId,
      threadId: command.threadId,
      runId,
      nodeId: rootNodeId,
      role: "user",
      text: dispatchText,
      ...(command.context ? { context: command.context } : {}),
      attachments: command.attachments,
      streaming: false,
      createdAt: now,
      updatedAt: now,
      ...(delegatedCompletion === undefined ? {} : { delegatedCompletion }),
      ...(notification === undefined ? {} : { notification }),
    };
    yield* emitQueuedRunAdmission({
      idAllocator,
      events,
      command,
      modelSelection,
      now,
      runId,
      rootNodeId,
      projection,
      queuedProviderThread,
      publishProviderThread: targetProviderThread === undefined || mergeBackHandoff !== null,
      mergeBackHandoff,
      pendingMergeBackTransfer,
      supersededMergeBackTransfers,
      run,
      attempt,
      rootNode,
      checkpointScope,
      message,
      completeSourcePlan,
    });
    if (queuedRunStop !== undefined) {
      return yield* stopRunForQueuedCommand({
        command,
        events,
        effects,
        targetRunId: queuedRunStop.runId,
        reason: queuedRunStop.reason,
      });
    }
  });

  const dispatchMessage = Effect.fn("Orchestrator.dispatchMessage")(function* (
    command: MessageDispatchCommand,
    events: CommandDispatchContext["events"],
    effects: CommandDispatchContext["effects"],
  ) {
    if (command.usageLimitContinuationOfRunId !== undefined) {
      const thread = yield* projectionStore
        .getThread(command.threadId)
        .pipe(mapDispatchError(command));
      if (hasUserStopHold(thread)) return;
    }
    let loadedProjection = yield* loadMessageProjection(command, events);
    if (loadedProjection === undefined) return;
    // Admission checked the persisted request, run, and reset under the thread lock.
    if (
      command.usageLimitContinuationOfRunId !== undefined &&
      bindingQueueBarrier(loadedProjection) !== undefined
    ) {
      return;
    }
    const preparedQueue = yield* prepareHeldQueueDispatch(
      command,
      events,
      loadedProjection,
      releaseUserStopPause,
    );
    command = preparedQueue.command;
    loadedProjection = preparedQueue.projection;
    const sourceRunId = command.manualContinuationOfRunId;
    if (sourceRunId !== undefined && !isManualContinuationCurrent(loadedProjection, sourceRunId)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The source run no longer has its latest execution attempt.",
      });
    }
    const { projection, continuedTaskId } = yield* prepareDispatchThread(
      command,
      { events, effects },
      loadedProjection,
    );
    const admitted = yield* admitMessage(command, { events, effects }, projection);
    if (admitted === undefined) return;

    const { dispatchMode, delegatedCompletion, steerWhenReadyRunId, queuedRunStop, freshContext } =
      admitted;
    const activeProviderThread = dispatchProviderThread(
      projection,
      { ...command, delegatedCompletion },
      freshContext,
    );
    const queue = planMessageQueue({
      projection,
      command,
      dispatchMode,
      delegatedCompletion,
      steerWhenReadyRunId,
      stopsActiveRun: queuedRunStop !== undefined,
      now: yield* DateTime.now,
    });
    const modelSelection = queue.queuedModelSelection ?? admitted.modelSelection;
    const pendingMergeBackTransfers = pendingMergeBackTransfersForThread(projection);
    if (queue.queueBehindRun !== undefined) {
      return yield* queueMessage({
        command,
        events,
        effects,
        projection,
        admitted,
        continuedTaskId,
        activeProviderThread,
        queue,
        queueBehindRun: queue.queueBehindRun,
        modelSelection,
        pendingMergeBackTransfers,
      });
    }
    if (queue.barrier !== undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The thread is not ready to start a new run.",
      });
    }
    yield* startMessageRun({
      command,
      events,
      effects,
      projection,
      admitted,
      continuedTaskId,
      activeProviderThread,
      modelSelection,
      followsThreadSelection: queue.followsThreadSelection,
      pendingMergeBackTransfers,
    });
  });
  return { dispatchMessage };
}
