import {
  CommandId,
  type MessageId,
  type RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  ModelSelection,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import { resolveProviderInstanceEnabled } from "@exodus/contracts/host";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import { modelSelectionsEqual } from "@exodus/shared/model";
import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@exodus/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import type { ServerSettingsService } from "../../../../host/settings/serverSettings.ts";
import { contextBoundaryOrdinal } from "../../policy/messages/contextBoundary.ts";
import { isBufferedProviderNotification } from "../../policy/NotificationMailbox.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import type { ProviderSwitchServiceV2 } from "../../sessions/ProviderSwitchService.ts";
import { bindingQueueBarrier, queuedRunCandidates } from "../../policy/QueuedRunExecutability.ts";
import {
  followsCurrentConversation,
  queuedRunsInDeliveryOrder,
} from "../../policy/QueuedRunOrder.ts";
import { emitCommandEvent } from "../router/context.ts";
import {
  dispatchProviderThread,
  mergeBackReleaseEvents,
  pendingForkTransferForThread,
  providerThreadPredatesBoundary,
  rootProviderThreadsForProvider,
  sessionsReleasedByFreshContext,
  uniqueSessions,
} from "../thread/contextTransferState.ts";
import {
  mapDispatchError,
  mapProjectionError,
  type OrchestratorProjectionError,
} from "../router/errors.ts";
import { queuedRunCancellationEvents } from "./queueMutations.ts";
import { sessionHasBackgroundWork } from "../thread/threadMetadata.ts";
import type { makeQueuedRunRecovery, WriteQueueEvents } from "./queuedRunRecovery.ts";

interface QueuedRunTargets {
  readonly queuedRunId?: RunId | undefined;
  readonly allowedRunIds?: ReadonlySet<RunId> | undefined;
}

interface QueueStartOptions extends QueuedRunTargets {
  readonly failedRunId?: RunId;
  readonly endedRunId?: RunId;
  /** Treat the latest executed run as the one that just ended, as its run-end handler would. */
  readonly latestRunEnded?: boolean;
  readonly userStarted?: boolean;
  readonly replayingReceipt?: boolean;
  readonly releasedPauseVersion?: number | undefined;
}

function matchesQueuedRunTarget(runId: RunId, targets: QueuedRunTargets = {}): boolean {
  return (
    (targets.queuedRunId === undefined || runId === targets.queuedRunId) &&
    (targets.allowedRunIds?.has(runId) ?? true)
  );
}

const MERGE_BACK_RECORD_FIELDS = ["contextTransfers", "contextHandoffs"] as const;
const FAILED_START_RECORD_FIELDS = [
  "runs",
  "nodes",
  "attempts",
  "providerThreads",
  "turnItems",
  "messages",
  "providerSessions",
  ...MERGE_BACK_RECORD_FIELDS,
] as const;

function withMergeBackRecords<P extends object>(
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">,
  threadId: ThreadId,
  projection: P,
) {
  return projectionStore
    .getThreadRecords(threadId, MERGE_BACK_RECORD_FIELDS)
    .pipe(Effect.map((records) => ({ ...projection, ...records })));
}

function makeEmitQueuedRunCancellation(
  idAllocator: IdAllocatorV2["Service"],
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">,
) {
  return Effect.fn("Orchestrator.emitQueuedRunCancellation")(function* (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "attempts">;
    readonly run: OrchestrationV2Run;
    readonly now: DateTime.Utc;
  }) {
    const emitEvent = emitCommandEvent(idAllocator, input.events, input.command);
    const projection = yield* withMergeBackRecords(
      projectionStore,
      input.run.threadId,
      input.projection,
    ).pipe(mapDispatchError(input.command));
    for (const event of queuedRunCancellationEvents(projection, input.run, input.now)) {
      yield* emitEvent(event);
    }
  });
}

function queueHoldEvents(
  runs: ReadonlyArray<OrchestrationV2Run>,
  now: DateTime.Utc,
): ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> {
  return runs.map((run) => ({
    type: "run.updated",
    threadId: run.threadId,
    runId: run.id,
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
    payload: { ...run, queueHeld: true },
  }));
}

