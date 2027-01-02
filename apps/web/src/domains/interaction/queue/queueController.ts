import {
  makeForkClearQueueEnvelope,
  makeForkResumeQueueEnvelope,
  makeForkStopRunEnvelope,
  makeMainCancelQueuedItemEnvelope,
  makeMainClearQueueEnvelope,
  makeMainEditQueuedItemEnvelope,
  makeMainPromoteQueuedItemToSteerEnvelope,
  makeMainResumeQueueEnvelope,
  makeMainStopRunEnvelope,
  makeRoomClearMemberQueueEnvelope,
  makeRoomResumeMemberQueueEnvelope,
  makeStopRoomMemberRunEnvelope,
} from "@exodus/client-runtime/conversation";
import { deriveThreadQueue, type EnvironmentThreadState } from "@exodus/client-runtime/execution";
import * as Option from "effect/Option";
import type { MainHeldQueueDisposition } from "@exodus/contracts/conversation";
import { isExecutionWorkActive } from "@exodus/contracts/execution";
import type { CommandReceipt } from "@exodus/contracts/protocol/command";
import { CommandId, NonNegativeInt, type RunId } from "@exodus/contracts/protocol/identity";

import type {
  ConversationQueueState,
  OrchestrationQueueCommand,
  QueueDispatchAction,
  QueueReceiptOutcome,
  QueuedConversationItem,
  QueuedSendDisposition,
} from "./queueTypes";

type QueuedEditEligibility =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason:
        | "not_queued"
        | "no_editable_text"
        | "structured_output_schema"
        | "open_question"
        | "open_question_unknown";
    };

/** The live timeline and Composer use the same queue and provider-turn facts. */
export function isTimelineThinking(
  state: EnvironmentThreadState,
  runs: Parameters<typeof deriveThreadQueue>[0]["runs"] | null,
) {
  if (
    runs === null ||
    state.status !== "live" ||
    Option.isNone(state.data) ||
    Option.isSome(state.error)
  )
    return false;
  const thread = state.data.value;
  const queue = deriveThreadQueue({ ...thread, runs });
  const run = queue.activeRun;
  return isComposerThinking(state, {
    threadId: thread.thread.id,
    activeRun:
      run && run.activeAttemptId !== null && run.activeAttemptId !== undefined
        ? { runId: run.id, attemptVersion: run.activeAttemptId, canSteer: queue.activeRunCanSteer }
        : null,
  });
}

export function isQueueStateAuthoritative(state: ConversationQueueState): boolean {
  return state.loadState === undefined || state.loadState.status === "ready";
}

export function isComposerThinking(
  state: EnvironmentThreadState,
  queue: Pick<ConversationQueueState, "threadId" | "activeRun">,
) {
  const active = queue.activeRun;
  if (
    !active?.canSteer ||
    state.status !== "live" ||
    Option.isNone(state.data) ||
    Option.isSome(state.error)
  )
    return false;
  const thread = state.data.value;
  if (
    thread.thread.id !== queue.threadId ||
    thread.runtimeRequests.some((request) => request.status === "pending")
  )
    return false;
  let turn: (typeof thread.providerTurns)[number] | undefined;
  for (const candidate of thread.providerTurns) {
    if (
      candidate.runAttemptId === active.attemptVersion &&
      (!turn || candidate.ordinal > turn.ordinal)
    )
      turn = candidate;
  }
  if (turn?.status !== "running") return false;
  const toolNodes = thread.nodes.filter(
    (node) => node.providerTurnId === turn.id && node.kind === "tool_call",
  );
  if (toolNodes.some((node) => isExecutionWorkActive(node.status))) return false;
  const completedTools = new Set(
    toolNodes
      .filter((node) => node.status === "completed" || node.status === "failed")
      .map((node) => node.id),
  );
  // Pi can publish several model responses inside one provider turn. A real
  // completed tool between two messages ends the earlier response's text phase.
  // Only a matching projected item provides its authoritative timeline order.
  let lastToolOrdinal = -1;
  for (const { item } of thread.visibleTurnItems) {
    if (
      item.runId === active.runId &&
      item.providerTurnId === turn.id &&
      item.nodeId !== null &&
      completedTools.has(item.nodeId)
    ) {
      lastToolOrdinal = Math.max(lastToolOrdinal, item.ordinal);
    }
  }
  return !thread.visibleTurnItems.some(({ item }) => {
    if (item.runId !== active.runId || item.type !== "assistant_message" || !item.text.trim())
      return false;
    // Missing provenance remains conservative: do not claim thinking merely
    // because we cannot order the already visible response.
    if (item.providerTurnId == null) return true;
    return item.providerTurnId === turn.id && item.ordinal > lastToolOrdinal;
  });
}

