import { isSlashCommand } from "@exodus/shared/composerTrigger";
import { completionCohortsForMessage } from "../delegation/completionCohort.ts";
import type { makeSteerClear } from "../router/steerClear.ts";
import {
  isPlainTextQueuedMessage,
  type ModelSelection,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2InternalCommand,
  type OrchestrationV2QueuePause,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { NodeId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import { isWorkerDelegationId } from "../../../binding/workerCausality.ts";
import { isActiveRun } from "../../policy/CommandPolicy.ts";
import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import type {
  ProjectionRecordField,
  ProjectionRecords,
  ProjectionStoreV2,
} from "../../projection/ProjectionStore.ts";
import { queuedRunsInDeliveryOrder } from "../../policy/QueuedRunOrder.ts";
import {
  limitingProviderRun,
  pendingUnreadSteer,
  unresolvedWorktreeRun,
} from "../../policy/QueuedRunExecutability.ts";
import {
  type CommandDispatchContext,
  emitCommandEvent,
  loadCommandProjection,
} from "../router/context.ts";
import { mergeBackReleaseEvents } from "../thread/contextTransferState.ts";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  type OrchestratorV2Error,
} from "../router/errors.ts";

type PromoteToSteer = Extract<
  OrchestrationV2Command,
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
  "contextTransfers",
  "contextHandoffs",
] as const satisfies ReadonlyArray<ProjectionRecordField>;

type CommandIdentity = Pick<OrchestrationV2ServerCommand, "commandId" | "type">;

const reject = (command: CommandIdentity, cause: string) =>
  new OrchestratorDispatchError({ commandId: command.commandId, commandType: command.type, cause });

type UserStopDispositionCommand = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: "message.dispatch" | "queue.resume" | "queue.clear" }
>;

const requireResolvableUserStopPause = Effect.fn("Orchestrator.requireResolvableUserStopPause")(
  function* (command: UserStopDispositionCommand, pause: OrchestrationV2QueuePause | undefined) {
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
  runs: ReadonlyArray<OrchestrationV2Run>,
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
  item: Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }>,
) {
  const { output: _output, exitCode: _exitCode, outputIndicatesFailure: _failure, ...rest } = item;
  return rest;
}

function runEventScope(threadId: ThreadId, run: OrchestrationV2Run, now: DateTime.Utc) {
  return {
    threadId,
    runId: run.id,
    ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
  };
}

export function queuedRunCancellationEvents(
  projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "attempts"> &
    Partial<Pick<OrchestrationV2ThreadProjection, "contextTransfers" | "contextHandoffs">>,
  run: OrchestrationV2Run,
  now: DateTime.Utc,
  threadId = run.threadId,
): ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> {
  const rootNode = projection.nodes.find((node) => node.id === run.rootNodeId);
  const attempt = projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
  const scope = runEventScope(threadId, run, now);
  const events: Array<Omit<OrchestrationV2DomainEvent, "id">> = [
    {
      type: "run.updated",
      ...scope,
      payload: {
        ...run,
        status: "cancelled",
        queuePosition: null,
        completedAt: now,
        queueRevision: (run.queueRevision ?? 0) + 1,
      },
    },
  ];
  if (attempt !== undefined && rootNode !== undefined) {
    events.push({
      type: "run-attempt.updated",
      ...scope,
      nodeId: rootNode.id,
      payload: { ...attempt, status: "cancelled", completedAt: now },
    });
  }
  if (rootNode !== undefined) {
    events.push({
      type: "node.updated",
      ...scope,
      nodeId: rootNode.id,
      payload: { ...rootNode, status: "cancelled", completedAt: now },
    });
  }
  events.push(
    ...mergeBackReleaseEvents(
      {
        contextTransfers: projection.contextTransfers ?? [],
        contextHandoffs: projection.contextHandoffs ?? [],
      },
      run,
      now,
    ),
  );
  return events;
}

