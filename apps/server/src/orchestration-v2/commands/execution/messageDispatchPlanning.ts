import {
  latestProviderTurnForAttempt,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ThreadProjection,
  type RunId,
} from "@t3tools/contracts";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";

import {
  isActiveRun,
  resolveMessageDispatch,
  resolveMessageDispatchIntent,
} from "../../policy/CommandPolicy.ts";
import { isBufferedProviderNotification } from "../../policy/NotificationMailbox.ts";
import { worktreeSetupPending } from "./queueMutations.ts";
import { followsCurrentConversation, queueTailModelSelection } from "./queuedRunStart.ts";

export type MessageDispatchCommand = Extract<
  OrchestrationV2Command,
  { readonly type: "message.dispatch" }
>;

export function resolveInitialMessageDispatchMode(
  projection: OrchestrationV2ThreadProjection,
  command: MessageDispatchCommand,
  nativeGoal: boolean,
): MessageDispatchCommand["dispatchMode"] {
  // A goal command keeps the run it was sent at; the goal handling below queues it.
  let dispatchMode = nativeGoal
    ? resolveMessageDispatchIntent(projection, command.dispatchMode, command.deliveryIntent)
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
}: {
  readonly projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "messages">;
  readonly command: MessageDispatchCommand;
  readonly dispatchMode: MessageDispatchCommand["dispatchMode"];
  readonly delegatedCompletion: OrchestrationV2ConversationMessage["delegatedCompletion"];
  readonly steerWhenReadyRunId: RunId | undefined;
  readonly stopsActiveRun: boolean;
}) {
  const activeRun = projection.runs.find(isActiveRun);
  // Messages after failed or stopped worktree setup must wait for a worktree,
  // rather than start in the project checkout.
  const latestRun = latestExecutedRun(projection.runs);
  const worktreeMissingRun =
    activeRun === undefined &&
    (dispatchMode.type === "queue_after_active" || dispatchMode.type === "start_immediately") &&
    (latestRun?.status === "failed" || latestRun?.status === "interrupted") &&
    latestRun.startedAt === null &&
    latestRun.workspacePreparation?.type === "worktree" &&
    projection.thread.worktreePath === null
      ? latestRun
      : undefined;
  // A steer whose run already ended still keeps its place in the queue.
  const steerFollowUpSource =
    command.steerFollowUpOfRunId === undefined
      ? undefined
      : projection.runs.find((run) => run.id === command.steerFollowUpOfRunId);
  const queueBehindRun = activeRun ?? worktreeMissingRun ?? steerFollowUpSource;
  const startsOrQueuesRun =
    dispatchMode.type === "defer_start" ||
    dispatchMode.type === "start_immediately" ||
    dispatchMode.type === "queue_after_active";
  const shouldQueue = queueBehindRun !== undefined && startsOrQueuesRun;
  // An explicit pick queued ahead reaches the thread only when its run starts. A goal or
  // restart command that stops the active run goes first, so nothing queued applies before it.
  // Buffered provider wakes drain output their own provider already produced.
  const incomingMessage = { ...command, delegatedCompletion };
  // A message that names no model runs on the thread's pick when it starts, not a copy from now.
  const followsThreadSelection =
    command.modelSelection === undefined &&
    (command.scheduledTaskId !== undefined ||
      (shouldQueue &&
        !followsCurrentConversation(incomingMessage) &&
        !isBufferedProviderNotification(incomingMessage)));
  const queuedModelSelection =
    shouldQueue &&
    // A steer whose run ended keeps the thread's selection, as it did before it queued.
    queueBehindRun !== steerFollowUpSource &&
    steerWhenReadyRunId === undefined &&
    command.modelSelection === undefined &&
    !stopsActiveRun &&
    !followsCurrentConversation(incomingMessage) &&
    !isBufferedProviderNotification(incomingMessage)
      ? queueTailModelSelection(projection)
      : undefined;
  // Client messages resume held queues; server continuations and scheduled tasks do not.
  // Provider failure or usage limits re-hold the queue.
  const worktreeSetupUnresolved = worktreeSetupPending(projection);
  const sentByUserFromClient =
    command.steerFollowUpOfRunId === undefined &&
    command.createdBy === "user" &&
    (command.creationSource === "web" || command.creationSource === "mobile") &&
    command.scheduledTaskId === undefined;
  const heldRunsToRelease =
    sentByUserFromClient && startsOrQueuesRun && !worktreeSetupUnresolved
      ? projection.runs.filter((run) => run.status === "queued" && run.queueHeld === true)
      : [];
  return {
    activeRun,
    worktreeMissingRun,
    steerFollowUpSource,
    queueBehindRun: shouldQueue ? queueBehindRun : undefined,
    followsThreadSelection,
    queuedModelSelection,
    worktreeSetupUnresolved,
    heldRunsToRelease,
  };
}
