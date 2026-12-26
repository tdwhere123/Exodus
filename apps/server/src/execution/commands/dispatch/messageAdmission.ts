import {
  latestExecutedRun,
  isRetryableProviderFailure,
  latestRootProviderFailure,
  runRanAfter,
  usageLimitBlockedRun,
} from "@exodus/shared/executionThreadError";
import {
  parseGoalCommand,
  type ExecutionConversationMessage,
  type ExecutionRun,
  type ExecutionSubagent,
  type ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import type {
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { outputRequestProblem } from "../../policy/messages/runOutput.ts";
import { isSlashCommand } from "@exodus/shared/composerTrigger";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
  type CommandPolicyV2,
  goalCommandStopsActiveRun,
  isNativeMaintenanceCommand,
} from "../../policy/CommandPolicy.ts";
import {
  cancelledBeforeStart,
  continuationFailedBeforePrompt,
  isRestartContinuationSource,
} from "../../policy/messages/RestartBackgroundNote.ts";
import { isUndeliveredMailboxSteer } from "../../policy/NotificationMailbox.ts";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import {
  threadShellFromProjection,
  type ProjectionStoreV2,
  type ProjectionRecordFilter,
} from "../../projection/ProjectionStore.ts";
import type { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import type { ProviderSessionManagerV2 } from "../../sessions/ProviderSessionManager.ts";
import { emitCommandEvent } from "../router/context.ts";
import type { CommandDispatchContext } from "../../kernel/commandPlan.ts";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  type OrchestratorProjectionError,
} from "../../kernel/commandErrors.ts";
import {
  type MessageDispatchCommand,
  resolveInitialMessageDispatchMode,
} from "./messageDispatchPlanning.ts";
import { ReturnUnreadSteer } from "../../binding/executionDispatch.ts";
import { OriginNoticeAdmission } from "../../kernel/BindingExecution.ts";
import { isServerDelegatedWake } from "../../binding/systemWakeSnapshot.ts";
import { DispatchExecutionSnapshot } from "../../binding/executionSnapshots.ts";
import { completionCohortsForMessage } from "../delegation/completionCohort.ts";
import {
  buildSteerDispatchInput,
  ensureSteeringMessage,
  type makeSteerDispatch,
} from "./steerDispatch.ts";

import type { makeQueuedRunStart } from "../queue/queuedRunStart.ts";

// A run that continues one cut short still owes that run's result.
function resolveDispatchOutputSchema(
  command: MessageDispatchCommand,
  runs: ExecutionThreadProjection["runs"],
) {
  const continuedRunId =
    command.restartContinuationOfRunId ??
    command.usageLimitContinuationOfRunId ??
    command.manualContinuationOfRunId;
  return (
    command.outputSchema ??
    (continuedRunId === undefined
      ? undefined
      : runs.find((run) => run.id === continuedRunId)?.outputSchema)
  );
}

function activeTurnRecords(
  projection: Pick<
    ExecutionThreadProjection,
    "runs" | "providerThreads" | "providerTurns" | "messages"
  >,
) {
  const active = projection.runs.find((run) => run.status === "running");
  const providerThread = projection.providerThreads.find(
    (row) => row.id === active?.providerThreadId,
  );
  const activeTurn = projection.providerTurns.find(
    (turn) => turn.runAttemptId === active?.activeAttemptId && turn.status === "running",
  );
  const activeMessage = projection.messages.find((message) => message.id === active?.userMessageId);
  return { active, providerThread, activeTurn, activeMessage };
}

type MessageAdmissionDependencies = {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getMessagesById">;
  readonly providerAdapters: Pick<ProviderAdapterRegistryV2["Service"], "get">;
  readonly providerSessions: Pick<ProviderSessionManagerV2["Service"], "get">;
  readonly commandPolicy: Pick<CommandPolicyV2["Service"], "ensureNativeSteering">;
  readonly dispatchSteerIntoRun: ReturnType<typeof makeSteerDispatch>;
  readonly goalDriverFor: (
    command: MessageDispatchCommand,
    providerInstanceId: ProviderInstanceId,
  ) => Effect.Effect<ProviderDriverKind | undefined, OrchestratorDispatchError>;
  readonly isLiveRun: (run: ExecutionRun) => boolean;
  readonly isStaleQuestionWake: ReturnType<typeof makeQueuedRunStart>["isStaleQuestionWake"];
  readonly stopReachedRun: (
    command: MessageDispatchCommand,
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<boolean, OrchestratorDispatchError>;
  readonly getProjectionWithPendingEvents: (
    threadId: ThreadId,
    events: CommandDispatchContext["events"],
    recent?: ProjectionRecordFilter["sinceLastCompaction"],
  ) => Effect.Effect<ExecutionThreadProjection, OrchestratorProjectionError>;
  readonly delegatedCompletionWakeDetail: (
    taskIds: NonNullable<ExecutionConversationMessage["delegatedCompletion"]>["taskIds"],
    subagents: ReadonlyArray<ExecutionSubagent>,
  ) => string;
};

const emit = (
  idAllocator: MessageAdmissionDependencies["idAllocator"],
  events: CommandDispatchContext["events"],
  command: MessageDispatchCommand,
) => emitCommandEvent(idAllocator, events, command);

const checkAutomaticContinuations = Effect.fnUntraced(function* (
  command: MessageDispatchCommand,
  events: CommandDispatchContext["events"],
  idAllocator: MessageAdmissionDependencies["idAllocator"],
  stopReachedRun: MessageAdmissionDependencies["stopReachedRun"],
  projection: ExecutionThreadProjection,
) {
  if (command.usageLimitContinuationOfRunId !== undefined) {
    const run = usageLimitBlockedRun(projection.runs, projection.turnItems, null);
    const failure = latestRootProviderFailure(run, projection.turnItems);
    const recovery = projection.thread.limitRecovery;
    const now = yield* DateTime.now;
    if (
      run?.id !== command.usageLimitContinuationOfRunId ||
      failure?.class !== "usage_limit" ||
      threadShellFromProjection(projection).lastErrorClass !== "usage_limit" ||
      !recovery?.autoResume ||
      recovery.requestId !== command.usageLimitRecoveryRequestId ||
      recovery.runId !== run.id ||
      recovery.resetAt !== failure.resetAt ||
      Date.parse(recovery.resetAt) > DateTime.toEpochMillis(now) ||
      projection.thread.archivedAt !== null ||
      projection.thread.deletedAt !== null ||
      projection.thread.settledOverride === "settled" ||
      projection.thread.providerInstanceId !== run.providerInstanceId ||
      projection.runtimeRequests.some((request) => request.status === "pending") ||
      (projection.thread.snoozedUntil != null &&
        DateTime.toEpochMillis(projection.thread.snoozedUntil) > DateTime.toEpochMillis(now))
    ) {
      yield* emit(
        idAllocator,
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        occurredAt: now,
        payload: {
          ...projection.thread,
          ...(recovery?.autoResume &&
          recovery.requestId === command.usageLimitRecoveryRequestId &&
          recovery.runId === command.usageLimitContinuationOfRunId &&
          projection.thread.snoozedUntil != null &&
          DateTime.toEpochMillis(projection.thread.snoozedUntil) > DateTime.toEpochMillis(now)
            ? { limitRecovery: { ...recovery, requestId: command.commandId } }
            : {}),
        },
      });
      return;
    }
  }

  if (command.restartContinuationOfRunId !== undefined) {
    const source = projection.runs.find((run) => run.id === command.restartContinuationOfRunId);
    if (
      !source ||
      !(
        isRestartContinuationSource(source, projection.providerTurns) ||
        continuationFailedBeforePrompt(source, projection.providerTurns)
      ) ||
      projection.thread.archivedAt !== null ||
      projection.thread.deletedAt !== null ||
      projection.thread.providerInstanceId !== source.providerInstanceId ||
      projection.runs.some(
        (run) =>
          run.id !== source.id &&
          run.status !== "queued" &&
          !cancelledBeforeStart(run) &&
          runRanAfter(run, source),
      ) ||
      (yield* stopReachedRun(command, command.threadId, source.id))
    ) {
      // Preserve the current row so stale automatic deliveries receive an
      // accepted receipt without changing work or repeatedly retrying.
      yield* emit(
        idAllocator,
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        occurredAt: yield* DateTime.now,
        payload: projection.thread,
      });
      return;
    }
  }

  // Previously queued maintenance commands can still be replayed from a receipt.
  if (command.idleCompaction === "beforeCacheExpires") {
    yield* emit(
      idAllocator,
      events,
      command,
    )({
      type: "thread.metadata-updated",
      threadId: command.threadId,
      occurredAt: yield* DateTime.now,
      payload: projection.thread,
    });
    return;
  }

  return projection;
});

