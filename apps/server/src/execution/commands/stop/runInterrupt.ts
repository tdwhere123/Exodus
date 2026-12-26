import { pendingBackgroundTurnItems } from "@exodus/shared/executionPendingBackgroundWork";
import {
  isExecutionWorkActive,
  type ExecutionCommand,
  type ExecutionDomainEvent,
  type ExecutionNode,
  type ExecutionQueuePause,
  type ExecutionSubagent,
  type ExecutionThreadProjection,
  type ExecutionTurnItem,
} from "@exodus/contracts/execution";
import type { CommandId, RunId } from "@exodus/contracts/protocol/identity";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import type { CommandPolicyV2 } from "../../policy/CommandPolicy.ts";
import type { ExecutionEffectRequest, PendingExecutionEffect } from "../../outbox/EffectOutbox.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderSessionManagerV2 } from "../../sessions/ProviderSessionManager.ts";
import { USER_STOP_REASON } from "../../runs/run/runSettlement.ts";
import {
  emitCommandEvent,
  loadCommandProjection,
  nextTurnItemOrdinalForProjection,
} from "../router/context.ts";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  OrchestratorProjectionError,
  OrchestratorProviderAdapterError,
} from "../../kernel/commandErrors.ts";
import { WORKSPACE_PREPARATION_INPUT } from "../thread/threadLifecycle.ts";
import type { makeBackgroundSettle } from "./backgroundSettle.ts";

import {
  isTerminalRunStatus,
  latestActiveRun,
} from "../../../protocol/command/rpcCommandPolicy.ts";

const settleRunInterrupt = Effect.fn("Orchestrator.settleRunInterrupt")(function* (
  command: Extract<ExecutionCommand, { readonly type: "run.interrupt" }>,
  projection: {
    readonly thread: { readonly queuePause?: ExecutionQueuePause | null };
    readonly runs: ExecutionThreadProjection["runs"];
  },
  terminate: Effect.Effect<
    | {
        readonly effectTypes: ReadonlyArray<ExecutionEffectRequest["type"]>;
        readonly runId?: RunId;
        readonly reason: string;
      }
    | undefined,
    OrchestratorDispatchError | OrchestratorProjectionError | OrchestratorProviderAdapterError
  >,
) {
  const pause = projection.thread.queuePause;
  const run = projection.runs.find((candidate) => candidate.id === command.runId);
  if (pause?.hold != null && command.reason !== "writer-takeover") {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: "The thread already has an active user-stop pause.",
    });
  }
  // The file lease can outlive its run. Never pause a successor on the old writer's behalf.
  if (command.reason === "writer-takeover" && latestActiveRun(projection)?.id !== command.runId) {
    if (
      !run ||
      !isTerminalRunStatus(run.status) ||
      pause?.hold?.runId !== run.id ||
      (command.expectedVersion !== undefined && command.expectedVersion !== run.activeAttemptId)
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The requested writer is no longer active.",
      });
    }
    return { effects: undefined, keepPause: true };
  }
  const terminated = yield* Effect.exit(terminate);
  if (Exit.isFailure(terminated)) return yield* Effect.failCause(terminated.cause);
  return { effects: terminated.value, keepPause: pause?.hold != null };
});

/** Stop ended this task, so its result is not delivered to the parent agent. */
export function cancelledAppOwnedTask(
  task: ExecutionSubagent,
  now: DateTime.Utc,
): ExecutionSubagent {
  return {
    ...task,
    status: "cancelled",
    completedAt: now,
    updatedAt: now,
    completionDelivery: { state: "disposed", observedByRunId: null },
  };
}

