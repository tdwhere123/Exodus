import {
  isCompactionCommandMessage,
  parseGoalCommand,
  type ModelSelection,
  type ExecutionCommand,
  type ExecutionConversationMessage,
  type ExecutionRun,
  type ExecutionSubagent,
  type ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@exodus/contracts/content";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import { notificationTurnItem } from "@exodus/provider-core/server/notification";
import { expandAssistantCitationsForProvider } from "@exodus/shared/assistantCitations";
import { isSlashCommand } from "@exodus/shared/composerTrigger";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import type { PendingExecutionEffect } from "../../outbox/EffectOutbox.ts";
import { type CommandPolicyV2, isNativeMaintenanceCommand } from "../../policy/CommandPolicy.ts";
import type { ProviderSessionManagerV2 } from "../../sessions/ProviderSessionManager.ts";
import { emitCommandEvent, type nextTurnItemOrdinalForProjection } from "../router/context.ts";
import type { CommandDispatchContext } from "../../kernel/commandPlan.ts";
import {
  mapDispatchError,
  OrchestratorCommandRejectedError,
  OrchestratorDispatchError,
  type OrchestratorProjectionError,
} from "../../kernel/commandErrors.ts";
import { type SteeringMessageContent, steeringMessageRecords } from "./steeringEvents.ts";

type SteeringCommand = Extract<
  ExecutionCommand,
  { readonly type: "message.dispatch" | "queued-message.promote-to-steer" }
>;

interface SteerDispatchInput extends CommandDispatchContext, SteeringMessageContent {
  readonly command: SteeringCommand;
  readonly projection: Pick<
    ExecutionThreadProjection,
    | "runs"
    | "messages"
    | "providerSessions"
    | "providerThreads"
    | "providerTurns"
    | "subagents"
    | "attempts"
    | "nodes"
    | "thread"
    | "turnItems"
  >;
  readonly modelSelection: ModelSelection;
  readonly targetRunId: ExecutionRun["id"];
}

export const ensureSteeringMessage = Effect.fn("Orchestrator.ensureSteeringMessage")(function* (
  command: SteeringCommand,
  message: Pick<ExecutionConversationMessage, "text" | "attachments" | "context">,
) {
  if (
    expandAssistantCitationsForProvider(message.text).length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS
  ) {
    return yield* new OrchestratorCommandRejectedError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Message exceeds ${PROVIDER_SEND_TURN_MAX_INPUT_CHARS.toLocaleString("en-US")} characters after expanding quotes. Shorten it and try again.`,
    });
  }
  if (isNativeMaintenanceCommand(message)) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: isCompactionCommandMessage({
        role: "user",
        text: message.text,
        attachments: message.attachments,
      })
        ? "Context compaction must run as a separate turn. Queue it or wait for the active turn to finish."
        : "Signing out must run as a separate turn. Queue it or wait for the active turn to finish.",
    });
  }
  if (parseGoalCommand(message) !== null) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause:
        "Goal commands must run as a separate turn. Queue it or wait for the active turn to finish.",
    });
  }
});

type SteerDispatchDependencies = {
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly providerSessions: Pick<ProviderSessionManagerV2["Service"], "get">;
  readonly commandPolicy: Pick<CommandPolicyV2["Service"], "ensureNativeSteering">;
  readonly nextTurnItemOrdinal: (
    projection: Parameters<typeof nextTurnItemOrdinalForProjection>[1],
  ) => ReturnType<typeof nextTurnItemOrdinalForProjection>;
  readonly stopReachedRun: (
    command: SteeringCommand,
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<boolean, OrchestratorDispatchError>;
  readonly notificationTasks: (
    threadId: ThreadId,
    message: Pick<ExecutionConversationMessage, "delegatedCompletion">,
    loaded: ReadonlyArray<ExecutionSubagent>,
  ) => Effect.Effect<ReadonlyArray<ExecutionSubagent>, OrchestratorProjectionError>;
};

const resolveSteeringTarget = Effect.fnUntraced(function* (
  input: SteerDispatchInput,
  stopReachedRun: SteerDispatchDependencies["stopReachedRun"],
) {
  const targetRun = input.projection.runs.find((candidate) => candidate.id === input.targetRunId);
  if (targetRun === undefined) {
    return yield* new OrchestratorDispatchError({
      commandId: input.command.commandId,
      commandType: input.command.type,
      cause: `Target run ${input.targetRunId} was not found.`,
    });
  }
  yield* ensureSteeringMessage(input.command, input);
  if (isSlashCommand(input)) {
    return yield* new OrchestratorDispatchError({
      commandId: input.command.commandId,
      commandType: input.command.type,
      cause:
        "Commands must run as a separate turn. Queue it or wait for the active turn to finish.",
    });
  }
  const targetMessage = input.projection.messages.find(
    (message) => message.id === targetRun.userMessageId,
  );
  if (targetMessage !== undefined && isNativeMaintenanceCommand(targetMessage)) {
    return yield* new OrchestratorDispatchError({
      commandId: input.command.commandId,
      commandType: input.command.type,
      cause: isCompactionCommandMessage(targetMessage)
        ? "Wait for context compaction to finish before steering the thread."
        : "Wait for sign-out to finish before steering the thread.",
    });
  }
  const rootNodeId = targetRun.rootNodeId;
  if (rootNodeId === null) {
    return yield* new OrchestratorDispatchError({
      commandId: input.command.commandId,
      commandType: input.command.type,
      cause: `Target run ${targetRun.id} has no root node.`,
    });
  }
  if (targetRun.status !== "running") {
    return yield* new OrchestratorDispatchError({
      commandId: input.command.commandId,
      commandType: input.command.type,
      cause: `Target run ${targetRun.id} is ${targetRun.status} and cannot be steered.`,
    });
  }
  // The run reads as running until its provider stops, but a steer accepted
  // after Stop never reaches the agent.
  if (yield* stopReachedRun(input.command, input.command.threadId, targetRun.id)) {
    return yield* new OrchestratorDispatchError({
      commandId: input.command.commandId,
      commandType: input.command.type,
      cause: `Target run ${targetRun.id} is stopping and cannot be steered.`,
    });
  }

  return { targetRun, rootNodeId };
});

const dispatchSteerIntoRun = Effect.fn("Orchestrator.dispatchSteerIntoRun")(function* (
  dependencies: SteerDispatchDependencies,
  input: SteerDispatchInput,
) {
  const {
    idAllocator,
    providerSessions,
    commandPolicy,
    nextTurnItemOrdinal,
    stopReachedRun,
    notificationTasks,
  } = dependencies;

  const { targetRun, rootNodeId } = yield* resolveSteeringTarget(input, stopReachedRun);
  const providerThread = input.projection.providerThreads.find(
    (candidate) => candidate.id === targetRun.providerThreadId,
  );
  if (providerThread === undefined || providerThread.providerSessionId === null) {
    return yield* new OrchestratorDispatchError({
      commandId: input.command.commandId,
      commandType: input.command.type,
      cause: `Provider thread ${targetRun.providerThreadId} has no active provider session for steering.`,
    });
  }
  const providerSessionId = providerThread.providerSessionId;
  const providerTurn = input.projection.providerTurns.find(
    (candidate) =>
      candidate.runAttemptId === targetRun.activeAttemptId && candidate.status === "running",
  );
  if (providerTurn === undefined) {
    return yield* new OrchestratorDispatchError({
      commandId: input.command.commandId,
      commandType: input.command.type,
      cause: `No running provider turn found for active run ${targetRun.id}.`,
    });
  }
  const sessionOption = yield* providerSessions
    .get(providerSessionId)
    .pipe(mapDispatchError(input.command));
  if (Option.isNone(sessionOption)) {
    return yield* new OrchestratorDispatchError({
      commandId: input.command.commandId,
      commandType: input.command.type,
      cause: `Provider session ${providerThread.providerSessionId} is not active.`,
    });
  }

  const session = sessionOption.value;
  const now = yield* DateTime.now;
  const emitEvent = emitCommandEvent(idAllocator, input.events, input.command);
  yield* mapDispatchError(input.command)(
    commandPolicy.ensureNativeSteering({
      commandId: input.command.commandId,
      threadId: input.command.threadId,
      providerInstanceId: targetRun.providerInstanceId,
      capabilities: session.providerSession.capabilities,
      hasAttachments: input.attachments.length > 0,
    }),
  );

  const { message, turnItem } = steeringMessageRecords(input, {
    runId: targetRun.id,
    nodeId: rootNodeId,
    providerTurnId: providerTurn.id,
    providerThreadId: providerThread.id,
    now,
    turnItemId: idAllocator.derive.userTurnItem({ messageId: input.messageId }),
    ordinal: yield* nextTurnItemOrdinal(input.projection),
  });
  yield* emitEvent({
    type: "message.updated",
    threadId: input.command.threadId,
    runId: targetRun.id,
    nodeId: rootNodeId,
    providerInstanceId: targetRun.providerInstanceId,
    occurredAt: now,
    payload: message,
  });
  yield* emitEvent({
    type: "turn-item.updated",
    threadId: input.command.threadId,
    runId: targetRun.id,
    nodeId: rootNodeId,
    providerInstanceId: targetRun.providerInstanceId,
    occurredAt: now,
    payload: notificationTurnItem(
      turnItem,
      message,
      yield* notificationTasks(input.command.threadId, message, input.projection.subagents),
    ),
  });
  yield* Ref.update(input.effects, (existing) => [
    ...existing,
    {
      id: `effect:${input.command.commandId}:provider-turn.steer:${providerTurn.id}`,
      commandId: input.command.commandId,
      threadId: input.command.threadId,
      request: {
        type: "provider-turn.steer",
        providerSessionId,
        providerThreadId: providerThread.id,
        providerTurnId: providerTurn.id,
        messageId: input.messageId,
      },
    } satisfies PendingExecutionEffect,
  ]);
});

export function buildSteerDispatchInput(input: {
  readonly command: MessageDispatchCommand;
  readonly events: CommandDispatchContext["events"];
  readonly effects: CommandDispatchContext["effects"];
  readonly projection: ExecutionThreadProjection;
  readonly modelSelection: ModelSelection;
  readonly targetRunId: RunId;
  readonly delegatedCompletion: Parameters<
    ReturnType<typeof makeSteerDispatch>
  >[0]["delegatedCompletion"];
  readonly notification: MessageDispatchCommand["notification"];
  readonly dispatchText: string;
}): Parameters<ReturnType<typeof makeSteerDispatch>>[0] {
  const {
    command,
    events,
    effects,
    projection,
    modelSelection,
    targetRunId,
    delegatedCompletion,
    notification,
    dispatchText,
  } = input;
  return {
    command,
    events,
    effects,
    projection,
    modelSelection:
      delegatedCompletion === undefined && notification === undefined
        ? modelSelection
        : (projection.runs.find((run) => run.id === targetRunId)?.modelSelection ?? modelSelection),
    delegatedCompletion,
    ...(notification === undefined ? {} : { notification }),
    targetRunId,
    messageId: command.messageId,
    text: dispatchText,
    ...(command.context ? { context: command.context } : {}),
    attachments: command.attachments,
    createdBy: command.createdBy,
    creationSource: command.creationSource,
    ...(command.scheduledTaskId === undefined ? {} : { scheduledTaskId: command.scheduledTaskId }),
    ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
    ...(command.linkedSender === undefined ? {} : { linkedSender: command.linkedSender }),
    ...(command.idleCompaction === undefined ? {} : { idleCompaction: command.idleCompaction }),
  };
}

export function makeSteerDispatch(dependencies: SteerDispatchDependencies) {
  return (input: SteerDispatchInput) => dispatchSteerIntoRun(dependencies, input);
}
