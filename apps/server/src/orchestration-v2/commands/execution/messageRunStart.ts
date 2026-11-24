import {
  type ModelSelection,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ContextTransfer,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { modelSwitchSince } from "../../policy/modelSwitch.ts";
import { contextBoundaryOrdinal } from "../../policy/messages/contextBoundary.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type { CheckpointServiceV2 } from "../../checkpoints/CheckpointService.ts";
import { notificationTurnItem } from "@t3tools/provider-core/server/notification";
import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import type { ProviderSwitchServiceV2 } from "../../sessions/ProviderSwitchService.ts";
import {
  type CommandDispatchContext,
  emitCommandEvent,
  type nextTurnItemOrdinalForProjection,
} from "../context.ts";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  type OrchestratorProjectionError,
  OrchestratorProviderAdapterError,
} from "../errors.ts";
import { WORKSPACE_PREPARATION_INPUT } from "../thread/threadLifecycle.ts";
import {
  appendContextHandoffId,
  forkTransferSupersededEvent,
  isHandoffSourceRun,
  latestContextTransfer,
  pendingForkTransferForThread,
  sessionsReleasedByFreshContext,
  shouldPrepareLegacyImportHandoff,
  uniqueSessions,
} from "../thread/contextTransferState.ts";
import type { MessageDispatchCommand } from "./messageDispatchPlanning.ts";

import type { AdmittedMessage } from "./messageAdmission.ts";
import { makeMessageHandoffStart } from "./messageHandoffStart.ts";