function initialSteerClear(
  turnItems: ReadonlyArray<ExecutionTurnItem>,
  commandId: CommandId,
  effects: ReadonlyArray<PendingExecutionEffect>,
): NonNullable<ExecutionQueuePause["hold"]>["steerClear"] {
  const messageIds = turnItems.flatMap((item) =>
    item.type === "user_message" &&
    (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer")
      ? [item.messageId]
      : [],
  );
  if (messageIds.length === 0) return { status: "reconciled", messageIds };
  const hasNativeInterrupt = effects.some(
    (effect) => effect.commandId === commandId && effect.request.type === "provider-turn.interrupt",
  );
  return { status: hasNativeInterrupt ? "pending" : "unknown", messageIds };
}

interface RunInterruptDeps {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly providerSessions: Pick<ProviderSessionManagerV2["Service"], "get">;
  readonly commandPolicy: Pick<CommandPolicyV2["Service"], "ensureInterrupt">;
  readonly background: Pick<
    ReturnType<typeof makeBackgroundSettle>,
    "settleInterruptedRun" | "settleBackgroundWork"
  >;
}

const disarmRecoveryForInterrupt = Effect.fn("Orchestrator.disarmRecoveryForInterrupt")(function* (
  idAllocator: RunInterruptDeps["idAllocator"],
  events: Ref.Ref<Array<ExecutionDomainEvent>>,
  command: Extract<ExecutionCommand, { type: "run.interrupt" }>,
  thread: ExecutionThreadProjection["thread"],
  now: DateTime.Utc,
) {
  const recovery = thread.limitRecovery;
  if (recovery?.autoResume === true) {
    yield* emitCommandEvent(
      idAllocator,
      events,
      command,
    )({
      type: "thread.metadata-updated",
      threadId: command.threadId,
      occurredAt: now,
      payload: {
        ...thread,
        limitRecovery: {
          ...recovery,
          autoResume: false,
          snooze: false,
          requestId: command.commandId,
        },
        updatedAt: now,
      },
    });
  }
});

const makeInterruptRequestTurnItem = (input: {
  readonly idAllocator: RunInterruptDeps["idAllocator"];
  readonly command: Extract<ExecutionCommand, { type: "run.interrupt" }>;
  readonly runId: ExecutionThreadProjection["runs"][number]["id"];
  readonly rootNodeId: ExecutionNode["id"];
  readonly providerThreadId: ExecutionThreadProjection["providerThreads"][number]["id"];
  readonly providerTurnId: ExecutionThreadProjection["providerTurns"][number]["id"] | null;
  readonly ordinal: number;
  readonly now: DateTime.Utc;
}): ExecutionTurnItem => ({
  id: input.idAllocator.derive.runSignalTurnItem({
    runId: input.runId,
    signal: "interrupt-request",
  }),
  threadId: input.command.threadId,
  runId: input.runId,
  nodeId: input.rootNodeId,
  providerThreadId: input.providerThreadId,
  providerTurnId: input.providerTurnId,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: input.ordinal,
  status: "completed",
  title: "Interrupt requested",
  startedAt: input.now,
  completedAt: input.now,
  updatedAt: input.now,
  type: "run_interrupt_request",
  message: input.command.reason ?? USER_STOP_REASON,
});

const settleMissingSessionInterrupt = Effect.fn("Orchestrator.settleMissingSessionInterrupt")(
  function* (input: {
    readonly idAllocator: RunInterruptDeps["idAllocator"];
    readonly background: RunInterruptDeps["background"];
    readonly command: Extract<ExecutionCommand, { type: "run.interrupt" }>;
    readonly projection: Parameters<
      RunInterruptDeps["background"]["settleInterruptedRun"]
    >[0]["projection"];
    readonly run: ExecutionThreadProjection["runs"][number];
    readonly rootNodeId: ExecutionNode["id"];
    readonly providerThreadId: ExecutionThreadProjection["providerThreads"][number]["id"];
    readonly providerTurn: Parameters<
      RunInterruptDeps["background"]["settleInterruptedRun"]
    >[0]["providerTurn"];
    readonly interruptRequestItem: ExecutionTurnItem;
    readonly events: Ref.Ref<Array<ExecutionDomainEvent>>;
    readonly effects: Ref.Ref<Array<PendingExecutionEffect>>;
    readonly stopThreadBackground: boolean;
    readonly now: DateTime.Utc;
  }) {
    yield* emitCommandEvent(
      input.idAllocator,
      input.events,
      input.command,
    )({
      type: "turn-item.updated",
      threadId: input.command.threadId,
      runId: input.run.id,
      nodeId: input.rootNodeId,
      providerInstanceId: input.run.providerInstanceId,
      occurredAt: input.now,
      payload: input.interruptRequestItem,
    });
    yield* input.background.settleInterruptedRun({
      command: input.command,
      projection: input.projection,
      providerTurn: input.providerTurn,
      events: input.events,
      effects: input.effects,
      now: input.now,
    });
    if (input.stopThreadBackground && input.run.status !== "running") {
      yield* input.background.settleBackgroundWork({
        command: input.command,
        events: input.events,
        projection: input.projection,
        stoppedProviderThreadId: input.providerThreadId,
        throughRunOrdinal: input.run.ordinal,
        now: input.now,
      });
    }
  },
);

function makeSubagentStop({ projectionStore, idAllocator }: RunInterruptDeps) {
  return Effect.fn("Orchestrator.dispatchSubagentStop")(function* (
    command: Extract<ExecutionCommand, { readonly type: "subagent.stop" }>,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
  ) {
    const projection = yield* loadCommandProjection(projectionStore, command, ["subagents"]);
    const subagent = projection.subagents.find((candidate) => candidate.id === command.subagentId);
    // User Stop cancels app-owned tasks with no bound child run unless they are the child's
    // original task, regardless of other child work. Bound runs keep their settlement path
    // because results may still arrive; the client's next child stop interrupts the run.
    // Rewrite ended tasks so clients with stale copies see them end.
    if (
      subagent?.origin === "app_owned" &&
      subagent.childThreadId !== null &&
      subagent.runId === command.runId
    ) {
      const childThreadId = subagent.childThreadId;
      const child = yield* projectionStore.getThreadRecords(childThreadId, ["runs"]).pipe(
        Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }),
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: childThreadId, cause }),
        ),
      );
      const active = isExecutionWorkActive(subagent.status);
      if (
        active &&
        child !== null &&
        ((child.thread.forkedFrom?.type === "node" &&
          child.thread.forkedFrom.nodeId === subagent.id) ||
          child.runs.some((run) => run.delegatedTaskId === subagent.id))
      )
        return;
      const now = yield* DateTime.now;
      return yield* emitCommandEvent(
        idAllocator,
        events,
        command,
      )({
        type: "subagent.updated",
        threadId: command.threadId,
        nodeId: subagent.id,
        occurredAt: now,
        payload: active ? cancelledAppOwnedTask(subagent, now) : subagent,
      });
    }
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: "The requested app-owned task cannot be stopped on this run.",
    });
  });
}