interface QueueMutationCommandDeps {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly queuedRunModelSelection: (
    projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages">,
    run: OrchestrationV2Run,
  ) => ModelSelection;
  readonly reconcileSteerClear: ReturnType<typeof makeSteerClear>;
  readonly stopReachedRun: (
    command: OrchestrationV2ServerCommand,
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<boolean, OrchestratorDispatchError>;
  readonly steerQueuedMessage: (
    input: CommandDispatchContext & {
      readonly command: PromoteToSteer;
      readonly projection: ProjectionRecords<(typeof steerProjectionFields)[number]>;
      readonly modelSelection: ModelSelection;
      readonly message: OrchestrationV2ConversationMessage;
    },
  ) => Effect.Effect<void, OrchestratorV2Error>;
  readonly disposeDelegatedCompletionCohort: (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: CommandDispatchContext["events"];
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "subagents" | "messages" | "nodes" | "attempts"
    >;
    readonly parentRunId: RunId;
    readonly disposition: "disposed";
    readonly now: DateTime.Utc;
    readonly cancelQueuedDelivery: false;
    readonly interruptedWakeTaskIds?: ReadonlyArray<NodeId>;
  }) => Effect.Effect<void, OrchestratorV2Error>;
  readonly emitQueuedRunCancellation: (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: CommandDispatchContext["events"];
    readonly projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "attempts"> &
      Partial<Pick<OrchestrationV2ThreadProjection, "contextTransfers" | "contextHandoffs">>;
    readonly run: OrchestrationV2Run;
    readonly now: DateTime.Utc;
  }) => Effect.Effect<void, OrchestratorDispatchError>;
}

function queueDispositionBlockReason(
  command: Extract<
    OrchestrationV2ServerCommand,
    { readonly type: "queued-run.start" | "queue.resume" }
  >,
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "turnItems" | "providerSessions" | "messages"
  >,
  nextRun: OrchestrationV2Run | undefined,
  queuedRunModelSelection: QueueMutationCommandDeps["queuedRunModelSelection"],
): string | undefined {
  if (command.type === "queued-run.start") {
    const message = projection.messages.find(
      (candidate) => candidate.id === nextRun?.userMessageId,
    );
    if (
      projection.thread.queuePause?.hold != null ||
      nextRun === undefined ||
      nextRun.id !== command.runId ||
      message === undefined ||
      message.delegatedCompletion !== undefined ||
      message.notification !== undefined ||
      projection.runs.some(isActiveRun)
    ) {
      return "Only the first queued user message can start in an unpaused, idle thread.";
    }
  }
  const providerId =
    nextRun === undefined
      ? projection.thread.providerInstanceId
      : queuedRunModelSelection(projection, nextRun).instanceId;
  if (limitingProviderRun(projection, providerId, undefined) !== undefined) {
    return "Continue the limited thread before resuming its queue.";
  }
  if (unresolvedWorktreeRun(projection) !== undefined) {
    return "Retry worktree setup or choose a workspace before resuming the queue.";
  }
  return undefined;
}

