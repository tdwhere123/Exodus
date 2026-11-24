import {
  isCompactionCommandMessage,
  type ModelSelection,
  type NodeId,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2InternalCommand,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  parseGoalCommand,
  type ProviderInstanceId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { isSlashCommand } from "@t3tools/shared/composerTrigger";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import {
  type CommandPolicyV2,
  goalCommandStopsActiveRun,
  isActiveRun,
  isNativeMaintenanceCommand,
} from "../../policy/CommandPolicy.ts";
import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import type {
  ProjectionRecordField,
  ProjectionRecords,
  ProjectionStoreV2,
} from "../../projection/ProjectionStore.ts";
import type { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import {
  isAutomaticCompletionRun,
  queuedRunsInDeliveryOrder,
} from "../../policy/QueuedRunOrder.ts";
import { outputRequestProblem } from "../../policy/messages/runOutput.ts";
import {
  type CommandDispatchContext,
  emitCommandEvent,
  loadCommandProjection,
} from "../context.ts";
import type { CancelUnsettledEffectsSpec } from "../dispatchPlan.ts";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  type OrchestratorV2Error,
} from "../errors.ts";
import { usageLimitHoldsQueue } from "../thread/threadOrganization.ts";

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
] as const satisfies ReadonlyArray<ProjectionRecordField>;

type CommandIdentity = Pick<OrchestrationV2ServerCommand, "commandId" | "type">;

const reject = (command: CommandIdentity, cause: string) =>
  new OrchestratorDispatchError({ commandId: command.commandId, commandType: command.type, cause });

/**
 * Failed worktree setup keeps the queue held so queued messages cannot start in the project checkout.
 * A run that started had its worktree, so ending it later is not a failed setup.
 */
export function worktreeSetupPending(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
): boolean {
  return (
    projection.thread.worktreePath === null &&
    projection.runs.some(
      (run) =>
        (run.status === "failed" || run.status === "interrupted") &&
        run.startedAt === null &&
        run.workspacePreparation?.type === "worktree",
    )
  );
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
  projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "attempts">,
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
      payload: { ...run, status: "cancelled", queuePosition: null, completedAt: now },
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
  return events;
}

interface QueueMutationCommandDeps {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly providerAdapters: Pick<ProviderAdapterRegistryV2["Service"], "get">;
  readonly commandPolicy: Pick<CommandPolicyV2["Service"], "decideSteeringExecution">;
  readonly isLiveRun: (run: OrchestrationV2Run) => boolean;
  readonly queuedRunModelSelection: (
    projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages">,
    run: OrchestrationV2Run,
  ) => ModelSelection;
  readonly goalDriverFor: (
    command: PromoteToSteer,
    providerInstanceId: ProviderInstanceId,
  ) => Effect.Effect<string | undefined, OrchestratorDispatchError>;
  readonly stopReachedRun: (
    command: OrchestrationV2ServerCommand,
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<boolean, OrchestratorDispatchError>;
  readonly stopRunForQueuedCommand: (
    input: CommandDispatchContext & {
      readonly command: PromoteToSteer;
      readonly projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">;
      readonly queuedRunId: RunId;
      readonly targetRunId: RunId | undefined;
      readonly reason: string;
      readonly now: DateTime.Utc;
    },
  ) => Effect.Effect<CancelUnsettledEffectsSpec | undefined, OrchestratorV2Error>;
  readonly ensureSteeringMessage: (
    command: PromoteToSteer,
    message: Pick<OrchestrationV2ConversationMessage, "text" | "attachments" | "context">,
  ) => Effect.Effect<void, OrchestratorV2Error>;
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
    readonly projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "attempts">;
    readonly run: OrchestrationV2Run;
    readonly now: DateTime.Utc;
  }) => Effect.Effect<void, OrchestratorDispatchError>;
}