function readQueuedRunClaim(
  projection: OrchestrationV2ThreadProjection,
  queuedRun: OrchestrationV2Run,
  queuedMessage: OrchestrationV2ConversationMessage | undefined,
  nextRunOrdinal: (projection: Pick<OrchestrationV2ThreadProjection, "runs">) => number,
) {
  // Move queued ordinals after runs that started while they waited to preserve transcript and checkpoint order.
  // Started runs have prompts; cancelled queued messages do not.
  const startedAhead = projection.runs.some(
    (run) =>
      run.ordinal > queuedRun.ordinal &&
      run.status !== "queued" &&
      (run.startedAt !== null || (run.status !== "cancelled" && run.status !== "rolled_back")),
  );
  const ordinal = startedAhead ? nextRunOrdinal(projection) : queuedRun.ordinal;
  const commandId = CommandId.make(`command:system:start-queued:${queuedRun.id}`);
  const rootNodeId = queuedRun.rootNodeId;
  const attemptId = queuedRun.activeAttemptId;
  const providerThreadId = queuedRun.providerThreadId;
  if (rootNodeId === null || attemptId === null || providerThreadId === null) return;

  const rootNode = projection.nodes.find((candidate) => candidate.id === rootNodeId);
  const attempt = projection.attempts.find((candidate) => candidate.id === attemptId);
  const legacyQueuedTurnItem = projection.turnItems.find(
    (candidate): candidate is Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }> =>
      candidate.type === "user_message" &&
      candidate.runId === queuedRun.id &&
      candidate.messageId === queuedRun.userMessageId,
  );
  const storedProviderThread = projection.providerThreads.find(
    (candidate) => candidate.id === providerThreadId,
  );
  const storedCheckpointScope = projection.checkpointScopes.find(
    (scope) => scope.id === rootNode?.checkpointScopeId,
  );
  if (
    rootNode === undefined ||
    attempt === undefined ||
    queuedMessage === undefined ||
    storedProviderThread === undefined ||
    (rootNode.checkpointScopeId !== null && storedCheckpointScope === undefined)
  ) {
    return;
  }

  return {
    commandId,
    ordinal,
    rootNode,
    attempt,
    legacyQueuedTurnItem,
    storedProviderThread,
    storedCheckpointScope,
    queuedMessage,
  };
}

type QueueStartProjection = Pick<
  ProjectionStoreV2["Service"],
  "getThreadRecords" | "canStartQueuedRun"
>;

type QueueStartRecovery = Pick<
  ReturnType<typeof makeQueuedRunRecovery>,
  "claimQueuedRun" | "releaseUnattendedHolds" | "requeueUnreadSteers"
>;

function continueAfterProviderHold(options: QueueStartOptions): QueueStartOptions {
  // Recheck other providers without inheriting the failure of the one just held.
  return {
    queuedRunId: options.queuedRunId,
    allowedRunIds: options.allowedRunIds,
    releasedPauseVersion: options.releasedPauseVersion,
    ...(options.userStarted === true ? { userStarted: true } : {}),
  };
}

