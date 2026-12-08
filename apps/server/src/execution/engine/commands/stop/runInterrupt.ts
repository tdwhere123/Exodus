import { pendingBackgroundTurnItems } from "@exodus/shared/orchestrationV2PendingBackgroundWork";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2QueuePause,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { CommandId, RunId } from "@exodus/contracts/protocol/identity";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import type { CommandPolicyV2 } from "../../policy/CommandPolicy.ts";
import type {
  OrchestrationEffectRequestV2,
  PendingOrchestrationEffectV2,
} from "../../journal/EffectOutbox.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderSessionManagerV2 } from "../../sessions/ProviderSessionManager.ts";
import { USER_STOP_REASON } from "../../execution/RunExecutionService.ts";
import {
  emitCommandEvent,
  ForceStopSettlement,
  loadCommandProjection,
  nextTurnItemOrdinalForProjection,
} from "../router/context.ts";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  OrchestratorProjectionError,
  OrchestratorProviderAdapterError,
} from "../router/errors.ts";
import { WORKSPACE_PREPARATION_INPUT } from "../thread/threadLifecycle.ts";
import type { makeBackgroundSettle } from "./backgroundSettle.ts";

const terminalRunStatus = (status: string): boolean =>
  status === "completed" ||
  status === "interrupted" ||
  status === "failed" ||
  status === "cancelled" ||
  status === "rolled_back";

// Provider completion can land after the force-stop preflight. Never turn that outcome
// into a user-stop queue hold, even if a successor has already started on the same thread.
export const alreadySettledForceStop = Effect.fnUntraced(function* (
  projectionStore: ProjectionStoreV2["Service"],
  command: Extract<OrchestrationV2Command, { readonly type: "run.interrupt" }>,
) {
  const target = yield* ForceStopSettlement;
  if (target?.threadId !== command.threadId || target.runId !== command.runId) return false;
  const projection = yield* loadCommandProjection(
    projectionStore,
    command,
    ["runs", "providerTurns", "turnItems"],
    {
      turnItemRunIds: [command.runId],
      turnItemTypes: ["command_execution", "dynamic_tool", "subagent"],
      turnItemStatuses: ["pending", "running", "waiting"],
    },
  );
  const run = projection.runs.find((candidate) => candidate.id === command.runId);
  return (
    run !== undefined &&
    terminalRunStatus(run.status) &&
    !projection.providerTurns.some(
      (turn) =>
        turn.runAttemptId === run.activeAttemptId &&
        turn.providerThreadId === run.providerThreadId &&
        turn.status === "running",
    ) &&
    pendingBackgroundTurnItems({ runs: [run], turnItems: projection.turnItems }).length === 0
  );
});