export function canEditQueuedItem(
  item: QueuedConversationItem,
  openQuestionCount: number | null,
): QueuedEditEligibility {
  if (item.status !== "queued") return { allowed: false, reason: "not_queued" };
  if (item.hasOutputSchema) return { allowed: false, reason: "structured_output_schema" };
  if (openQuestionCount === null) return { allowed: false, reason: "open_question_unknown" };
  if (openQuestionCount > 0) return { allowed: false, reason: "open_question" };
  if (!item.hasEditableText) return { allowed: false, reason: "no_editable_text" };
  return { allowed: true };
}

export function canPromoteQueuedItemToSteer(
  item: QueuedConversationItem,
  { activeRun, pausedQueue }: Pick<ConversationQueueState, "activeRun" | "pausedQueue">,
): boolean {
  return (
    item.status === "queued" &&
    item.canSteer &&
    !pausedQueue.isPaused &&
    activeRun?.canSteer === true
  );
}

type SendDispositionGate =
  | { readonly kind: "ready"; readonly heldQueueDisposition: MainHeldQueueDisposition | undefined }
  | {
      readonly kind: "disposition_required";
      readonly pauseVersion: number;
      readonly heldCount: number;
    }
  | { readonly kind: "stale_pause_version" };

export function resolveSendDispositionGate(
  pausedQueue: ConversationQueueState["pausedQueue"],
  chosenDisposition?: QueuedSendDisposition,
): SendDispositionGate {
  if (!pausedQueue.isPaused) return { kind: "ready", heldQueueDisposition: undefined };
  if (chosenDisposition === undefined) {
    return {
      kind: "disposition_required",
      pauseVersion: pausedQueue.pauseVersion,
      heldCount: pausedQueue.heldCount,
    };
  }
  if (chosenDisposition.expectedPauseVersion !== pausedQueue.pauseVersion) {
    return { kind: "stale_pause_version" };
  }
  return {
    kind: "ready",
    heldQueueDisposition: {
      action: chosenDisposition.kind,
      expectedPauseVersion: chosenDisposition.expectedPauseVersion,
    },
  };
}

export function stopActiveRun(state: ConversationQueueState, requestId: string) {
  if (!isQueueStateAuthoritative(state) || state.activeRun === null) return null;
  const { scope, activeRun } = state;
  const { runId, attemptVersion } = activeRun;
  switch (scope.kind) {
    case "main":
      return makeMainStopRunEnvelope({
        requestId,
        botId: scope.botId,
        runId,
        runAttemptVersion: attemptVersion,
      });
    case "fork":
      return makeForkStopRunEnvelope({
        requestId,
        forkConversationId: scope.forkConversationId,
        runId,
        expectedVersion: attemptVersion,
      });
    case "room_member":
      return makeStopRoomMemberRunEnvelope({
        requestId,
        roomId: scope.roomId,
        botId: scope.botId,
        runId,
        runAttemptVersion: attemptVersion,
      });
  }
}

export function resumePausedQueue(
  state: ConversationQueueState,
  requestId: string,
  expectedPauseVersion: number,
) {
  if (!isQueueStateAuthoritative(state)) return null;
  const { scope, pausedQueue } = state;
  if (!pausedQueue.isPaused || expectedPauseVersion !== pausedQueue.pauseVersion) return null;
  switch (scope.kind) {
    case "main":
      return makeMainResumeQueueEnvelope({ requestId, botId: scope.botId, expectedPauseVersion });
    case "fork":
      return makeForkResumeQueueEnvelope({
        requestId,
        forkConversationId: scope.forkConversationId,
        expectedPauseVersion,
      });
    case "room_member":
      return makeRoomResumeMemberQueueEnvelope({
        requestId,
        roomId: scope.roomId,
        botId: scope.botId,
        expectedPauseVersion,
      });
  }
}

