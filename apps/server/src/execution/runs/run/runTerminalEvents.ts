import type {
  ExecutionCheckpointScope,
  ExecutionContextHandoff,
  ExecutionNode,
  ExecutionProviderThread,
  ExecutionProviderTurn,
  ExecutionRun,
  ExecutionRunAttempt,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import { CommandId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { PROVIDER_STOP_REASON_SIGNAL } from "@exodus/provider-core/server/subagentProjection";
import type { ProjectionStoreV2Error } from "../../projection/ProjectionStore.ts";
import { makeProviderFailureTurnItem } from "@exodus/provider-core/server/failure";
import {
  type ProviderSettledEvent,
  interruptLostToolCalls,
  finalProviderThreadStatus,
  makeInterruptResultTurnItem,
} from "./runSettlement.ts";
import { repositoryScopes as loadRepositoryScopes } from "../../../workspace/source-control/git/checkpoint/CheckpointScopes.ts";
import type { RunBaselineInput } from "./runExecutionTypes.ts";
import type { captureRunExecutionDependencies } from "./runExecutionDependencies.ts";

type RunTerminalEventDeps = Pick<
  Effect.Success<ReturnType<typeof captureRunExecutionDependencies>>,
  "checkpointService" | "workspaceFolders" | "eventSink" | "idAllocator"
>;

const makeCaptureRunBaseline = ({
  checkpointService,
  workspaceFolders,
  idAllocator,
}: Pick<RunTerminalEventDeps, "checkpointService" | "workspaceFolders" | "idAllocator">) =>
  Effect.fn("RunExecutionService.captureBaseline")(function* (input: RunBaselineInput) {
    // Side chats share the parent's worktree; a snapshot would capture the parent's edits.
    if (input.appThread.lineage.sideChat === true) return;
    const repositories =
      workspaceFolders === undefined || input.appThread.projectId === null
        ? []
        : yield* loadRepositoryScopes({
            workspaceFolders,
            idAllocator,
            rootScope: input.checkpointScope,
            projectId: input.appThread.projectId,
            worktreePath: input.appThread.worktreePath,
          });
    yield* checkpointService
      .captureBaseline({
        scope: { id: input.checkpointScope.id, cwd: input.checkpointScope.cwd },
        ordinalWithinScope: Math.max(0, input.run.ordinal - 1),
        ...(repositories.length === 0
          ? {}
          : { repositories: repositories.map((repo) => ({ id: repo.id, cwd: repo.cwd })) }),
        projectId: input.appThread.projectId,
        threadId: input.appThread.id,
      })
      .pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "orchestration V2 checkpoint baseline capture failed; starting provider without a baseline",
                { runId: input.run.id },
              ),
        ),
      );
  });

type WriteFinalRunEventsInput = {
  readonly run: ExecutionRun;
  readonly rootNode: ExecutionNode;
  readonly checkpointScope: ExecutionCheckpointScope;
  readonly providerThread: ExecutionProviderThread;
  readonly attempt: ExecutionRunAttempt;
  readonly shouldFinalizeRun?: () => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly hasUnpairedRunInterruptRequest?: () => Effect.Effect<boolean, never>;
  readonly loadRunInterruptReason?: () => Effect.Effect<string | undefined, never>;
  // Root turn snapshot written with the run when T3 ends the run itself.
  readonly abandonedProviderTurn?: ExecutionProviderTurn;
  // Stored root tool calls still open when the provider runtime was lost; nothing else ends them.
  readonly lostToolCalls?: ReadonlyArray<ExecutionTurnItem>;
  readonly restoredHandoffs?: ReadonlyArray<ExecutionContextHandoff>;
  readonly terminal: ProviderSettledEvent;
  readonly completedAt?: DateTime.Utc;
  readonly failureItemPersisted: boolean;
  readonly refreshAfterTurn: Effect.Effect<void>;
  readonly unlessInterruptRequested?: boolean;
};

// Runs inside RunExecutionService.writeFinalRunEvents's span.
const buildRestoredHandoffEvents = Effect.fnUntraced(function* (
  input: WriteFinalRunEventsInput,
  completedAt: DateTime.Utc,
  allocateEventId: () => ReturnType<RunTerminalEventDeps["idAllocator"]["allocate"]["event"]>,
) {
  if (
    input.terminal.promptDropped !== true ||
    input.restoredHandoffs === undefined ||
    input.restoredHandoffs.length === 0
  ) {
    return [];
  }
  return yield* Effect.forEach(input.restoredHandoffs, (handoff) =>
    Effect.map(allocateEventId(), (id) => ({
      id,
      type: "context-handoff.updated" as const,
      threadId: input.run.threadId,
      runId: input.run.id,
      providerInstanceId: input.run.providerInstanceId,
      occurredAt: completedAt,
      payload: { ...handoff, updatedAt: completedAt },
    })),
  );
});