const loadMessageProjection = Effect.fnUntraced(function* (
  dependencies: MessageAdmissionDependencies,
  command: MessageDispatchCommand,
  events: CommandDispatchContext["events"],
) {
  const { idAllocator, isStaleQuestionWake, stopReachedRun, getProjectionWithPendingEvents } =
    dependencies;

  let projection = yield* getProjectionWithPendingEvents(command.threadId, events, {
    keepRunIds: [
      command.manualContinuationOfRunId,
      command.restartContinuationOfRunId,
      command.usageLimitContinuationOfRunId,
      command.steerFollowUpOfRunId,
      ...(command.dispatchMode.type === "steer_active" ||
      command.dispatchMode.type === "restart_active"
        ? [command.dispatchMode.targetRunId]
        : []),
    ].flatMap((runId) => (runId === undefined ? [] : [runId])),
    keepMessageId: command.messageId,
  });
  if (command.steerFollowUpOfRunId !== undefined) {
    const source = projection.runs.find((run) => run.id === command.steerFollowUpOfRunId);
    if (
      source === undefined ||
      command.dispatchMode.type !== "queue_after_active" ||
      !projection.messages.some(
        (message) => message.id === command.messageId && message.runId === source.id,
      ) ||
      projection.thread.archivedAt !== null ||
      projection.thread.deletedAt !== null ||
      ((yield* ReturnUnreadSteer)?.interruptCommandId === undefined &&
        (yield* stopReachedRun(command, command.threadId, source.id)))
    ) {
      yield* emit(
        idAllocator,
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        occurredAt: yield* DateTime.now,
        payload: projection.thread,
      });
      return;
    }
  }
  if (yield* isStaleQuestionWake(projection, command.messageId, command.notification)) {
    yield* emit(
      idAllocator,
      events,
      command,
    )({
      type: "thread.metadata-updated",
      threadId: command.threadId,
      occurredAt: yield* DateTime.now,
      payload: projection.thread,
    });
    return;
  }
  const activeProviderInstanceId = projection.providerThreads.find(
    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
  )?.providerInstanceId;
  // Another provider is handed what ran since it last saw the thread, which can be older than
  // the compaction, so a provider switch reads the whole history.
  if (
    activeProviderInstanceId !== undefined &&
    activeProviderInstanceId !==
      (command.modelSelection ?? projection.thread.modelSelection).instanceId
  ) {
    projection = yield* getProjectionWithPendingEvents(command.threadId, events);
  }
  if (command.manualContinuationOfRunId !== undefined) {
    const source = projection.runs.find((run) => run.id === command.manualContinuationOfRunId);
    const failure = latestRootProviderFailure(source ?? null, projection.turnItems);
    if (
      command.dispatchMode.type !== "start_immediately" ||
      source === undefined ||
      (source.status !== "interrupted" &&
        !(source.status === "failed" && isRetryableProviderFailure(failure))) ||
      latestExecutedRun(projection.runs)?.id !== source.id ||
      projection.thread.archivedAt !== null ||
      projection.thread.deletedAt !== null ||
      projection.runtimeRequests.some((request) => request.status === "pending")
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "This thread can no longer be resumed from that run.",
      });
    }
  }
  return yield* checkAutomaticContinuations(
    command,
    events,
    idAllocator,
    stopReachedRun,
    projection,
  );
});