export function clearPausedQueue(
  state: ConversationQueueState,
  requestId: string,
  expectedPauseVersion: number,
) {
  if (!isQueueStateAuthoritative(state)) return null;
  const { scope, pausedQueue } = state;
  if (!pausedQueue.isPaused || expectedPauseVersion !== pausedQueue.pauseVersion) return null;
  switch (scope.kind) {
    case "main":
      return makeMainClearQueueEnvelope({ requestId, botId: scope.botId, expectedPauseVersion });
    case "fork":
      return makeForkClearQueueEnvelope({
        requestId,
        forkConversationId: scope.forkConversationId,
        expectedPauseVersion,
      });
    case "room_member":
      return makeRoomClearMemberQueueEnvelope({
        requestId,
        roomId: scope.roomId,
        botId: scope.botId,
        expectedPauseVersion,
      });
  }
}

type QueuedItemTarget = { readonly runId: RunId; readonly expectedRevision: number };

function findQueuedTarget(state: ConversationQueueState, target: QueuedItemTarget) {
  return state.queuedItems.find(
    (item) =>
      item.runId === target.runId &&
      item.revision === target.expectedRevision &&
      item.status === "queued",
  );
}

export function isOrchestrationQueueCommand(
  action: QueueDispatchAction,
): action is OrchestrationQueueCommand {
  return "type" in action;
}

export function editQueuedItem(
  state: ConversationQueueState,
  requestId: string,
  target: QueuedItemTarget & { readonly text: string; readonly openQuestionCount: number | null },
): ReturnType<typeof makeMainEditQueuedItemEnvelope> | OrchestrationQueueCommand | null {
  if (!isQueueStateAuthoritative(state)) return null;
  const item = findQueuedTarget(state, target);
  const text = target.text.trim();
  if (!item || !canEditQueuedItem(item, target.openQuestionCount).allowed || text === "") {
    return null;
  }
  if (state.scope.kind === "main") {
    return makeMainEditQueuedItemEnvelope({
      requestId,
      botId: state.scope.botId,
      runId: target.runId,
      expectedRevision: target.expectedRevision,
      text,
    });
  }
  if (!state.threadId) return null;
  return {
    type: "queued-run.edit",
    commandId: CommandId.make(requestId),
    threadId: state.threadId,
    runId: target.runId,
    expectedRevision: NonNegativeInt.make(target.expectedRevision),
    text,
  };
}

export function cancelQueuedItem(
  state: ConversationQueueState,
  requestId: string,
  target: QueuedItemTarget,
): ReturnType<typeof makeMainCancelQueuedItemEnvelope> | OrchestrationQueueCommand | null {
  if (!isQueueStateAuthoritative(state) || !findQueuedTarget(state, target)) {
    return null;
  }
  if (state.scope.kind === "main") {
    return makeMainCancelQueuedItemEnvelope({ requestId, botId: state.scope.botId, ...target });
  }
  if (!state.threadId) return null;
  return {
    type: "queued-run.cancel",
    commandId: CommandId.make(requestId),
    threadId: state.threadId,
    runId: target.runId,
    expectedRevision: NonNegativeInt.make(target.expectedRevision),
  };
}

export function promoteQueuedItemToSteer(
  state: ConversationQueueState,
  requestId: string,
  target: QueuedItemTarget & { readonly targetRunId: RunId },
): ReturnType<typeof makeMainPromoteQueuedItemToSteerEnvelope> | OrchestrationQueueCommand | null {
  if (!isQueueStateAuthoritative(state) || state.activeRun?.runId !== target.targetRunId) {
    return null;
  }
  const item = findQueuedTarget(state, target);
  if (!item || !canPromoteQueuedItemToSteer(item, state)) return null;
  if (state.scope.kind === "main") {
    return makeMainPromoteQueuedItemToSteerEnvelope({
      requestId,
      botId: state.scope.botId,
      queuedRunId: target.runId,
      targetRunId: target.targetRunId,
      expectedRevision: target.expectedRevision,
    });
  }
  if (!state.threadId) return null;
  return {
    type: "queued-message.promote-to-steer",
    commandId: CommandId.make(requestId),
    threadId: state.threadId,
    queuedRunId: target.runId,
    targetRunId: target.targetRunId,
    expectedRevision: NonNegativeInt.make(target.expectedRevision),
  };
}

export function classifyQueueReceiptOutcome({ outcome }: CommandReceipt): QueueReceiptOutcome {
  if (outcome.kind === "success") return { kind: "success" };
  switch (outcome.error._tag) {
    case "version_conflict":
    case "target_invalidated":
      return { kind: "conflict", reason: outcome.error._tag };
    case "unknown_outcome":
      return { kind: "unknown" };
    default:
      return { kind: "error" };
  }
}
