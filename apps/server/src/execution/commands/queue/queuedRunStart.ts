import { pendingProviderThread } from "../../provider/providerThread.ts";
import { makeBindingQueue } from "../../kernel/queue/queueProgress.ts";
import { makeProviderStart } from "../../kernel/queue/providerStart.ts";
import { runStartFailureEvents } from "../../kernel/queue/startFailure.ts";
import {
  type readQueuedRunClaim,
  mergeBackReleaseEvents,
  queuedRunCancellationEvents,
} from "../../kernel/queue/queueClaim.ts";
import type { MessageId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  ExecutionDomainEvent,
  ExecutionRun,
  ExecutionServerCommand,
  ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import { resolveProjectProviderInstanceEnabled } from "@exodus/contracts/host";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type * as SqlClient from "effect/sql/SqlClient";
import { staleRoomWorkerWake } from "../../../access/disclosure/roomSourceAuthorization.ts";

import type { ServerSettingsService } from "../../../host/settings/serverSettings.ts";
import { contextBoundaryOrdinal } from "../../policy/messages/contextBoundary.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import type { ProviderSwitchServiceV2 } from "../../sessions/ProviderSwitchService.ts";
import { followsCurrentConversation } from "../../kernel/queue/queueOrder.ts";
import { emitCommandEvent } from "../router/context.ts";
import { cohortRunUpdatedEvent } from "../delegation/completionWakePlan.ts";
import { completionCohortsForMessage } from "../delegation/delegatedWakeOwnership.ts";
import {
  dispatchProviderThread,
  pendingForkTransferForThread,
  providerThreadPredatesBoundary,
  rootProviderThreadsForProvider,
} from "../thread/contextTransferState.ts";
import {
  mapDispatchError,
  mapProjectionError,
  type OrchestratorProjectionError,
} from "../../kernel/commandErrors.ts";
import { sessionHasBackgroundWork } from "../thread/threadMetadata.ts";
import type { makeQueuedRunRecovery, WriteQueueEvents } from "./queuedRunRecovery.ts";

const MERGE_BACK_RECORD_FIELDS = ["contextTransfers", "contextHandoffs"] as const;
const FAILED_START_RECORD_FIELDS = [
  "runs",
  "nodes",
  "attempts",
  "providerThreads",
  "turnItems",
  ...MERGE_BACK_RECORD_FIELDS,
] as const;

function mergeBackFilter(runs: ReadonlyArray<ExecutionRun>) {
  return {
    contextHandoffIds: runs.flatMap((run) =>
      run.contextHandoffId === null ? [] : [run.contextHandoffId],
    ),
    contextTransferStatuses: ["pending"] as const,
  };
}

type QueueClaim = NonNullable<ReturnType<typeof readQueuedRunClaim>>;

function failedClaimFilter(run: ExecutionRun, claim: QueueClaim) {
  return {
    ...mergeBackFilter([run]),
    runIds: [run.id],
    nodeIds: [claim.rootNode.id],
    attemptIds: [claim.attempt.id],
    providerThreadIds: [claim.storedProviderThread.id],
    turnItemRunId: run.id,
    turnItemTypes: ["user_message"] as const,
  };
}

function withMergeBackRecords<P extends object>(
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">,
  threadId: ThreadId,
  projection: P,
  runs: ReadonlyArray<ExecutionRun>,
) {
  return projectionStore
    .getThreadRecords(threadId, MERGE_BACK_RECORD_FIELDS, mergeBackFilter(runs))
    .pipe(Effect.map((records) => ({ ...projection, ...records })));
}

function makeEmitQueuedRunCancellation(
  idAllocator: IdAllocatorV2["Service"],
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">,
) {
  return Effect.fn("Orchestrator.emitQueuedRunCancellation")(function* (input: {
    readonly command: ExecutionServerCommand;
    readonly events: Ref.Ref<Array<ExecutionDomainEvent>>;
    readonly projection: Pick<ExecutionThreadProjection, "nodes" | "attempts">;
    readonly run: ExecutionRun;
    readonly now: DateTime.Utc;
  }) {
    const emitEvent = emitCommandEvent(idAllocator, input.events, input.command);
    const projection = yield* withMergeBackRecords(
      projectionStore,
      input.run.threadId,
      input.projection,
      [input.run],
    ).pipe(mapDispatchError(input.command));
    for (const event of queuedRunCancellationEvents(projection, input.run, input.now)) {
      yield* emitEvent(event);
    }
  });
}

function queueHoldEvents(
  runs: ReadonlyArray<ExecutionRun>,
  now: DateTime.Utc,
): ReadonlyArray<Omit<ExecutionDomainEvent, "id">> {
  return runs.map((run) => ({
    type: "run.updated",
    threadId: run.threadId,
    runId: run.id,
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
    payload: { ...run, queueHeld: true },
  }));
}

type QueueStartProjection = Pick<
  ProjectionStoreV2["Service"],
  "getThreadRecords" | "canStartQueuedRun"
>;

type QueueStartRecovery = Pick<
  ReturnType<typeof makeQueuedRunRecovery>,
  "claimQueuedRun" | "releaseUnattendedHolds" | "reconcileTerminalSteers"
>;

interface QueueStartDeps {
  readonly executionSql?: SqlClient.SqlClient;
  readonly projectionStore: QueueStartProjection;
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly providerAdapters: Pick<ProviderAdapterRegistryV2["Service"], "get">;
  readonly providerSwitchService: Pick<ProviderSwitchServiceV2["Service"], "plan">;
  readonly serverSettings: Pick<ServerSettingsService["Service"], "getSettings">;
  readonly providerSessions: Parameters<typeof sessionHasBackgroundWork>[0];
  readonly readCommandProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<ExecutionThreadProjection, OrchestratorProjectionError>;
  readonly nextTurnItemOrdinal: (
    projection: Pick<ExecutionThreadProjection, "thread" | "turnItems">,
  ) => Effect.Effect<number, OrchestratorProjectionError>;
  readonly writeSystemEvents: WriteQueueEvents;
  readonly recovery: QueueStartRecovery;
}

function makeFailQueuedRunStart({
  projectionStore,
  idAllocator,
  writeSystemEvents,
  nextTurnItemOrdinal,
}: QueueStartDeps) {
  const failQueuedRunStart = Effect.fn("Orchestrator.failQueuedRunStart")(function* (
    run: ExecutionRun,
    claim: QueueClaim,
    cause: unknown,
  ) {
    const projection = yield* projectionStore.getThreadRecords(
      run.threadId,
      FAILED_START_RECORD_FIELDS,
      failedClaimFilter(run, claim),
    );
    const [queuedRun] = projection.runs;
    if (queuedRun?.status !== "queued" || queuedRun.activeAttemptId !== claim.attempt.id) return;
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
    yield* writeSystemEvents(
      runStartFailureEvents({
        run: queuedRun,
        attempt,
        rootNode,
        providerThread,
        now,
        // Republish retained steers omitted from the bounded queue snapshot.
        items: projection.turnItems,
        error:
          rootNode === undefined || providerThread === undefined
            ? undefined
            : {
                id: idAllocator.derive.turnItemFromProviderItem({
                  driver: providerThread.driver,
                  nativeItemId: `queued-start-failure:${queuedRun.id}`,
                }),
                ordinal: yield* nextTurnItemOrdinal(projection),
                title: "Queued provider could not start",
                failure,
              },
        releaseEvents: mergeBackReleaseEvents(projection, queuedRun, now),
      }),
    );
  });
  return failQueuedRunStart;
}

function makeQueueWakeHandlers({ projectionStore, writeSystemEvents }: QueueStartDeps) {
  const isStaleQuestionWake = Effect.fn("Orchestrator.isStaleQuestionWake")(function* (
    projection: Pick<ExecutionThreadProjection, "thread" | "subagents">,
    messageId: MessageId,
    notification: ExecutionThreadProjection["messages"][number]["notification"],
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
    projection: ExecutionThreadProjection,
    staleWakes: ReadonlySet<RunId>,
    now: DateTime.Utc,
  ) {
    if (staleWakes.size === 0) return;
    const staleRuns = projection.runs.filter((run) => staleWakes.has(run.id));
    const mergeBack = yield* withMergeBackRecords(
      projectionStore,
      projection.thread.id,
      projection,
      staleRuns,
    ).pipe(mapProjectionError(projection.thread.id));
    const events = staleRuns.flatMap((run) => queuedRunCancellationEvents(mergeBack, run, now));
    // A shared Worker wake can own reservations on several completed parents.
    // Queue projections may omit those parents. Retire their reservations with the Run.
    const staleCompletions = projection.messages.filter(
      (message) => message.delegatedCompletion && message.runId && staleWakes.has(message.runId),
    );
    if (staleCompletions.length > 0) {
      const threadId = projection.thread.id;
      const { runs } = yield* projectionStore
        .getThreadRecords(threadId, ["runs"])
        .pipe(mapProjectionError(threadId));
      for (const message of staleCompletions) {
        for (const { parentRun, cohort } of completionCohortsForMessage(runs, message.id)) {
          events.push(
            cohortRunUpdatedEvent(threadId, parentRun, now, {
              ...parentRun,
              delegatedCompletion: { ...cohort, disposition: "disposed", delivery: null },
            }),
          );
        }
      }
    }
    yield* writeSystemEvents(events);
  });
  return { isStaleQuestionWake, writeQueueWakeEvents };
}

function makePlanQueuedProvider({
  providerAdapters,
  providerSwitchService,
  providerSessions,
  idAllocator,
}: QueueStartDeps) {
  const planProviderStart = makeProviderStart({
    plan: (input) => providerSwitchService.plan(input),
    sessionHasBackgroundWork: (session, threads) =>
      sessionHasBackgroundWork(providerSessions, session, threads),
  });

  const planQueuedProvider = Effect.fn("Orchestrator.planQueuedProvider")(function* (
    projection: ExecutionThreadProjection,
    queuedRun: ExecutionRun,
    claim: QueueClaim,
    now: DateTime.Utc,
  ) {
    const { commandId, ordinal, storedProviderThread, queuedMessage } = claim;
    const threadId = projection.thread.id;
    const mapStartError = mapDispatchError({ commandId, type: "message.dispatch" });
    const targetAdapter = yield* mapStartError(providerAdapters.get(queuedRun.providerInstanceId));
    const followsCurrent = followsCurrentConversation(queuedMessage);
    const freshContext = queuedRun.freshContext === true;
    const supersededForkTransfer = freshContext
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
    const queuedProviderThread =
      targetProviderThread ??
      pendingProviderThread(idAllocator, {
        driver: targetAdapter.driver,
        providerInstanceId: queuedRun.providerInstanceId,
        threadId,
        runId: queuedRun.id,
        now,
        freshReservation: freshContext,
      });
    const { selectionChanged, switchPlan, sessionsToDetach, blocked, canResumeAcrossInstances } =
      yield* planProviderStart({
        commandId,
        projection,
        modelSelection: queuedRun.modelSelection,
        activeProviderThread,
        freshContext,
        delivery: "queued",
        followsCurrent,
      });
    if (blocked) return;
    const resumedProviderThread =
      canResumeAcrossInstances && switchPlan?.instanceChanged === true
        ? activeProviderThread
        : undefined;
    return {
      targetAdapter,
      queuedProviderThread:
        resumedProviderThread === undefined
          ? queuedProviderThread
          : {
              ...resumedProviderThread,
              providerInstanceId: queuedRun.providerInstanceId,
              providerSessionId: null,
            },
      switchPlan,
      selectionChanged,
      freshContext,
      supersededForkTransfer,
      contextBoundary,
      resumesAcrossInstances: resumedProviderThread !== undefined,
      sessionsToDetach,
    };
  });
  return planQueuedProvider;
}

export function makeQueuedRunStart(deps: QueueStartDeps) {
  const {
    projectionStore,
    idAllocator,
    readCommandProjection,
    serverSettings,
    writeSystemEvents,
    recovery,
  } = deps;
  const emitQueuedRunCancellation = makeEmitQueuedRunCancellation(idAllocator, projectionStore);
  const failQueuedRunStart = makeFailQueuedRunStart(deps);
  const { isStaleQuestionWake, writeQueueWakeEvents } = makeQueueWakeHandlers(deps);
  const planQueuedProvider = makePlanQueuedProvider(deps);
  const startEligibleQueuedRun = Effect.fn("Orchestrator.startEligibleQueuedRun")(
    function* (
      projection: ExecutionThreadProjection,
      queuedRun: ExecutionRun,
      claim: QueueClaim,
      endedRunId: RunId | undefined,
      replayingReceipt: boolean,
      staleWakes: ReadonlySet<RunId>,
    ) {
      const now = yield* DateTime.now;
      const providerPlan = yield* planQueuedProvider(projection, queuedRun, claim, now);
      if (providerPlan === undefined) {
        if (!replayingReceipt) yield* writeSystemEvents(queueHoldEvents([queuedRun], now));
        return "blocked" as const;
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
      return "started" as const;
    },
    (effect, _projection, run, claim) =>
      effect.pipe(
        Effect.catch((cause) =>
          failQueuedRunStart(run, claim, cause).pipe(Effect.as("failed" as const)),
        ),
      ),
  );

  return {
    emitQueuedRunCancellation,
    isStaleQuestionWake,
    queue: makeBindingQueue({
      canStartQueuedRun: projectionStore.canStartQueuedRun,
      readProjection: readCommandProjection,
      isStaleWake: Effect.fn("QueuedRunStart.isStaleWake")(
        function* (
          projection: ExecutionThreadProjection,
          message: ExecutionThreadProjection["messages"][number],
        ) {
          if (
            deps.executionSql &&
            message.runId &&
            (message.delegatedCompletion || message.notification)
          ) {
            const [stale] = yield* staleRoomWorkerWake(deps.executionSql, message.runId);
            if (stale) return true;
          }
          return yield* isStaleQuestionWake(projection, message.id, message.notification);
        },
        (effect, _projection, message) =>
          effect.pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Failed to check a queued wake", {
                runId: message.runId,
                cause,
              }).pipe(Effect.as(undefined)),
            ),
          ),
      ),
      providerEnabled: Effect.fn("QueuedRunStart.providerEnabled")(function* (
        projection: ExecutionThreadProjection,
        run: ExecutionRun,
      ) {
        const settings = yield* serverSettings.getSettings.pipe(Effect.orDie);
        return resolveProjectProviderInstanceEnabled(
          settings,
          projection.thread.projectId,
          run.modelSelection.instanceId,
        );
      }),
      hold: (runs, now) => writeSystemEvents(queueHoldEvents(runs, now)),
      cancelStale: writeQueueWakeEvents,
      start: startEligibleQueuedRun,
      releaseUnattendedHolds: recovery.releaseUnattendedHolds,
      reconcileTerminalSteers: recovery.reconcileTerminalSteers,
    }),
  };
}