export function makeQueueMutationCommands({
  projectionStore,
  idAllocator,
  providerAdapters,
  commandPolicy,
  isLiveRun,
  queuedRunModelSelection,
  goalDriverFor,
  stopReachedRun,
  stopRunForQueuedCommand,
  ensureSteeringMessage,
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
    const queuedRun = projection.runs.find((candidate) => candidate.id === command.queuedRunId);
    if (queuedRun === undefined || queuedRun.status !== "queued") {
      return yield* reject(command, `Queued run ${command.queuedRunId} is not queued.`);
    }
    const queuedRootNode =
      queuedRun.rootNodeId === null
        ? undefined
        : projection.nodes.find((candidate) => candidate.id === queuedRun.rootNodeId);
    const queuedAttempt =
      queuedRun.activeAttemptId === null
        ? undefined
        : projection.attempts.find((candidate) => candidate.id === queuedRun.activeAttemptId);
    const queuedMessage = projection.messages.find(
      (candidate) => candidate.id === queuedRun.userMessageId,
    );
    if (
      queuedRootNode === undefined ||
      queuedAttempt === undefined ||
      queuedMessage === undefined
    ) {
      return yield* reject(
        command,
        `Queued run ${queuedRun.id} is missing message or execution state.`,
      );
    }
    if (
      queuedMessage.delegatedCompletion !== undefined ||
      queuedMessage.notification !== undefined
    ) {
      return yield* reject(command, "Automatic completion deliveries cannot be promoted to Steer.");
    }

    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    const scope = runEventScope(command.threadId, queuedRun, now);
    const stopInput = { command, events, effects, projection, queuedRunId: queuedRun.id, now };
    const moveRunToFront = () =>
      emitEvent({
        type: "run.updated",
        ...scope,
        payload: { ...queuedRun, queuePosition: 1 },
      });
    // A scheduled delivery steers on the thread's current pick, so /goal must suit that provider.
    const modelSelection = queuedRunModelSelection(projection, queuedRun);
    const parsedGoalCommand = parseGoalCommand(queuedMessage);
    const goalCommand =
      parsedGoalCommand === null ||
      (yield* goalDriverFor(command, modelSelection.instanceId)) === undefined
        ? null
        : parsedGoalCommand;
    const target = projection.runs.find((run) => run.id === command.targetRunId);
    const targetMessage = projection.messages.find(
      (message) => message.id === target?.userMessageId,
    );
    // A compacting turn cannot take steering input, so steering skips the compaction instead.
    if (
      target !== undefined &&
      targetMessage !== undefined &&
      isCompactionCommandMessage(targetMessage)
    ) {
      yield* moveRunToFront();
      const stops =
        isLiveRun(target) && !(yield* stopReachedRun(command, command.threadId, target.id));
      return yield* stopRunForQueuedCommand({
        ...stopInput,
        targetRunId: stops ? target.id : undefined,
        reason: "Skipped compaction to send a queued message",
      });
    }
    // Skipping compaction starts the message as its own turn; steering would join the current one.
    if (queuedRun.freshContext === true) {
      return yield* reject(
        command,
        "A message that starts a fresh session can't steer the current turn.",
      );
    }
    // Steering joins a turn that was not asked for this message's result, so it would be lost.
    if (queuedRun.outputSchema !== undefined) {
      return yield* reject(
        command,
        "A message that asks for a result can't steer the current turn.",
      );
    }
    // A steered command replaces the turn's task, so promoting one only moves it first.
    if (goalCommand !== null || isSlashCommand(queuedMessage)) {
      const goal = projection.providerThreads.find(
        (candidate) => candidate.id === target?.providerThreadId,
      )?.goal;
      yield* moveRunToFront();
      const stops =
        goalCommand !== null &&
        target !== undefined &&
        isLiveRun(target) &&
        goalCommandStopsActiveRun(goalCommand, goal?.status ?? null) &&
        (targetMessage === undefined || !isNativeMaintenanceCommand(targetMessage)) &&
        !(yield* stopReachedRun(command, command.threadId, target.id));
      return yield* stopRunForQueuedCommand({
        ...stopInput,
        targetRunId: stops ? target.id : undefined,
        reason: "Stopped to apply /goal",
      });
    }
    if (
      (target?.status === "preparing" ||
        target?.status === "starting" ||
        (target?.status === "running" &&
          !projection.providerTurns.some(
            (turn) => turn.runAttemptId === target.activeAttemptId && turn.status === "running",
          ))) &&
      !(yield* stopReachedRun(command, command.threadId, target.id))
    ) {
      yield* ensureSteeringMessage(command, queuedMessage);
      const adapter = yield* providerAdapters
        .get(target.providerInstanceId)
        .pipe(mapDispatchError(command));
      const capabilities = yield* adapter.getCapabilities().pipe(mapDispatchError(command));
      yield* commandPolicy
        .decideSteeringExecution({
          commandId: command.commandId,
          threadId: command.threadId,
          providerInstanceId: target.providerInstanceId,
          capabilities,
        })
        .pipe(mapDispatchError(command));
      yield* emitEvent({
        type: "run.updated",
        ...scope,
        payload: { ...queuedRun, steerWhenReadyRunId: target.id },
      });
      return;
    }
    for (const event of queuedRunCancellationEvents(projection, queuedRun, now, command.threadId)) {
      yield* emitEvent(event);
    }

    yield* steerQueuedMessage({
      command,
      events,
      effects,
      projection,
      modelSelection,
      message: queuedMessage,
    });
  });

  const dispatchQueuedRunReorder = Effect.fn("Orchestrator.dispatchQueuedRunReorder")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-run.reorder" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const projection = yield* loadCommandProjection(
      projectionStore,
      command,
      ["runs", "messages"],
      {
        messageRoles: ["user"],
      },
    );
    const queuedRuns = queuedRunsInDeliveryOrder(projection);
    const moving = queuedRuns.find((run) => run.id === command.runId);
    if (moving === undefined) {
      return yield* reject(command, `Run ${command.runId} is not queued.`);
    }
    const movingMessage = projection.messages.find(
      (candidate) => candidate.id === moving.userMessageId,
    );
    if (
      movingMessage?.delegatedCompletion !== undefined ||
      movingMessage?.notification !== undefined
    ) {
      return yield* reject(command, "Automatic completion deliveries cannot be reordered.");
    }
    const automaticRuns = queuedRuns.filter((run) => isAutomaticCompletionRun(projection, run));
    if (
      command.beforeRunId !== null &&
      automaticRuns.some((run) => run.id === command.beforeRunId)
    ) {
      return yield* reject(
        command,
        "Queued messages cannot be reordered ahead of automatic completion delivery.",
      );
    }
    const reorderableRuns = queuedRuns.filter((run) => !isAutomaticCompletionRun(projection, run));
    const withoutMoving = reorderableRuns.filter((run) => run.id !== command.runId);
    const beforeIndex =
      command.beforeRunId === null
        ? withoutMoving.length
        : withoutMoving.findIndex((run) => run.id === command.beforeRunId);
    if (beforeIndex === -1) {
      return yield* reject(command, `Queue target ${command.beforeRunId} is not queued.`);
    }
    const reordered = [
      ...automaticRuns,
      ...withoutMoving.slice(0, beforeIndex),
      moving,
      ...withoutMoving.slice(beforeIndex),
    ];
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    for (const [index, run] of reordered.entries()) {
      const queuePosition = index + 1;
      if (run.queuePosition === queuePosition) continue;
      yield* emitEvent({
        type: "run.updated",
        ...runEventScope(command.threadId, run, now),
        payload: { ...run, queuePosition },
      });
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
      ["runs", "messages", "nodes", "attempts", "subagents", "turnItems"],
      // Cancelling reads the queued run's own message and root node, never a settled leaf.
      {
        turnItemTypes: [],
        messageRoles: ["user"],
        messageRunIds: [command.runId],
        omitSettledLeafNodes: true,
      },
    );
    const queuedRun = projection.runs.find((candidate) => candidate.id === command.runId);
    if (queuedRun === undefined || queuedRun.status !== "queued") {
      return yield* reject(command, `Run ${command.runId} is not queued.`);
    }
    const queuedMessage = projection.messages.find(
      (candidate) => candidate.id === queuedRun.userMessageId,
    );
    const now = yield* DateTime.now;
    if (queuedMessage?.delegatedCompletion !== undefined) {
      yield* disposeDelegatedCompletionCohort({
        command,
        events,
        projection,
        parentRunId: queuedMessage.delegatedCompletion.parentRunId,
        disposition: "disposed",
        now,
        cancelQueuedDelivery: false,
        ...(disposes === "wake"
          ? { interruptedWakeTaskIds: queuedMessage.delegatedCompletion.taskIds }
          : {}),
      });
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
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    if (command.text.trim().length === 0) {
      return yield* reject(
        command,
        `Queued run ${command.runId} cannot be edited to an empty message.`,
      );
    }
    const projection = yield* loadCommandProjection(
      projectionStore,
      command,
      ["runs", "messages", "turnItems"],
      {
        turnItemTypes: ["user_message"],
        messageRoles: ["user"],
      },
    );
    const queuedRun = projection.runs.find((candidate) => candidate.id === command.runId);
    if (queuedRun === undefined || queuedRun.status !== "queued") {
      return yield* reject(command, `Run ${command.runId} is not queued.`);
    }
    const queuedMessage = projection.messages.find(
      (candidate) => candidate.id === queuedRun.userMessageId,
    );
    if (queuedMessage === undefined) {
      return yield* reject(command, `Queued run ${queuedRun.id} has no user message.`);
    }
    if (
      queuedMessage.delegatedCompletion !== undefined ||
      queuedMessage.notification !== undefined
    ) {
      return yield* reject(command, "Automatic completion deliveries cannot be edited.");
    }
    // Keep persisted guest-attributed messages consistent with the text clients display.
    if (queuedMessage.context?.guest !== undefined) {
      return yield* reject(command, "A guest's message cannot be edited. Cancel it instead.");
    }
    const editProblem =
      queuedRun.outputSchema === undefined
        ? null
        : outputRequestProblem(queuedRun.outputSchema, {
            text: command.text,
            attachments: command.attachments ?? queuedMessage.attachments,
          });
    if (editProblem !== null) {
      return yield* reject(command, editProblem);
    }
    const queuedTurnItem = projection.turnItems.find(
      (candidate) => candidate.type === "user_message" && candidate.messageId === queuedMessage.id,
    );

    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    const scope = runEventScope(command.threadId, queuedRun, now);
    const edit = {
      text: command.text,
      ...(command.attachments === undefined ? {} : { attachments: command.attachments }),
      ...(command.context ? { context: command.context } : {}),
      updatedAt: now,
    };
    yield* emitEvent({
      type: "message.updated",
      ...scope,
      payload: { ...queuedMessage, ...edit },
    });
    if (queuedTurnItem !== undefined && queuedTurnItem.type === "user_message") {
      yield* emitEvent({
        type: "turn-item.updated",
        ...scope,
        payload: { ...queuedTurnItem, ...edit },
      });
    }
    // A command cannot steer, so an edit into one keeps it queued where it is.
    if (
      queuedRun.steerWhenReadyRunId !== undefined &&
      isSlashCommand({
        text: command.text,
        attachments: command.attachments ?? queuedMessage.attachments,
      })
    ) {
      const { steerWhenReadyRunId: _, ...queued } = queuedRun;
      yield* emitEvent({
        type: "run.updated",
        ...scope,
        payload: queued,
      });
    }
    // Thread deletion only cleans files the thread still references.
    const keptAttachmentIds = new Set(
      (command.attachments ?? queuedMessage.attachments).map((attachment) => attachment.id),
    );
    const droppedAttachmentIds = queuedMessage.attachments
      .map((attachment) => attachment.id)
      .filter((id) => !keptAttachmentIds.has(id));
    if (droppedAttachmentIds.length > 0) {
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:attachment.cleanup`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "attachment.cleanup",
            attachmentIds: droppedAttachmentIds,
            skipReferenced: true,
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    }
  });

  // The enclosing command dispatch owns this handler's span.
  const dispatchQueueResumeOrStart = Effect.fnUntraced(function* (
    command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "queued-run.start" | "queue.resume" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const projection = yield* loadCommandProjection(
      projectionStore,
      command,
      ["runs", "turnItems", "providerSessions", "messages"],
      { turnItemTypes: ["error"], messageRoles: ["user"] },
    );
    if (projection.thread.archivedAt !== null || projection.thread.deletedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is not active.`,
      });
    }
    const selectedRunId = command.type === "queued-run.start" ? command.runId : undefined;
    const selectedRun =
      selectedRunId === undefined
        ? undefined
        : projection.runs.find((run) => run.id === selectedRunId && run.status === "queued");
    if (selectedRunId !== undefined) {
      const selectedMessage = projection.messages.find(
        (message) => message.id === selectedRun?.userMessageId,
      );
      if (
        selectedRun === undefined ||
        selectedMessage === undefined ||
        selectedMessage.delegatedCompletion !== undefined ||
        selectedMessage.notification !== undefined ||
        projection.runs.some(isActiveRun)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "A queued user message can only be sent now while the thread is stopped.",
        });
      }
    }
    const nextRun = selectedRun ?? queuedRunsInDeliveryOrder(projection)[0];
    if (
      usageLimitHoldsQueue(
        projection,
        nextRun === undefined
          ? projection.thread.providerInstanceId
          : queuedRunModelSelection(projection, nextRun).instanceId,
      )
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Continue the limited thread before resuming its queue.",
      });
    }
    if (worktreeSetupPending(projection)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Retry worktree setup or choose a workspace before resuming the queue.",
      });
    }
    const now = yield* DateTime.now;
    const queued = projection.runs.filter((run) => run.status === "queued");
    for (const run of queued) {
      yield* emit(
        events,
        command,
      )({
        type: "run.updated",
        threadId: command.threadId,
        runId: run.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        // Starting one run releases the entire queue. Mark the run the user selected.
        ...(run.id === selectedRunId ? { queuedRunStartTarget: true as const } : {}),
        payload: { ...run, queueHeld: false },
      });
    }
    if (queued.length === 0) {
      yield* emit(
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        occurredAt: now,
        payload: projection.thread,
      });
    }
  });

  return {
    dispatchQueueResumeOrStart,
    dispatchQueuedMessagePromoteToSteer,
    dispatchQueuedRunReorder,
    dispatchQueuedRunCancel,
    dispatchRunOutputSubmit,
    dispatchQueuedRunEdit,
  };
}
