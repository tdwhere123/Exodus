import { makeSteerClear } from "../router/steerClear.ts";
import { CommandId, type RunId, type ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2CheckpointScope,
  OrchestrationV2ContextHandoff,
  OrchestrationV2ContextTransfer,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2ServerCommand,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { IdAllocatorV2, IdAllocatorV2Error } from "@exodus/provider-core/server/IdAllocator";
import { notificationTurnItem } from "@exodus/provider-core/server/notification";
import type { ProviderAdapterV2 } from "@exodus/provider-core/server/ProviderAdapter";
import { latestExecutedRun } from "@exodus/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ReturnUnreadSteer } from "../../../binding/executionDispatch.ts";
import {
  isActiveRun,
  type CommandPolicyCapabilityUnsupportedError,
} from "../../policy/CommandPolicy.ts";
import type { EffectOutboxV2, PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import type { EventSinkV2Error } from "../../commit/EventSink.ts";
import { modelSwitchSince } from "../../policy/modelSwitch.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderSwitchPlanV2 } from "../../sessions/ProviderSwitchService.ts";
import { continuationStartRetryDelayMs } from "../../policy/messages/RestartBackgroundNote.ts";
import type { ThreadCommandExecutor } from "../../commit/ThreadCommandExecutor.ts";
import { forkTransferSupersededEvent } from "../thread/contextTransferState.ts";
import type { OrchestratorV2DispatchResult } from "../router/dispatchPlan.ts";
import {
  mapDispatchError,
  mapProjectionError,
  type OrchestratorProjectionError,
  type OrchestratorV2Error,
} from "../router/errors.ts";
import {
  hasUserStopHold,
  pendingUnreadSteer,
  unresolvedWorktreeRun,
} from "../../policy/QueuedRunExecutability.ts";

export type WriteQueueEvents = (
  events: ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">>,
  effects?: ReadonlyArray<PendingOrchestrationEffectV2>,
) => Effect.Effect<void, IdAllocatorV2Error | EventSinkV2Error>;

export interface QueuedRunClaim {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly queuedRun: OrchestrationV2Run;
  readonly queuedMessage: OrchestrationV2ConversationMessage;
  readonly rootNode: OrchestrationV2ExecutionNode;
  readonly attempt: OrchestrationV2RunAttempt;
  readonly legacyQueuedTurnItem:
    | Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>
    | undefined;
  readonly storedProviderThread: OrchestrationV2ProviderThread;
  readonly storedCheckpointScope: OrchestrationV2CheckpointScope | undefined;
  readonly queuedProviderThread: OrchestrationV2ProviderThread;
  readonly sessionsToDetach: ReadonlyArray<OrchestrationV2ProviderSession>;
  readonly supersededForkTransfer: OrchestrationV2ContextTransfer | undefined;
  readonly switchPlan: ProviderSwitchPlanV2 | null;
  readonly selectionChanged: boolean;
  readonly resumedProviderThread: OrchestrationV2ProviderThread | undefined;
  readonly freshContext: boolean;
  readonly contextBoundary: number;
  readonly endedRunId: RunId | undefined;
  readonly ordinal: number;
  readonly commandId: CommandId;
  readonly now: DateTime.Utc;
  readonly targetAdapter: Pick<ProviderAdapterV2["Service"], "getCapabilities">;
}

const readContinuationProcessLossCount = Effect.fn("QueuedRunRecovery.readProcessLossCount")(function* (
  effectOutbox: Pick<EffectOutboxV2["Service"], "get">,
  sourceRunId: RunId | undefined,
) {
  // A start retry is not a crash: carry the crash budget forward unchanged.
  const previous =
    sourceRunId === undefined
      ? undefined
      : Option.getOrUndefined(
          yield* effectOutbox.get(
            `effect:restart-continuation:${sourceRunId}`,
          ),
        )?.request;
  return previous?.type === "provider-runtime.continue" ? previous.processLossCount : undefined;
});

export function makeQueuedRunRecovery({
  projectionStore,
  effectOutbox,
  idAllocator,
  threadDispatch,
  prepareQueuedRunContext,
  wakeWorkStartedAt,
  notificationTasks,
  freshContextDetachReason,
  writeSystemEvents,
  dispatchQueuedSteer,
}: {
  readonly projectionStore: Pick<
    ProjectionStoreV2["Service"],
    | "getThreadRecords"
    | "getHeldQueuedRuns"
    | "hasRunInterruptRequest"
    | "getRecoveryThreadIds"
    | "canStartQueuedRun"
  >;
  readonly effectOutbox: Pick<EffectOutboxV2["Service"], "get">;
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly threadDispatch: Pick<ThreadCommandExecutor["Service"], "withLock">;
  readonly prepareQueuedRunContext: (input: QueuedRunClaim) => Effect.Effect<
    {
      readonly activeHandoff: OrchestrationV2ContextHandoff | null;
      readonly coveredRuns: ReadonlyArray<OrchestrationV2Run>;
      readonly providerThread: OrchestrationV2ProviderThread;
      readonly checkpointScope: OrchestrationV2CheckpointScope;
      readonly refreshExecutionIdentity: boolean;
      readonly contextEvents: ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">>;
    },
    OrchestratorV2Error | CommandPolicyCapabilityUnsupportedError
  >;
  readonly wakeWorkStartedAt: (
    projection: Pick<OrchestrationV2ThreadProjection, "runs" | "subagents">,
    trigger: Pick<
      OrchestrationV2ConversationMessage,
      "createdBy" | "creationSource" | "senderThreadId" | "notification" | "delegatedCompletion"
    > &
      Pick<OrchestrationV2Run, "restartContinuationOfRunId">,
    delivery: "automatic-queue" | "explicit-queue",
  ) => Pick<OrchestrationV2Run, "workStartedAt">;
  readonly notificationTasks: (
    threadId: ThreadId,
    message: Pick<OrchestrationV2ConversationMessage, "delegatedCompletion">,
    loaded: ReadonlyArray<OrchestrationV2Subagent>,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2Subagent>, OrchestratorProjectionError>;
  readonly freshContextDetachReason: string;
  readonly writeSystemEvents: WriteQueueEvents;
  readonly dispatchQueuedSteer: (
    command: Extract<OrchestrationV2ServerCommand, { readonly type: "message.dispatch" }>,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
}) {
  // The queue start operation owns the span and holds the thread lock through this claim.
  const claimQueuedRun = Effect.fnUntraced(function* (input: QueuedRunClaim) {
    const {
      projection,
      queuedRun,
      queuedMessage,
      rootNode,
      attempt,
      legacyQueuedTurnItem,
      queuedProviderThread,
      sessionsToDetach,
      supersededForkTransfer,
      selectionChanged,
      freshContext,
      endedRunId,
      ordinal,
      commandId,
      now,
    } = input;
    const threadId = projection.thread.id;
    const rootNodeId = rootNode.id;
    const {
      activeHandoff,
      coveredRuns,
      providerThread,
      checkpointScope,
      refreshExecutionIdentity,
      contextEvents,
    } = yield* prepareQueuedRunContext(input);
    const queueDelivery =
      endedRunId === undefined ||
      queuedRun.queueHeld === true ||
      (yield* projectionStore
        .getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["run_interrupt_request"],
          turnItemRunIds: [endedRunId],
        })
        .pipe(
          Effect.map(({ turnItems }) => turnItems.length > 0),
          mapProjectionError(threadId),
        ))
        ? "explicit-queue"
        : "automatic-queue";
    const startingRun: OrchestrationV2Run = {
      ...queuedRun,
      providerThreadId: queuedProviderThread.id,
      ordinal,
      status: "starting",
      queuePosition: null,
      queueRevision: (queuedRun.queueRevision ?? 0) + 1,
      startedAt: null,
      contextHandoffId: activeHandoff?.id ?? null,
      ...wakeWorkStartedAt(
        projection,
        {
          createdBy: queuedMessage.createdBy,
          creationSource: queuedMessage.creationSource,
          senderThreadId: queuedMessage.senderThreadId,
          notification: queuedMessage.notification,
          delegatedCompletion: queuedMessage.delegatedCompletion,
          restartContinuationOfRunId: queuedRun.restartContinuationOfRunId,
        },
        queueDelivery,
      ),
    };
    const eventScope = {
      threadId,
      providerInstanceId: queuedRun.providerInstanceId,
      occurredAt: now,
    };
    const rootScope = { ...eventScope, runId: queuedRun.id, nodeId: rootNodeId };
    const itemScope = {
      threadId,
      runId: queuedRun.id,
      nodeId: rootNodeId,
      providerThreadId: queuedProviderThread.id,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
    };
    const completedItem = {
      status: "completed" as const,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
    };
    const userTurnItem: OrchestrationV2TurnItem = {
      ...(legacyQueuedTurnItem ?? {
        id: idAllocator.derive.userTurnItem({ messageId: queuedMessage.id }),
        ...itemScope,
        ordinal: ordinal * 100,
        title: null,
        type: "user_message",
        messageId: queuedMessage.id,
        text: queuedMessage.text,
        attachments: queuedMessage.attachments,
        ...(queuedMessage.context ? { context: queuedMessage.context } : {}),
        createdBy: queuedMessage.createdBy,
        creationSource: queuedMessage.creationSource,
        ...(queuedMessage.scheduledTaskId === undefined
          ? {}
          : { scheduledTaskId: queuedMessage.scheduledTaskId }),
        ...(queuedMessage.senderThreadId === undefined
          ? {}
          : { senderThreadId: queuedMessage.senderThreadId }),
        ...(queuedMessage.linkedSender === undefined
          ? {}
          : { linkedSender: queuedMessage.linkedSender }),
        ...(queuedMessage.idleCompaction === undefined
          ? {}
          : { idleCompaction: queuedMessage.idleCompaction }),
      }),
      ...(freshContext ? { freshContext: true } : {}),
      providerThreadId: queuedProviderThread.id,
      inputIntent: "queued_turn",
      ...completedItem,
      ...(activeHandoff === null ? modelSwitchSince(projection, queuedRun.modelSelection) : {}),
    };
    const handoffTurnItem: OrchestrationV2TurnItem | null =
      activeHandoff === null
        ? null
        : {
            id: idAllocator.derive.runSignalTurnItem({
              runId: queuedRun.id,
              signal: `context-handoff:${activeHandoff.id}`,
            }),
            ...itemScope,
            ordinal: ordinal * 100 - 1,
            ...completedItem,
            title: "Provider handoff",
            type: "handoff",
            contextHandoffId: activeHandoff.id,
            fromProviderThreadIds: activeHandoff.fromProviderThreadIds,
            toProviderThreadId: activeHandoff.toProviderThreadId,
            fromProviderInstanceIds: Array.from(
              new Set(coveredRuns.map((run) => run.providerInstanceId)),
            ),
            toProviderInstanceId: queuedRun.providerInstanceId,
            fromModelSelections: Array.from(
              new Map(
                coveredRuns.map((run) => [
                  `${run.modelSelection.instanceId}\0${run.modelSelection.model}`,
                  run.modelSelection,
                ]),
              ).values(),
            ),
            toModel: queuedRun.modelSelection.model,
            strategy: activeHandoff.strategy,
            summary: activeHandoff.summaryText,
          };
    const detachReason = freshContext
      ? freshContextDetachReason
      : "Provider or model selection changed.";
    const events: Array<Omit<OrchestrationV2DomainEvent, "id">> = [];
    if (selectionChanged) {
      events.push({
        ...eventScope,
        type:
          queuedRun.providerInstanceId === projection.thread.providerInstanceId
            ? "thread.model-selection-updated"
            : "thread.provider-switched",
        payload: {
          ...projection.thread,
          providerInstanceId: queuedRun.providerInstanceId,
          modelSelection: queuedRun.modelSelection,
          updatedAt: now,
        },
      });
    }
    events.push(...contextEvents);
    if (supersededForkTransfer !== undefined) {
      events.push(
        forkTransferSupersededEvent(
          supersededForkTransfer,
          queuedRun.id,
          queuedRun.providerInstanceId,
          now,
        ),
      );
    }
    if (handoffTurnItem !== null) {
      events.push({ ...rootScope, type: "turn-item.updated", payload: handoffTurnItem });
    }
    events.push(
      ...sessionsToDetach.map((session) => ({
        type: "provider-session.detached" as const,
        threadId,
        driver: session.driver,
        providerInstanceId: session.providerInstanceId,
        occurredAt: now,
        payload: { providerSessionId: session.id, detachedAt: now, reason: detachReason },
      })),
    );
    if (refreshExecutionIdentity) {
      events.push(
        {
          ...rootScope,
          type: "checkpoint-scope.created",
          payload: { ...checkpointScope, providerThreadId: queuedProviderThread.id },
        },
        {
          ...rootScope,
          type: "node.updated",
          payload: {
            ...rootNode,
            providerThreadId: queuedProviderThread.id,
            checkpointScopeId: checkpointScope.id,
          },
        },
        {
          ...rootScope,
          type: "run-attempt.updated",
          payload: {
            ...attempt,
            providerInstanceId: queuedRun.providerInstanceId,
            providerThreadId: queuedProviderThread.id,
          },
        },
      );
    }
    const tasks = yield* notificationTasks(threadId, queuedMessage, projection.subagents);
    events.push(
      { ...eventScope, type: "provider-thread.updated", payload: providerThread },
      {
        ...rootScope,
        type: "turn-item.updated",
        payload: notificationTurnItem(userTurnItem, queuedMessage, tasks),
      },
      { ...rootScope, type: "run.updated", payload: startingRun },
    );
    yield* writeSystemEvents(events, [
      ...sessionsToDetach.map((session) => ({
        id: `effect:${commandId}:provider-session.detach:${session.id}`,
        commandId,
        threadId,
        request: {
          type: "provider-session.detach" as const,
          providerSessionId: session.id,
          detail: detachReason,
        },
      })),
      {
        // A restart can return this run to the queue after its previous start effect was cancelled.
        id: `effect:${commandId}:provider-turn.start:${queuedRun.id}:${yield* idAllocator.allocate.event({ threadId, commandId })}`,
        commandId,
        threadId,
        request: { type: "provider-turn.start", runId: queuedRun.id },
      },
    ]);
  });

  // Under load a resumed provider can time out before taking the prompt; the restart still owes the turn.
  const retryContinuationStart = Effect.fn("Orchestrator.retryContinuationStart")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const projection = yield* projectionStore.getThreadRecords(
      threadId,
      ["runs", "providerTurns", "turnItems"],
      { turnItemTypes: ["error"], turnItemRunIds: [runId] },
    );
    const run = projection.runs.find((candidate) => candidate.id === runId);
    if (run === undefined) return;
    const delayMs = continuationStartRetryDelayMs(run, projection);
    if (delayMs === undefined) return;
    const commandId = CommandId.make(`command:restart-continuation-retry:${run.id}`);
    const processLossCount = yield* readContinuationProcessLossCount(effectOutbox, run.restartContinuationOfRunId);
    yield* writeSystemEvents(
      [],
      [
        {
          id: `effect:restart-continuation:${run.id}`,
          commandId,
          threadId,
          request: {
            type: "provider-runtime.continue",
            sourceRunId: run.id,
            ...(processLossCount === undefined ? {} : { processLossCount }),
          },
          availableAt: DateTime.add(yield* DateTime.now, { milliseconds: delayMs }),
        },
      ],
    );
  });

  // A hold waits for a person to review what they queued. Nobody reviews messages from agents,
  // the server or scheduled tasks, so a later completed run releases those unless it was stopped.
  const releaseUnattendedHolds = Effect.fn("Orchestrator.releaseUnattendedHolds")(function* (
    threadId: ThreadId,
    completedRunId: RunId,
  ) {
    const held = yield* projectionStore.getHeldQueuedRuns(threadId);
    if (held.length === 0) return;
    const projection = yield* projectionStore.getThreadRecords(
      threadId,
      ["runs", "messages", "turnItems"],
      {
        messageIds: held.map((run) => run.userMessageId),
        turnItemTypes: ["run_interrupt_request"],
        turnItemRunIds: [completedRunId],
      },
    );
    // Only the newest ended run completing shows the thread moved past the hold.
    // A successor that has only started is this completion draining the queue, not
    // an overtake. A late bookkeeping update to an older ended run still is.
    if (
      projection.thread.queuePause?.hold != null ||
      latestExecutedRun(projection.runs.filter((run) => run.completedAt !== null))?.id !==
        completedRunId ||
      projection.turnItems.length > 0 ||
      unresolvedWorktreeRun(projection) !== undefined
    )
      return;
    const { messages } = projection;
    const unattended = new Set(
      messages
        .filter((message) => message.createdBy !== "user" || message.scheduledTaskId !== undefined)
        .map((message) => message.id),
    );
    const now = yield* DateTime.now;
    const released = held.filter((run) => unattended.has(run.userMessageId));
    if (released.length === 0) return;
    yield* writeSystemEvents(
      released.map((run) => ({
        type: "run.updated" as const,
        threadId,
        runId: run.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...run, queueHeld: false },
      })),
    );
  });

  const returnUnreadSteer = (
    threadId: ThreadId,
    run: OrchestrationV2Run,
    message: OrchestrationV2ConversationMessage,
    interruptCommandId?: CommandId,
  ) =>
    dispatchQueuedSteer({
      type: "message.dispatch",
      commandId: CommandId.make(`command:unread-steer:${run.id}:${message.id}`),
      threadId,
      messageId: message.id,
      steerFollowUpOfRunId: run.id,
      modelSelection: run.modelSelection,
      text: message.text,
      ...(message.context ? { context: message.context } : {}),
      attachments: message.attachments,
      ...(message.delegatedCompletion === undefined
        ? {}
        : { delegatedCompletion: message.delegatedCompletion }),
      ...(message.notification === undefined ? {} : { notification: message.notification }),
      dispatchMode: { type: "queue_after_active" },
      createdBy: message.createdBy,
      creationSource: message.creationSource,
      ...(message.scheduledTaskId === undefined
        ? {}
        : { scheduledTaskId: message.scheduledTaskId }),
      ...(message.senderThreadId === undefined ? {} : { senderThreadId: message.senderThreadId }),
      ...(message.linkedSender === undefined ? {} : { linkedSender: message.linkedSender }),
    }).pipe(Effect.provideService(ReturnUnreadSteer, { runId: run.id, interruptCommandId }));

  const requeueUnreadSteers = Effect.fn("Orchestrator.requeueUnreadSteers")(function* (
    threadId: ThreadId,
    runIds?: ReadonlyArray<RunId>,
  ) {
    const { thread, turnItems } = yield* projectionStore.getThreadRecords(threadId, ["turnItems"], {
      turnItemTypes: ["user_message"],
      turnItemStatuses: ["pending"],
      ...(runIds === undefined ? {} : { turnItemRunIds: runIds }),
    });
    if (hasUserStopHold(thread)) return;
    const unread = turnItems.filter(
      (item): item is Extract<OrchestrationV2TurnItem, { type: "user_message" }> =>
        item.type === "user_message" && pendingUnreadSteer(item),
    );
    if (unread.length === 0) return;
    const projection = yield* projectionStore.getThreadRecords(threadId, ["runs", "messages"], {
      messageIds: unread.map((item) => item.messageId),
    });
    for (const item of unread.toSorted((left, right) => left.ordinal - right.ordinal)) {
      const run = projection.runs.find((candidate) => candidate.id === item.runId);
      const message = projection.messages.find(
        (candidate) => candidate.id === item.messageId && candidate.runId === item.runId,
      );
      if (
        run === undefined ||
        message === undefined ||
        isActiveRun(run) ||
        (yield* projectionStore.hasRunInterruptRequest(threadId, run.id))
      )
        continue;
      yield* returnUnreadSteer(threadId, run, message).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to requeue an unread steer", {
            threadId,
            messageId: message.id,
            cause,
          }),
        ),
      );
    }
  });

  // Recovery is already covered by the host startup operation.
  const resumeQueuedRuns = Effect.fnUntraced(
    function* <E>(startNextQueuedRun: (threadId: ThreadId) => Effect.Effect<unknown, E>) {
      const threadIds = yield* projectionStore.getRecoveryThreadIds("queued-runs");
      let resumed = 0;
      for (const threadId of threadIds) {
        const resumedThread = yield* threadDispatch
          .withLock(
            threadId,
            Effect.gen(function* () {
              yield* requeueUnreadSteers(threadId);
              if (!(yield* projectionStore.canStartQueuedRun(threadId))) return false;
              yield* startNextQueuedRun(threadId);
              return true;
            }),
          )
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Failed to resume queued V2 run after recovery", {
                threadId,
                cause,
              }).pipe(Effect.as(false)),
            ),
          );
        if (resumedThread) {
          resumed += 1;
        }
      }
      return resumed;
    },
    mapDispatchError({
      commandId: CommandId.make("command:system:resume-queued-runs"),
      type: "message.dispatch",
    }),
  );

  return {
    claimQueuedRun,
    retryContinuationStart,
    releaseUnattendedHolds,
    requeueUnreadSteers,
    reconcileSteerClear: makeSteerClear({ projectionStore, writeSystemEvents, returnUnreadSteer }),
    resumeQueuedRuns,
  };
}
