import type { makeSteerDispatch } from "../dispatch/steerDispatch.ts";
import { isSlashCommand } from "@exodus/shared/composerTrigger";
import { completionCohortsForMessage } from "../delegation/completionCohort.ts";
import type { makeSteerClear } from "../router/steerClear.ts";
import {
  isPlainTextQueuedMessage,
  queuedMessageForSteer,
  type ExecutionCommand,
  type ExecutionDomainEvent,
  type ExecutionInternalCommand,
  type ExecutionQueuePause,
  type ExecutionRun,
  type ExecutionServerCommand,
  type ExecutionThreadProjection,
  type ExecutionTurnItem,
} from "@exodus/contracts/execution";
import type { NodeId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { isWorkerDelegationId } from "../../binding/workerCausality.ts";
import { queueChangesBoundMessage } from "../../binding/executionSnapshots.ts";
import { isActiveRun, queuedRunsInDeliveryOrder } from "../../kernel/queue/queueOrder.ts";
import type { PendingExecutionEffect } from "../../outbox/EffectOutbox.ts";
import type { ProjectionRecordField, ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { queueDispositionBlockReason, pendingUnreadSteer } from "../../kernel/queue/queuePolicy.ts";
import { emitCommandEvent, loadCommandProjection } from "../router/context.ts";
import type { CommandDispatchContext } from "../../kernel/commandPlan.ts";
import { runEventScope } from "../../kernel/queue/queueClaim.ts";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  type OrchestratorV2Error,
} from "../../kernel/commandErrors.ts";

type PromoteToSteer = Extract<
  ExecutionCommand,
  { readonly type: "queued-message.promote-to-steer" }
>;

const steerProjectionFields = [
  "runs",
  "nodes",
  "attempts",
  "messages",
  "providerThreads",
  "providerTurns",
  "providerSessions",
  "turnItems",
  "runtimeRequests",
  "subagents",
] as const satisfies ReadonlyArray<ProjectionRecordField>;

type CommandIdentity = Pick<ExecutionServerCommand, "commandId" | "type">;

const reject = (command: CommandIdentity, cause: string) =>
  new OrchestratorDispatchError({ commandId: command.commandId, commandType: command.type, cause });

const requireMutableMessage = Effect.fn("Orchestrator.requireMutableMessage")(function* (
  command: PromoteToSteer | Extract<ExecutionCommand, { type: "queued-run.edit" }>,
) {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (
    Option.isSome(sql) &&
    (yield* queueChangesBoundMessage(command).pipe(
      Effect.provideService(SqlClient.SqlClient, sql.value),
      mapDispatchError(command),
    ))
  )
    return yield* reject(command, "A message with a bound permission cannot be edited or steered.");
});

type UserStopDispositionCommand = Extract<
  ExecutionServerCommand,
  { readonly type: "message.dispatch" | "queue.resume" | "queue.clear" }
>;

const requireResolvableUserStopPause = Effect.fn("Orchestrator.requireResolvableUserStopPause")(
  function* (command: UserStopDispositionCommand, pause: ExecutionQueuePause | undefined) {
    const expectedVersion =
      command.type === "message.dispatch"
        ? command.heldQueueDisposition?.expectedPauseVersion
        : "expectedPauseVersion" in command
          ? command.expectedPauseVersion
          : undefined;
    if (expectedVersion === undefined || expectedVersion !== pause?.version) {
      return yield* reject(
        command,
        "The user-stop pause has changed. Review the current queue before proceeding.",
      );
    }
    if (
      pause?.hold == null ||
      pause.hold.steerClear.status === "pending" ||
      pause.hold.steerClear.status === "returning"
    ) {
      return yield* reject(
        command,
        "The user-stop pause is unavailable or awaiting steer reconciliation.",
      );
    }
    return { ...pause, hold: pause.hold };
  },
);

function requireQueuedRevision(
  runs: ReadonlyArray<ExecutionRun>,
  runId: RunId,
  revision: number,
  command: CommandIdentity,
) {
  const run = runs.find((candidate) => candidate.id === runId);
  return run?.status === "queued" && (run.queueRevision ?? 0) === revision
    ? Effect.succeed(run)
    : Effect.fail(reject(command, `Queued item ${runId} revision or status conflict.`));
}

export function withoutPreparationResult(
  item: Extract<ExecutionTurnItem, { readonly type: "command_execution" }>,
) {
  const { output: _output, exitCode: _exitCode, outputIndicatesFailure: _failure, ...rest } = item;
  return rest;
}

interface QueueMutationCommandDeps {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly reconcileSteerClear: ReturnType<typeof makeSteerClear>;
  readonly stopReachedRun: (
    command: ExecutionServerCommand,
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<boolean, OrchestratorDispatchError>;
  readonly dispatchSteerIntoRun: ReturnType<typeof makeSteerDispatch>;
  readonly disposeDelegatedCompletionCohort: (input: {
    readonly command: ExecutionServerCommand;
    readonly events: CommandDispatchContext["events"];
    readonly projection: Pick<
      ExecutionThreadProjection,
      "runs" | "subagents" | "messages" | "nodes" | "attempts"
    >;
    readonly parentRunId: RunId;
    readonly disposition: "disposed";
    readonly now: DateTime.Utc;
    readonly cancelQueuedDelivery: false;
    readonly interruptedWakeTaskIds?: ReadonlyArray<NodeId>;
  }) => Effect.Effect<void, OrchestratorV2Error>;
  readonly emitQueuedRunCancellation: (input: {
    readonly command: ExecutionServerCommand;
    readonly events: CommandDispatchContext["events"];
    readonly projection: Pick<ExecutionThreadProjection, "nodes" | "attempts">;
    readonly run: ExecutionRun;
    readonly now: DateTime.Utc;
  }) => Effect.Effect<void, OrchestratorDispatchError>;
}

const clearQueuedDeliveries = Effect.fn("Orchestrator.clearQueuedDeliveries")(function* (
  command: UserStopDispositionCommand,
  events: CommandDispatchContext["events"],
  projection: Pick<
    ExecutionThreadProjection,
    "runs" | "messages" | "nodes" | "attempts" | "subagents"
  >,
  now: DateTime.Utc,
  disposeDelegatedCompletionCohort: QueueMutationCommandDeps["disposeDelegatedCompletionCohort"],
  emitQueuedRunCancellation: QueueMutationCommandDeps["emitQueuedRunCancellation"],
) {
  const queuedRuns = queuedRunsInDeliveryOrder(projection);
  const queuedMessages = new Set(queuedRuns.map((run) => run.userMessageId));
  for (const parentRun of projection.runs) {
    const cohort = parentRun.delegatedCompletion;
    const delivery = cohort?.delivery;
    if (cohort?.disposition !== "open" || delivery == null) continue;
    if (!queuedMessages.has(delivery.messageId) && !delivery.taskIds.some(isWorkerDelegationId)) {
      continue;
    }
    yield* disposeDelegatedCompletionCohort({
      command,
      events,
      projection,
      parentRunId: parentRun.id,
      disposition: "disposed",
      now,
      cancelQueuedDelivery: false,
    });
  }
  for (const run of queuedRuns) {
    yield* emitQueuedRunCancellation({ command, events, projection, run, now });
  }
  return new Set(queuedRuns.map((run) => run.id));
});

const QUEUED_CANCEL_RECORD_FIELDS = [
  "runs",
  "messages",
  "nodes",
  "attempts",
  "subagents",
  "turnItems",
] as const;

const QUEUE_DISPOSITION_RECORD_FIELDS = [
  "runs",
  "turnItems",
  "providerSessions",
  "messages",
  "nodes",
  "attempts",
  "subagents",
] as const;

function makeQueueRemovals({
  projectionStore,
  dispatchSteerIntoRun,
  disposeDelegatedCompletionCohort,
  emitQueuedRunCancellation,
}: QueueMutationCommandDeps) {
  const dispatchQueuedMessagePromoteToSteer = Effect.fn(
    "Orchestrator.dispatchQueuedMessagePromoteToSteer",
  )(function* (
    command: PromoteToSteer,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
    effects: Ref.Ref<Array<PendingExecutionEffect>>,
  ) {
    const projection = yield* loadCommandProjection(
      projectionStore,
      command,
      steerProjectionFields,
      // User messages measure a restart's model switch. Steering reads root and live nodes only.
      { turnItemTypes: ["user_message"], messageRoles: ["user"], omitSettledLeafNodes: true },
    );
    if (projection.thread.archivedAt !== null || projection.thread.deletedAt !== null) {
      return yield* reject(command, `Thread ${command.threadId} is not active.`);
    }
    const queuedRun = yield* requireQueuedRevision(
      projection.runs,
      command.queuedRunId,
      command.expectedRevision,
      command,
    );
    const queuedMessage = queuedMessageForSteer(
      queuedRun,
      projection.messages.find((message) => message.id === queuedRun.userMessageId),
    );
    const target = projection.runs.find((run) => run.id === command.targetRunId);
    if (
      projection.thread.queuePause?.hold != null ||
      queuedMessage === undefined ||
      target === undefined
    ) {
      return yield* reject(command, "The queued message cannot steer the active run.");
    }
    yield* requireMutableMessage(command);
    yield* dispatchSteerIntoRun({
      ...queuedMessage,
      command,
      events,
      effects,
      projection,
      modelSelection: target.modelSelection,
      targetRunId: command.targetRunId,
      messageId: queuedMessage.id,
    });
    const now = yield* DateTime.now;
    yield* emitQueuedRunCancellation({ command, events, projection, run: queuedRun, now });
  });

  const dispatchQueuedRunCancel = Effect.fn("Orchestrator.dispatchQueuedRunCancel")(function* (
    command: Extract<ExecutionCommand, { readonly type: "queued-run.cancel" }>,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
    // Settling disposes a cancelled wake's whole cohort, so a sibling's late result cannot unsettle it.
    disposes: "wake" | "cohort" = "wake",
  ) {
    const projection = yield* loadCommandProjection(
      projectionStore,
      command,
      QUEUED_CANCEL_RECORD_FIELDS,
      // Cancelling reads the queued run's own message and root node, never a settled leaf.
      {
        turnItemTypes: [],
        messageRoles: ["user"],
        messageRunIds: [command.runId],
        omitSettledLeafNodes: true,
      },
    );
    const queuedRun = yield* requireQueuedRevision(
      projection.runs,
      command.runId,
      command.expectedRevision,
      command,
    );
    const queuedMessage = projection.messages.find(
      (candidate) => candidate.id === queuedRun.userMessageId,
    );
    const now = yield* DateTime.now;
    if (queuedMessage?.delegatedCompletion !== undefined) {
      for (const { parentRun } of completionCohortsForMessage(projection.runs, queuedMessage.id)) {
        yield* disposeDelegatedCompletionCohort({
          command,
          events,
          projection,
          parentRunId: parentRun.id,
          disposition: "disposed",
          now,
          cancelQueuedDelivery: false,
          ...(disposes === "wake"
            ? { interruptedWakeTaskIds: queuedMessage.delegatedCompletion.taskIds }
            : {}),
        });
      }
    }
    yield* emitQueuedRunCancellation({ command, events, projection, run: queuedRun, now });
  });
  return { dispatchQueuedMessagePromoteToSteer, dispatchQueuedRunCancel };
}

function makeQueueEdits({
  projectionStore,
  stopReachedRun,
  idAllocator,
}: QueueMutationCommandDeps) {
  const dispatchRunOutputSubmit = Effect.fn("Orchestrator.dispatchRunOutputSubmit")(function* (
    command: Extract<ExecutionInternalCommand, { readonly type: "run.output.submit" }>,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
  ) {
    const projection = yield* projectionStore
      .getThreadRecords(command.threadId, ["runs"])
      .pipe(mapDispatchError(command));
    if (
      command.requireActiveRun === true &&
      projection.runs.filter(isActiveRun).toSorted((a, b) => b.ordinal - a.ordinal)[0]?.id !==
        command.runId
    ) {
      return yield* reject(command, "The authenticated turn is no longer active.");
    }
    const run = projection.runs.find((candidate) => candidate.id === command.runId);
    if (run?.outputSchema === undefined) {
      return yield* reject(command, `Run ${command.runId} was not asked for a result.`);
    }
    // The service picks the active run, but the run can end before this command is its turn. A
    // turn that completed without its result still owes it, and a later turn may give it.
    const owes = run.status === "completed" && run.output === undefined;
    if (!isActiveRun(run) && !owes) {
      return yield* reject(command, `Run ${command.runId} is ${run.status} and takes no result.`);
    }
    // A stopped run stays active until its provider settles; what it submits then is not kept.
    if (yield* stopReachedRun(command, command.threadId, run.id)) {
      return yield* reject(command, `Run ${command.runId} was stopped and takes no result.`);
    }
    const now = yield* DateTime.now;
    yield* emitCommandEvent(
      idAllocator,
      events,
      command,
    )({
      type: "run.output-submitted",
      ...runEventScope(run, now, command.threadId),
      payload: {
        runId: run.id,
        output: { value: command.value, submittedAt: DateTime.formatIso(now) },
      },
    });
  });

  const dispatchQueuedRunEdit = Effect.fn("Orchestrator.dispatchQueuedRunEdit")(function* (
    command: Extract<ExecutionCommand, { readonly type: "queued-run.edit" }>,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
  ) {
    if (command.text.trim().length === 0) {
      return yield* reject(command, "A queued message cannot be edited to empty text.");
    }
    const projection = yield* loadCommandProjection(
      projectionStore,
      command,
      ["runs", "messages", "turnItems"],
      { turnItemTypes: ["user_message"], messageRoles: ["user"], messageRunIds: [command.runId] },
    );
    const run = yield* requireQueuedRevision(
      projection.runs,
      command.runId,
      command.expectedRevision,
      command,
    );
    const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
    if (
      message === undefined ||
      run.startedAt !== null ||
      !isPlainTextQueuedMessage(message) ||
      run.outputSchema !== undefined
    ) {
      return yield* reject(command, "Only an unstarted plain-text message can be edited.");
    }
    yield* requireMutableMessage(command);
    const item = projection.turnItems.find(
      (candidate) => candidate.type === "user_message" && candidate.messageId === message.id,
    );
    const now = yield* DateTime.now;
    const scope = runEventScope(run, now, command.threadId);
    const emitEvent = emitCommandEvent(idAllocator, events, command);
    const edit = { text: command.text, updatedAt: now };
    yield* emitEvent({ type: "message.updated", ...scope, payload: { ...message, ...edit } });
    if (item?.type === "user_message") {
      yield* emitEvent({ type: "turn-item.updated", ...scope, payload: { ...item, ...edit } });
    }
    const { steerWhenReadyRunId, ...queuedRun } = run;
    yield* emitEvent({
      type: "run.updated",
      ...scope,
      payload: {
        ...queuedRun,
        queueRevision: command.expectedRevision + 1,
        ...(steerWhenReadyRunId !== undefined &&
        !isSlashCommand({ text: command.text, attachments: [] })
          ? { steerWhenReadyRunId }
          : {}),
      },
    });
  });
  return { dispatchRunOutputSubmit, dispatchQueuedRunEdit };
}

function makeReleaseUserStopPause({
  projectionStore,
  idAllocator,
  disposeDelegatedCompletionCohort,
  emitQueuedRunCancellation,
}: QueueMutationCommandDeps) {
  const releaseUserStopPause = Effect.fn("Orchestrator.releaseUserStopPause")(function* (
    command: UserStopDispositionCommand,
    events: CommandDispatchContext["events"],
    projection: Pick<
      ExecutionThreadProjection,
      "thread" | "runs" | "messages" | "nodes" | "attempts" | "subagents"
    >,
    clear: boolean,
  ) {
    const pause = yield* requireResolvableUserStopPause(command, projection.thread.queuePause);
    const now = yield* DateTime.now;
    const emitEvent = emitCommandEvent(idAllocator, events, command);
    const reconciledSteerIds = new Set<ExecutionTurnItem["id"]>();
    const { hold } = pause;
    const { turnItems } = yield* projectionStore
      .getThreadRecords(command.threadId, ["turnItems"], {
        turnItemTypes: ["user_message"],
        turnItemRunIds: [hold.runId],
        turnItemStatuses: ["pending"],
      })
      .pipe(mapDispatchError(command));
    for (const item of turnItems) {
      if (item.type !== "user_message" || !pendingUnreadSteer(item)) continue;
      // Releasing a hold disposes unresolved delivery. Absence from a clear list is no ACK.
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: hold.runId,
        occurredAt: now,
        payload: {
          ...item,
          status: "interrupted",
          steerReceipt: "unknown",
          completedAt: now,
          updatedAt: now,
        },
      });
      reconciledSteerIds.add(item.id);
    }
    const cancelledRuns = clear
      ? yield* clearQueuedDeliveries(
          command,
          events,
          projection,
          now,
          disposeDelegatedCompletionCohort,
          emitQueuedRunCancellation,
        )
      : new Set<RunId>();
    const queuePause = { version: pause.version + 1, hold: null };
    yield* emitEvent({
      type: "thread.queue-pause-updated",
      threadId: command.threadId,
      occurredAt: now,
      payload: queuePause,
      ...(clear
        ? {}
        : {
            resumedRunIds: queuedRunsInDeliveryOrder(projection)
              .filter((run) => run.queueHeld !== true)
              .map((run) => run.id),
          }),
    });
    return { queuePause, cancelledRuns, reconciledSteerIds };
  });
  return releaseUserStopPause;
}