function makeQueueProgress<E>(
  startNextQueuedRun: (threadId: ThreadId, options: QueueStartOptions) => Effect.Effect<void, E>,
  {
    releaseUnattendedHolds,
    requeueUnreadSteers,
  }: Pick<
    ReturnType<typeof makeQueuedRunRecovery>,
    "releaseUnattendedHolds" | "requeueUnreadSteers"
  >,
) {
  // Live terminal advancement and accepted commands reach the same claim under the caller's lock.
  const advanceAfterTerminal = Effect.fn("BindingQueue.advanceAfterTerminal")(function* (
    threadId: ThreadId,
    run: Pick<OrchestrationV2Run, "id" | "status">,
  ) {
    if (run.status === "completed") yield* releaseUnattendedHolds(threadId, run.id);
    yield* requeueUnreadSteers(threadId, [run.id]).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to read unread steers", { threadId, cause }),
      ),
    );
    yield* startNextQueuedRun(threadId, {
      endedRunId: run.id,
      ...(run.status === "failed" ? { failedRunId: run.id } : {}),
    });
  });

  const advanceAfterLatestTerminal = Effect.fn("BindingQueue.advanceAfterLatestTerminal")(
    (threadId: ThreadId) => startNextQueuedRun(threadId, { latestRunEnded: true }),
  );

  return {
    advanceAfterTerminal,
    advanceAfterSteer: advanceAfterLatestTerminal,
    catchUpBeforeSend: Effect.fn("BindingQueue.catchUpBeforeSend")((threadId: ThreadId) =>
      requeueUnreadSteers(threadId).pipe(Effect.andThen(advanceAfterLatestTerminal(threadId))),
    ),
    startSelected: Effect.fn("BindingQueue.startSelected")(
      (threadId: ThreadId, runId: RunId, replayingReceipt: boolean) =>
        startNextQueuedRun(threadId, { userStarted: true, queuedRunId: runId, replayingReceipt }),
    ),
    startReleased: Effect.fn("BindingQueue.startReleased")(
      (
        threadId: ThreadId,
        allowedRunIds: ReadonlySet<RunId>,
        replayingReceipt: boolean,
        releasedPauseVersion?: number,
      ) =>
        startNextQueuedRun(threadId, {
          userStarted: true,
          allowedRunIds,
          replayingReceipt,
          releasedPauseVersion,
        }),
    ),
  };
}