// Runs inside RunExecutionService.writeFinalRunEvents's span.
const writeEarlyUnfinalizedEvents = Effect.fnUntraced(function* ({
  eventSink,
  idAllocator,
  input,
  completedAt,
  allocateEventId,
}: Pick<RunTerminalEventDeps, "eventSink" | "idAllocator"> & {
  readonly input: WriteFinalRunEventsInput;
  readonly completedAt: DateTime.Utc;
  readonly allocateEventId: () => ReturnType<
    RunTerminalEventDeps["idAllocator"]["allocate"]["event"]
  >;
}) {
  const restoredHandoffEvents = yield* buildRestoredHandoffEvents(
    input,
    completedAt,
    allocateEventId,
  );
  const unpairedInterruptEvents =
    input.terminal.outcome === "interrupted" &&
    (input.hasUnpairedRunInterruptRequest === undefined
      ? false
      : yield* input.hasUnpairedRunInterruptRequest())
      ? [
          {
            id: yield* allocateEventId(),
            type: "turn-item.updated" as const,
            threadId: input.run.threadId,
            runId: input.run.id,
            nodeId: input.rootNode.id,
            providerInstanceId: input.run.providerInstanceId,
            occurredAt: completedAt,
            payload: makeInterruptResultTurnItem({
              idAllocator,
              run: input.run,
              rootNode: input.rootNode,
              providerThread: input.providerThread,
              reason:
                input.loadRunInterruptReason === undefined
                  ? undefined
                  : yield* input.loadRunInterruptReason(),
              completedAt,
            }),
          },
        ]
      : [];
  const earlyEvents = [...unpairedInterruptEvents, ...restoredHandoffEvents];
  if (earlyEvents.length > 0) {
    yield* eventSink.writeWithEffects({
      effects: [],
      events: earlyEvents,
    });
    yield* input.refreshAfterTurn;
  }
});

function buildProviderStopReasonNotice({
  idAllocator,
  input,
  reason,
  completedAt,
}: Pick<RunTerminalEventDeps, "idAllocator"> & {
  readonly input: WriteFinalRunEventsInput;
  readonly reason: string;
  readonly completedAt: DateTime.Utc;
}) {
  return {
    id: idAllocator.derive.runSignalTurnItem({
      runId: input.run.id,
      signal: PROVIDER_STOP_REASON_SIGNAL,
    }),
    threadId: input.run.threadId,
    runId: input.run.id,
    nodeId: input.rootNode.id,
    providerThreadId: input.providerThread.id,
    providerTurnId: input.rootNode.providerTurnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.run.ordinal * 100 + 98,
    status: "completed" as const,
    title: "Stopped by the provider",
    startedAt: completedAt,
    completedAt,
    updatedAt: completedAt,
    type: "system_notice" as const,
    level: "warning" as const,
    message: reason,
  };
}

// Runs inside RunExecutionService.writeFinalRunEvents's span.
const buildTerminalTurnItemEvents = Effect.fnUntraced(function* ({
  idAllocator,
  input,
  reason,
  completedAt,
  allocateEventId,
}: Pick<RunTerminalEventDeps, "idAllocator"> & {
  readonly input: WriteFinalRunEventsInput;
  readonly reason: string | undefined;
  readonly completedAt: DateTime.Utc;
  readonly allocateEventId: () => ReturnType<
    RunTerminalEventDeps["idAllocator"]["allocate"]["event"]
  >;
}) {
  return [
    ...(input.terminal.outcome === "interrupted"
      ? [
          {
            id: yield* allocateEventId(),
            type: "turn-item.updated" as const,
            threadId: input.run.threadId,
            runId: input.run.id,
            nodeId: input.rootNode.id,
            providerInstanceId: input.run.providerInstanceId,
            occurredAt: completedAt,
            payload: makeInterruptResultTurnItem({
              idAllocator,
              run: input.run,
              rootNode: input.rootNode,
              providerThread: input.providerThread,
              reason,
              completedAt,
            }),
          },
        ]
      : []),
    // Codex reports a hook that stops the turn as completed; keep its reason visible.
    ...(input.terminal.outcome === "completed" && input.terminal.reason !== undefined
      ? [
          {
            id: yield* allocateEventId(),
            type: "turn-item.updated" as const,
            threadId: input.run.threadId,
            runId: input.run.id,
            nodeId: input.rootNode.id,
            providerInstanceId: input.run.providerInstanceId,
            occurredAt: completedAt,
            payload: buildProviderStopReasonNotice({
              idAllocator,
              input,
              reason: input.terminal.reason,
              completedAt,
            }),
          },
        ]
      : []),
    ...(input.terminal.outcome === "failed" && !input.failureItemPersisted
      ? [
          {
            id: yield* allocateEventId(),
            type: "turn-item.updated" as const,
            threadId: input.run.threadId,
            runId: input.run.id,
            nodeId: input.rootNode.id,
            providerInstanceId: input.run.providerInstanceId,
            occurredAt: completedAt,
            payload: makeProviderFailureTurnItem({
              driver: input.terminal.driver,
              threadId: input.run.threadId,
              runId: input.run.id,
              nodeId: input.rootNode.id,
              providerThreadId: input.terminal.providerThreadId,
              providerTurnId: input.terminal.providerTurnId,
              itemOrdinal: input.terminal.failureItemOrdinal,
              failure: input.terminal.failure,
              occurredAt: completedAt,
            }),
          },
        ]
      : []),
  ];
});