// Keep all interrupt phases under the dispatch span.
const prepareInterrupt = Effect.fnUntraced(function* (
  { projectionStore, idAllocator }: RunInterruptDeps,
  command: Extract<ExecutionCommand, { readonly type: "run.interrupt" }>,
  events: Ref.Ref<Array<ExecutionDomainEvent>>,
  effects: Ref.Ref<Array<PendingExecutionEffect>>,
  stopThreadBackground = false,
) {
  const projection = yield* loadCommandProjection(
    projectionStore,
    command,
    [
      "runs",
      "nodes",
      "providerThreads",
      "providerTurns",
      "attempts",
      "turnItems",
      "runtimeRequests",
      "subagents",
      "messages",
    ],
    {
      omitSettledLeafNodes: true,
      turnItemRunIds: [command.runId],
      turnItemTypes: [
        "command_execution",
        "dynamic_tool",
        "subagent",
        "assistant_message",
        "reasoning",
      ],
      turnItemStatuses: ["pending", "running", "waiting"],
    },
  );
  const run = projection.runs.find((candidate) => candidate.id === command.runId);
  if (command.expectedVersion !== undefined && run?.activeAttemptId !== command.expectedVersion) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Run ${command.runId} version conflict.`,
    });
  }
  if (
    yield* projectionStore
      .hasRunInterruptRequest(command.threadId, command.runId)
      .pipe(mapDispatchError(command))
  ) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Run ${command.runId} is already stopping or stopped.`,
    });
  }
  const rootNode =
    run?.rootNodeId === null
      ? undefined
      : projection.nodes.find((candidate) => candidate.id === run?.rootNodeId);
  const providerThread =
    run?.providerThreadId === null
      ? undefined
      : projection.providerThreads.find((candidate) => candidate.id === run?.providerThreadId);
  const ownsBackgroundWork =
    run !== undefined &&
    pendingBackgroundTurnItems({ runs: [run], turnItems: projection.turnItems }).length > 0;
  const providerTurn = projection.providerTurns.findLast(
    (candidate) =>
      run !== undefined &&
      candidate.runAttemptId === run.activeAttemptId &&
      candidate.providerThreadId === run.providerThreadId &&
      (run.status === "running" ||
        candidate.status === "running" ||
        ownsBackgroundWork ||
        stopThreadBackground),
  );
  if (run === undefined || rootNode === undefined || providerThread === undefined) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Run ${command.runId} is not interruptible.`,
    });
  }
  const now = yield* DateTime.now;
  const emitEvent = emitCommandEvent(idAllocator, events, command);
  const interruptRequestItem = makeInterruptRequestTurnItem({
    idAllocator,
    command,
    runId: run.id,
    rootNodeId: rootNode.id,
    providerThreadId: providerThread.id,
    providerTurnId: providerTurn?.id ?? null,
    ordinal: yield* nextTurnItemOrdinalForProjection(projectionStore, projection),
    now,
  });

  return {
    command,
    effects,
    projection,
    run,
    rootNode,
    providerThread,
    providerTurn,
    now,
    emitEvent,
    interruptRequestItem,
  };
});
type Interrupt = Effect.Success<ReturnType<typeof prepareInterrupt>>;

function* recordInterruptedPreparation(
  { idAllocator }: RunInterruptDeps,
  {
    projection,
    run,
    command,
    rootNode,
    providerThread,
    interruptRequestItem,
    now,
    emitEvent,
  }: Interrupt,
) {
  const attempt = projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
  if (attempt === undefined) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Run ${command.runId} has no active attempt to interrupt.`,
    });
  }
  const interruptResultItem: ExecutionTurnItem = {
    id: idAllocator.derive.runSignalTurnItem({
      runId: run.id,
      signal: "interrupt-result",
    }),
    threadId: command.threadId,
    runId: run.id,
    nodeId: rootNode.id,
    providerThreadId: providerThread.id,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: interruptRequestItem.id,
    ordinal: interruptRequestItem.ordinal + 1,
    status: "interrupted",
    title: "Interrupted",
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "run_interrupt_result",
    message: "Run interrupted before provider start",
  };
  yield* emitEvent({
    type: "turn-item.updated",
    threadId: command.threadId,
    runId: run.id,
    nodeId: rootNode.id,
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
    payload: interruptRequestItem,
  });
  yield* emitEvent({
    type: "turn-item.updated",
    threadId: command.threadId,
    runId: run.id,
    nodeId: rootNode.id,
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
    payload: interruptResultItem,
  });
  const preparationItem = projection.turnItems.find(
    (candidate): candidate is Extract<ExecutionTurnItem, { readonly type: "command_execution" }> =>
      candidate.runId === run.id &&
      candidate.type === "command_execution" &&
      candidate.input === WORKSPACE_PREPARATION_INPUT &&
      candidate.status === "running",
  );
  if (preparationItem !== undefined) {
    yield* emitEvent({
      type: "turn-item.updated",
      threadId: command.threadId,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: {
        ...preparationItem,
        status: "interrupted",
        title: "Workspace preparation interrupted",
        output: command.reason ?? "Interrupted before provider start",
        completedAt: now,
        updatedAt: now,
      },
    });
  }
  yield* emitEvent({
    type: "run-attempt.updated",
    threadId: command.threadId,
    runId: run.id,
    nodeId: rootNode.id,
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
    payload: { ...attempt, status: "interrupted", completedAt: now },
  });
  yield* emitEvent({
    type: "node.updated",
    threadId: command.threadId,
    runId: run.id,
    nodeId: rootNode.id,
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
    payload: { ...rootNode, status: "interrupted", completedAt: now },
  });
  yield* emitEvent({
    type: "run.updated",
    threadId: command.threadId,
    runId: run.id,
    nodeId: rootNode.id,
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
    payload: { ...run, status: "interrupted", completedAt: now },
  });
}

