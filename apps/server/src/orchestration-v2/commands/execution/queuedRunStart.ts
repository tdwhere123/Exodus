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
  type ProviderSessionId,
  resolveProviderInstanceEnabled,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import type { IdAllocatorV2 } from "@t3tools/provider-core/server/IdAllocator";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@t3tools/shared/orchestrationV2ThreadError";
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
import { queuedRunCancellationEvents } from "./queueMutations.ts";
import { sessionHasBackgroundWork } from "../thread/threadMetadata.ts";
import { usageLimitHoldsQueue } from "../thread/threadOrganization.ts";
import type { makeQueuedRunRecovery, WriteQueueEvents } from "./queuedRunRecovery.ts";

interface QueuedRunTargets {
  readonly queuedRunId?: RunId | undefined;
  readonly allowedRunIds?: ReadonlySet<RunId> | undefined;
}

function nextQueuedRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  { queuedRunId, allowedRunIds }: QueuedRunTargets = {},
): OrchestrationV2Run | undefined {
  return queuedRunId === undefined
    ? queuedRunsInDeliveryOrder(projection).find(
        (run) => run.queueHeld !== true && (allowedRunIds?.has(run.id) ?? true),
      )
    : projection.runs.find(
        (run) =>
          run.id === queuedRunId &&
          run.status === "queued" &&
          run.queueHeld !== true &&
          (allowedRunIds?.has(run.id) ?? true),
      );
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
      ["runs", "nodes", "attempts", "providerThreads", "turnItems", "messages"],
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

  const cancelStaleQuestionWakes = Effect.fn("Orchestrator.cancelStaleQuestionWakes")(function* (
    projection: OrchestrationV2ThreadProjection,
  ) {
    const events = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
    for (const run of projection.runs) {
      if (run.status !== "queued") continue;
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
      yield* emitQueuedRunCancellation({
        command: {
          type: "queued-run.cancel",
          commandId: CommandId.make(`command:system:stale-question:${run.id}`),
          threadId: projection.thread.id,
          runId: run.id,
        },
        events,
        projection,
        run,
        now: yield* DateTime.now,
      });
    }
    const cancellations = yield* Ref.get(events);
    if (cancellations.length === 0) return false;
    yield* writeSystemEvents(cancellations);
    return true;
  });

  const startNextQueuedRunOnce = Effect.fn("Orchestrator.startNextQueuedRun")(
    function* (
      threadId: ThreadId,
      options?: QueuedRunTargets & {
        readonly failedRunId?: RunId;
        readonly endedRunId?: RunId;
        /** Treat the latest executed run as the one that just ended, as its run-end handler would. */
        readonly latestRunEnded?: boolean;
        readonly userStarted?: boolean;
      },
    ) {
      if (!(yield* projectionStore.canStartQueuedRun(threadId))) return;
      let projection = yield* readCommandProjection(threadId);
      if (
        projection.thread.archivedAt !== null ||
        projection.thread.deletedAt !== null ||
        projection.runs.some(isActiveRun)
      )
        return;

      let storedQueuedRun = nextQueuedRun(projection, options);
      if (
        storedQueuedRun === undefined &&
        (options?.queuedRunId !== undefined || options?.allowedRunIds !== undefined)
      ) {
        return;
      }
      if (yield* cancelStaleQuestionWakes(projection)) {
        projection = yield* readCommandProjection(threadId);
        storedQueuedRun = nextQueuedRun(projection, options);
      }
      while (
        storedQueuedRun !== undefined &&
        isStalePullRequestWatchWake(projection, storedQueuedRun)
      ) {
        yield* writeSystemEvents(
          queuedRunCancellationEvents(projection, storedQueuedRun, yield* DateTime.now),
        );
        projection = yield* readCommandProjection(threadId);
        storedQueuedRun = nextQueuedRun(projection, options);
      }
      // A wake that outlived some of its pull requests tells only the current ones.
      const currentWake =
        storedQueuedRun === undefined
          ? undefined
          : currentPullRequestWatchWake(projection, storedQueuedRun);
      if (storedQueuedRun !== undefined && currentWake !== undefined) {
        const now = yield* DateTime.now;
        yield* writeSystemEvents([
          {
            type: "message.updated",
            threadId,
            runId: storedQueuedRun.id,
            ...(storedQueuedRun.rootNodeId === null ? {} : { nodeId: storedQueuedRun.rootNodeId }),
            providerInstanceId: storedQueuedRun.providerInstanceId,
            occurredAt: now,
            payload: { ...currentWake, updatedAt: now },
          },
        ]);
        const runId = storedQueuedRun.id;
        projection = yield* readCommandProjection(threadId);
        storedQueuedRun = projection.runs.find((run) => run.id === runId);
      }
      if (storedQueuedRun === undefined) return;
      const queuedMessage = projection.messages.find(
        (candidate) => candidate.id === storedQueuedRun.userMessageId,
      );
      const modelSelection = queuedRunModelSelection(projection, storedQueuedRun);
      const queuedRun = {
        ...storedQueuedRun,
        modelSelection,
        providerInstanceId: modelSelection.instanceId,
      };
      // A limited provider would fail and consume every waiting message.
      if (
        usageLimitHoldsQueue(
          projection,
          queuedRun.providerInstanceId,
          options?.userStarted === true ? undefined : yield* DateTime.now,
        )
      )
        return;
      // Failed worktree creation would run queued work in the project checkout; wait for the user.
      const failedRun = latestExecutedRun(projection.runs);
      const endedRunId = options?.latestRunEnded === true ? failedRun?.id : options?.endedRunId;
      const failedRunId =
        options?.latestRunEnded === true && failedRun?.status === "failed"
          ? failedRun.id
          : options?.failedRunId;
      const failureClass =
        failedRun && failedRunId !== undefined && failedRun.id === failedRunId
          ? latestRootProviderFailure(failedRun, projection.turnItems)?.class
          : undefined;
      const worktreeMissing =
        endedRunId !== undefined &&
        failedRun?.id === endedRunId &&
        failedRun.startedAt === null &&
        failedRun.workspacePreparation?.type === "worktree" &&
        projection.thread.worktreePath === null;
      const settings = yield* serverSettings.getSettings.pipe(Effect.orDie);
      const projectOverride =
        settings.projectSettingsOverrides[projection.thread.projectId]?.providerInstances?.[
          queuedRun.providerInstanceId
        ]?.enabled;
      const machineInstance = Object.hasOwn(
        settings.providerInstances,
        queuedRun.providerInstanceId,
      )
        ? settings.providerInstances[queuedRun.providerInstanceId]
        : undefined;
      const instanceDisabledForProject =
        projectOverride !== undefined
          ? !projectOverride
          : machineInstance !== undefined && !resolveProviderInstanceEnabled(machineInstance);
      const providerFailed =
        failureClass !== undefined &&
        failureClass !== "validation_error" &&
        failedRun?.providerInstanceId === queuedRun.providerInstanceId;
      if (worktreeMissing || instanceDisabledForProject || providerFailed) {
        // A buffered wake prompts nothing: it replays output the CLI already produced.
        const wakes =
          worktreeMissing || instanceDisabledForProject
            ? []
            : queuedRunsInDeliveryOrder(projection).filter((run) => {
                const message = projection.messages.find(
                  (candidate) => candidate.id === run.userMessageId,
                );
                return (
                  run.queueHeld !== true &&
                  message !== undefined &&
                  isBufferedProviderNotification(message)
                );
              });
        yield* writeSystemEvents(queueHoldEvents(projection, yield* DateTime.now, wakes));
        return wakes.length > 0;
      }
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
      const mapStartError = mapDispatchError({ commandId, type: "message.dispatch" });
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

      const now = yield* DateTime.now;
      const targetAdapter = yield* mapStartError(
        providerAdapters.get(queuedRun.providerInstanceId),
      );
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
          nativeThreadId: freshContext
            ? `pending:${queuedRun.id}:fresh`
            : `pending:${queuedRun.id}`,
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
      const selectionChanged = !modelSelectionsEqual(
        projection.thread.modelSelection,
        queuedRun.modelSelection,
      );
      // The picker may already have moved ahead of the native conversation.
      const switchFromActiveProvider =
        followsCurrent &&
        activeProviderThread !== undefined &&
        activeProviderThread.providerInstanceId !== queuedRun.providerInstanceId;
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
                targetModelSelection: queuedRun.modelSelection,
              })
              .pipe(mapStartError)
          : null;
      const releasableSessions = uniqueSessions([
        ...projection.providerSessions.filter(
          (session) =>
            switchPlan?.releaseProviderSessionIds.includes(session.id) &&
            session.status !== "stopped" &&
            session.status !== "error",
        ),
        ...(freshContext ? sessionsReleasedByFreshContext(projection, activeProviderThread) : []),
      ]);
      const busySessionIds = new Set<ProviderSessionId>();
      for (const session of releasableSessions) {
        if (
          yield* sessionHasBackgroundWork(providerSessions, session, projection.providerThreads)
        ) {
          busySessionIds.add(session.id);
        }
      }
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
        yield* writeSystemEvents(queueHoldEvents(projection, now));
        return;
      }
      const sessionsToDetach = releasableSessions.filter(
        (session) => !busySessionIds.has(session.id),
      );
      const resumedProviderThread =
        !freshContext &&
        switchPlan?.instanceChanged === true &&
        switchPlan.transition.type === "restart_and_resume" &&
        activeProviderThread?.nativeThreadRef != null
          ? activeProviderThread
          : undefined;
      yield* claimQueuedRun({
        projection,
        queuedRun,
        queuedMessage,
        rootNode,
        attempt,
        legacyQueuedTurnItem,
        storedProviderThread,
        storedCheckpointScope,
        queuedProviderThread,
        sessionsToDetach,
        supersededForkTransfer,
        switchPlan,
        selectionChanged,
        resumedProviderThread,
        freshContext,
        contextBoundary,
        endedRunId,
        ordinal,
        commandId,
        now,
        targetAdapter,
      });
    },
    (effect, threadId, options?) =>
      effect.pipe(Effect.catch((cause) => failQueuedRunStart(threadId, cause, options))),
  );

  // A provider failure hold leaves buffered wakes unheld, so a second pass starts the first one.
  const startNextQueuedRun = (
    threadId: ThreadId,
    options?: Parameters<typeof startNextQueuedRunOnce>[1],
  ) =>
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
