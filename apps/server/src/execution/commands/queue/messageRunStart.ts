import { planSessionRelease } from "../../kernel/queue/sessionRelease.ts";
import { reserveRunIdentity, initialRunEvents } from "../../kernel/queue/runAdmission.ts";
import type {
  ModelSelection,
  ExecutionContextHandoff,
  ExecutionContextTransfer,
  ExecutionConversationMessage,
  ExecutionProviderSession,
  ExecutionProviderThread,
  ExecutionRun,
  ExecutionSubagent,
  ExecutionThreadProjection,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import { modelSelectionsEqual } from "@exodus/shared/model";
import { modelSwitchSince } from "../../policy/modelSwitch.ts";
import { contextBoundaryOrdinal } from "../../policy/messages/contextBoundary.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { prepareRootRunScope } from "../../../workspace/source-control/git/checkpoint/CheckpointScopes.ts";
import { notificationTurnItem } from "@exodus/provider-core/server/notification";
import type { PendingExecutionEffect } from "../../outbox/EffectOutbox.ts";
import type { ProviderSwitchServiceV2 } from "../../sessions/ProviderSwitchService.ts";
import { emitCommandEvent, type nextTurnItemOrdinalForProjection } from "../router/context.ts";
import type { CommandDispatchContext } from "../../kernel/commandPlan.ts";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  type OrchestratorProjectionError,
} from "../../kernel/commandErrors.ts";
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
import { userTurnItemForRun } from "../../kernel/queue/queueClaim.ts";
import { makeProviderStart, prepareDispatchSession } from "../../kernel/queue/providerStart.ts";

type MessageRunDeps = Parameters<typeof makeMessageHandoffStart>[0] & {
  readonly providerSwitchService: Pick<ProviderSwitchServiceV2["Service"], "plan">;
  readonly nextTurnItemOrdinal: (
    projection: Parameters<typeof nextTurnItemOrdinalForProjection>[1],
  ) => ReturnType<typeof nextTurnItemOrdinalForProjection>;
  readonly sessionHasBackgroundWork: (
    session: ExecutionProviderSession,
    providerThreads: ExecutionThreadProjection["providerThreads"],
  ) => Effect.Effect<boolean>;
  readonly notificationTasks: (
    threadId: ThreadId,
    message: Pick<ExecutionConversationMessage, "delegatedCompletion">,
    loaded: ReadonlyArray<ExecutionSubagent>,
  ) => Effect.Effect<ReadonlyArray<ExecutionSubagent>, OrchestratorProjectionError>;
  readonly wakeWorkStartedAt: (
    projection: Pick<ExecutionThreadProjection, "runs" | "subagents">,
    command: MessageDispatchCommand,
  ) => Pick<ExecutionRun, "workStartedAt">;
};

type MessageRunInput = CommandDispatchContext & {
  readonly command: MessageDispatchCommand;
  readonly projection: ExecutionThreadProjection;
  readonly admitted: AdmittedMessage;
  readonly continuedTaskId: ExecutionRun["delegatedTaskId"];
  readonly activeProviderThread: ExecutionProviderThread | undefined;
  readonly modelSelection: ModelSelection;
  readonly followsThreadSelection: boolean;
  readonly pendingMergeBackTransfers: ReadonlyArray<ExecutionContextTransfer>;
};

// The dispatch operation owns the span for admission, session preparation and turn items.
const admitRun = Effect.fnUntraced(function* (
  dependencies: MessageRunDeps,
  input: MessageRunInput,
) {
  const { idAllocator } = dependencies;
  const { command, projection, admitted, events, pendingMergeBackTransfers, modelSelection } =
    input;
  const { freshContext } = admitted;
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
  return {
    identity,
    now,
    emitEvent,
    supersedesForkTransfer,
    pendingForkTransfer,
    pendingMergeBackTransfer,
    supersededMergeBackTransfers,
  };
});

function makeSessionPreparation(dependencies: MessageRunDeps) {
  const { providerSwitchService, sessionHasBackgroundWork, idAllocator } = dependencies;
  const planProviderStart = makeProviderStart({
    plan: (input) => providerSwitchService.plan(input),
    sessionHasBackgroundWork,
  });
  const prepareHandoffStart = makeMessageHandoffStart(dependencies);

  return Effect.fnUntraced(function* (input: MessageRunInput, admission: Admission) {
    const { command, projection, admitted, events, activeProviderThread, modelSelection } = input;
    const {
      identity,
      now,
      pendingForkTransfer,
      pendingMergeBackTransfer,
      supersededMergeBackTransfers,
    } = admission;
    const { dispatchMode, freshContext } = admitted;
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
          ...(yield* prepareDispatchSession(dependencies, {
            ...startInput,
            target: freshContext ? undefined : activeProviderThread,
            mode: deferred ? "deferred" : "direct",
          })),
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
      start.checkpointCwd === null
        ? null
        : yield* prepareRootRunScope(idAllocator, {
            threadId: command.threadId,
            runId,
            rootNodeId,
            providerThreadId: providerThread.id,
            cwd: start.checkpointCwd,
            createdAt: now,
          }).pipe(mapDispatchError(command));
    return {
      start,
      providerThread,
      providerThreadId,
      checkpointScope,
      deferStart,
      deferred,
      sessionsToDetach,
      canResumeAcrossInstances,
    };
  });
}

