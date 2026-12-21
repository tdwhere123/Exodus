import { planSessionRelease } from "../../kernel/queue/sessionRelease.ts";
import { restartContinuationEffectId } from "../../outbox/effectRequests.ts";
import { makeSteerClear } from "../router/steerClear.ts";
import { CommandId, type RunId, type ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  ExecutionCheckpointScope,
  ExecutionContextHandoff,
  ExecutionContextTransfer,
  ExecutionConversationMessage,
  ExecutionDomainEvent,
  ExecutionProviderSession,
  ExecutionProviderThread,
  ExecutionRun,
  ExecutionServerCommand,
  ExecutionSubagent,
  ExecutionThreadProjection,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import type { IdAllocatorV2, IdAllocatorV2Error } from "@exodus/provider-core/server/IdAllocator";
import { notificationTurnItem } from "@exodus/provider-core/server/notification";
import type { ProviderRuntimeEntry } from "../../sessions/ProviderAdapterRegistry.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ReturnUnreadSteer } from "../../binding/executionDispatch.ts";
import { type CommandPolicyCapabilityUnsupportedError } from "../../policy/CommandPolicy.ts";
import { isActiveRun } from "../../kernel/queue/queueOrder.ts";
import {
  mergeBackClaimEvents,
  type readQueuedRunClaim,
  userTurnItemForRun,
} from "../../kernel/queue/queueClaim.ts";
import type { ExecutionOutbox, PendingExecutionEffect } from "../../outbox/EffectOutbox.ts";
import type { EventSinkV2Error } from "../../commit/EventSink.ts";
import { modelSwitchSince } from "../../policy/modelSwitch.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderSwitchPlanV2 } from "../../sessions/ProviderSwitchService.ts";
import { continuationStartRetryDelayMs } from "../../policy/messages/RestartBackgroundNote.ts";
import { forkTransferSupersededEvent } from "../thread/contextTransferState.ts";
import type { OrchestratorV2DispatchResult } from "../../kernel/writeAuthority.ts";
import {
  mapProjectionError,
  type OrchestratorProjectionError,
  type OrchestratorV2Error,
} from "../../kernel/commandErrors.ts";
import {
  hasUserStopHold,
  pendingUnreadSteer,
  unattendedHoldsToRelease,
} from "../../kernel/queue/queuePolicy.ts";

export type WriteQueueEvents = (
  events: ReadonlyArray<Omit<ExecutionDomainEvent, "id">>,
  effects?: ReadonlyArray<PendingExecutionEffect>,
) => Effect.Effect<void, IdAllocatorV2Error | EventSinkV2Error>;

export interface QueuedRunClaim extends NonNullable<ReturnType<typeof readQueuedRunClaim>> {
  readonly projection: ExecutionThreadProjection;
  readonly queuedRun: ExecutionRun;
  readonly queuedProviderThread: ExecutionProviderThread;
  readonly sessionsToDetach: ReadonlyArray<ExecutionProviderSession>;
  readonly supersededForkTransfer: ExecutionContextTransfer | undefined;
  readonly switchPlan: ProviderSwitchPlanV2 | null;
  readonly selectionChanged: boolean;
  readonly resumesAcrossInstances: boolean;
  readonly freshContext: boolean;
  readonly contextBoundary: number;
  readonly endedRunId: RunId | undefined;
  readonly now: DateTime.Utc;
  readonly targetAdapter: Pick<ProviderRuntimeEntry, "getCapabilities">;
}

const readProcessLosses = Effect.fn("QueuedRunRecovery.readProcessLossCount")(function* (
  effectOutbox: Pick<ExecutionOutbox["Service"], "get">,
  sourceRunId: RunId | undefined,
) {
  // A start retry is not a crash: carry the crash budget forward unchanged.
  const previous =
    sourceRunId === undefined
      ? undefined
      : Option.getOrUndefined(yield* effectOutbox.get(restartContinuationEffectId(sourceRunId)))
          ?.request;
  return previous?.type === "provider-runtime.continue" ? previous.processLossCount : undefined;
});

interface RecoveryDeps {
  readonly projectionStore: Pick<
    ProjectionStoreV2["Service"],
    "getThreadRecords" | "getHeldQueuedRuns" | "hasRunInterruptRequest"
  >;
  readonly effectOutbox: Pick<ExecutionOutbox["Service"], "get">;
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly prepareQueuedRunContext: (input: QueuedRunClaim) => Effect.Effect<
    {
      readonly activeHandoff: ExecutionContextHandoff | null;
      readonly coveredRuns: ReadonlyArray<ExecutionRun>;
      readonly providerThread: ExecutionProviderThread;
      readonly checkpointScope: ExecutionCheckpointScope;
      readonly refreshExecutionIdentity: boolean;
      readonly contextEvents: ReadonlyArray<Omit<ExecutionDomainEvent, "id">>;
    },
    OrchestratorV2Error | CommandPolicyCapabilityUnsupportedError
  >;
  readonly wakeWorkStartedAt: (
    projection: Pick<ExecutionThreadProjection, "runs" | "subagents">,
    trigger: Pick<
      ExecutionConversationMessage,
      "createdBy" | "creationSource" | "senderThreadId" | "notification" | "delegatedCompletion"
    > &
      Pick<ExecutionRun, "restartContinuationOfRunId">,
    delivery: "automatic-queue" | "explicit-queue",
  ) => Pick<ExecutionRun, "workStartedAt">;
  readonly notificationTasks: (
    threadId: ThreadId,
    message: Pick<ExecutionConversationMessage, "delegatedCompletion">,
    loaded: ReadonlyArray<ExecutionSubagent>,
  ) => Effect.Effect<ReadonlyArray<ExecutionSubagent>, OrchestratorProjectionError>;
  readonly writeSystemEvents: WriteQueueEvents;
  readonly dispatchQueuedSteer: (
    command: Extract<ExecutionServerCommand, { readonly type: "message.dispatch" }>,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
}

type ClaimContext = Effect.Success<ReturnType<RecoveryDeps["prepareQueuedRunContext"]>>;

function claimTurnItems(
  idAllocator: RecoveryDeps["idAllocator"],
  input: QueuedRunClaim,
  { activeHandoff, coveredRuns }: ClaimContext,
) {
  const {
    projection,
    queuedRun,
    queuedMessage,
    rootNode,
    queuedTurnItem,
    queuedProviderThread,
    freshContext,
    ordinal,
    now,
  } = input;
  const threadId = projection.thread.id;
  const rootNodeId = rootNode.id;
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
  const userTurnItem: ExecutionTurnItem = {
    ...(queuedTurnItem ??
      userTurnItemForRun(
        queuedMessage,
        {
          id: idAllocator.derive.userTurnItem({ messageId: queuedMessage.id }),
          runId: queuedRun.id,
          nodeId: rootNodeId,
          providerThreadId: queuedProviderThread.id,
          ordinal: ordinal * 100,
          inputIntent: "queued_turn",
        },
        now,
      )),
    ...(freshContext ? { freshContext: true } : {}),
    providerThreadId: queuedProviderThread.id,
    inputIntent: "queued_turn",
    ...completedItem,
    ...(activeHandoff === null ? modelSwitchSince(projection, queuedRun.modelSelection) : {}),
  };
  const handoffTurnItem: ExecutionTurnItem | null =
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
  return { eventScope, rootScope, userTurnItem, handoffTurnItem };
}

function claimEvents(
  input: QueuedRunClaim,
  { refreshExecutionIdentity, contextEvents, checkpointScope }: ClaimContext,
  { eventScope, rootScope, handoffTurnItem }: ReturnType<typeof claimTurnItems>,
) {
  const {
    commandId,
    projection,
    queuedRun,
    queuedProviderThread,
    sessionsToDetach,
    freshContext,
    selectionChanged,
    supersededForkTransfer,
    rootNode,
    attempt,
    now,
  } = input;
  const threadId = projection.thread.id;
  const release = planSessionRelease({
    commandId,
    threadId,
    sessions: sessionsToDetach,
    now,
    release: {
      kind: "run.start",
      freshContext,
      resumesAcrossInstances: input.resumesAcrossInstances,
    },
  });
  const events: Array<Omit<ExecutionDomainEvent, "id">> = [];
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
  events.push(...contextEvents, ...mergeBackClaimEvents(projection, queuedRun, now));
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
  events.push(...release.events);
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
  return { events, release };
}

function makeClaimQueuedRun({
  projectionStore,
  idAllocator,
  prepareQueuedRunContext,
  wakeWorkStartedAt,
  notificationTasks,
  writeSystemEvents,
}: RecoveryDeps) {
  // The queue start operation owns the span and holds the thread lock through this claim.
  const claimQueuedRun = Effect.fnUntraced(function* (input: QueuedRunClaim) {
    const {
      projection,
      queuedRun,
      queuedMessage,
      queuedProviderThread,
      endedRunId,
      ordinal,
      commandId,
    } = input;
    const threadId = projection.thread.id;
    const context = yield* prepareQueuedRunContext(input);
    const { activeHandoff, providerThread } = context;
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
    const startingRun: ExecutionRun = {
      ...queuedRun,
      providerThreadId: queuedProviderThread.id,
      ordinal,
      status: "starting",
      queuePosition: null,
      queueRevision: (queuedRun.queueRevision ?? 0) + 1,
      startedAt: null,
      contextHandoffId: activeHandoff?.id ?? queuedRun.contextHandoffId,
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
    const items = claimTurnItems(idAllocator, input, context);
    const { eventScope, rootScope, userTurnItem } = items;
    const { events, release } = claimEvents(input, context, items);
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
      ...release.effects,
      {
        // A restart can return this run to the queue after its previous start effect was cancelled.
        id: `effect:${commandId}:provider-turn.start:${queuedRun.id}:${yield* idAllocator.allocate.event({ threadId, commandId })}`,
        commandId,
        threadId,
        request: { type: "provider-turn.start", runId: queuedRun.id },
      },
    ]);
  });
  return claimQueuedRun;
}

function makeInterruptedRunRecovery({
  projectionStore,
  effectOutbox,
  writeSystemEvents,
}: RecoveryDeps) {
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
    const lossCount = yield* readProcessLosses(effectOutbox, run.restartContinuationOfRunId);
    yield* writeSystemEvents(
      [],
      [
        {
          id: restartContinuationEffectId(run.id),
          commandId,
          threadId,
          request: {
            type: "provider-runtime.continue",
            sourceRunId: run.id,
            ...(lossCount === undefined ? {} : { processLossCount: lossCount }),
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
    const released = unattendedHoldsToRelease(projection, held, completedRunId);
    const now = yield* DateTime.now;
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
  return { retryContinuationStart, releaseUnattendedHolds };
}

export function makeQueuedRunRecovery(deps: RecoveryDeps) {
  const { projectionStore, dispatchQueuedSteer, writeSystemEvents } = deps;
  const claimQueuedRun = makeClaimQueuedRun(deps);
  const { retryContinuationStart, releaseUnattendedHolds } = makeInterruptedRunRecovery(deps);
  const returnUnreadSteer = (
    threadId: ThreadId,
    run: ExecutionRun,
    message: ExecutionConversationMessage,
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
      (item): item is Extract<ExecutionTurnItem, { type: "user_message" }> =>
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

  return {
    claimQueuedRun,
    retryContinuationStart,
    releaseUnattendedHolds,
    requeueUnreadSteers,
    reconcileSteerClear: makeSteerClear({ projectionStore, writeSystemEvents, returnUnreadSteer }),
  };
}
