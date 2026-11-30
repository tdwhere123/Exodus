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
import type { MainHeldQueueDisposition } from "@exodus/contracts/conversation";
import type { CommandReceipt } from "@exodus/contracts/protocol/command";
import type { RunId } from "@exodus/contracts/protocol/identity";

import type {
  ConversationQueueState,
  QueuedConversationItem,
  QueuedSendDisposition,
  QueueReceiptOutcome,
} from "./queueTypes";

type QueuedEditEligibility =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason: "not_queued" | "structured_output_schema" | "open_question";
    };

export function canEditQueuedItem(
  item: QueuedConversationItem,
  openQuestionCount: number,
): QueuedEditEligibility {
  if (item.status !== "queued") return { allowed: false, reason: "not_queued" };
  if (item.hasOutputSchema) return { allowed: false, reason: "structured_output_schema" };
  if (openQuestionCount > 0) return { allowed: false, reason: "open_question" };
  return { allowed: true };
}

export function canPromoteQueuedItemToSteer(
  item: QueuedConversationItem,
  activeRun: ConversationQueueState["activeRun"],
): boolean {
  return item.status === "queued" && activeRun !== null && activeRun.canSteer;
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

export function stopActiveRun({ scope, activeRun }: ConversationQueueState, requestId: string) {
  if (activeRun === null) return null;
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
  { scope, pausedQueue }: ConversationQueueState,
  requestId: string,
  expectedPauseVersion: number,
) {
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
  { scope, pausedQueue }: ConversationQueueState,
  requestId: string,
  expectedPauseVersion: number,
) {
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

export function editQueuedItem(
  state: ConversationQueueState,
  requestId: string,
  target: QueuedItemTarget & { readonly text: string; readonly openQuestionCount: number },
) {
  if (state.scope.kind !== "main") return null;
  const item = findQueuedTarget(state, target);
  const text = target.text.trim();
  if (!item || !canEditQueuedItem(item, target.openQuestionCount).allowed || text === "") {
    return null;
  }
  return makeMainEditQueuedItemEnvelope({
    requestId,
    botId: state.scope.botId,
    runId: target.runId,
    expectedRevision: target.expectedRevision,
    text,
  });
}

export function cancelQueuedItem(
  state: ConversationQueueState,
  requestId: string,
  target: QueuedItemTarget,
) {
  if (state.scope.kind !== "main" || !findQueuedTarget(state, target)) return null;
  return makeMainCancelQueuedItemEnvelope({ requestId, botId: state.scope.botId, ...target });
}

export function promoteQueuedItemToSteer(
  state: ConversationQueueState,
  requestId: string,
  target: QueuedItemTarget & { readonly targetRunId: RunId },
) {
  if (state.scope.kind !== "main" || state.activeRun?.runId !== target.targetRunId) return null;
  const item = findQueuedTarget(state, target);
  if (!item || !canPromoteQueuedItemToSteer(item, state.activeRun)) return null;
  return makeMainPromoteQueuedItemToSteerEnvelope({
    requestId,
    botId: state.scope.botId,
    queuedRunId: target.runId,
    targetRunId: target.targetRunId,
    expectedRevision: target.expectedRevision,
  });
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
