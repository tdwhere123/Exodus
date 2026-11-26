import {
  CommandId,
  type MessageId,
  type ModelSelection,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  resolveProviderInstanceEnabled,
  type RunId,
  type ThreadId,
} from "@exodus/contracts";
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

import type { ServerSettingsService } from "../../../settings/serverSettings.ts";
import { isActiveRun } from "../../policy/CommandPolicy.ts";
import { contextBoundaryOrdinal } from "../../policy/messages/contextBoundary.ts";
import { isBufferedProviderNotification } from "../../policy/NotificationMailbox.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import type { ProviderSwitchServiceV2 } from "../../sessions/ProviderSwitchService.ts";
import { queuedRunsInDeliveryOrder } from "../../policy/QueuedRunOrder.ts";
import { emitCommandEvent } from "../context.ts";
import {
  dispatchProviderThread,
  pendingForkTransferForThread,
  providerThreadPredatesBoundary,
  rootProviderThreadsForProvider,
  sessionsReleasedByFreshContext,
  uniqueSessions,
} from "../thread/contextTransferState.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  type OrchestratorProjectionError,
} from "../errors.ts";
import {
  currentPullRequestWatchWake,
  isStalePullRequestWatchWake,
} from "../thread/pullRequestLinks.ts";
import { queuedRunCancellationEvents, worktreeSetupPending } from "./queueMutations.ts";
import { sessionHasBackgroundWork } from "../thread/threadMetadata.ts";
import { usageLimitHoldsQueue } from "../thread/threadOrganization.ts";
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
}

function matchesQueuedRunTarget(runId: RunId, targets: QueuedRunTargets = {}): boolean {
  return (
    (targets.queuedRunId === undefined || runId === targets.queuedRunId) &&
    (targets.allowedRunIds?.has(runId) ?? true)
  );
}

function nextQueuedRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages"> &
    Partial<Pick<OrchestrationV2ThreadProjection, "thread" | "turnItems" | "providerSessions">>,
  targets?: QueuedRunTargets,
  now?: DateTime.Utc,
): OrchestrationV2Run | undefined {
  const { thread, turnItems, providerSessions } = projection;
  const head = queuedRunsInDeliveryOrder(projection).find((run) => {
    if (run.queueHeld === true) return false;
    return (
      thread === undefined ||
      turnItems === undefined ||
      providerSessions === undefined ||
      !usageLimitHoldsThreadFollowingRun(
        {
          thread,
          runs: projection.runs,
          messages: projection.messages,
          turnItems,
          providerSessions,
        },
        run,
        now,
      )
    );
  });
  return head !== undefined && matchesQueuedRunTarget(head.id, targets) ? head : undefined;
}

// Delegated completions, monitor notifications and queued messages that name no model never choose a
// model, so a queued one runs on the thread's current pick rather than the one frozen at queue time.
export function followsCurrentConversation(
  message:
    | Pick<
        OrchestrationV2ConversationMessage,
        | "createdBy"
        | "creationSource"
        | "notification"
        | "delegatedCompletion"
        | "followsThreadSelection"
      >
    | undefined,
): boolean {
  return (
    message?.delegatedCompletion !== undefined ||
    message?.followsThreadSelection === true ||
    (message?.notification?.source.kind === "monitor" && !isBufferedProviderNotification(message))
  );
}

export function queuedRunModelSelection(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages">,
  run: OrchestrationV2Run,
): ModelSelection {
  const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
  return followsCurrentConversation(message)
    ? projection.thread.modelSelection
    : run.modelSelection;
}

/** A thread-following wake sitting on a usage-limited provider cannot start until the thread moves. */
export function usageLimitHoldsThreadFollowingRun(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "messages" | "turnItems" | "providerSessions"
  >,
  run: OrchestrationV2Run,
  now?: DateTime.Utc,
): boolean {
  return (
    followsCurrentConversation(
      projection.messages.find((message) => message.id === run.userMessageId),
    ) && usageLimitHoldsQueue(projection, queuedRunModelSelection(projection, run).instanceId, now)
  );
}