const settleRunInterrupt = Effect.fn("Orchestrator.settleRunInterrupt")(function* (
  command: Extract<OrchestrationV2Command, { readonly type: "run.interrupt" }>,
  projection: {
    readonly thread: { readonly queuePause?: OrchestrationV2QueuePause | null };
    readonly runs: ReadonlyArray<{ readonly id: RunId; readonly status: string }>;
  },
  terminate: Effect.Effect<
    | {
        readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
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
  // A terminal run has already stopped. A missing run is not that state: termination reports it.
  if (
    command.reason === "writer-takeover" &&
    pause?.hold != null &&
    run !== undefined &&
    terminalRunStatus(run.status)
  ) {
    return { effects: undefined, keepPause: true };
  }
  const terminated = yield* Effect.exit(terminate);
  if (Exit.isFailure(terminated)) return yield* Effect.failCause(terminated.cause);
  return { effects: terminated.value, keepPause: pause?.hold != null };
});

/** Stop ended this task, so its result is not delivered to the parent agent. */
export function cancelledAppOwnedTask(
  task: OrchestrationV2Subagent,
  now: DateTime.Utc,
): OrchestrationV2Subagent {
  return {
    ...task,
    status: "cancelled",
    completedAt: now,
    updatedAt: now,
    completionDelivery: { state: "disposed", observedByRunId: null },
  };
}

function initialSteerClear(
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  commandId: CommandId,
  effects: ReadonlyArray<PendingOrchestrationEffectV2>,
): NonNullable<OrchestrationV2QueuePause["hold"]>["steerClear"] {
  const messageIds = turnItems.flatMap((item) =>
    item.type === "user_message" &&
    (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer")
      ? [item.messageId]
      : [],
  );
  if (messageIds.length === 0) return { status: "reconciled", messageIds };
  const hasNativeInterrupt = effects.some(
    (effect) =>
      effect.commandId === commandId &&
      effect.request.type === "provider-turn.interrupt" &&
      effect.request.subagent === undefined,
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
  readonly writeAppOwnedTask: (input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.stop" | "subagent.stop" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly task: OrchestrationV2Subagent;
    readonly nodes: ReadonlyArray<OrchestrationV2ExecutionNode>;
    readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly now: DateTime.Utc;
  }) => Effect.Effect<void, OrchestratorDispatchError>;
}

const disarmRecoveryForInterrupt = Effect.fn("Orchestrator.disarmRecoveryForInterrupt")(function* (
  idAllocator: RunInterruptDeps["idAllocator"],
  events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  command: Extract<OrchestrationV2Command, { type: "run.interrupt" }>,
  thread: OrchestrationV2ThreadProjection["thread"],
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
  readonly command: Extract<OrchestrationV2Command, { type: "run.interrupt" }>;
  readonly runId: OrchestrationV2ThreadProjection["runs"][number]["id"];
  readonly rootNodeId: OrchestrationV2ExecutionNode["id"];
  readonly providerThreadId: OrchestrationV2ThreadProjection["providerThreads"][number]["id"];
  readonly providerTurnId: OrchestrationV2ThreadProjection["providerTurns"][number]["id"] | null;
  readonly ordinal: number;
  readonly now: DateTime.Utc;
}): OrchestrationV2TurnItem => ({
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
    readonly command: Extract<OrchestrationV2Command, { type: "run.interrupt" }>;
    readonly projection: Parameters<
      RunInterruptDeps["background"]["settleInterruptedRun"]
    >[0]["projection"];
    readonly run: OrchestrationV2ThreadProjection["runs"][number];
    readonly rootNodeId: OrchestrationV2ExecutionNode["id"];
    readonly providerThreadId: OrchestrationV2ThreadProjection["providerThreads"][number]["id"];
    readonly providerTurn: Parameters<
      RunInterruptDeps["background"]["settleInterruptedRun"]
    >[0]["providerTurn"];
    readonly interruptRequestItem: OrchestrationV2TurnItem;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>;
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

export function makeRunInterruptCommands({
  idAllocator,
  projectionStore,
  providerSessions,
  commandPolicy,
  background,
  writeAppOwnedTask,
}: RunInterruptDeps) {
  const dispatchSubagentStop = Effect.fn("Orchestrator.dispatchSubagentStop")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "subagent.stop" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    const projection = yield* loadCommandProjection(projectionStore, command, [
      "runs",
      "subagents",
      "providerThreads",
      "providerTurns",
    ]);
    const run = projection.runs.find((candidate) => candidate.id === command.runId);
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
      const active = isOrchestrationV2WorkActive(subagent.status);
      if (
        active &&
        child !== null &&
        ((child.thread.forkedFrom?.type === "node" &&
          child.thread.forkedFrom.nodeId === subagent.id) ||
          child.runs.some((run) => run.delegatedTaskId === subagent.id))
      )
        return;
      const records = yield* loadCommandProjection(
        projectionStore,
        command,
        ["nodes", "turnItems"],
        {
          turnItemTypes: ["subagent"],
          turnItemRunIds: [subagent.runId],
          omitSettledLeafNodes: true,
        },
      );
      const now = yield* DateTime.now;
      return yield* writeAppOwnedTask({
        command,
        events,
        task: active ? cancelledAppOwnedTask(subagent, now) : subagent,
        nodes: records.nodes,
        turnItems: records.turnItems,
        now,
      });
    }
    if (
      subagent === undefined ||
      subagent.runId !== command.runId ||
      subagent.origin !== "provider_native" ||
      subagent.nativeTaskRef?.strength !== "strong" ||
      subagent.nativeTaskRef.nativeId === null
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The requested native subagent cannot be stopped on this run.",
      });
    }
    if (!["pending", "running", "waiting"].includes(subagent.status)) return;
    const providerThread = projection.providerThreads.find(
      (candidate) => candidate.id === run?.providerThreadId,
    );
    const providerTurn = projection.providerTurns.findLast(
      (candidate) => candidate.providerThreadId === providerThread?.id,
    );
    if (
      providerThread?.providerSessionId == null ||
      providerTurn === undefined ||
      providerThread.driver !== subagent.driver ||
      providerThread.providerInstanceId !== subagent.providerInstanceId
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The requested native subagent has no owning provider session.",
      });
    }
    const providerSessionId = providerThread.providerSessionId;
    const nativeTaskId = subagent.nativeTaskRef.nativeId;
    const now = yield* DateTime.now;
    yield* emitCommandEvent(
      idAllocator,
      events,
      command,
    )({
      type: "subagent.updated",
      threadId: command.threadId,
      runId: command.runId,
      nodeId: subagent.id,
      providerInstanceId: subagent.providerInstanceId,
      occurredAt: now,
      payload: { ...subagent, updatedAt: now },
    });
    yield* Ref.update(effects, (existing) => [
      ...existing,
      {
        id: `effect:${command.commandId}:subagent.stop:${subagent.id}`,
        commandId: command.commandId,
        threadId: command.threadId,
        request: {
          type: "provider-turn.interrupt",
          providerSessionId,
          providerThreadId: providerThread.id,
          providerTurnId: providerTurn.id,
          subagent: { id: subagent.id, nativeTaskId },
        },
      } satisfies PendingOrchestrationEffectV2,
    ]);
    return;
  });

  const dispatchRunTermination = Effect.fn("Orchestrator.dispatchRunInterrupt")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "run.interrupt" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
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

    if (
      providerTurn === undefined &&
      (run.status === "preparing" || run.status === "starting" || run.status === "running")
    ) {
      const attempt = projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
      if (attempt === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} has no active attempt to interrupt.`,
        });
      }
      const interruptResultItem: OrchestrationV2TurnItem = {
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
        (
          candidate,
        ): candidate is Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }> =>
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
          } satisfies PendingOrchestrationEffectV2,
        ]);
      }
      return {
        effectTypes: ["provider-turn.start", "provider-turn.restart"],
        runId: run.id,
        reason: `Run ${run.id} was interrupted before its provider turn started.`,
      } satisfies {
        readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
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
      } satisfies PendingOrchestrationEffectV2,
    ]);
    return undefined;
  });

  const dispatchRunInterrupt = Effect.fn("Orchestrator.dispatchUserRunInterrupt")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "run.interrupt" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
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
