import {
  CommandId,
  type OrchestrationV2CheckpointScope,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ContextTransfer,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import type { IdAllocatorV2, IdAllocatorV2Error } from "@t3tools/provider-core/server/IdAllocator";
import { notificationTurnItem } from "@t3tools/provider-core/server/notification";
import type { ProviderAdapterV2 } from "@t3tools/provider-core/server/ProviderAdapter";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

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
import type { OrchestratorV2DispatchResult } from "../dispatchPlan.ts";
import {
  mapDispatchError,
  mapProjectionError,
  type OrchestratorProjectionError,
  type OrchestratorV2Error,
} from "../errors.ts";
import { worktreeSetupPending } from "./queueMutations.ts";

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
  readonly effectOutbox: Pick<EffectOutboxV2["Service"], "get" | "firstSteer">;
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly threadDispatch: Pick<ThreadCommandExecutor["Service"], "withLock">;
  readonly prepareQueuedRunContext: (input: QueuedRunClaim) => Effect.Effect<
    {
      readonly handoff: OrchestrationV2ContextHandoff | null;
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
      handoff,
      activeHandoff,
      coveredRuns,
      providerThread,
      checkpointScope,
      refreshExecutionIdentity,
      contextEvents,
    } = yield* prepareQueuedRunContext(input);
    // Resume can clear the hold before the stopped run ends; its Stop marker still makes the drain explicit.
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
            title: handoff === null ? "Imported context" : "Provider handoff",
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
    // A start retry is not a crash: carry the crash budget forward unchanged.
    const previous =
      run.restartContinuationOfRunId === undefined
        ? undefined
        : Option.getOrUndefined(
            yield* effectOutbox.get(
              `effect:restart-continuation:${run.restartContinuationOfRunId}`,
            ),
          )?.request;
    const processLossCount =
      previous?.type === "provider-runtime.continue" ? previous.processLossCount : undefined;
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
    // Only the newest run completing shows the thread moved past the hold; a late or
    // bookkeeping update to an older run, overtaken by a failure or Stop, does not.
    if (
      latestExecutedRun(projection.runs)?.id !== completedRunId ||
      projection.turnItems.length > 0 ||
      worktreeSetupPending(projection)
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

  // A steer still pending after its run ended was never read: the provider marks one it read
  // completed, and one Stop dropped cancelled. It runs next, in its place among waiting messages.
  const requeueUnreadSteers = Effect.fn("Orchestrator.requeueUnreadSteers")(function* (
    threadId: ThreadId,
    runIds?: ReadonlyArray<RunId>,
  ) {
    const { turnItems } = yield* projectionStore.getThreadRecords(threadId, ["turnItems"], {
      turnItemTypes: ["user_message"],
      turnItemStatuses: ["pending"],
      ...(runIds === undefined ? {} : { turnItemRunIds: runIds }),
    });
    const unread = turnItems.filter(
      (item) =>
        item.type === "user_message" &&
        (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer"),
    );
    if (unread.length === 0) return;
    const projection = yield* projectionStore.getThreadRecords(threadId, ["runs", "messages"], {
      messageIds: unread.flatMap((item) => (item.type === "user_message" ? [item.messageId] : [])),
    });
    const placed = [];
    for (const item of unread) {
      const run = projection.runs.find((candidate) => candidate.id === item.runId);
      const message = projection.messages.find(
        (candidate) =>
          item.type === "user_message" &&
          candidate.id === item.messageId &&
          candidate.runId === item.runId,
      );
      if (run === undefined || message === undefined || isActiveRun(run)) continue;
      // Stop drops a steer it reached; say so, as the adapter does for steers it still held.
      if (yield* projectionStore.hasRunInterruptRequest(threadId, run.id)) {
        const now = yield* DateTime.now;
        const scope = {
          threadId,
          runId: run.id,
          ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
        };
        yield* writeSystemEvents([
          {
            ...scope,
            type: "turn-item.updated",
            payload: { ...item, status: "cancelled", completedAt: now, updatedAt: now },
          },
          {
            ...scope,
            type: "turn-item.updated",
            payload: {
              id: idAllocator.derive.runSignalTurnItem({
                runId: run.id,
                signal: `unread-steer:${message.id}`,
              }),
              threadId,
              runId: run.id,
              nodeId: item.nodeId,
              providerThreadId: item.providerThreadId ?? null,
              providerTurnId: item.providerTurnId ?? null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: item.ordinal,
              type: "system_notice" as const,
              status: "completed" as const,
              title: "Steer delivery not confirmed",
              message: `The agent did not confirm reading your steer before Stop. It may not have been delivered. Resend it if needed: "${message.text}"`,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
            },
          },
        ]);
        continue;
      }
      // The message's first steer effect recorded which runs were queued before it was sent; a
      // queued message that was promoted also stays behind only the runs queued before its own.
      const firstSteer = Option.getOrUndefined(
        yield* effectOutbox.firstSteer(threadId, message.id),
      )?.request;
      const steer = firstSteer?.type === "provider-turn.steer" ? firstSteer : undefined;
      const afterRunOrdinal = Math.max(
        0,
        Math.min(
          steer?.steerFollowUpAfterRunOrdinal ??
            Math.max(...projection.runs.map((candidate) => candidate.ordinal)),
          ...projection.runs.flatMap((candidate) =>
            candidate.userMessageId === message.id ? [candidate.ordinal - 1] : [],
          ),
        ),
      );
      placed.push({ item, run, message, steer, afterRunOrdinal });
    }
    // Each requeue starts the queue once it commits, so earlier places go first.
    placed.sort(
      (left, right) =>
        left.afterRunOrdinal - right.afterRunOrdinal || left.item.ordinal - right.item.ordinal,
    );
    for (const { run, message, steer, afterRunOrdinal } of placed) {
      yield* dispatchQueuedSteer({
        type: "message.dispatch",
        commandId: CommandId.make(`command:unread-steer:${run.id}:${message.id}`),
        threadId,
        messageId: message.id,
        steerFollowUpOfRunId: run.id,
        steerFollowUpAfterRunOrdinal: afterRunOrdinal,
        ...(message.followsThreadSelection === true
          ? {}
          : { modelSelection: steer?.modelSelection ?? run.modelSelection }),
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
      }).pipe(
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
        const resumedThread = yield* Effect.gen(function* () {
          if (!(yield* projectionStore.canStartQueuedRun(threadId))) return false;
          yield* threadDispatch.withLock(threadId, startNextQueuedRun(threadId));
          return true;
        }).pipe(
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
    resumeQueuedRuns,
  };
}