const clearQueuedDeliveries = Effect.fn("Orchestrator.clearQueuedDeliveries")(function* (
  command: UserStopDispositionCommand,
  events: CommandDispatchContext["events"],
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "runs" | "messages" | "nodes" | "attempts" | "subagents"
  > &
    Partial<Pick<OrchestrationV2ThreadProjection, "contextTransfers" | "contextHandoffs">>,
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
  "contextTransfers",
  "contextHandoffs",
] as const;

const QUEUE_DISPOSITION_RECORD_FIELDS = [
  "runs",
  "turnItems",
  "providerSessions",
  "messages",
  "nodes",
  "attempts",
  "subagents",
  "contextTransfers",
  "contextHandoffs",
] as const;

export function makeQueueMutationCommands({
  projectionStore,
  idAllocator,
  queuedRunModelSelection,
  reconcileSteerClear,
  stopReachedRun,
  steerQueuedMessage,
  disposeDelegatedCompletionCohort,
  emitQueuedRunCancellation,
}: QueueMutationCommandDeps) {
  const emit = (events: CommandDispatchContext["events"], command: OrchestrationV2ServerCommand) =>
    emitCommandEvent(idAllocator, events, command);

  const dispatchQueuedMessagePromoteToSteer = Effect.fn(
    "Orchestrator.dispatchQueuedMessagePromoteToSteer",
  )(function* (
    command: PromoteToSteer,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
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
    const queuedMessage = projection.messages.find(
      (message) => message.id === queuedRun.userMessageId,
    );
    const target = projection.runs.find((run) => run.id === command.targetRunId);
    if (
      projection.thread.queuePause?.hold != null ||
      queuedMessage === undefined ||
      queuedMessage.delegatedCompletion !== undefined ||
      queuedMessage.notification !== undefined ||
      queuedRun.freshContext === true ||
      queuedRun.outputSchema !== undefined ||
      target === undefined
    ) {
      return yield* reject(command, "The queued message cannot steer the active run.");
    }
    yield* steerQueuedMessage({
      command,
      events,
      effects,
      projection,
      modelSelection: target.modelSelection,
      message: queuedMessage,
    });
    const now = yield* DateTime.now;
    for (const event of queuedRunCancellationEvents(projection, queuedRun, now)) {
      yield* emit(events, command)(event);
    }
  });

  const dispatchQueuedRunCancel = Effect.fn("Orchestrator.dispatchQueuedRunCancel")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-run.cancel" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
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

  const dispatchRunOutputSubmit = Effect.fn("Orchestrator.dispatchRunOutputSubmit")(function* (
    command: Extract<OrchestrationV2InternalCommand, { readonly type: "run.output.submit" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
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
    yield* emit(
      events,
      command,
    )({
      type: "run.output-submitted",
      ...runEventScope(command.threadId, run, now),
      payload: {
        runId: run.id,
        output: { value: command.value, submittedAt: DateTime.formatIso(now) },
      },
    });
  });

  const dispatchQueuedRunEdit = Effect.fn("Orchestrator.dispatchQueuedRunEdit")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-run.edit" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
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
    const item = projection.turnItems.find(
      (candidate) => candidate.type === "user_message" && candidate.messageId === message.id,
    );
    const now = yield* DateTime.now;
    const scope = runEventScope(command.threadId, run, now);
    const emitEvent = emit(events, command);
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

  const releaseUserStopPause = Effect.fn("Orchestrator.releaseUserStopPause")(function* (
    command: UserStopDispositionCommand,
    events: CommandDispatchContext["events"],
    projection: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "runs" | "messages" | "nodes" | "attempts" | "subagents"
    > &
      Partial<Pick<OrchestrationV2ThreadProjection, "contextTransfers" | "contextHandoffs">>,
    clear: boolean,
  ) {
    const pause = yield* requireResolvableUserStopPause(command, projection.thread.queuePause);
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    const reconciledSteerIds = new Set<OrchestrationV2TurnItem["id"]>();
    const { hold } = pause;
    if (hold.steerClear.status === "reconciled" || clear) {
      const { turnItems } = yield* projectionStore
        .getThreadRecords(command.threadId, ["turnItems"], {
          turnItemTypes: ["user_message"],
          turnItemRunIds: [hold.runId],
          turnItemStatuses: ["pending"],
        })
        .pipe(mapDispatchError(command));
      const unconsumed = new Set(hold.steerClear.messageIds);
      for (const item of turnItems) {
        if (item.type !== "user_message" || !pendingUnreadSteer(item)) continue;
        const consumed = hold.steerClear.status === "reconciled" && !unconsumed.has(item.messageId);
        if (!consumed && !clear) continue;
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId: hold.runId,
          occurredAt: now,
          payload: {
            ...item,
            status: consumed ? "completed" : "interrupted",
            completedAt: now,
            updatedAt: now,
          },
        });
        reconciledSteerIds.add(item.id);
      }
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

  const dispatchQueueDisposition = Effect.fn("Orchestrator.dispatchQueueDisposition")(function* (
    command: Extract<
      OrchestrationV2ServerCommand,
      {
        readonly type:
          | "queued-run.start"
          | "queue.resume"
          | "queue.clear"
          | "queue.reconcile-steer-clear";
      }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const emitEvent = emit(events, command);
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
    const blockReason = queueDispositionBlockReason(
      command,
      projection,
      queued[0],
      queuedRunModelSelection,
    );
    if (blockReason !== undefined) return yield* reject(command, blockReason);
    const now = yield* DateTime.now;
    const acceptedRuns = command.type === "queued-run.start" ? queued.slice(0, 1) : queued;
    for (const run of acceptedRuns) {
      yield* emitEvent<Extract<OrchestrationV2DomainEvent, { type: "run.updated" }>>({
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
