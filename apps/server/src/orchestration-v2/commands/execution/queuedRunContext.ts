import {
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  orchestrationV2RunWorkStartedAt,
  type ProviderInstanceId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import type { IdAllocatorV2 } from "@t3tools/provider-core/server/IdAllocator";
import type { ProviderAdapterV2 } from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { CheckpointServiceV2 } from "../../checkpoints/CheckpointService.ts";
import type { CommandPolicyV2 } from "../../policy/CommandPolicy.ts";
import {
  type ContextHandoffServiceV2,
  readInheritedHandoffItems,
} from "../../continuity/ContextHandoffService.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import type { RuntimePolicyV2 } from "../../projects/RuntimePolicy.ts";
import {
  appendContextHandoffId,
  contextSourcePointForRun,
  isHandoffSourceRun,
  lastDeliveredRunForProviderThread,
} from "../thread/contextTransferState.ts";
import { mapDispatchError, OrchestratorProjectionError } from "../errors.ts";
import type { QueuedRunClaim } from "./queuedRunRecovery.ts";

export const FRESH_CONTEXT_DETACH_REASON = "Started a fresh session.";

/** Run ordinals can skip values: a queued run moves past newer runs when it starts. */
function nextRunOrdinal(projection: Pick<OrchestrationV2ThreadProjection, "runs">): number {
  return projection.runs.reduce((max, run) => Math.max(max, run.ordinal), 0) + 1;
}

/**
 * Stamp at wake start; queued prompts lack start times and delegated results jump the queue.
 * Auto-drained agent messages continue active work; explicit queue starts reset it.
 */
function wakeWorkStartedAt(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "subagents">,
  trigger: Pick<
    OrchestrationV2ConversationMessage,
    "createdBy" | "creationSource" | "senderThreadId"
  > & {
    readonly notification?: unknown;
    readonly delegatedCompletion?: unknown;
    readonly restartContinuationOfRunId?: RunId | undefined;
  },
  delivery: "immediate" | "automatic-queue" | "explicit-queue" = "immediate",
): Pick<OrchestrationV2Run, "workStartedAt"> {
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
  return previous === undefined ? {} : { workStartedAt: orchestrationV2RunWorkStartedAt(previous) };
}

/** The driver when this provider runs `/goal` natively, else undefined. */
const makeGoalDriverFor = (providerAdapters: ProviderAdapterRegistryV2["Service"]) =>
  Effect.fn("Orchestrator.goalDriverFor")(function* (
    command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">,
    providerInstanceId: ProviderInstanceId,
  ) {
    const adapter = yield* providerAdapters.get(providerInstanceId).pipe(mapDispatchError(command));
    const { driver } = adapter;
    const capabilities = yield* adapter.getCapabilities().pipe(mapDispatchError(command));
    return capabilities.turns.supportsNativeGoals === true ? driver : undefined;
  });

const makeProviderSessionIdFor =
  (idAllocator: IdAllocatorV2["Service"]) =>
  (input: {
    readonly adapter: ProviderAdapterV2["Service"];
    readonly providerInstanceId: ProviderInstanceId;
    readonly threadId: ThreadId;
  }) =>
    input.adapter.getCapabilities().pipe(
      Effect.flatMap((capabilities) =>
        capabilities.sessions.supportsMultipleProviderThreadsPerSession
          ? Effect.succeed(
              idAllocator.derive.providerSession({
                providerInstanceId: input.providerInstanceId,
              }),
            )
          : idAllocator.allocate.providerSession({
              providerInstanceId: input.providerInstanceId,
              threadId: input.threadId,
            }),
      ),
    );

// Command reads omit settled tasks, but a completion notice counts its whole cohort.
const makeNotificationTasksReader =
  (projectionStore: ProjectionStoreV2["Service"]) =>
  (
    threadId: ThreadId,
    message: Pick<OrchestrationV2ConversationMessage, "delegatedCompletion">,
    loaded: ReadonlyArray<OrchestrationV2Subagent>,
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

  const readInheritedItems = (thread: OrchestrationV2AppThread) =>
    readInheritedHandoffItems(projectionStore, thread).pipe(
      Effect.mapError((cause) => new OrchestratorProjectionError({ threadId: thread.id, cause })),
    );

  return { readHandoffItems, readInheritedItems };
}

export function makeQueuedRunContext({
  checkpointService,
  commandPolicy,
  contextHandoffService,
  idAllocator,
  projectionStore,
  providerAdapters,
  runtimePolicy,
}: {
  readonly checkpointService: CheckpointServiceV2["Service"];
  readonly commandPolicy: CommandPolicyV2["Service"];
  readonly contextHandoffService: ContextHandoffServiceV2["Service"];
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly providerAdapters: ProviderAdapterRegistryV2["Service"];
  readonly runtimePolicy: RuntimePolicyV2["Service"];
}) {
  const goalDriverFor = makeGoalDriverFor(providerAdapters);
  const providerSessionIdFor = makeProviderSessionIdFor(idAllocator);
  const notificationTasks = makeNotificationTasksReader(projectionStore);
  const { readHandoffItems, readInheritedItems } = makeHandoffItemReaders(projectionStore);

  // The queued-run start span covers provider context planning and the subsequent claim.
  const prepareQueuedRunContext = Effect.fnUntraced(function* ({
    projection,
    queuedRun,
    queuedMessage,
    rootNode,
    attempt,
    storedProviderThread,
    storedCheckpointScope,
    queuedProviderThread,
    switchPlan,
    resumedProviderThread,
    contextBoundary,
    freshContext,
    ordinal,
    now,
    commandId,
    targetAdapter,
  }: QueuedRunClaim) {
    const threadId = projection.thread.id;
    const mapStartError = mapDispatchError({ commandId, type: "message.dispatch" });
    const targetCapabilities = yield* targetAdapter.getCapabilities().pipe(mapStartError);
    const latestCompletedRun = projection.runs.findLast((run) => run.status === "completed");
    const latestHandoffRun = projection.runs.findLast(isHandoffSourceRun);
    const targetLastCompletedRun = lastDeliveredRunForProviderThread(
      projection,
      queuedProviderThread.id,
    );
    const coveredRuns =
      freshContext ||
      resumedProviderThread !== undefined ||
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
    const deliveryProviderThread =
      resumedProviderThread === undefined
        ? queuedProviderThread
        : {
            ...queuedProviderThread,
            status: resumedProviderThread.status,
            nativeThreadRef: resumedProviderThread.nativeThreadRef,
            nativeConversationHeadRef: resumedProviderThread.nativeConversationHeadRef,
            nativeMetadata: resumedProviderThread.nativeMetadata,
          };
    const needsFullContext = deliveryProviderThread.nativeThreadRef === null;
    const legacyImportItems =
      projection.thread.historyOrigin === "v1_import" && contextBoundary === 0
        ? yield* readHandoffItems(threadId, [null])
        : [];
    const handoffStrategy = needsFullContext
      ? ("full_thread_summary" as const)
      : ("delta_since_target_last_seen" as const);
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
              threadId,
              targetRunId: queuedRun.id,
              transferId,
              fromProviderThreadIds: Array.from(
                new Set(
                  coveredRuns.flatMap((run) =>
                    run.providerThreadId === null ? [] : [run.providerThreadId],
                  ),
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
              items: [
                ...(needsFullContext && contextBoundary === 0
                  ? yield* readInheritedItems(projection.thread)
                  : []),
                ...(needsFullContext && latestCompletedRun !== undefined ? legacyImportItems : []),
                ...(yield* readHandoffItems(
                  threadId,
                  coveredRuns.map((run) => run.id),
                )),
              ],
              createdAt: now,
            })
            .pipe(mapStartError);
    const legacyImportRecoveryHandoff =
      latestCompletedRun === undefined && needsFullContext && legacyImportItems.length > 0
        ? yield* contextHandoffService
            .prepareLegacyImport({
              threadId,
              targetRunId: queuedRun.id,
              toProviderThreadId: queuedProviderThread.id,
              toProviderInstanceId: queuedRun.providerInstanceId,
              items: legacyImportItems,
              createdAt: now,
            })
            .pipe(mapStartError)
        : null;
    const activeHandoff = handoff ?? legacyImportRecoveryHandoff;
    const executionCwd =
      storedCheckpointScope !== undefined &&
      storedCheckpointScope.cwd === projection.thread.worktreePath
        ? storedCheckpointScope.cwd
        : yield* runtimePolicy
            .resolve({ thread: projection.thread, modelSelection: queuedRun.modelSelection })
            .pipe(
              Effect.map(
                (resolvedRuntimePolicy) =>
                  resolvedRuntimePolicy.cwd ?? projection.thread.worktreePath ?? process.cwd(),
              ),
              mapStartError,
            );
    // The thread may have moved between worktree and checkout while this message waited.
    const reusableCheckpointScope =
      storedCheckpointScope?.cwd === executionCwd ? storedCheckpointScope : undefined;
    const checkpointScope =
      reusableCheckpointScope ??
      (yield* checkpointService
        .prepareRootRunScope({
          threadId,
          runId: queuedRun.id,
          rootNodeId: rootNode.id,
          providerThreadId: queuedProviderThread.id,
          cwd: executionCwd,
          createdAt: now,
        })
        .pipe(mapStartError));
    const providerSessionId =
      (resumedProviderThread === undefined &&
      queuedProviderThread.providerSessionId !== null &&
      !switchPlan?.releaseProviderSessionIds.includes(queuedProviderThread.providerSessionId)
        ? queuedProviderThread.providerSessionId
        : null) ??
      (yield* providerAdapters.get(queuedRun.providerInstanceId).pipe(
        Effect.flatMap((adapter) =>
          providerSessionIdFor({
            adapter,
            providerInstanceId: queuedRun.providerInstanceId,
            threadId,
          }),
        ),
        mapStartError,
      ));
    const providerThread: OrchestrationV2ProviderThread = {
      ...deliveryProviderThread,
      providerSessionId,
      status: deliveryProviderThread.status === "error" ? "error" : "not_loaded",
      firstRunOrdinal: queuedProviderThread.firstRunOrdinal ?? ordinal,
      lastRunOrdinal: ordinal,
      handoffIds: appendContextHandoffId(
        appendContextHandoffId(queuedProviderThread.handoffIds, handoff?.id ?? null),
        legacyImportRecoveryHandoff?.id ?? null,
      ),
      updatedAt: now,
    };
    const runScope = {
      threadId,
      runId: queuedRun.id,
      providerInstanceId: queuedRun.providerInstanceId,
      occurredAt: now,
    };
    const contextEvents: Array<Omit<OrchestrationV2DomainEvent, "id">> = [];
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
    if (legacyImportRecoveryHandoff !== null) {
      contextEvents.push({
        ...runScope,
        type: "context-handoff.updated",
        payload: legacyImportRecoveryHandoff,
      });
    }
    return {
      handoff,
      activeHandoff,
      coveredRuns,
      providerThread,
      checkpointScope,
      contextEvents,
      refreshExecutionIdentity:
        reusableCheckpointScope === undefined ||
        storedProviderThread.id !== queuedProviderThread.id ||
        attempt.providerInstanceId !== queuedRun.providerInstanceId,
    };
  });

  return {
    prepareQueuedRunContext,
    nextRunOrdinal,
    wakeWorkStartedAt,
    goalDriverFor,
    providerSessionIdFor,
    notificationTasks,
    readHandoffItems,
    readInheritedItems,
  };
}
