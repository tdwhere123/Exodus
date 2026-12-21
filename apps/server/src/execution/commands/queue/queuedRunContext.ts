import { reserveProviderSession } from "../../kernel/queue/providerStart.ts";
import {
  executionRunWorkStartedAt,
  type ExecutionAppThread,
  type ExecutionConversationMessage,
  type ExecutionDomainEvent,
  type ExecutionProviderThread,
  type ExecutionRun,
  type ExecutionServerCommand,
  type ExecutionSubagent,
  type ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import type {
  ContextTransferId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { prepareRootRunScope } from "../../../workspace/source-control/git/checkpoint/CheckpointScopes.ts";
import type { CommandPolicyV2 } from "../../policy/CommandPolicy.ts";
import {
  type ContextHandoffServiceV2,
  readInheritedHandoffItems,
} from "../../continuity/ContextHandoffService.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import type { ExecutionPolicy } from "../../binding/executionStart.ts";
import {
  appendContextHandoffId,
  contextSourcePointForRun,
  isHandoffSourceRun,
  lastDeliveredRunForProviderThread,
} from "../thread/contextTransferState.ts";
import { mapDispatchError, OrchestratorProjectionError } from "../../kernel/commandErrors.ts";
import type { QueuedRunClaim } from "./queuedRunRecovery.ts";

/**
 * Stamp at wake start; queued prompts lack start times and delegated results jump the queue.
 * Auto-drained agent messages continue active work; explicit queue starts reset it.
 */
function wakeWorkStartedAt(
  projection: Pick<ExecutionThreadProjection, "runs" | "subagents">,
  trigger: Pick<ExecutionConversationMessage, "createdBy" | "creationSource" | "senderThreadId"> & {
    readonly notification?: unknown;
    readonly delegatedCompletion?: unknown;
    readonly restartContinuationOfRunId?: RunId | undefined;
  },
  delivery: "immediate" | "automatic-queue" | "explicit-queue" = "immediate",
): Pick<ExecutionRun, "workStartedAt"> {
  if (
    trigger.notification === undefined &&
    trigger.delegatedCompletion === undefined &&
    trigger.restartContinuationOfRunId === undefined &&
    !(
      trigger.createdBy === "agent" &&
      trigger.creationSource === "mcp" &&
      trigger.senderThreadId !== undefined &&
      (delivery === "automatic-queue" ||
        (delivery === "immediate" &&
          projection.subagents.some(
            (subagent) =>
              subagent.origin === "app_owned" && subagent.childThreadId === trigger.senderThreadId,
          )))
    )
  ) {
    return {};
  }
  const previous = projection.runs
    .flatMap((run) => (run.startedAt === null ? [] : [{ run, startedAt: run.startedAt }]))
    .toSorted(
      (left, right) =>
        DateTime.Order(right.startedAt, left.startedAt) || right.run.ordinal - left.run.ordinal,
    )[0]?.run;
  return previous === undefined ? {} : { workStartedAt: executionRunWorkStartedAt(previous) };
}

/** The driver when this provider runs `/goal` natively, else undefined. */
const makeGoalDriverFor = (providerAdapters: ProviderAdapterRegistryV2["Service"]) =>
  Effect.fn("Orchestrator.goalDriverFor")(function* (
    command: Pick<ExecutionServerCommand, "commandId" | "type">,
    providerInstanceId: ProviderInstanceId,
  ) {
    const adapter = yield* providerAdapters.get(providerInstanceId).pipe(mapDispatchError(command));
    const { driver } = adapter;
    const capabilities = yield* adapter.getCapabilities().pipe(mapDispatchError(command));
    return capabilities.turns.supportsNativeGoals === true ? driver : undefined;
  });

// Command reads omit settled tasks, but a completion notice counts its whole cohort.
const makeNotificationTasksReader =
  (projectionStore: ProjectionStoreV2["Service"]) =>
  (
    threadId: ThreadId,
    message: Pick<ExecutionConversationMessage, "delegatedCompletion">,
    loaded: ReadonlyArray<ExecutionSubagent>,
  ) =>
    message.delegatedCompletion === undefined
      ? Effect.succeed(loaded)
      : projectionStore
          .getThreadRecords(threadId, ["subagents"], {
            subagentRunIds: [message.delegatedCompletion.parentRunId],
          })
          .pipe(
            Effect.map((records) => records.subagents),
            Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
          );

function makeHandoffItemReaders(projectionStore: ProjectionStoreV2["Service"]) {
  const readHandoffItems = (threadId: ThreadId, runIds?: ReadonlyArray<RunId | null>) =>
    projectionStore
      .getThreadRecords(
        threadId,
        ["turnItems"],
        runIds === undefined ? undefined : { turnItemRunIds: runIds },
      )
      .pipe(
        Effect.map((records) => records.turnItems),
        Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
      );

  const readInheritedItems = (thread: ExecutionAppThread) =>
    readInheritedHandoffItems(projectionStore, thread).pipe(
      Effect.mapError((cause) => new OrchestratorProjectionError({ threadId: thread.id, cause })),
    );

  return { readHandoffItems, readInheritedItems };
}

type QueuedRunContextDependencies = {
  readonly commandPolicy: CommandPolicyV2["Service"];
  readonly contextHandoffService: ContextHandoffServiceV2["Service"];
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly providerAdapters: ProviderAdapterRegistryV2["Service"];
  readonly runtimePolicy: ExecutionPolicy["Service"];
};

function queuedHandoffCoverage({
  projection,
  queuedProviderThread,
  queuedRun,
  freshContext,
  resumesAcrossInstances,
  contextBoundary,
}: QueuedRunClaim) {
  const latestHandoffRun = projection.runs.findLast(isHandoffSourceRun);
  const targetLastCompletedRun = lastDeliveredRunForProviderThread(
    projection,
    queuedProviderThread.id,
  );
  const coveredRuns =
    freshContext ||
    resumesAcrossInstances ||
    latestHandoffRun === undefined ||
    latestHandoffRun.providerInstanceId === queuedRun.providerInstanceId
      ? []
      : projection.runs.filter(
          (run) =>
            isHandoffSourceRun(run) &&
            run.ordinal >= contextBoundary &&
            run.ordinal > (targetLastCompletedRun?.ordinal ?? 0) &&
            run.ordinal <= latestHandoffRun.ordinal,
        );
  const needsFullContext = queuedProviderThread.nativeThreadRef === null;
  const handoffStrategy = needsFullContext
    ? ("full_thread_summary" as const)
    : ("delta_since_target_last_seen" as const);
  return {
    latestHandoffRun,
    targetLastCompletedRun,
    coveredRuns,
    needsFullContext,
    handoffStrategy,
  };
}

type QueuedHandoffCoverage = ReturnType<typeof queuedHandoffCoverage>;
type PreparedQueuedHandoff = Effect.Success<
  ReturnType<ReturnType<typeof makeQueuedHandoffPreparer>>
>;

function queuedHandoffRequest(
  { projection, queuedRun, queuedProviderThread }: QueuedRunClaim,
  { coveredRuns, handoffStrategy }: QueuedHandoffCoverage,
  transferId: ContextTransferId,
  latestHandoffRun: ExecutionRun,
) {
  const threadId = projection.thread.id;
  return {
    threadId,
    targetRunId: queuedRun.id,
    transferId,
    fromProviderThreadIds: Array.from(
      new Set(
        coveredRuns.flatMap((run) => (run.providerThreadId === null ? [] : [run.providerThreadId])),
      ),
    ),
    toProviderThreadId: queuedProviderThread.id,
    fromProviderInstanceId: latestHandoffRun.providerInstanceId,
    toProviderInstanceId: queuedRun.providerInstanceId,
    coveredRunOrdinals: {
      from: coveredRuns[0]!.ordinal,
      to: coveredRuns.at(-1)!.ordinal,
    },
    runs: projection.runs,
    strategy: handoffStrategy,
  };
}

function makeQueuedHandoffPreparer({
  commandPolicy,
  contextHandoffService,
  idAllocator,
  projectionStore,
}: QueuedRunContextDependencies) {
  const { readHandoffItems, readInheritedItems } = makeHandoffItemReaders(projectionStore);
  // The queued-run start span owns handoff preparation and the subsequent claim.
  return Effect.fnUntraced(function* (input: QueuedRunClaim) {
    const { projection, queuedRun, contextBoundary, now, commandId, targetAdapter } = input;
    const threadId = projection.thread.id;
    const mapStartError = mapDispatchError({ commandId, type: "message.dispatch" });
    const targetCapabilities = yield* targetAdapter.getCapabilities().pipe(mapStartError);
    const coverage = queuedHandoffCoverage(input);
    const { latestHandoffRun, coveredRuns, needsFullContext } = coverage;
    const transferId =
      coveredRuns.length === 0
        ? null
        : yield* idAllocator.allocate
            .contextTransfer({
              sourceThreadId: threadId,
              targetThreadId: threadId,
              type: "provider_handoff",
            })
            .pipe(mapStartError);
    if (transferId !== null) {
      yield* commandPolicy.ensureContextHandoff({
        commandId,
        threadId,
        providerInstanceId: queuedRun.providerInstanceId,
        capabilities: targetCapabilities,
        strategy: needsFullContext ? "full_thread_summary" : "delta_context",
      });
    }
    const handoff =
      transferId === null || latestHandoffRun === undefined
        ? null
        : yield* contextHandoffService
            .prepareProviderHandoff({
              ...queuedHandoffRequest(input, coverage, transferId, latestHandoffRun),
              items: [
                ...(needsFullContext && contextBoundary === 0
                  ? yield* readInheritedItems(projection.thread)
                  : []),
                ...(yield* readHandoffItems(
                  threadId,
                  coveredRuns.map((run) => run.id),
                )),
              ],
              createdAt: now,
            })
            .pipe(mapStartError);
    return { ...coverage, transferId, handoff };
  });
}

// Checkpoint preparation remains inside the queued-run start span.
const prepareQueuedCheckpoint = Effect.fnUntraced(function* (
  { idAllocator, runtimePolicy }: QueuedRunContextDependencies,
  {
    projection,
    queuedRun,
    storedCheckpointScope,
    rootNode,
    queuedProviderThread,
    now,
    commandId,
  }: QueuedRunClaim,
) {
  const { id: threadId, worktreePath } = projection.thread;
  const mapStartError = mapDispatchError({ commandId, type: "message.dispatch" });
  const executionCwd =
    storedCheckpointScope !== undefined && storedCheckpointScope.cwd === worktreePath
      ? storedCheckpointScope.cwd
      : yield* runtimePolicy
          .resolve({ thread: projection.thread, modelSelection: queuedRun.modelSelection })
          .pipe(
            Effect.map(
              (resolvedRuntimePolicy) => resolvedRuntimePolicy.cwd ?? worktreePath ?? process.cwd(),
            ),
            mapStartError,
          );
  // The thread may have moved between worktree and checkout while this message waited.
  const reusableCheckpointScope =
    storedCheckpointScope?.cwd === executionCwd ? storedCheckpointScope : undefined;
  const checkpointScope =
    reusableCheckpointScope ??
    (yield* prepareRootRunScope(idAllocator, {
      threadId,
      runId: queuedRun.id,
      rootNodeId: rootNode.id,
      providerThreadId: queuedProviderThread.id,
      cwd: executionCwd,
      createdAt: now,
    }).pipe(mapStartError));
  return { checkpointScope, reusableCheckpointScope };
});

function queuedProviderThreadUpdate(
  { queuedProviderThread, ordinal, now, queuedRun }: QueuedRunClaim,
  providerSessionId: ExecutionProviderThread["providerSessionId"],
  handoff: PreparedQueuedHandoff["handoff"],
) {
  const { handoffIds } = queuedProviderThread;
  const providerThread: ExecutionProviderThread = {
    ...queuedProviderThread,
    providerSessionId,
    status: queuedProviderThread.status === "error" ? "error" : "not_loaded",
    firstRunOrdinal: queuedProviderThread.firstRunOrdinal ?? ordinal,
    lastRunOrdinal: ordinal,
    handoffIds: appendContextHandoffId(handoffIds, handoff?.id ?? queuedRun.contextHandoffId),
    updatedAt: now,
  };
  return providerThread;
}

function queuedContextEvents(
  { projection, queuedRun, queuedMessage, now }: QueuedRunClaim,
  {
    handoff,
    transferId,
    latestHandoffRun,
    needsFullContext,
    targetLastCompletedRun,
  }: PreparedQueuedHandoff,
) {
  const threadId = projection.thread.id;
  const runScope = {
    threadId,
    runId: queuedRun.id,
    providerInstanceId: queuedRun.providerInstanceId,
    occurredAt: now,
  };
  const contextEvents: Array<Omit<ExecutionDomainEvent, "id">> = [];
  if (handoff !== null && transferId !== null && latestHandoffRun !== undefined) {
    contextEvents.push(
      {
        ...runScope,
        type: "context-transfer.created",
        payload: {
          id: transferId,
          type: "provider_handoff",
          sourceThreadId: threadId,
          targetThreadId: threadId,
          sourcePoint: contextSourcePointForRun(projection, latestHandoffRun),
          basePoint:
            needsFullContext || targetLastCompletedRun === undefined
              ? null
              : contextSourcePointForRun(projection, targetLastCompletedRun),
          sourceProviderInstanceId: latestHandoffRun.providerInstanceId,
          targetProviderInstanceId: queuedRun.providerInstanceId,
          targetRunId: queuedRun.id,
          status: "consumed",
          resolution: {
            strategy: needsFullContext ? "portable_context" : "delta_context",
            contextHandoffId: handoff.id,
          },
          createdBy: queuedMessage.createdBy,
          error: null,
          createdAt: now,
          updatedAt: now,
          consumedAt: now,
        },
      },
      { ...runScope, type: "context-handoff.updated", payload: handoff },
    );
  }
  return contextEvents;
}

export function makeQueuedRunContext(dependencies: QueuedRunContextDependencies) {
  const { idAllocator, projectionStore, providerAdapters } = dependencies;
  const prepareHandoff = makeQueuedHandoffPreparer(dependencies);
  // The queued-run start span covers provider context planning and the subsequent claim.
  const prepareQueuedRunContext = Effect.fnUntraced(function* (input: QueuedRunClaim) {
    const {
      projection,
      queuedRun,
      queuedProviderThread,
      switchPlan,
      commandId,
      storedProviderThread,
      attempt,
    } = input;
    const handoff = yield* prepareHandoff(input);
    const { checkpointScope, reusableCheckpointScope } = yield* prepareQueuedCheckpoint(
      dependencies,
      input,
    );
    const providerSessionId = yield* reserveProviderSession(idAllocator, {
      providerInstanceId: queuedRun.providerInstanceId,
      threadId: projection.thread.id,
      target: queuedProviderThread,
      releasing: switchPlan?.releaseProviderSessionIds,
    }).pipe(mapDispatchError({ commandId, type: "message.dispatch" }));
    return {
      activeHandoff: handoff.handoff,
      coveredRuns: handoff.coveredRuns,
      providerThread: queuedProviderThreadUpdate(input, providerSessionId, handoff.handoff),
      checkpointScope,
      contextEvents: queuedContextEvents(input, handoff),
      refreshExecutionIdentity:
        reusableCheckpointScope === undefined ||
        storedProviderThread.id !== queuedProviderThread.id ||
        attempt.providerInstanceId !== queuedRun.providerInstanceId,
    };
  });

  return {
    prepareQueuedRunContext,
    wakeWorkStartedAt,
    goalDriverFor: makeGoalDriverFor(providerAdapters),
    notificationTasks: makeNotificationTasksReader(projectionStore),
    ...makeHandoffItemReaders(projectionStore),
  };
}