function* interruptSupersededTurn(
  { providerSessions }: RunInterruptDeps,
  { projection, run, effects, command }: Interrupt,
) {
  // Stop cancels a pending restart, so it must end the turn that restart could not stop.
  const supersededTurn = projection.providerTurns.findLast(
    (candidate) =>
      candidate.status === "running" &&
      projection.attempts.some(
        (attempt) => attempt.id === candidate.runAttemptId && attempt.runId === run.id,
      ),
  );
  const supersededOwner =
    supersededTurn === undefined
      ? undefined
      : projection.providerThreads.find(
          (candidate) => candidate.id === supersededTurn.providerThreadId,
        );
  const supersededSessionId = supersededOwner?.providerSessionId;
  if (
    supersededTurn !== undefined &&
    supersededOwner !== undefined &&
    supersededSessionId != null &&
    Option.isSome(
      yield* providerSessions
        .get(supersededSessionId)
        .pipe(Effect.orElseSucceed(() => Option.none())),
    )
  ) {
    yield* Ref.update(effects, (existing) => [
      ...existing,
      {
        id: `effect:${command.commandId}:provider-turn.interrupt:${supersededTurn.id}`,
        commandId: command.commandId,
        threadId: command.threadId,
        request: {
          type: "provider-turn.interrupt",
          providerSessionId: supersededSessionId,
          providerThreadId: supersededOwner.id,
          providerTurnId: supersededTurn.id,
        },
      } satisfies PendingExecutionEffect,
    ]);
  }
}