const resolveMessageDispatchMode = Effect.fnUntraced(function* (
  command: MessageDispatchCommand,
  projection: ExecutionThreadProjection,
  projectionStore: MessageAdmissionDependencies["projectionStore"],
  goalDriverFor: MessageAdmissionDependencies["goalDriverFor"],
  stopReachedRun: MessageAdmissionDependencies["stopReachedRun"],
) {
  const modelSelection = command.modelSelection ?? projection.thread.modelSelection;
  // Native goal commands must not steer an existing turn.
  const parsedGoalCommand = parseGoalCommand(command);
  const goalCommand =
    parsedGoalCommand === null ||
    (yield* goalDriverFor(command, modelSelection.instanceId)) === undefined
      ? null
      : parsedGoalCommand;
  let dispatchMode = resolveInitialMessageDispatchMode(projection, command, goalCommand !== null);
  // An automatic send waits behind a stopping run. An explicit steer fails.
  if (
    command.deliveryIntent === "auto" &&
    (dispatchMode.type === "steer_active" || dispatchMode.type === "restart_active") &&
    (yield* stopReachedRun(command, command.threadId, dispatchMode.targetRunId))
  ) {
    dispatchMode = { type: "queue_after_active" };
  }
  // An agent's automatic send must not overtake an earlier agent message still queued
  // (e.g. behind /compact), or the agent receives them out of send order.
  if (
    command.deliveryIntent === "auto" &&
    command.createdBy === "agent" &&
    (dispatchMode.type === "steer_active" || dispatchMode.type === "restart_active")
  ) {
    const queuedRuns = projection.runs.filter(
      (run) => run.status === "queued" && run.queueHeld !== true,
    );
    if (queuedRuns.length > 0) {
      const queuedMessages = yield* projectionStore
        .getMessagesById(
          command.threadId,
          queuedRuns.map((run) => run.userMessageId),
        )
        .pipe(mapDispatchError(command));
      if ([...queuedMessages.values()].some((message) => message.createdBy === "agent")) {
        dispatchMode = { type: "queue_after_active" };
      }
    }
  }
  // An explicit restart that Stop reached has only its start left, so it
  // queues behind the stopping run like any other start.
  if (
    dispatchMode.type === "restart_active" &&
    (yield* stopReachedRun(command, command.threadId, dispatchMode.targetRunId))
  ) {
    dispatchMode = { type: "start_immediately" };
  }

  return { modelSelection, goalCommand, dispatchMode };
});