type Admission = Effect.Success<ReturnType<typeof admitRun>>;
type SessionPlan = Effect.Success<ReturnType<ReturnType<typeof makeSessionPreparation>>>;

function makeHandoffTurnItem(
  idAllocator: MessageRunDeps["idAllocator"],
  { command, modelSelection }: MessageRunInput,
  { identity: { runId, rootNodeId, ordinal }, now }: Admission,
  { providerThread }: SessionPlan,
  activeHandoff: ExecutionContextHandoff | null,
  handoffSourceRuns: ReadonlyArray<ExecutionRun>,
  handoffTitle: string,
): ExecutionTurnItem | null {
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

function initialMessageEvents(
  { idAllocator, wakeWorkStartedAt }: MessageRunDeps,
  input: MessageRunInput,
  admission: Admission,
  plan: SessionPlan,
) {
  const { command, projection, admitted, modelSelection, continuedTaskId, followsThreadSelection } =
    input;
  const { identity, now, supersedesForkTransfer } = admission;
  const { runId } = identity;
  const { start, providerThreadId, checkpointScope, deferStart } = plan;
  const superseded = supersedesForkTransfer ? pendingForkTransferForThread(projection) : undefined;
  const wake = wakeWorkStartedAt(projection, command);
  return initialRunEvents({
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
        ? makeHandoffTurnItem(
            idAllocator,
            input,
            admission,
            plan,
            start.activeHandoff,
            start.handoffSourceRuns,
            start.handoffTitle,
          )
        : null,
  });
}

const messageTurnItems = Effect.fnUntraced(function* (
  { idAllocator, nextTurnItemOrdinal }: MessageRunDeps,
  { command, projection, admitted: { freshContext }, modelSelection }: MessageRunInput,
  { identity: { runId, rootNodeId, ordinal }, now }: Admission,
  { start, providerThreadId, deferred }: SessionPlan,
  { run, message }: ReturnType<typeof initialRunEvents>,
) {
  const turnItem: ExecutionTurnItem = {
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
  const preparationTurnItem: ExecutionTurnItem | null =
    start.kind === "direct" && deferred
      ? {
          id: idAllocator.derive.turnItemFromProviderItem({
            driver: start.adapter.driver,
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
  return { turnItem, preparationTurnItem };
});
export function makeMessageRunStart(dependencies: MessageRunDeps) {
  const { notificationTasks } = dependencies;
  const prepareSession = makeSessionPreparation(dependencies);
  return Effect.fnUntraced(function* (input: MessageRunInput) {
    const {
      command,
      projection,
      effects,
      modelSelection,
      admitted: { freshContext },
    } = input;
    const admission = yield* admitRun(dependencies, input);
    const {
      identity: { runId },
      now,
      emitEvent,
    } = admission;
    const plan = yield* prepareSession(input, admission);
    const { start, providerThread, sessionsToDetach, canResumeAcrossInstances, deferred } = plan;
    const initial = initialMessageEvents(dependencies, input, admission, plan);
    const { message, scope: runEvent, events: initialEvents } = initial;
    const { turnItem, preparationTurnItem } = yield* messageTurnItems(
      dependencies,
      input,
      admission,
      plan,
      initial,
    );
    if (start.kind === "handoff") {
      yield* start.emitBeforeRun();
    } else {
      yield* emitEvent({
        type: "provider-thread.updated",
        threadId: command.threadId,
        driver: start.adapter.driver,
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

    const release = planSessionRelease({
      commandId: command.commandId,
      threadId: command.threadId,
      sessions:
        start.kind === "direct"
          ? sessionsToDetach.filter((session) => session.id !== start.providerSessionId)
          : sessionsToDetach,
      now,
      release: {
        kind: "run.start",
        freshContext,
        resumesAcrossInstances: canResumeAcrossInstances,
      },
    });
    for (const event of release.events) yield* emitEvent(event);
    if (release.effects.length > 0) {
      yield* Ref.update(effects, (existing) => [...existing, ...release.effects]);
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
    return undefined;
  });
}