function makeRunTermination(deps: RunInterruptDeps) {
  const { providerSessions, idAllocator, background, commandPolicy } = deps;
  return Effect.fn("Orchestrator.dispatchRunInterrupt")(function* (
    command: Extract<ExecutionCommand, { readonly type: "run.interrupt" }>,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
    effects: Ref.Ref<Array<PendingExecutionEffect>>,
    stopThreadBackground = false,
  ) {
    const interrupt = yield* prepareInterrupt(deps, command, events, effects, stopThreadBackground);
    const {
      projection,
      run,
      rootNode,
      providerThread,
      providerTurn,
      now,
      emitEvent,
      interruptRequestItem,
    } = interrupt;
    if (
      providerTurn === undefined &&
      (run.status === "preparing" || run.status === "starting" || run.status === "running")
    ) {
      yield* recordInterruptedPreparation(deps, interrupt);
      yield* interruptSupersededTurn(deps, interrupt);
      return {
        effectTypes: ["provider-turn.start"],
        runId: run.id,
        reason: `Run ${run.id} was interrupted before its provider turn started.`,
      } satisfies {
        readonly effectTypes: ReadonlyArray<ExecutionEffectRequest["type"]>;
        readonly runId: RunId;
        readonly reason: string;
      };
    }

    if (providerTurn === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Run ${command.runId} is not interruptible.`,
      });
    }
    const sessionOption =
      providerThread.providerSessionId === null
        ? Option.none()
        : yield* providerSessions.get(providerThread.providerSessionId).pipe(
            Effect.mapError(
              (cause) =>
                new OrchestratorProviderAdapterError({
                  commandId: command.commandId,
                  providerInstanceId: run.providerInstanceId,
                  cause,
                }),
            ),
          );
    if (Option.isNone(sessionOption)) {
      yield* settleMissingSessionInterrupt({
        idAllocator,
        background,
        command,
        projection,
        run,
        rootNodeId: rootNode.id,
        providerThreadId: providerThread.id,
        providerTurn,
        interruptRequestItem,
        events,
        effects,
        stopThreadBackground,
        now,
      });
      return undefined;
    }
    if (providerThread.providerSessionId === null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Provider thread ${providerThread.id} has no active provider session.`,
      });
    }
    const providerSessionId = providerThread.providerSessionId;
    yield* mapDispatchError(command)(
      commandPolicy.ensureInterrupt({
        commandId: command.commandId,
        threadId: command.threadId,
        providerInstanceId: run.providerInstanceId,
        capabilities: sessionOption.value.providerSession.capabilities,
      }),
    );

    yield* emitEvent({
      type: "turn-item.updated",
      threadId: command.threadId,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: interruptRequestItem,
    });
    yield* Ref.update(effects, (existing) => [
      ...existing,
      {
        id: `effect:${command.commandId}:provider-turn.interrupt:${providerTurn.id}`,
        commandId: command.commandId,
        threadId: command.threadId,
        request: {
          type: "provider-turn.interrupt",
          providerSessionId,
          providerThreadId: providerThread.id,
          providerTurnId: providerTurn.id,
        },
      } satisfies PendingExecutionEffect,
    ]);
    return undefined;
  });
}