export function makeQueuedRunStart({
  projectionStore,
  idAllocator,
  providerAdapters,
  providerSwitchService,
  serverSettings,
  providerSessions,
  nextRunOrdinal,
  readCommandProjection,
  nextTurnItemOrdinal,
  writeSystemEvents,
  recovery,
}: {
  readonly projectionStore: QueueStartProjection;
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly providerAdapters: Pick<ProviderAdapterRegistryV2["Service"], "get">;
  readonly providerSwitchService: Pick<ProviderSwitchServiceV2["Service"], "plan">;
  readonly serverSettings: Pick<ServerSettingsService["Service"], "getSettings">;
  readonly providerSessions: Parameters<typeof sessionHasBackgroundWork>[0];
  readonly nextRunOrdinal: (projection: Pick<OrchestrationV2ThreadProjection, "runs">) => number;
  readonly readCommandProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadProjection, OrchestratorProjectionError>;
  readonly nextTurnItemOrdinal: (
    projection: Pick<OrchestrationV2ThreadProjection, "thread" | "turnItems">,
  ) => Effect.Effect<number, OrchestratorProjectionError>;
  readonly writeSystemEvents: WriteQueueEvents;
  readonly recovery: QueueStartRecovery;
}) {
  const emitQueuedRunCancellation = makeEmitQueuedRunCancellation(idAllocator, projectionStore);

  const failQueuedRunStart = Effect.fn("Orchestrator.failQueuedRunStart")(function* (
    threadId: ThreadId,
    cause: unknown,
    runId: RunId,
  ) {
    const projection = yield* projectionStore.getThreadRecords(
      threadId,
      FAILED_START_RECORD_FIELDS,
      { turnItemTypes: ["user_message"], messageRoles: ["user"] },
    );
    const queuedRun = projection.runs.find((run) => run.id === runId && run.status === "queued");
    if (queuedRun === undefined) return;
    // A steer that fell back to the queue keeps its user item, hidden while the
    // run is queued. Republish it before the failure so clients whose bounded
    // snapshot omitted it can show the prompt beside the error.
    const retainedUserItems = projection.turnItems.filter(
      (item) => item.type === "user_message" && item.runId === queuedRun.id,
    );
    const now = yield* DateTime.now;
    const rootNode = projection.nodes.find((node) => node.id === queuedRun.rootNodeId);
    const attempt = projection.attempts.find((entry) => entry.id === queuedRun.activeAttemptId);
    const providerThread = projection.providerThreads.find(
      (entry) => entry.id === queuedRun.providerThreadId,
    );
    const handoffUnsupported =
      typeof cause === "object" &&
      cause !== null &&
      "_tag" in cause &&
      cause._tag === "CommandPolicyCapabilityUnsupportedError";
    const failureCause =
      typeof cause === "object" &&
      cause !== null &&
      "_tag" in cause &&
      cause._tag === "OrchestratorDispatchError" &&
      "cause" in cause
        ? cause.cause
        : cause;
    const failure = makeProviderFailure({
      cause: failureCause,
      code: handoffUnsupported ? "context_handoff_unsupported" : "queued_start_failed",
      class: handoffUnsupported ? "validation_error" : "unknown",
    });
    const scope = {
      threadId,
      runId: queuedRun.id,
      ...(rootNode === undefined ? {} : { nodeId: rootNode.id }),
      providerInstanceId: queuedRun.providerInstanceId,
      occurredAt: now,
    };
    const events: Array<Omit<OrchestrationV2DomainEvent, "id">> = retainedUserItems.map((item) => ({
      ...scope,
      type: "turn-item.updated",
      payload: { ...item, status: "failed", completedAt: now, updatedAt: now },
    }));
    if (attempt !== undefined && rootNode !== undefined) {
      events.push({
        ...scope,
        type: "run-attempt.updated",
        payload: { ...attempt, status: "failed", completedAt: now },
      });
    }
    if (rootNode !== undefined) {
      events.push({
        ...scope,
        type: "node.updated",
        payload: { ...rootNode, status: "failed", completedAt: now },
      });
      if (providerThread !== undefined) {
        events.push({
          ...scope,
          type: "turn-item.updated",
          payload: {
            id: idAllocator.derive.turnItemFromProviderItem({
              driver: providerThread.driver,
              nativeItemId: `queued-start-failure:${queuedRun.id}`,
            }),
            threadId,
            runId: queuedRun.id,
            nodeId: rootNode.id,
            providerThreadId: providerThread.id,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: yield* nextTurnItemOrdinal(projection),
            status: "failed",
            title: "Queued provider could not start",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "error",
            failure,
          },
        });
      }
    }
    events.push(...mergeBackReleaseEvents(projection, queuedRun, now), {
      ...scope,
      type: "run.updated",
      payload: { ...queuedRun, status: "failed", queuePosition: null, completedAt: now },
    });
    yield* writeSystemEvents(events);
  });

  const isStaleQuestionWake = Effect.fn("Orchestrator.isStaleQuestionWake")(function* (
    projection: Pick<OrchestrationV2ThreadProjection, "thread" | "subagents">,
    messageId: MessageId,
    notification: OrchestrationV2ThreadProjection["messages"][number]["notification"],
  ) {
    if (notification?.source.kind !== "delegated_task" || notification.outcome !== "updated")
      return false;
    const source = notification.source;
    const threadId = projection.thread.id;
    const task =
      projection.subagents.find((candidate) => source.taskIds.includes(candidate.id)) ??
      // Command projections omit settled tasks whose result was already handed over.
      (yield* projectionStore
        .getThreadRecords(threadId, ["subagents"], { subagentIds: source.taskIds })
        .pipe(mapProjectionError(threadId))).subagents[0];
    if (task === undefined) return false;
    const childThreadId = task.childThreadId;
    if (
      childThreadId === null ||
      ["completed", "failed", "cancelled", "interrupted"].includes(task.status)
    )
      return true;
    const child = yield* projectionStore
      .getThreadRecords(childThreadId, ["runtimeRequests"])
      .pipe(mapProjectionError(childThreadId));
    return !child.runtimeRequests.some(
      (request) =>
        request.kind === "user_input" &&
        request.status === "pending" &&
        messageId === `message:delegated-task-question:${threadId}:${request.id}`,
    );
  });

  const writeQueueWakeEvents = Effect.fn("Orchestrator.writeQueueWakeEvents")(function* (
    projection: OrchestrationV2ThreadProjection,
    staleWakes: ReadonlySet<RunId>,
    now: DateTime.Utc,
  ) {
    if (staleWakes.size === 0) return;
    const mergeBack = yield* withMergeBackRecords(
      projectionStore,
      projection.thread.id,
      projection,
    ).pipe(mapProjectionError(projection.thread.id));
    const events = projection.runs.flatMap((run) =>
      staleWakes.has(run.id) ? queuedRunCancellationEvents(mergeBack, run, now) : [],
    );
    yield* writeSystemEvents(events);
  });

  const planQueuedProviderSwitch = Effect.fn("Orchestrator.planQueuedProviderSwitch")(function* (
    projection: OrchestrationV2ThreadProjection,
    modelSelection: ModelSelection,
    activeProviderThread: OrchestrationV2ProviderThread | undefined,
    followsCurrent: boolean,
    commandId: CommandId,
  ) {
    const mapStartError = mapDispatchError({ commandId, type: "message.dispatch" });
    const selectionChanged = !modelSelectionsEqual(
      projection.thread.modelSelection,
      modelSelection,
    );
    // The picker may already have moved ahead of the native conversation.
    const switchFromActiveProvider =
      followsCurrent &&
      activeProviderThread !== undefined &&
      activeProviderThread.providerInstanceId !== modelSelection.instanceId;
    const switchPlan =
      selectionChanged || switchFromActiveProvider
        ? yield* providerSwitchService
            .plan({
              projection: switchFromActiveProvider
                ? {
                    ...projection,
                    thread: {
                      ...projection.thread,
                      modelSelection: {
                        ...projection.thread.modelSelection,
                        instanceId: activeProviderThread.providerInstanceId,
                      },
                    },
                  }
                : projection,
              targetModelSelection: modelSelection,
            })
            .pipe(mapStartError)
        : null;
    return { selectionChanged, switchPlan };
  });

  const planQueuedProvider = Effect.fn("Orchestrator.planQueuedProvider")(function* (
    projection: OrchestrationV2ThreadProjection,
    queuedRun: OrchestrationV2Run,
    claim: NonNullable<ReturnType<typeof readQueuedRunClaim>>,
    now: DateTime.Utc,
  ) {
    const { commandId, ordinal, storedProviderThread, queuedMessage } = claim;
    const threadId = projection.thread.id;
    const mapStartError = mapDispatchError({ commandId, type: "message.dispatch" });
    const targetAdapter = yield* mapStartError(providerAdapters.get(queuedRun.providerInstanceId));
    const followsCurrent = followsCurrentConversation(queuedMessage);
    const freshContext = queuedRun.freshContext === true;
    // A scheduled fresh run is a side conversation, so it must not drop the fork's context.
    const supersededForkTransfer =
      freshContext && queuedMessage.scheduledTaskId === undefined
        ? pendingForkTransferForThread(projection)
        : undefined;
    const activeProviderThread = dispatchProviderThread(projection, queuedMessage, freshContext);
    const contextBoundary = freshContext ? ordinal : contextBoundaryOrdinal(projection);
    // A run queued before a fresh run started is bound to the conversation that run left behind.
    const followsLatestContext =
      !freshContext &&
      (followsCurrent || providerThreadPredatesBoundary(storedProviderThread, contextBoundary));
    const targetProviderThread = followsLatestContext
      ? activeProviderThread?.providerInstanceId === queuedRun.providerInstanceId &&
        !providerThreadPredatesBoundary(activeProviderThread, contextBoundary)
        ? activeProviderThread
        : rootProviderThreadsForProvider(projection, queuedRun.providerInstanceId)[0]
      : freshContext &&
          // The reserved row belongs to the instance the run queued on, which may have changed.
          (storedProviderThread.providerInstanceId !== queuedRun.providerInstanceId ||
            storedProviderThread.firstRunOrdinal !== null ||
            storedProviderThread.nativeThreadRef !== null)
        ? undefined
        : storedProviderThread;
    const queuedProviderThread: OrchestrationV2ProviderThread = targetProviderThread ?? {
      id: idAllocator.derive.providerThread({
        driver: targetAdapter.driver,
        // The queue reserved `pending:<run>` for this run; another run may have taken it.
        nativeThreadId: freshContext ? `pending:${queuedRun.id}:fresh` : `pending:${queuedRun.id}`,
      }),
      driver: targetAdapter.driver,
      providerInstanceId: queuedRun.providerInstanceId,
      providerSessionId: null,
      appThreadId: threadId,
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
    const { selectionChanged, switchPlan } = yield* planQueuedProviderSwitch(
      projection,
      queuedRun.modelSelection,
      activeProviderThread,
      followsCurrent,
      commandId,
    );
    const releasableSessions = uniqueSessions([
      ...projection.providerSessions.filter(
        (session) =>
          switchPlan?.releaseProviderSessionIds.includes(session.id) &&
          session.status !== "stopped" &&
          session.status !== "error",
      ),
      ...(freshContext ? sessionsReleasedByFreshContext(projection, activeProviderThread) : []),
    ]);
    const busySessions = yield* Effect.filter(releasableSessions, (session) =>
      sessionHasBackgroundWork(providerSessions, session, projection.providerThreads),
    );
    const busySessionIds = new Set(busySessions.map((session) => session.id));
    // Nobody waits on a queued start to refuse it. A handoff runs in its own session, so a
    // busy one stays up; a restart resumes the busy session's native thread, so wait instead.
    // A fresh run resumes nothing, so it never waits.
    if (
      busySessionIds.size > 0 &&
      !freshContext &&
      switchPlan?.transition.type === "restart_and_resume"
    ) {
      yield* Effect.logInfo(
        "Holding the queue: the replaced provider session still runs background work",
        { threadId, runId: queuedRun.id, providerSessionIds: Array.from(busySessionIds) },
      );
      return;
    }
    const resumedProviderThread =
      !freshContext &&
      switchPlan?.instanceChanged === true &&
      switchPlan.transition.type === "restart_and_resume" &&
      activeProviderThread?.nativeThreadRef != null
        ? activeProviderThread
        : undefined;
    return {
      targetAdapter,
      queuedProviderThread,
      switchPlan,
      selectionChanged,
      freshContext,
      supersededForkTransfer,
      contextBoundary,
      resumedProviderThread,
      sessionsToDetach: releasableSessions.filter((session) => !busySessionIds.has(session.id)),
    };
  });

  const startEligibleQueuedRun = Effect.fn("Orchestrator.startEligibleQueuedRun")(
    function* (
      projection: OrchestrationV2ThreadProjection,
      queuedRun: OrchestrationV2Run,
      endedRunId: RunId | undefined,
      replayingReceipt: boolean,
      staleWakes: ReadonlySet<RunId>,
    ) {
      const queuedMessage = projection.messages.find(
        (message) => message.id === queuedRun.userMessageId,
      );
      const claim = readQueuedRunClaim(projection, queuedRun, queuedMessage, nextRunOrdinal);
      if (claim === undefined) return;
      const now = yield* DateTime.now;
      const providerPlan = yield* planQueuedProvider(projection, queuedRun, claim, now);
      if (providerPlan === undefined) {
        if (!replayingReceipt) yield* writeSystemEvents(queueHoldEvents([queuedRun], now));
        return;
      }
      // Publish wake changes only once the candidate has passed the start checks.
      yield* writeQueueWakeEvents(projection, staleWakes, now);
      yield* recovery.claimQueuedRun({
        ...claim,
        ...providerPlan,
        projection,
        queuedRun,
        endedRunId,
        now,
      });
    },
    (effect, projection, run) =>
      effect.pipe(Effect.catch((cause) => failQueuedRunStart(projection.thread.id, cause, run.id))),
  );

  const startNextQueuedRunOnce = Effect.fn("Orchestrator.startNextQueuedRun")(function* (
    threadId: ThreadId,
    options?: QueueStartOptions,
  ) {
    // Stop and release use the same writer lock as the claim, including while provider planning awaits.
    if (!(yield* projectionStore.canStartQueuedRun(threadId, options?.releasedPauseVersion))) {
      return;
    }
    const projection = yield* readCommandProjection(threadId);
    const now = yield* DateTime.now;
    const replayingReceipt = options?.replayingReceipt === true;
    const barrier = bindingQueueBarrier(projection);
    if (barrier !== undefined) {
      if (barrier.reason === "worktree" && !replayingReceipt) {
        const unheld = queuedRunsInDeliveryOrder(projection).filter(
          (candidate) => candidate.queueHeld !== true,
        );
        if (unheld.length > 0) {
          yield* writeSystemEvents(queueHoldEvents(unheld, now));
        }
      }
      return;
    }

    const limitTime = options?.userStarted ? undefined : now;
    const firstReplayTarget = replayingReceipt
      ? queuedRunsInDeliveryOrder(projection).find(
          (run) => run.queueHeld !== true && matchesQueuedRunTarget(run.id, options),
        )
      : undefined;

    // Discover stale wakes without writing: skipping one can expose a different provider.
    const staleWakes = new Set<RunId>();
    let run: OrchestrationV2Run | undefined;
    for (const candidate of queuedRunCandidates(projection, limitTime)) {
      if (!candidate.executable || !matchesQueuedRunTarget(candidate.run.id, options)) break;
      // A replay cannot substitute a later row for a rate-limited accepted target.
      if (replayingReceipt && staleWakes.size === 0 && candidate.run.id !== firstReplayTarget?.id) {
        break;
      }
      const message = projection.messages.find((entry) => entry.id === candidate.run.userMessageId);
      if (message === undefined) break;
      const questionStale = yield* isStaleQuestionWake(
        projection,
        message.id,
        message.notification,
      ).pipe(
        Effect.catchTags({
          OrchestratorProjectionError: (cause) =>
            Effect.logWarning("Failed to check a queued task question wake", {
              runId: candidate.run.id,
              cause,
            }).pipe(Effect.as(undefined)),
        }),
      );
      if (questionStale === undefined) break;
      if (questionStale) {
        staleWakes.add(candidate.run.id);
        continue;
      }
      run = candidate.run;
      break;
    }
    if (run === undefined) {
      if (!replayingReceipt) yield* writeQueueWakeEvents(projection, staleWakes, now);
      return;
    }
    const latest = latestExecutedRun(projection.runs);
    const endedRunId = options?.latestRunEnded === true ? latest?.id : options?.endedRunId;
    const failedRunId =
      options?.latestRunEnded === true && latest?.status === "failed"
        ? latest.id
        : options?.failedRunId;
    const failureClass =
      latest !== null && latest.id === failedRunId
        ? latestRootProviderFailure(latest, projection.turnItems)?.class
        : undefined;
    const settings = yield* serverSettings.getSettings.pipe(Effect.orDie);
    const projectProviders =
      settings.projectSettingsOverrides[projection.thread.projectId]?.providerInstances;
    const providerId = run.modelSelection.instanceId;
    const machineInstance = Object.hasOwn(settings.providerInstances, providerId)
      ? settings.providerInstances[providerId]
      : undefined;
    const providerEnabled =
      projectProviders?.[providerId]?.enabled ??
      (machineInstance === undefined || resolveProviderInstanceEnabled(machineInstance));
    const providerFailed =
      failureClass !== undefined &&
      failureClass !== "usage_limit" &&
      failureClass !== "validation_error" &&
      latest?.providerInstanceId === providerId;
    if (!providerEnabled || providerFailed) {
      if (replayingReceipt) return;
      // A buffered wake prompts nothing: it replays output the CLI already produced.
      const held = queuedRunsInDeliveryOrder(projection).filter((candidate) => {
        if (
          candidate.providerInstanceId !== providerId ||
          candidate.queueHeld === true ||
          staleWakes.has(candidate.id)
        ) {
          return false;
        }
        const message = projection.messages.find((entry) => entry.id === candidate.userMessageId);
        return (
          !providerEnabled || message === undefined || !isBufferedProviderNotification(message)
        );
      });
      if (held.length > 0) {
        yield* writeQueueWakeEvents(projection, staleWakes, now);
        yield* writeSystemEvents(queueHoldEvents(held, now));
        return true;
      }
    }

    yield* startEligibleQueuedRun(projection, run, endedRunId, replayingReceipt, staleWakes);
  });

  const startNextQueuedRun = Effect.fn("Orchestrator.drainQueueHead")(function* (
    threadId: ThreadId,
    options: QueueStartOptions,
  ) {
    let newlyHeld = yield* startNextQueuedRunOnce(threadId, options);
    while (newlyHeld === true) {
      newlyHeld = yield* startNextQueuedRunOnce(threadId, continueAfterProviderHold(options));
    }
  });

  return {
    emitQueuedRunCancellation,
    isStaleQuestionWake,
    queue: makeQueueProgress(startNextQueuedRun, recovery),
  };
}