export function makeMessageRunStart(
  dependencies: Parameters<typeof makeMessageHandoffStart>[0] & {
    readonly providerSwitchService: Pick<ProviderSwitchServiceV2["Service"], "plan">;
    readonly checkpointService: Pick<CheckpointServiceV2["Service"], "prepareRootRunScope">;
    readonly nextRunOrdinal: (projection: Pick<OrchestrationV2ThreadProjection, "runs">) => number;
    readonly nextTurnItemOrdinal: (
      projection: Parameters<typeof nextTurnItemOrdinalForProjection>[1],
    ) => ReturnType<typeof nextTurnItemOrdinalForProjection>;
    readonly sessionHasBackgroundWork: (
      session: OrchestrationV2ProviderSession,
      providerThreads: OrchestrationV2ThreadProjection["providerThreads"],
    ) => Effect.Effect<boolean>;
    readonly notificationTasks: (
      threadId: ThreadId,
      message: Pick<OrchestrationV2ConversationMessage, "delegatedCompletion">,
      loaded: ReadonlyArray<OrchestrationV2Subagent>,
    ) => Effect.Effect<ReadonlyArray<OrchestrationV2Subagent>, OrchestratorProjectionError>;
    readonly wakeWorkStartedAt: (
      projection: Pick<OrchestrationV2ThreadProjection, "runs" | "subagents">,
      command: MessageDispatchCommand,
    ) => Pick<OrchestrationV2Run, "workStartedAt">;
    readonly freshContextDetachReason: string;
  },
) {
  const {
    idAllocator,
    readHandoffItems,
    providerSwitchService,
    sessionHasBackgroundWork,
    providerAdapters,
    providerSessionIdFor,
    contextHandoffService,
    runtimePolicy,
    checkpointService,
    nextRunOrdinal,
    nextTurnItemOrdinal,
    notificationTasks,
    wakeWorkStartedAt,
    freshContextDetachReason,
  } = dependencies;
  const prepareHandoffStart = makeMessageHandoffStart(dependencies);

  // Direct and handoff starts publish in the same dispatch transaction and span.
  const prepareDirectStart = Effect.fnUntraced(function* ({
    command,
    projection,
    modelSelection,
    now,
    ordinal,
    runId,
    freshContext,
    activeProviderThread,
    latestCompletedRun,
    legacyImportItems,
    deferred,
  }: {
    readonly command: MessageDispatchCommand;
    readonly projection: OrchestrationV2ThreadProjection;
    readonly modelSelection: ModelSelection;
    readonly now: DateTime.Utc;
    readonly ordinal: number;
    readonly runId: RunId;
    readonly freshContext: boolean;
    readonly activeProviderThread: OrchestrationV2ProviderThread | undefined;
    readonly latestCompletedRun: OrchestrationV2Run | undefined;
    readonly legacyImportItems: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly deferred: boolean;
  }) {
    const reusableProviderThread = freshContext ? undefined : activeProviderThread;
    const adapter = yield* providerAdapters.get(modelSelection.instanceId).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorProviderAdapterError({
            commandId: command.commandId,
            providerInstanceId: modelSelection.instanceId,
            cause,
          }),
      ),
    );
    const providerSessionId =
      reusableProviderThread?.providerSessionId ??
      (yield* mapDispatchError(command)(
        providerSessionIdFor({
          adapter,
          providerInstanceId: modelSelection.instanceId,
          threadId: command.threadId,
        }),
      ));
    const providerThreadId =
      reusableProviderThread?.id ??
      idAllocator.derive.providerThread({
        driver: adapter.driver,
        nativeThreadId: `pending:${runId}`,
      });
    const legacyImportHandoff = shouldPrepareLegacyImportHandoff({
      hasNativeHistory:
        activeProviderThread !== undefined && activeProviderThread.nativeThreadRef !== null,
      historyOrigin: projection.thread.historyOrigin,
      hasCompletedRun: latestCompletedRun !== undefined,
      legacyImportItemCount: legacyImportItems.length,
    })
      ? yield* contextHandoffService
          .prepareLegacyImport({
            threadId: command.threadId,
            targetRunId: runId,
            toProviderThreadId: providerThreadId,
            toProviderInstanceId: modelSelection.instanceId,
            items: legacyImportItems,
            createdAt: now,
          })
          .pipe(mapDispatchError(command))
      : null;
    const providerThread: OrchestrationV2ProviderThread =
      reusableProviderThread === undefined
        ? {
            id: providerThreadId,
            driver: adapter.driver,
            providerInstanceId: modelSelection.instanceId,
            providerSessionId,
            appThreadId: command.threadId,
            ownerNodeId: null,
            nativeThreadRef: null,
            nativeConversationHeadRef: null,
            status: "not_loaded",
            firstRunOrdinal: ordinal,
            lastRunOrdinal: ordinal,
            handoffIds: legacyImportHandoff === null ? [] : [legacyImportHandoff.id],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          }
        : {
            ...reusableProviderThread,
            providerSessionId,
            lastRunOrdinal: ordinal,
            handoffIds: appendContextHandoffId(
              reusableProviderThread.handoffIds,
              legacyImportHandoff?.id ?? null,
            ),
            updatedAt: now,
          };
    const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
    const rootNodeId = idAllocator.derive.rootNode({ runId });
    const checkpointScope = deferred
      ? null
      : yield* runtimePolicy
          .resolve({
            thread: projection.thread,
            modelSelection,
          })
          .pipe(
            mapDispatchError(command),
            Effect.flatMap((resolvedRuntimePolicy) =>
              checkpointService.prepareRootRunScope({
                threadId: command.threadId,
                runId,
                rootNodeId,
                providerThreadId,
                cwd: resolvedRuntimePolicy.cwd ?? projection.thread.worktreePath ?? process.cwd(),
                createdAt: now,
              }),
            ),
            mapDispatchError(command),
          );

    return {
      providerThread,
      providerSessionId,
      attemptId,
      rootNodeId,
      checkpointScope,
      legacyImportHandoff,
      driver: adapter.driver,
    };
  });

  return Effect.fnUntraced(function* ({
    command,
    events,
    effects,
    projection,
    admitted,
    continuedTaskId,
    activeProviderThread,
    modelSelection,
    followsThreadSelection,
    pendingMergeBackTransfers,
  }: CommandDispatchContext & {
    readonly command: MessageDispatchCommand;
    readonly projection: OrchestrationV2ThreadProjection;
    readonly admitted: AdmittedMessage;
    readonly continuedTaskId: OrchestrationV2Run["delegatedTaskId"];
    readonly activeProviderThread: OrchestrationV2ProviderThread | undefined;
    readonly modelSelection: ModelSelection;
    readonly followsThreadSelection: boolean;
    readonly pendingMergeBackTransfers: ReadonlyArray<OrchestrationV2ContextTransfer>;
  }) {
    const {
      dispatchMode,
      freshContext,
      output,
      delegatedCompletion,
      dispatchText,
      notification,
      completeSourcePlan,
    } = admitted;
    const emitEvent = emitCommandEvent(idAllocator, events, command);
    // A scheduled fresh run is a side conversation, so it must not drop the fork's context.
    const supersedesForkTransfer = freshContext && command.scheduledTaskId === undefined;
    const pendingForkTransfer = supersedesForkTransfer
      ? undefined
      : pendingForkTransferForThread(projection);
    const pendingMergeBackSourceThreadIds = new Set(
      pendingMergeBackTransfers.map((transfer) => transfer.sourceThreadId),
    );
    if (pendingMergeBackSourceThreadIds.size > 1) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} has pending merge-back transfers from multiple forks.`,
      });
    }
    const pendingMergeBackTransfer = latestContextTransfer(pendingMergeBackTransfers);
    const supersededMergeBackTransfers = pendingMergeBackTransfers.filter(
      (transfer) => transfer.id !== pendingMergeBackTransfer?.id,
    );
    const now = yield* DateTime.now;
    if (
      !modelSelectionsEqual(projection.thread.modelSelection, modelSelection) ||
      projection.thread.providerInstanceId !== modelSelection.instanceId
    ) {
      yield* emitEvent({
        type:
          projection.thread.providerInstanceId === modelSelection.instanceId
            ? "thread.model-selection-updated"
            : "thread.provider-switched",
        threadId: command.threadId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: {
          ...projection.thread,
          providerInstanceId: modelSelection.instanceId,
          modelSelection,
          updatedAt: now,
        },
      });
    }
    if (
      freshContext &&
      (pendingForkTransfer !== undefined || pendingMergeBackTransfer !== undefined)
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause:
          pendingMergeBackTransfer !== undefined
            ? "Send a message without /clear to apply the merged context first."
            : "A fresh session can't start while a fork or merge is still being applied.",
      });
    }
    const ordinal = nextRunOrdinal(projection);
    const runId = idAllocator.derive.run({ threadId: command.threadId, ordinal });

    const contextBoundary = freshContext ? ordinal : contextBoundaryOrdinal(projection);
    const latestCompletedRun = projection.runs.findLast((run) => run.status === "completed");
    const latestHandoffRun = projection.runs.findLast(isHandoffSourceRun);
    const legacyImportItems =
      projection.thread.historyOrigin === "v1_import" && contextBoundary === 0
        ? yield* readHandoffItems(command.threadId, [null])
        : [];
    const isProviderSwitch =
      activeProviderThread !== undefined &&
      activeProviderThread.providerInstanceId !== modelSelection.instanceId;
    // Account overlays share native history. Selection commands may already
    // have updated the app thread, so classify against the native thread's owner.
    const providerSwitchPlan = isProviderSwitch
      ? yield* providerSwitchService
          .plan({
            projection: {
              ...projection,
              thread: {
                ...projection.thread,
                modelSelection: {
                  ...projection.thread.modelSelection,
                  instanceId: activeProviderThread.providerInstanceId,
                },
              },
            },
            targetModelSelection: modelSelection,
          })
          .pipe(mapDispatchError(command))
      : null;
    const canResumeAcrossInstances =
      !freshContext &&
      isProviderSwitch &&
      activeProviderThread.nativeThreadRef !== null &&
      providerSwitchPlan?.transition.type === "restart_and_resume";
    const releasableSessions = uniqueSessions([
      ...projection.providerSessions.filter(
        (session) =>
          providerSwitchPlan?.releaseProviderSessionIds.includes(session.id) &&
          session.status !== "stopped" &&
          session.status !== "error",
      ),
      ...(freshContext ? sessionsReleasedByFreshContext(projection, activeProviderThread) : []),
    ]);
    const sessionsToDetach: Array<OrchestrationV2ProviderSession> = [];
    for (const detaching of releasableSessions) {
      if (yield* sessionHasBackgroundWork(detaching, projection.providerThreads)) {
        // A schedule has nobody to wait or press Stop; like a queued fresh start, leave it running.
        if (freshContext && command.scheduledTaskId !== undefined) continue;
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: freshContext
            ? "The current session is still running background agents or commands, and a fresh session would end them. Wait for them to finish, or press Stop, then send the message again."
            : "The previous provider is still running background agents or commands, and switching would end them. Wait for them to finish, or press Stop, then send the message again.",
        });
      }
      sessionsToDetach.push(detaching);
    }

    const startInput = {
      command,
      projection,
      modelSelection,
      now,
      ordinal,
      runId,
      activeProviderThread,
      latestCompletedRun,
      legacyImportItems,
    };
    const direct =
      pendingForkTransfer === undefined &&
      pendingMergeBackTransfer === undefined &&
      (!isProviderSwitch || freshContext);
    const deferStart = direct && dispatchMode.type === "defer_start" ? dispatchMode : undefined;
    const deferred = deferStart !== undefined;
    const start = direct
      ? {
          kind: "direct" as const,
          ...(yield* prepareDirectStart({ ...startInput, freshContext, deferred })),
        }
      : {
          kind: "handoff" as const,
          ...(yield* prepareHandoffStart({
            ...startInput,
            events,
            contextBoundary,
            pendingForkTransfer,
            pendingMergeBackTransfer,
            supersededMergeBackTransfers,
            latestHandoffRun,
            isProviderSwitch,
            canResumeAcrossInstances,
          })),
        };
    const { providerThread, rootNodeId, attemptId } = start;
    const providerThreadId = providerThread.id;
    const checkpointScope =
      start.kind === "direct"
        ? start.checkpointScope
        : yield* checkpointService
            .prepareRootRunScope({
              threadId: command.threadId,
              runId,
              rootNodeId,
              providerThreadId: providerThread.id,
              cwd: start.checkpointCwd,
              createdAt: now,
            })
            .pipe(mapDispatchError(command));
    const run: OrchestrationV2Run = {
      id: runId,
      threadId: command.threadId,
      ordinal,
      providerInstanceId: modelSelection.instanceId,
      modelSelection,
      providerThreadId,
      userMessageId: command.messageId,
      rootNodeId,
      activeAttemptId: attemptId,
      status: deferred ? "preparing" : "starting",
      queuePosition: null,
      requestedAt: now,
      startedAt: null,
      completedAt: null,
      checkpointId: null,
      contextHandoffId:
        start.kind === "direct" ? (start.legacyImportHandoff?.id ?? null) : start.contextHandoffId,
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
      ...(deferStart?.workspaceStrategy !== undefined
        ? { workspacePreparation: deferStart.workspaceStrategy }
        : {}),
      ...(continuedTaskId === undefined ? {} : { delegatedTaskId: continuedTaskId }),
      ...wakeWorkStartedAt(projection, command),
      ...(freshContext ? { freshContext: true } : {}),
      ...output,
    };
    const attempt: OrchestrationV2RunAttempt = {
      id: attemptId,
      runId,
      attemptOrdinal: 1,
      rootNodeId,
      providerInstanceId: modelSelection.instanceId,
      providerThreadId,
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
      providerThreadId,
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
      ...(start.kind === "direct" && followsThreadSelection
        ? { followsThreadSelection: true as const }
        : {}),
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
    const turnItem: OrchestrationV2TurnItem = {
      createdBy: command.createdBy,
      creationSource: command.creationSource,
      ...(command.scheduledTaskId === undefined
        ? {}
        : { scheduledTaskId: command.scheduledTaskId }),
      ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
      ...(command.linkedSender === undefined ? {} : { linkedSender: command.linkedSender }),
      ...(command.idleCompaction === undefined ? {} : { idleCompaction: command.idleCompaction }),
      id: idAllocator.derive.userTurnItem({ messageId: command.messageId }),
      threadId: command.threadId,
      runId,
      nodeId: rootNodeId,
      providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: start.kind === "direct" ? yield* nextTurnItemOrdinal(projection) : ordinal * 100,
      status: "completed",
      title: null,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      type: "user_message",
      messageId: command.messageId,
      inputIntent: "turn_start",
      text: dispatchText,
      ...(command.context ? { context: command.context } : {}),
      attachments: command.attachments,
      ...(freshContext ? { freshContext: true } : {}),
      ...(run.contextHandoffId === null
        ? modelSwitchSince(
            projection,
            modelSelection,
            start.kind === "handoff" ? start.sourceModelSelection : undefined,
          )
        : {}),
    };
    const preparationTurnItem: OrchestrationV2TurnItem | null =
      start.kind === "direct" && deferred
        ? {
            id: idAllocator.derive.turnItemFromProviderItem({
              driver: start.driver,
              nativeItemId: `workspace-preparation:${runId}`,
            }),
            threadId: command.threadId,
            runId,
            nodeId: rootNodeId,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: turnItem.ordinal + 1,
            status: "running",
            title: WORKSPACE_PREPARATION_INPUT,
            startedAt: now,
            completedAt: null,
            updatedAt: now,
            type: "command_execution",
            input: WORKSPACE_PREPARATION_INPUT,
          }
        : null;

    const handoffTurnItem =
      start.kind === "handoff"
        ? makeHandoffTurnItem(start.activeHandoff, start.handoffSourceRuns, start.handoffTitle)
        : null;
    const runEvent = {
      threadId: command.threadId,
      runId,
      nodeId: rootNodeId,
      providerInstanceId: modelSelection.instanceId,
      occurredAt: now,
    };
    if (start.kind === "handoff") {
      yield* start.emitBeforeRun();
    } else {
      yield* emitEvent({
        type: "provider-thread.updated",
        threadId: command.threadId,
        driver: start.driver,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: providerThread,
      });
      if (start.legacyImportHandoff !== null) {
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: start.legacyImportHandoff,
        });
      }
    }
    yield* emitEvent({ ...runEvent, type: "run.created", payload: run });
    yield* completeSourcePlan(now);
    const supersededForkTransfer = supersedesForkTransfer
      ? pendingForkTransferForThread(projection)
      : undefined;
    if (supersededForkTransfer !== undefined) {
      yield* emitEvent(
        forkTransferSupersededEvent(supersededForkTransfer, runId, modelSelection.instanceId, now),
      );
    }
    yield* emitEvent({ ...runEvent, type: "run-attempt.created", payload: attempt });
    yield* emitEvent({ ...runEvent, type: "node.updated", payload: rootNode });
    if (checkpointScope !== null) {
      yield* emitEvent({ ...runEvent, type: "checkpoint-scope.created", payload: checkpointScope });
    }
    if (handoffTurnItem !== null) {
      yield* emitEvent({ ...runEvent, type: "turn-item.updated", payload: handoffTurnItem });
    }
    yield* emitEvent({ ...runEvent, type: "message.updated", payload: message });
    yield* emitEvent({
      ...runEvent,
      type: "turn-item.updated",
      payload: notificationTurnItem(
        turnItem,
        message,
        yield* notificationTasks(command.threadId, message, projection.subagents),
      ),
    });
    if (preparationTurnItem !== null) {
      yield* emitEvent({ ...runEvent, type: "turn-item.updated", payload: preparationTurnItem });
    }
    if (start.kind === "handoff") {
      yield* start.consumeFork();
    }

    const detachDetail =
      start.kind === "direct"
        ? freshContextDetachReason
        : canResumeAcrossInstances
          ? "Provider account changed; continuing the native thread."
          : "Provider or model selection changed.";
    for (const session of sessionsToDetach) {
      if (start.kind === "direct" && session.id === start.providerSessionId) continue;
      yield* emitEvent({
        type: "provider-session.detached",
        threadId: command.threadId,
        driver: session.driver,
        providerInstanceId: session.providerInstanceId,
        occurredAt: now,
        payload: {
          providerSessionId: session.id,
          detachedAt: now,
          reason: detachDetail,
        },
      });
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:provider-session.detach:${session.id}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "provider-session.detach",
            providerSessionId: session.id,
            detail: detachDetail,
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    }
    const pendingEffect = {
      id: `effect:${command.commandId}:provider-turn.start:${runId}`,
      commandId: command.commandId,
      threadId: command.threadId,
      request: { type: "provider-turn.start", runId },
    } satisfies PendingOrchestrationEffectV2;
    if (!deferred) {
      yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
    }

    function makeHandoffTurnItem(
      activeHandoff: OrchestrationV2ContextHandoff | null,
      handoffSourceRuns: ReadonlyArray<OrchestrationV2Run>,
      handoffTitle: string,
    ): OrchestrationV2TurnItem | null {
      const handoffFromModelSelections = Array.from(
        new Map(
          handoffSourceRuns.map((run) => [
            `${run.modelSelection.instanceId}\0${run.modelSelection.model}`,
            run.modelSelection,
          ]),
        ).values(),
      );
      return activeHandoff === null
        ? null
        : {
            id: idAllocator.derive.runSignalTurnItem({
              runId,
              signal: `context-handoff:${activeHandoff.id}`,
            }),
            threadId: command.threadId,
            runId,
            nodeId: rootNodeId,
            providerThreadId: providerThread.id,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: ordinal * 100 - 1,
            status: "completed",
            title: handoffTitle,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "handoff",
            contextHandoffId: activeHandoff.id,
            fromProviderThreadIds: activeHandoff.fromProviderThreadIds,
            toProviderThreadId: activeHandoff.toProviderThreadId,
            fromProviderInstanceIds: Array.from(
              new Set(handoffSourceRuns.map((run) => run.providerInstanceId)),
            ),
            toProviderInstanceId: modelSelection.instanceId,
            fromModelSelections: handoffFromModelSelections,
            toModel: modelSelection.model,
            strategy: activeHandoff.strategy,
            summary: activeHandoff.summaryText,
          };
    }
  });
}