/** The selection the thread will be on once every queued run has started. */
export function queueTailModelSelection(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "messages">,
): ModelSelection {
  return (
    queuedRunsInDeliveryOrder(projection).findLast(
      (run) =>
        !followsCurrentConversation(
          projection.messages.find((message) => message.id === run.userMessageId),
        ),
    )?.modelSelection ?? projection.thread.modelSelection
  );
}

function queueHoldEvents(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
  now: DateTime.Utc,
  unheldWakes: ReadonlyArray<OrchestrationV2Run> = [],
): ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> {
  return projection.runs
    .filter((run) => run.status === "queued" && !unheldWakes.some((wake) => wake.id === run.id))
    .map((run) => ({
      type: "run.updated",
      threadId: projection.thread.id,
      runId: run.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: { ...run, queueHeld: true },
    }));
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
  claimQueuedRun,
}: {
  readonly projectionStore: Pick<
    ProjectionStoreV2["Service"],
    "getThreadRecords" | "canStartQueuedRun"
  >;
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
  readonly claimQueuedRun: ReturnType<typeof makeQueuedRunRecovery>["claimQueuedRun"];
}) {
  const emitQueuedRunCancellation = Effect.fn("Orchestrator.emitQueuedRunCancellation")(
    function* (input: {
      readonly command: OrchestrationV2ServerCommand;
      readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
      readonly projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "attempts">;
      readonly run: OrchestrationV2Run;
      readonly now: DateTime.Utc;
    }) {
      const emitEvent = emitCommandEvent(idAllocator, input.events, input.command);
      for (const event of queuedRunCancellationEvents(input.projection, input.run, input.now)) {
        yield* emitEvent(event);
      }
    },
  );

  const failQueuedRunStart = Effect.fn("Orchestrator.failQueuedRunStart")(function* (
    threadId: ThreadId,
    cause: unknown,
    targets?: QueuedRunTargets,
  ) {
    const projection = yield* projectionStore.getThreadRecords(
      threadId,
      ["runs", "nodes", "attempts", "providerThreads", "turnItems", "messages", "providerSessions"],
      { turnItemTypes: ["user_message"], messageRoles: ["user"] },
    );
    const queuedRun = nextQueuedRun(projection, targets);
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
    events.push({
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
    // An unknown task gives no evidence the question is obsolete.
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

  const findStaleQuestionWakes = Effect.fn("Orchestrator.findStaleQuestionWakes")(function* (
    projection: OrchestrationV2ThreadProjection,
    options: QueueStartOptions | undefined,
  ) {
    const stale = new Set<RunId>();
    for (const run of projection.runs) {
      if (
        run.status !== "queued" ||
        !matchesQueuedRunTarget(run.id, options) ||
        (options?.replayingReceipt === true && run.queueHeld === true)
      )
        continue;
      const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
      if (
        message === undefined ||
        !(yield* isStaleQuestionWake(projection, message.id, message.notification).pipe(
          // A child thread read must not fail the parent's unrelated next queued run.
          Effect.catchTags({
            OrchestratorProjectionError: (cause) =>
              Effect.logWarning("Failed to check a queued task question wake", {
                runId: run.id,
                cause,
              }).pipe(Effect.as(false)),
          }),
        ))
      )
        continue;
      stale.add(run.id);
    }
    return stale;
  });

  const writeQueueWakeEvents = Effect.fn("Orchestrator.writeQueueWakeEvents")(function* (
    projection: OrchestrationV2ThreadProjection,
    staleWakes: ReadonlySet<RunId>,
    now: DateTime.Utc,
    updatedWake?: Omit<OrchestrationV2DomainEvent, "id">,
  ) {
    if (staleWakes.size === 0 && updatedWake === undefined) return;
    const events = projection.runs.flatMap((run) =>
      staleWakes.has(run.id) ? queuedRunCancellationEvents(projection, run, now) : [],
    );
    if (updatedWake !== undefined) events.push(updatedWake);
    yield* writeSystemEvents(events);
  });

  const readQueuedRunClaim = Effect.fn("Orchestrator.readQueuedRunClaim")(function* (
    projection: OrchestrationV2ThreadProjection,
    queuedRun: OrchestrationV2Run,
    queuedMessage: OrchestrationV2ConversationMessage | undefined,
  ) {
    const threadId = projection.thread.id;
    // Move queued ordinals after runs that started while they waited to preserve transcript and checkpoint order.
    // Started runs have prompts; cancelled queued messages do not.
    const newerRunIds = projection.runs
      .filter((run) => run.status !== "queued" && run.ordinal > queuedRun.ordinal)
      .map((run) => run.id);
    const startedAhead =
      newerRunIds.length > 0 &&
      (yield* projectionStore.getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["user_message", "notification"],
        turnItemRunIds: newerRunIds,
      })).turnItems.length > 0;
    const ordinal = startedAhead ? nextRunOrdinal(projection) : queuedRun.ordinal;
    const commandId = CommandId.make(`command:system:start-queued:${queuedRun.id}`);
    const rootNodeId = queuedRun.rootNodeId;
    const attemptId = queuedRun.activeAttemptId;
    const providerThreadId = queuedRun.providerThreadId;
    if (rootNodeId === null || attemptId === null || providerThreadId === null) {
      return yield* new OrchestratorDispatchError({
        commandId,
        commandType: "message.dispatch",
        cause: `Queued run ${queuedRun.id} is missing execution identity.`,
      });
    }

    const rootNode = projection.nodes.find((candidate) => candidate.id === rootNodeId);
    const attempt = projection.attempts.find((candidate) => candidate.id === attemptId);
    const legacyQueuedTurnItem = projection.turnItems.find(
      (
        candidate,
      ): candidate is Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }> =>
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
      return yield* new OrchestratorDispatchError({
        commandId,
        commandType: "message.dispatch",
        cause: `Queued run ${queuedRun.id} is missing projection state.`,
      });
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
    claim: Effect.Success<ReturnType<typeof readQueuedRunClaim>>,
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
      storedQueuedRun: OrchestrationV2Run,
      modelSelection: ModelSelection,
      endedRunId: RunId | undefined,
      replayingReceipt: boolean,
      staleWakes: ReadonlySet<RunId>,
    ) {
      const threadId = projection.thread.id;
      const queuedRun = {
        ...storedQueuedRun,
        modelSelection,
        providerInstanceId: modelSelection.instanceId,
      };
      const currentWake = currentPullRequestWatchWake(projection, queuedRun);
      const queuedMessage =
        currentWake ??
        projection.messages.find((message) => message.id === queuedRun.userMessageId);
      const claim = yield* readQueuedRunClaim(projection, queuedRun, queuedMessage);
      const now = yield* DateTime.now;
      const providerPlan = yield* planQueuedProvider(projection, queuedRun, claim, now);
      if (providerPlan === undefined) {
        if (!replayingReceipt) yield* writeSystemEvents(queueHoldEvents(projection, now));
        return;
      }
      // Publish wake changes only once the candidate has passed the start checks.
      yield* writeQueueWakeEvents(
        projection,
        staleWakes,
        now,
        currentWake === undefined
          ? undefined
          : {
              type: "message.updated",
              threadId,
              runId: queuedRun.id,
              nodeId: claim.rootNode.id,
              providerInstanceId: storedQueuedRun.providerInstanceId,
              occurredAt: now,
              payload: { ...currentWake, updatedAt: now },
            },
      );
      yield* claimQueuedRun({ ...claim, ...providerPlan, projection, queuedRun, endedRunId, now });
    },
    (effect, projection, run) =>
      effect.pipe(
        Effect.catch((cause) =>
          failQueuedRunStart(projection.thread.id, cause, { queuedRunId: run.id }),
        ),
      ),
  );

  const startNextQueuedRunOnce = Effect.fn("Orchestrator.startNextQueuedRun")(
    function* (threadId: ThreadId, options?: QueueStartOptions) {
      if (!(yield* projectionStore.canStartQueuedRun(threadId))) return;
      const projection = yield* readCommandProjection(threadId);
      if (
        projection.thread.archivedAt !== null ||
        projection.thread.deletedAt !== null ||
        projection.runs.some(isActiveRun)
      )
        return;

      const now = yield* DateTime.now;
      const firstRun = nextQueuedRun(projection, options, now);
      if (firstRun === undefined) return;
      const scoped = options?.queuedRunId !== undefined || options?.allowedRunIds !== undefined;
      if (scoped && worktreeSetupPending(projection)) return;
      const replayingReceipt = options?.replayingReceipt === true;
      if (
        replayingReceipt &&
        usageLimitHoldsQueue(
          projection,
          queuedRunModelSelection(projection, firstRun).instanceId,
          options?.userStarted ? undefined : now,
        )
      ) {
        return;
      }

      // Discover stale wakes without writing: skipping one can expose a different provider.
      const staleWakes = yield* findStaleQuestionWakes(projection, options);
      let remaining = projection.runs.filter((run) => !staleWakes.has(run.id));
      let candidate = nextQueuedRun({ ...projection, runs: remaining }, options, now);
      while (candidate !== undefined && isStalePullRequestWatchWake(projection, candidate)) {
        staleWakes.add(candidate.id);
        remaining = remaining.filter((run) => !staleWakes.has(run.id));
        candidate = nextQueuedRun({ ...projection, runs: remaining }, options, now);
      }
      if (candidate === undefined && replayingReceipt) return;
      const run = candidate ?? firstRun;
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
      const worktreeMissing =
        latest !== null &&
        latest.id === endedRunId &&
        latest.startedAt === null &&
        latest.workspacePreparation?.type === "worktree" &&
        projection.thread.worktreePath === null;
      const settings = yield* serverSettings.getSettings.pipe(Effect.orDie);
      const projectProviders =
        settings.projectSettingsOverrides[projection.thread.projectId]?.providerInstances;
      const modelSelection = queuedRunModelSelection(projection, run);
      const providerId = modelSelection.instanceId;
      if (usageLimitHoldsQueue(projection, providerId, options?.userStarted ? undefined : now))
        return;
      const machineInstance = Object.hasOwn(settings.providerInstances, providerId)
        ? settings.providerInstances[providerId]
        : undefined;
      const providerEnabled =
        projectProviders?.[providerId]?.enabled ??
        (machineInstance === undefined || resolveProviderInstanceEnabled(machineInstance));
      const providerFailed =
        failureClass !== undefined &&
        failureClass !== "validation_error" &&
        latest?.providerInstanceId === providerId;
      if (worktreeMissing || !providerEnabled || providerFailed) {
        if (replayingReceipt) return;
        // A buffered wake prompts nothing: it replays output the CLI already produced.
        const wakes =
          worktreeMissing || !providerEnabled
            ? []
            : remaining.filter((candidate) => {
                const message = projection.messages.find(
                  (entry) => entry.id === candidate.userMessageId,
                );
                return (
                  candidate.status === "queued" &&
                  candidate.queueHeld !== true &&
                  message !== undefined &&
                  isBufferedProviderNotification(message)
                );
              });
        yield* writeSystemEvents(queueHoldEvents(projection, now, wakes));
        return wakes.length > 0;
      }

      if (candidate === undefined) {
        yield* writeQueueWakeEvents(projection, staleWakes, now);
        return;
      }
      yield* startEligibleQueuedRun(
        projection,
        candidate,
        modelSelection,
        endedRunId,
        replayingReceipt,
        staleWakes,
      );
    },
    (effect, threadId, options?) =>
      effect.pipe(Effect.catch((cause) => failQueuedRunStart(threadId, cause, options))),
  );

  // A provider failure hold leaves buffered wakes unheld, so a second pass starts the first one.
  const startNextQueuedRun = (threadId: ThreadId, options?: QueueStartOptions) =>
    startNextQueuedRunOnce(threadId, options).pipe(
      Effect.flatMap((wakeLeftUnheld) =>
        wakeLeftUnheld === true
          ? startNextQueuedRunOnce(threadId, {
              queuedRunId: options?.queuedRunId,
              allowedRunIds: options?.allowedRunIds,
            })
          : Effect.void,
      ),
    );

  return { emitQueuedRunCancellation, isStaleQuestionWake, startNextQueuedRun };
}