export function makeQueueMutationCommands(deps: QueueMutationCommandDeps) {
  const { projectionStore, idAllocator, reconcileSteerClear } = deps;
  const releaseUserStopPause = makeReleaseUserStopPause(deps);
  const { dispatchQueuedMessagePromoteToSteer, dispatchQueuedRunCancel } = makeQueueRemovals(deps);
  const { dispatchRunOutputSubmit, dispatchQueuedRunEdit } = makeQueueEdits(deps);

  const dispatchQueueDisposition = Effect.fn("Orchestrator.dispatchQueueDisposition")(function* (
    command: Extract<
      ExecutionServerCommand,
      {
        readonly type:
          | "queued-run.start"
          | "queue.resume"
          | "queue.clear"
          | "queue.reconcile-steer-clear";
      }
    >,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
  ) {
    const emitEvent = emitCommandEvent(idAllocator, events, command);
    if (command.type === "queue.reconcile-steer-clear") {
      const payload = yield* reconcileSteerClear(command);
      yield* emitEvent({
        type: "thread.queue-pause-updated",
        threadId: command.threadId,
        occurredAt: yield* DateTime.now,
        payload,
      });
      return;
    }
    const projection = yield* loadCommandProjection(
      projectionStore,
      command,
      QUEUE_DISPOSITION_RECORD_FIELDS,
      { turnItemTypes: ["error"], messageRoles: ["user"], omitSettledLeafNodes: true },
    );
    if (projection.thread.archivedAt !== null || projection.thread.deletedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is not active.`,
      });
    }
    if (
      command.type === "queue.clear" ||
      (command.type === "queue.resume" &&
        (projection.thread.queuePause?.hold != null || command.expectedPauseVersion !== undefined))
    ) {
      yield* releaseUserStopPause(command, events, projection, command.type === "queue.clear");
      return;
    }
    const queued = queuedRunsInDeliveryOrder(projection);
    const blockReason = queueDispositionBlockReason(command, projection, queued[0]);
    if (blockReason !== undefined) return yield* reject(command, blockReason);
    const now = yield* DateTime.now;
    const acceptedRuns = command.type === "queued-run.start" ? queued.slice(0, 1) : queued;
    for (const run of acceptedRuns) {
      yield* emitEvent<Extract<ExecutionDomainEvent, { type: "run.updated" }>>({
        type: "run.updated",
        threadId: command.threadId,
        runId: run.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        ...(command.type === "queued-run.start" ? { queuedRunStartTarget: true as const } : {}),
        payload: { ...run, queueHeld: false },
      });
    }
    if (acceptedRuns.length === 0) {
      yield* emitEvent({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        occurredAt: now,
        payload: projection.thread,
      });
    }
  });

  return {
    releaseUserStopPause,
    dispatchQueueDisposition,
    dispatchQueuedMessagePromoteToSteer,
    dispatchQueuedRunCancel,
    dispatchRunOutputSubmit,
    dispatchQueuedRunEdit,
  };
}
