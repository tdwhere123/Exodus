import { reserveRunIdentity, initialRunEvents } from "../../../kernel/queue/runAdmission.ts";
import type {
  ModelSelection,
  OrchestrationV2ContextHandoff,
  OrchestrationV2ContextTransfer,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import { modelSelectionsEqual } from "@exodus/shared/model";
import { modelSwitchSince } from "../../policy/modelSwitch.ts";
import { contextBoundaryOrdinal } from "../../policy/messages/contextBoundary.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { prepareRootRunScope } from "../../../../workspace/source-control/git/checkpoint/CheckpointScopes.ts";
import { notificationTurnItem } from "@exodus/provider-core/server/notification";
import type { PendingExecutionEffect } from "../../../outbox/EffectOutbox.ts";
import type { ProviderSwitchServiceV2 } from "../../sessions/ProviderSwitchService.ts";
import { emitCommandEvent, type nextTurnItemOrdinalForProjection } from "../router/context.ts";
import type { CommandDispatchContext } from "../../../kernel/commandPlan.ts";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  type OrchestratorProjectionError,
} from "../../../kernel/commandErrors.ts";
import { WORKSPACE_PREPARATION_INPUT } from "../thread/threadLifecycle.ts";
import {
  forkTransferSupersededEvent,
  isHandoffSourceRun,
  pendingForkTransferForThread,
} from "../thread/contextTransferState.ts";
import {
  refuseMultipleMergeBackSources,
  selectedMergeBackTransfers,
} from "../dispatch/messageMergeBack.ts";
import type { MessageDispatchCommand } from "../dispatch/messageDispatchPlanning.ts";

import type { AdmittedMessage } from "../dispatch/messageAdmission.ts";
import { makeMessageHandoffStart } from "../dispatch/messageHandoffStart.ts";
import { makeMessageDirectStart } from "./messageDirectStart.ts";
import { userTurnItemForRun } from "../../../kernel/queue/queueClaim.ts";
import { makeProviderStart } from "../../../kernel/queue/providerStart.ts";

export function makeMessageRunStart(
  dependencies: Parameters<typeof makeMessageHandoffStart>[0] & {
    readonly providerSwitchService: Pick<ProviderSwitchServiceV2["Service"], "plan">;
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
    providerSwitchService,
    sessionHasBackgroundWork,
    nextTurnItemOrdinal,
    notificationTasks,
    wakeWorkStartedAt,
    freshContextDetachReason,
  } = dependencies;
  const planProviderStart = makeProviderStart({
    plan: (input) => providerSwitchService.plan(input),
    sessionHasBackgroundWork,
  });
  const prepareHandoffStart = makeMessageHandoffStart(dependencies);
  const prepareDirectStart = makeMessageDirectStart(dependencies);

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
    const { dispatchMode, freshContext } = admitted;
    const emitEvent = emitCommandEvent(idAllocator, events, command);
    // A scheduled fresh run is a side conversation, so it must not drop the fork's context.
    const supersedesForkTransfer = freshContext && command.scheduledTaskId === undefined;
    const pendingForkTransfer = supersedesForkTransfer
      ? undefined
      : pendingForkTransferForThread(projection);
    yield* refuseMultipleMergeBackSources(command, pendingMergeBackTransfers);
    const { pendingMergeBackTransfer, supersededMergeBackTransfers } =
      selectedMergeBackTransfers(pendingMergeBackTransfers);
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
    const identity = reserveRunIdentity(idAllocator, projection);
    const { ordinal, runId, rootNodeId } = identity;

    const contextBoundary = freshContext ? ordinal : contextBoundaryOrdinal(projection);
    const latestHandoffRun = projection.runs.findLast(isHandoffSourceRun);
    const { isProviderSwitch, canResumeAcrossInstances, sessionsToDetach } =
      yield* planProviderStart({
        commandId: command.commandId,
        projection,
        modelSelection,
        activeProviderThread,
        freshContext,
        delivery: "direct",
        followsCurrent: true,
        scheduled: command.scheduledTaskId !== undefined,
      });

    const startInput = {
      command,
      projection,
      modelSelection,
      now,
      ordinal,
      runId,
      activeProviderThread,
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
          ...(yield* prepareDirectStart({ ...startInput, rootNodeId, freshContext, deferred })),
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
    const { providerThread } = start;
    const providerThreadId = providerThread.id;
    const checkpointScope =
      start.kind === "direct"
        ? start.checkpointScope
        : yield* prepareRootRunScope(idAllocator, {
            threadId: command.threadId,
            runId,
            rootNodeId,
            providerThreadId: providerThread.id,
            cwd: start.checkpointCwd,
            createdAt: now,
          }).pipe(mapDispatchError(command));
    const superseded = supersedesForkTransfer
      ? pendingForkTransferForThread(projection)
      : undefined;
    const wake = wakeWorkStartedAt(projection, command);
    const {
      run,
      message,
      scope: runEvent,
      events: initialEvents,
    } = initialRunEvents({
      identity,
      command,
      admitted,
      modelSelection,
      providerThreadId,
      now,
      checkpointScope,
      continuedTaskId,
      mode:
        deferStart === undefined
          ? { status: "starting", wake }
          : { status: "preparing", wake, workspaceStrategy: deferStart.workspaceStrategy },
      contextHandoffId: start.kind === "direct" ? null : start.contextHandoffId,
      followsThreadSelection: start.kind === "direct" && followsThreadSelection,
      ...(superseded === undefined
        ? {}
        : {
            supersededFork: forkTransferSupersededEvent(
              superseded,
              runId,
              modelSelection.instanceId,
              now,
            ),
          }),
      handoffItem:
        start.kind === "handoff"
          ? makeHandoffTurnItem(start.activeHandoff, start.handoffSourceRuns, start.handoffTitle)
          : null,
    });
    const turnItem: OrchestrationV2TurnItem = {
      ...userTurnItemForRun(
        message,
        {
          id: idAllocator.derive.userTurnItem({ messageId: message.id }),
          runId,
          nodeId: rootNodeId,
          providerThreadId,
          ordinal: start.kind === "direct" ? yield* nextTurnItemOrdinal(projection) : ordinal * 100,
          inputIntent: "turn_start",
        },
        now,
      ),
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
    }
    for (const event of initialEvents) yield* emitEvent(event);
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
        } satisfies PendingExecutionEffect,
      ]);
    }
    const pendingEffect = {
      id: `effect:${command.commandId}:provider-turn.start:${runId}`,
      commandId: command.commandId,
      threadId: command.threadId,
      request: { type: "provider-turn.start", runId },
    } satisfies PendingExecutionEffect;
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