function buildFinalizedSnapshots(input: WriteFinalRunEventsInput, completedAt: DateTime.Utc) {
  const persistedStatus =
    input.terminal.outcome === "completed" ? "waiting" : input.terminal.outcome;
  // Omit delegatedCompletion; the startup snapshot must not overwrite newer acknowledgements, successors, or Stop barriers.
  const { delegatedCompletion: _delegatedCompletion, ...runWithoutDelegatedCompletion } = input.run;
  const finalizedRun: ExecutionRun = {
    ...runWithoutDelegatedCompletion,
    status: persistedStatus,
    completedAt: input.terminal.outcome === "completed" ? null : completedAt,
  };
  const finalizedRootNode: ExecutionNode = {
    ...input.rootNode,
    status: persistedStatus,
    completedAt: input.terminal.outcome === "completed" ? null : completedAt,
    checkpointScopeId: input.checkpointScope.id,
  };
  const finalizedProviderThread: ExecutionProviderThread = {
    ...input.providerThread,
    status: finalProviderThreadStatus(input.terminal.threadDisposition),
    updatedAt: completedAt,
  };
  return { finalizedRun, finalizedRootNode, finalizedProviderThread };
}

function buildFinalizationEffects(input: WriteFinalRunEventsInput) {
  if (
    input.terminal.outcome !== "completed" &&
    input.terminal.outcome !== "interrupted" &&
    input.terminal.outcome !== "cancelled"
  ) {
    return [];
  }
  const checkpointCaptureCommandId = CommandId.make(
    `command:effect:checkpoint.capture:${input.run.id}`,
  );
  // Stopped runs capture rollback points for the next message; enqueue before later starts on this effect lane.
  return [
    {
      id: `effect:checkpoint.capture:${input.run.id}`,
      commandId: checkpointCaptureCommandId,
      threadId: input.run.threadId,
      request: {
        type: "checkpoint.capture" as const,
        runId: input.run.id,
        scopeId: input.checkpointScope.id,
      },
    },
  ];
}

// Runs inside RunExecutionService.writeFinalRunEvents's span.
const buildFinalizationBatch = Effect.fnUntraced(function* ({
  idAllocator,
  input,
  completedAt,
  finalizedAttempt,
  reason,
  restoredHandoffEvents,
  allocateEventId,
}: Pick<RunTerminalEventDeps, "idAllocator"> & {
  readonly input: WriteFinalRunEventsInput;
  readonly completedAt: DateTime.Utc;
  readonly finalizedAttempt: ExecutionRunAttempt;
  readonly reason: string | undefined;
  readonly restoredHandoffEvents: Effect.Success<ReturnType<typeof buildRestoredHandoffEvents>>;
  readonly allocateEventId: () => ReturnType<
    RunTerminalEventDeps["idAllocator"]["allocate"]["event"]
  >;
}) {
  const { finalizedRun, finalizedRootNode, finalizedProviderThread } = buildFinalizedSnapshots(
    input,
    completedAt,
  );
  const runEventId = yield* allocateEventId();
  const nodeEventId = yield* allocateEventId();
  const providerThreadEventId = yield* allocateEventId();
  const terminalTurnItemEvents = yield* buildTerminalTurnItemEvents({
    idAllocator,
    input,
    reason,
    completedAt,
    allocateEventId,
  });
  return {
    effects: buildFinalizationEffects(input),
    events: [
      ...(yield* interruptLostToolCalls({
        run: input.run,
        toolCalls: input.lostToolCalls ?? [],
        completedAt,
        allocateEventId,
      })),
      ...(input.abandonedProviderTurn === undefined
        ? []
        : [
            {
              id: yield* allocateEventId(),
              type: "provider-turn.updated" as const,
              threadId: input.run.threadId,
              runId: input.run.id,
              nodeId: input.rootNode.id,
              providerInstanceId: input.run.providerInstanceId,
              occurredAt: completedAt,
              payload: input.abandonedProviderTurn,
            },
          ]),
      {
        id: yield* allocateEventId(),
        type: "run-attempt.updated" as const,
        threadId: input.run.threadId,
        runId: input.run.id,
        nodeId: input.rootNode.id,
        providerInstanceId: input.run.providerInstanceId,
        occurredAt: completedAt,
        payload: finalizedAttempt,
      },
      ...terminalTurnItemEvents,
      {
        id: runEventId,
        type: "run.updated",
        threadId: input.run.threadId,
        runId: input.run.id,
        nodeId: input.rootNode.id,
        providerInstanceId: input.run.providerInstanceId,
        occurredAt: completedAt,
        payload: finalizedRun,
      },
      {
        id: nodeEventId,
        type: "node.updated",
        threadId: input.run.threadId,
        runId: input.run.id,
        nodeId: input.rootNode.id,
        providerInstanceId: input.run.providerInstanceId,
        occurredAt: completedAt,
        payload: finalizedRootNode,
      },
      {
        id: providerThreadEventId,
        type: "provider-thread.updated",
        threadId: input.run.threadId,
        providerInstanceId: input.run.providerInstanceId,
        occurredAt: completedAt,
        payload: finalizedProviderThread,
      },
      ...restoredHandoffEvents,
    ],
  } satisfies Pick<
    Parameters<RunTerminalEventDeps["eventSink"]["writeIfRunCurrent"]>[0],
    "events" | "effects"
  >;
});