const admitGoalAndCompletion = Effect.fnUntraced(function* (
  command: MessageDispatchCommand,
  projection: ExecutionThreadProjection,
  isLiveRun: MessageAdmissionDependencies["isLiveRun"],
  stopReachedRun: MessageAdmissionDependencies["stopReachedRun"],
  goalCommand: ReturnType<typeof parseGoalCommand>,
  dispatchMode: ReturnType<typeof resolveInitialMessageDispatchMode>,
) {
  let queuedRunStop: { readonly runId: RunId; readonly reason: string } | undefined;
  if (goalCommand !== null) {
    // A goal command never joins a running turn. One that starts or ends goal
    // work stops the run and goes first in the queue; the rest wait. A send
    // that asked to be queued (no delivery intent) only queues, and a run
    // that is only finishing or running background work is never stopped.
    const resolvedMode = dispatchMode;
    const target =
      resolvedMode.type === "steer_active" || resolvedMode.type === "restart_active"
        ? projection.runs.find((run) => run.id === resolvedMode.targetRunId)
        : resolvedMode.type === "queue_after_active" && command.deliveryIntent !== undefined
          ? projection.runs.findLast(isLiveRun)
          : undefined;
    if (target !== undefined) {
      const goal = projection.providerThreads.find(
        (candidate) => candidate.id === target.providerThreadId,
      )?.goal;
      const targetMessage = projection.messages.find(
        (message) => message.id === target.userMessageId,
      );
      if (
        isLiveRun(target) &&
        goalCommandStopsActiveRun(goalCommand, goal?.status ?? null) &&
        (targetMessage === undefined || !isNativeMaintenanceCommand(targetMessage)) &&
        !(yield* stopReachedRun(command, command.threadId, target.id))
      ) {
        queuedRunStop = { runId: target.id, reason: "Stopped to apply /goal" };
      }
      dispatchMode = { type: "queue_after_active" };
    }
  }
  if (
    command.notification !== undefined &&
    (command.createdBy !== "agent" ||
      (command.creationSource !== "server" && command.creationSource !== "provider") ||
      (dispatchMode.type !== "queue_after_active" &&
        !(
          command.restartContinuationOfRunId !== undefined &&
          dispatchMode.type === "start_immediately"
        )))
  ) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: "Notifications must be server- or provider-created queued messages.",
    });
  }
  let delegatedCompletion: ExecutionConversationMessage["delegatedCompletion"] | undefined;
  if (command.delegatedCompletion !== undefined) {
    const requestedCompletion = command.delegatedCompletion;
    if (
      command.createdBy !== "agent" ||
      command.creationSource !== "server" ||
      dispatchMode.type !== "queue_after_active"
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Delegated completion delivery must be a server-created queued message.",
      });
    }
    const parentRun = projection.runs.find(
      (candidate) => candidate.id === requestedCompletion.parentRunId,
    );
    const delivery = parentRun?.delegatedCompletion?.delivery;
    if (
      parentRun?.delegatedCompletion?.disposition !== "open" ||
      delivery === null ||
      delivery === undefined ||
      delivery.generation !== requestedCompletion.generation ||
      delivery.messageId !== command.messageId ||
      (projection.messages.some((candidate) => candidate.id === command.messageId) &&
        !isUndeliveredMailboxSteer(projection, command.messageId))
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Delegated completion delivery is no longer dispatchable.",
      });
    }
    delegatedCompletion = {
      parentRunId: requestedCompletion.parentRunId,
      generation: delivery.generation,
      taskIds: [
        ...new Set(
          completionCohortsForMessage(projection.runs, command.messageId).flatMap(
            (owner) => owner.delivery.taskIds,
          ),
        ),
      ],
    };
  }

  return { queuedRunStop, delegatedCompletion, dispatchMode };
});

