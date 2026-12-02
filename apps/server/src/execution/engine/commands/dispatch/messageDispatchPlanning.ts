import {
  followsCurrentConversation,
  queueTailModelSelection,
} from "../../policy/QueuedRunOrder.ts";
import {
  latestProviderTurnForAttempt,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { RunId } from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";

import {
  isActiveRun,
  resolveMessageDispatch,
  resolveMessageDispatchIntent,
} from "../../policy/CommandPolicy.ts";
import { isBufferedProviderNotification } from "../../policy/NotificationMailbox.ts";
import {
  bindingQueueBarrier,
  limitingProviderRun,
  queuedRunCandidates,
  unresolvedWorktreeRun,
} from "../../policy/QueuedRunExecutability.ts";

export type MessageDispatchCommand = Extract<
  OrchestrationV2Command,
  { readonly type: "message.dispatch" }
>;

export function isManualContinuationCurrent(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts">,
  sourceRunId: RunId,
): boolean {
  const source = projection.runs.find((run) => run.id === sourceRunId);
  const latestAttempt = projection.attempts
    .filter((attempt) => attempt.runId === source?.id)
    .reduce<OrchestrationV2RunAttempt | undefined>(
      (latest, attempt) =>
        latest === undefined || attempt.attemptOrdinal > latest.attemptOrdinal ? attempt : latest,
      undefined,
    );
  return latestAttempt !== undefined && latestAttempt.id === source?.activeAttemptId;
}

export function resolveInitialMessageDispatchMode(
  projection: OrchestrationV2ThreadProjection,
  command: MessageDispatchCommand,
  nativeGoal: boolean,
): MessageDispatchCommand["dispatchMode"] {
  // A goal command keeps the run it was sent at; the goal handling below queues it.
  let dispatchMode = nativeGoal
    ? resolveMessageDispatchIntent(
        projection,
        command.dispatchMode,
        command.deliveryIntent,
        command.modelSelection?.instanceId,
      )
    : resolveMessageDispatch(projection, command);
  if (dispatchMode.type === "steer_active" || dispatchMode.type === "restart_active") {
    const targetRunId = dispatchMode.targetRunId;
    const target = projection.runs.find((run) => run.id === targetRunId);
    const turn = latestProviderTurnForAttempt(
      projection.providerTurns.filter((candidate) => candidate.nodeId === target?.rootNodeId),
      target?.activeAttemptId,
    );
    // The client may still show a running turn while its completion is being
    // projected. Preserve the submission as a new turn when steering is too late.
    if (
      target !== undefined &&
      (target.status === "completed" ||
        (dispatchMode.type === "restart_active" && !isActiveRun(target)) ||
        ((target.status === "running" || target.status === "waiting") &&
          turn !== undefined &&
          (turn.status === "completed" ||
            (dispatchMode.type === "restart_active" &&
              turn.status !== "pending" &&
              turn.status !== "running"))))
    ) {
      dispatchMode = { type: "start_immediately" };
    }
  }
  return dispatchMode;
}

export function planMessageQueue({
  projection,
  command,
  dispatchMode,
  delegatedCompletion,
  steerWhenReadyRunId,
  stopsActiveRun,
  now,
}: {
  readonly projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "messages" | "turnItems" | "providerSessions"
  >;
  readonly command: MessageDispatchCommand;
  readonly dispatchMode: MessageDispatchCommand["dispatchMode"];
  readonly delegatedCompletion: OrchestrationV2ConversationMessage["delegatedCompletion"];
  readonly steerWhenReadyRunId: RunId | undefined;
  readonly stopsActiveRun: boolean;
  readonly now: DateTime.Utc;
}) {
  const activeRun = projection.runs.find(isActiveRun);
  const barrier = bindingQueueBarrier(projection);
  const worktreeMissingRun = unresolvedWorktreeRun(projection);
  // A steer whose run already ended still keeps its place in the queue.
  const steerFollowUpSource =
    command.steerFollowUpOfRunId === undefined
      ? undefined
      : projection.runs.find((run) => run.id === command.steerFollowUpOfRunId);
  const limitedRun =
    command.manualContinuationOfRunId === undefined &&
    command.usageLimitContinuationOfRunId === undefined
      ? limitingProviderRun(
          projection,
          (command.modelSelection ?? projection.thread.modelSelection).instanceId,
          now,
        )
      : undefined;
  const head = barrier === undefined ? queuedRunCandidates(projection, now).next() : undefined;
  const queueBehindRun =
    steerFollowUpSource ??
    (head === undefined ? barrier?.run : head.done ? limitedRun : head.value.run);
  const startsOrQueuesRun =
    dispatchMode.type === "defer_start" ||
    dispatchMode.type === "start_immediately" ||
    dispatchMode.type === "queue_after_active";
  const shouldQueue = queueBehindRun !== undefined && startsOrQueuesRun;
  // An explicit pick queued ahead reaches the thread only when its run starts. A goal or
  // restart command that stops the active run goes first, so nothing queued applies before it.
  // Buffered provider wakes drain output their own provider already produced.
  const incomingMessage = { ...command, delegatedCompletion };
  // Unpinned deliveries can follow the current context with their admitted model.
  const followsThreadSelection =
    command.modelSelection === undefined &&
    (command.scheduledTaskId !== undefined ||
      (command.createdBy !== "user" &&
        shouldQueue &&
        !followsCurrentConversation(incomingMessage) &&
        !isBufferedProviderNotification(incomingMessage)));
  const queuedModelSelection =
    shouldQueue &&
    // A steer whose run ended keeps the thread's selection, as it did before it queued.
    command.createdBy !== "user" &&
    queueBehindRun !== steerFollowUpSource &&
    steerWhenReadyRunId === undefined &&
    command.modelSelection === undefined &&
    !stopsActiveRun &&
    !followsCurrentConversation(incomingMessage) &&
    !isBufferedProviderNotification(incomingMessage)
      ? queueTailModelSelection(projection)
      : undefined;
  return {
    activeRun,
    worktreeMissingRun,
    steerFollowUpSource,
    queueBehindRun: shouldQueue ? queueBehindRun : undefined,
    followsThreadSelection,
    queuedModelSelection,
    barrier,
    worktreeSetupUnresolved: worktreeMissingRun !== undefined,
  };
}