const makeWriteFinalRunEvents = ({
  eventSink,
  idAllocator,
}: Pick<RunTerminalEventDeps, "eventSink" | "idAllocator">) =>
  Effect.fn("RunExecutionService.writeFinalRunEvents")(function* (input: WriteFinalRunEventsInput) {
    const completedAt = input.completedAt ?? (yield* DateTime.now);
    const finalizedAttempt: ExecutionRunAttempt = {
      ...input.attempt,
      status: input.terminal.outcome,
      completedAt,
    };
    const allocateEventId = () => idAllocator.allocate.event({ threadId: input.run.threadId });
    const shouldFinalizeRun =
      input.shouldFinalizeRun === undefined ? true : yield* input.shouldFinalizeRun();
    if (!shouldFinalizeRun) {
      yield* writeEarlyUnfinalizedEvents({
        eventSink,
        idAllocator,
        input,
        completedAt,
        allocateEventId,
      });
      return false;
    }
    const reason =
      input.terminal.outcome === "interrupted"
        ? ((input.loadRunInterruptReason === undefined
            ? undefined
            : yield* input.loadRunInterruptReason()) ?? input.terminal.reason)
        : undefined;
    const restoredHandoffEvents = yield* buildRestoredHandoffEvents(
      input,
      completedAt,
      allocateEventId,
    );
    const finalization = yield* buildFinalizationBatch({
      idAllocator,
      input,
      completedAt,
      finalizedAttempt,
      reason,
      restoredHandoffEvents,
      allocateEventId,
    });
    // The persisted active attempt owns both the terminal state and its checkpoint effect.
    const result = yield* eventSink.writeIfRunCurrent({
      threadId: input.run.threadId,
      runId: input.run.id,
      activeAttemptId: input.attempt.id,
      expectedStatus: "running",
      ...(input.unlessInterruptRequested === true
        ? {
            unlessInterruptRequested: {
              requestId: idAllocator.derive.runSignalTurnItem({
                runId: input.run.id,
                signal: "interrupt-request",
              }),
              resultId: idAllocator.derive.runSignalTurnItem({
                runId: input.run.id,
                signal: "interrupt-result",
              }),
            },
          }
        : {}),
      events: finalization.events,
      effects: finalization.effects,
    });
    if (!result.committed) {
      if (restoredHandoffEvents.length > 0) {
        yield* eventSink.writeWithEffects({
          effects: [],
          events: restoredHandoffEvents,
        });
        yield* input.refreshAfterTurn;
      }
      return false;
    }

    yield* input.refreshAfterTurn;
    return true;
  });

export const makeRunTerminalEvents = ({
  checkpointService,
  workspaceFolders,
  eventSink,
  idAllocator,
}: RunTerminalEventDeps) => {
  const writeFinalRunEvents = makeWriteFinalRunEvents({ eventSink, idAllocator });
  const captureRunBaseline = makeCaptureRunBaseline({
    checkpointService,
    workspaceFolders,
    idAllocator,
  });
  return { writeFinalRunEvents, captureRunBaseline };
};