const resolveNoticeSteering = Effect.fnUntraced(function* (
  command: MessageDispatchCommand,
  projection: ExecutionThreadProjection,
  providerSessions: MessageAdmissionDependencies["providerSessions"],
  stopReachedRun: MessageAdmissionDependencies["stopReachedRun"],
  dispatchMode: ReturnType<typeof resolveInitialMessageDispatchMode>,
  freshContext: boolean,
  delegatedCompletion: ExecutionConversationMessage["delegatedCompletion"] | undefined,
  queuedRunStop: { readonly runId: RunId; readonly reason: string } | undefined,
) {
  // Only an explicit restart can request Stop and put a new message first in the queue.
  if (dispatchMode.type === "restart_active") {
    yield* ensureSteeringMessage(command, command);
    const { active: target, providerThread, activeMessage } = activeTurnRecords(projection);
    const turns = projection.providerSessions.find(
      (session) => session.id === providerThread?.providerSessionId,
    )?.capabilities.turns;
    if (
      target?.id === dispatchMode.targetRunId &&
      turns?.supportsInterrupt &&
      turns.supportsQueuedMessages &&
      (activeMessage === undefined || !isNativeMaintenanceCommand(activeMessage))
    ) {
      queuedRunStop = {
        runId: target.id,
        reason: "Stopped to send a new message",
      };
      dispatchMode = { type: "queue_after_active" };
    } else {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Restart requires stopping the active turn and queueing the new message.",
      });
    }
  }
  // Steer mailbox deliveries, delegated task questions, and command notices
  // into an active goal under the thread lock: queued behind a long turn or a
  // goal run, they are never seen. Never interrupt/restart a turn for one.
  const noticeKind = command.notification?.source.kind;
  const commandNotice = noticeKind === "command" && command.creationSource === "server";
  const fifoWake =
    (isServerDelegatedWake(command) || (yield* OriginNoticeAdmission) !== undefined) &&
    (projection.thread.queuePause?.hold != null ||
      (yield* DispatchExecutionSnapshot) !== undefined);
  if (
    !fifoWake &&
    !freshContext &&
    // Steering refuses a command, so a notice that reads like one stays queued.
    !isSlashCommand(command) &&
    (delegatedCompletion !== undefined
      ? delegatedCompletion.taskIds.every(
          (id) => projection.subagents.find((task) => task.id === id)?.completionWake === "always",
        )
      : noticeKind === "delegated_task" || commandNotice)
  ) {
    const { active, providerThread, activeTurn, activeMessage } = activeTurnRecords(projection);
    if (
      active !== undefined &&
      activeTurn !== undefined &&
      providerThread?.providerSessionId != null &&
      (!commandNotice || providerThread.goal?.status === "active") &&
      (activeMessage === undefined || !isNativeMaintenanceCommand(activeMessage))
    ) {
      const session = yield* providerSessions
        .get(providerThread.providerSessionId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (
        Option.isSome(session) &&
        session.value.providerSession.capabilities.turns.supportsActiveSteering &&
        session.value.providerSession.capabilities.turns.activeSteeringInterruptsTools !== true &&
        !(yield* stopReachedRun(command, command.threadId, active.id))
      ) {
        dispatchMode = { type: "steer_active", targetRunId: active.id };
      }
    }
  }

  return { dispatchMode, queuedRunStop };
});