export function makeRunInterruptCommands(deps: RunInterruptDeps) {
  const { projectionStore, idAllocator } = deps;
  const dispatchSubagentStop = makeSubagentStop(deps);
  const dispatchRunTermination = makeRunTermination(deps);
  const dispatchRunInterrupt = Effect.fn("Orchestrator.dispatchUserRunInterrupt")(function* (
    command: Extract<ExecutionCommand, { readonly type: "run.interrupt" }>,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
    effects: Ref.Ref<Array<PendingExecutionEffect>>,
    stopThreadBackground = false,
  ) {
    const projection = yield* loadCommandProjection(
      projectionStore,
      command,
      ["runs", "turnItems"],
      {
        turnItemTypes: ["user_message"],
        turnItemRunIds: [command.runId],
        turnItemStatuses: ["pending"],
      },
    );
    const pause = projection.thread.queuePause;
    const interrupted = yield* settleRunInterrupt(
      command,
      projection,
      dispatchRunTermination(command, events, effects, stopThreadBackground),
    );
    if (interrupted.keepPause) return interrupted.effects;
    const cancelledEffects = interrupted.effects;
    const now = yield* DateTime.now;
    yield* disarmRecoveryForInterrupt(idAllocator, events, command, projection.thread, now);
    yield* emitCommandEvent(
      idAllocator,
      events,
      command,
    )({
      type: "thread.queue-pause-updated",
      threadId: command.threadId,
      runId: command.runId,
      occurredAt: now,
      payload: {
        version: (pause?.version ?? 0) + 1,
        hold: {
          reason: "user_stop",
          runId: command.runId,
          interruptCommandId: command.commandId,
          steerClear: initialSteerClear(
            projection.turnItems,
            command.commandId,
            yield* Ref.get(effects),
          ),
        },
      },
    });
    return cancelledEffects;
  });

  return { dispatchRunInterrupt, dispatchRunTermination, dispatchSubagentStop };
}