const prepareDeferredSteering = Effect.fnUntraced(function* (
  command: MessageDispatchCommand,
  projection: ExecutionThreadProjection,
  providerAdapters: MessageAdmissionDependencies["providerAdapters"],
  commandPolicy: MessageAdmissionDependencies["commandPolicy"],
  stopReachedRun: MessageAdmissionDependencies["stopReachedRun"],
  dispatchMode: Effect.Success<ReturnType<typeof resolveNoticeSteering>>["dispatchMode"],
) {
  let steerWhenReadyRunId: RunId | undefined;
  if (dispatchMode.type === "steer_active") {
    const targetRunId = dispatchMode.targetRunId;
    const target = projection.runs.find((run) => run.id === targetRunId);
    if (
      (target?.status === "preparing" ||
        target?.status === "starting" ||
        (target?.status === "running" &&
          !projection.providerTurns.some(
            (turn) => turn.runAttemptId === target.activeAttemptId && turn.status === "running",
          ))) &&
      !(yield* stopReachedRun(command, command.threadId, target.id))
    ) {
      const adapter = yield* providerAdapters
        .get(target.providerInstanceId)
        .pipe(mapDispatchError(command));
      const capabilities = yield* adapter.getCapabilities().pipe(mapDispatchError(command));
      yield* commandPolicy
        .ensureNativeSteering({
          commandId: command.commandId,
          threadId: command.threadId,
          providerInstanceId: target.providerInstanceId,
          capabilities,
          hasAttachments: command.attachments.length > 0,
        })
        .pipe(mapDispatchError(command));
      yield* ensureSteeringMessage(command, command);
      steerWhenReadyRunId = target.id;
      dispatchMode = { type: "queue_after_active" };
    }
  }

  return { steerWhenReadyRunId, dispatchMode };
});

function resolveDispatchNotificationAndText(
  command: MessageDispatchCommand,
  projection: ExecutionThreadProjection,
  delegatedCompletion: Parameters<
    MessageAdmissionDependencies["dispatchSteerIntoRun"]
  >[0]["delegatedCompletion"],
  delegatedCompletionWakeDetail: MessageAdmissionDependencies["delegatedCompletionWakeDetail"],
) {
  const notification =
    command.manualContinuationOfRunId === undefined
      ? command.notification
      : {
          source: { kind: "system" as const },
          outcome: "updated" as const,
          summary: "Resumed thread",
        };
  const dispatchText =
    command.manualContinuationOfRunId !== undefined
      ? ""
      : delegatedCompletion === undefined
        ? command.text
        : delegatedCompletionWakeDetail(delegatedCompletion.taskIds, projection.subagents);
  return { notification, dispatchText };
}

const admitMessage = Effect.fnUntraced(function* (
  dependencies: MessageAdmissionDependencies,
  command: MessageDispatchCommand,
  { events, effects }: CommandDispatchContext,
  projection: ExecutionThreadProjection,
) {
  const {
    projectionStore,
    providerAdapters,
    providerSessions,
    commandPolicy,
    dispatchSteerIntoRun,
    goalDriverFor,
    isLiveRun,
    stopReachedRun,
    delegatedCompletionWakeDetail,
  } = dependencies;

  const resolvedDispatch = yield* resolveMessageDispatchMode(
    command,
    projection,
    projectionStore,
    goalDriverFor,
    stopReachedRun,
  );
  const { modelSelection, goalCommand } = resolvedDispatch;
  let dispatchMode: ReturnType<typeof resolveInitialMessageDispatchMode> =
    resolvedDispatch.dispatchMode;
  const freshContext = command.freshContext === true;
  // A result is asked of one whole turn, so a send that declares one never joins a running turn.
  const outputSchema = resolveDispatchOutputSchema(command, projection.runs);
  const schemaProblem =
    command.outputSchema === undefined ? null : outputRequestProblem(command.outputSchema, command);
  if (schemaProblem !== null) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: schemaProblem,
    });
  }
  const output = outputSchema === undefined ? {} : { outputSchema };
  if (
    (freshContext || command.outputSchema !== undefined) &&
    (dispatchMode.type === "steer_active" || dispatchMode.type === "restart_active")
  ) {
    dispatchMode = { type: "queue_after_active" };
  }
  const goalAndCompletion = yield* admitGoalAndCompletion(
    command,
    projection,
    isLiveRun,
    stopReachedRun,
    goalCommand,
    dispatchMode,
  );
  const { delegatedCompletion } = goalAndCompletion;
  let { queuedRunStop } = goalAndCompletion;
  dispatchMode = goalAndCompletion.dispatchMode;
  const noticeSteering = yield* resolveNoticeSteering(
    command,
    projection,
    providerSessions,
    stopReachedRun,
    dispatchMode,
    freshContext,
    delegatedCompletion,
    queuedRunStop,
  );
  dispatchMode = noticeSteering.dispatchMode;
  queuedRunStop = noticeSteering.queuedRunStop;
  const { notification, dispatchText } = resolveDispatchNotificationAndText(
    command,
    projection,
    delegatedCompletion,
    delegatedCompletionWakeDetail,
  );
  const deferredSteering = yield* prepareDeferredSteering(
    command,
    projection,
    providerAdapters,
    commandPolicy,
    stopReachedRun,
    dispatchMode,
  );
  const { steerWhenReadyRunId } = deferredSteering;
  dispatchMode = deferredSteering.dispatchMode;
  if (dispatchMode.type === "steer_active") {
    yield* dispatchSteerIntoRun(
      buildSteerDispatchInput({
        command,
        events,
        effects,
        projection,
        modelSelection,
        targetRunId: dispatchMode.targetRunId,
        delegatedCompletion,
        notification,
        dispatchText,
      }),
    );
    return;
  }

  return {
    modelSelection,
    dispatchMode,
    freshContext,
    output,
    queuedRunStop,
    delegatedCompletion,
    notification,
    dispatchText,
    steerWhenReadyRunId,
  };
});

export function makeMessageAdmission(dependencies: MessageAdmissionDependencies) {
  // Both phases run inside the message dispatch span.
  return {
    loadMessageProjection: (
      command: MessageDispatchCommand,
      events: CommandDispatchContext["events"],
    ) => loadMessageProjection(dependencies, command, events),
    admitMessage: (
      command: MessageDispatchCommand,
      context: CommandDispatchContext,
      projection: ExecutionThreadProjection,
    ) => admitMessage(dependencies, command, context, projection),
  };
}

export type AdmittedMessage = NonNullable<
  Effect.Success<ReturnType<ReturnType<typeof makeMessageAdmission>["admitMessage"]>>
>;
