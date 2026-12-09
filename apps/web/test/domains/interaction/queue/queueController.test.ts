import { makeMainSendEnvelope } from "@exodus/client-runtime/conversation";
import type { CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  BindingId,
  BotId,
  ConversationId,
  ReceiptId,
  RequestId,
  RoomId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  canEditQueuedItem,
  canPromoteQueuedItemToSteer,
  cancelQueuedItem,
  classifyQueueReceiptOutcome,
  clearPausedQueue,
  editQueuedItem,
  promoteQueuedItemToSteer,
  resolveSendDispositionGate,
  resumePausedQueue,
  stopActiveRun,
} from "~/domains/interaction/queue/queueController";
import type {
  ConversationQueueState,
  QueuedConversationItem,
} from "~/domains/interaction/queue/queueTypes";

const botId = BotId.make("bot");
const roomId = RoomId.make("room");
const forkConversationId = ConversationId.make("fork");
const requestId = RequestId.make("queue-action");
const queuedItem = {
  runId: RunId.make("queued-run"),
  revision: 4,
  text: "Keep this in order",
  status: "queued",
  hasEditableText: true,
  hasOutputSchema: false,
  canSteer: true,
  attachmentsCount: 0,
} satisfies QueuedConversationItem;
const activeRun = {
  runId: RunId.make("current-run"),
  attemptVersion: RunAttemptId.make("current-attempt"),
  canSteer: true,
};
const state = {
  scope: { kind: "main", botId },
  activeRun,
  queuedItems: [queuedItem],
  pausedQueue: { isPaused: true, pauseVersion: 7, heldCount: 1 },
  resourceWait: null,
} satisfies ConversationQueueState;
const unheld = { ...state, pausedQueue: { ...state.pausedQueue, isPaused: false } };
const target = { runId: queuedItem.runId, expectedRevision: queuedItem.revision };
const edit = { ...target, text: "edited", openQuestionCount: 0 };
const promotion = { ...target, targetRunId: activeRun.runId };

describe("queued item commands", () => {
  it("rejects plain-text edits to structured output and while a question is open", () => {
    const structuredItem = { ...queuedItem, hasOutputSchema: true, canSteer: false };
    expect(canEditQueuedItem(structuredItem, 0)).toEqual({
      allowed: false,
      reason: "structured_output_schema",
    });
    expect(
      promoteQueuedItemToSteer({ ...state, queuedItems: [structuredItem] }, requestId, promotion),
    ).toBeNull();
    expect(canEditQueuedItem(queuedItem, 1)).toEqual({ allowed: false, reason: "open_question" });
    expect(canEditQueuedItem(queuedItem, 0)).toEqual({ allowed: true });
    expect(editQueuedItem({ ...state, queuedItems: [structuredItem] }, requestId, edit)).toBeNull();
    expect(editQueuedItem(state, requestId, { ...edit, openQuestionCount: 1 })).toBeNull();
    expect(editQueuedItem(state, requestId, { ...edit, text: "  " })).toBeNull();
  });

  it.each(["starting", "running", "cancelled", "completed"] as const)(
    "rejects every queued mutation when the run is %s",
    (status) => {
      const item = { ...queuedItem, status };
      const updated = { ...state, queuedItems: [item] };
      expect(canEditQueuedItem(item, 0)).toEqual({ allowed: false, reason: "not_queued" });
      expect(canPromoteQueuedItemToSteer(item, updated)).toBe(false);
      expect(editQueuedItem(updated, requestId, edit)).toBeNull();
      expect(cancelQueuedItem(updated, requestId, target)).toBeNull();
      expect(promoteQueuedItemToSteer(updated, requestId, promotion)).toBeNull();
    },
  );

  it("pins the run revision and steer target in native envelopes", () => {
    expect(editQueuedItem(state, requestId, edit)).toEqual({
      requestId,
      command: "main.editQueuedItem",
      payload: { botId, ...target, text: "edited" },
    });
    expect(cancelQueuedItem(state, requestId, target)).toEqual({
      requestId,
      command: "main.cancelQueuedItem",
      payload: { botId, ...target },
    });
    expect(promoteQueuedItemToSteer(unheld, requestId, promotion)).toEqual({
      requestId,
      command: "main.promoteQueuedItemToSteer",
      payload: {
        botId,
        queuedRunId: queuedItem.runId,
        targetRunId: activeRun.runId,
        expectedRevision: 4,
      },
    });
    expect(state.queuedItems).toEqual([queuedItem]);
  });

  it("rejects stale revisions, a changed steer target and a run that cannot be steered", () => {
    const revised = { ...state, queuedItems: [{ ...queuedItem, revision: 5 }] };
    expect(editQueuedItem(revised, requestId, edit)).toBeNull();
    expect(cancelQueuedItem(revised, requestId, target)).toBeNull();
    expect(promoteQueuedItemToSteer(revised, requestId, promotion)).toBeNull();
    expect(
      promoteQueuedItemToSteer(
        { ...state, activeRun: { ...activeRun, runId: RunId.make("new-run") } },
        requestId,
        promotion,
      ),
    ).toBeNull();
    expect(
      promoteQueuedItemToSteer({ ...state, activeRun: null }, requestId, promotion),
    ).toBeNull();
    expect(
      promoteQueuedItemToSteer(
        { ...state, activeRun: { ...activeRun, canSteer: false } },
        requestId,
        promotion,
      ),
    ).toBeNull();
  });

  it.each([
    { kind: "fork", forkConversationId },
    { kind: "room_member", roomId, botId },
  ] as const)(
    "dispatches thread-scoped queue edits, cancels, and steers for $kind when threadId is known",
    (scope) => {
      const withoutThread = { ...state, scope };
      expect(editQueuedItem(withoutThread, requestId, edit)).toBeNull();
      expect(cancelQueuedItem(withoutThread, requestId, target)).toBeNull();
      expect(promoteQueuedItemToSteer(withoutThread, requestId, promotion)).toBeNull();

      const threadId = ThreadId.make("sibling-thread");
      const withThread = { ...unheld, scope, threadId };
      expect(editQueuedItem(withThread, requestId, edit)).toEqual({
        type: "queued-run.edit",
        commandId: requestId,
        threadId,
        runId: queuedItem.runId,
        expectedRevision: queuedItem.revision,
        text: "edited",
      });
      expect(cancelQueuedItem(withThread, requestId, target)).toEqual({
        type: "queued-run.cancel",
        commandId: requestId,
        threadId,
        runId: queuedItem.runId,
        expectedRevision: queuedItem.revision,
      });
      expect(promoteQueuedItemToSteer(withThread, requestId, promotion)).toEqual({
        type: "queued-message.promote-to-steer",
        commandId: requestId,
        threadId,
        queuedRunId: queuedItem.runId,
        targetRunId: activeRun.runId,
        expectedRevision: queuedItem.revision,
      });
    },
  );
});

describe("binding controls", () => {
  it.each([
    [state.scope, { botId }, "main.stopRun"],
    [{ kind: "fork", forkConversationId }, { forkConversationId }, "fork.stopRun"],
    [{ kind: "room_member", botId, roomId }, { botId, roomId }, "room.stopMemberRun"],
  ] as const)("pins the run and attempt to the %j binding", (scope, binding, command) => {
    expect(stopActiveRun({ ...state, scope }, requestId)).toEqual({
      requestId,
      command,
      payload: { ...binding, runId: activeRun.runId, expectedVersion: activeRun.attemptVersion },
    });
    expect(stopActiveRun({ ...state, scope, activeRun: null }, requestId)).toBeNull();
  });

  it.each([
    [state.scope, { botId }, "main.resumeQueue", "main.clearQueue"],
    [
      { kind: "fork", forkConversationId },
      { forkConversationId },
      "fork.resumeQueue",
      "fork.clearQueue",
    ],
    [
      { kind: "room_member", botId, roomId },
      { botId, roomId },
      "room.resumeMemberQueue",
      "room.clearMemberQueue",
    ],
  ] as const)(
    "pins resume and clear to the %j binding and the observed pause",
    (scope, binding, resume, clear) => {
      const current = { ...state, scope };
      const payload = { ...binding, expectedPauseVersion: 7 };
      expect(resumePausedQueue(current, requestId, 7)).toEqual({
        requestId,
        command: resume,
        payload,
      });
      expect(clearPausedQueue(current, requestId, 7)).toEqual({
        requestId,
        command: clear,
        payload,
      });
      expect(resumePausedQueue(current, requestId, 6)).toBeNull();
      expect(clearPausedQueue(current, requestId, 6)).toBeNull();
      const released = { ...current, pausedQueue: { ...current.pausedQueue, isPaused: false } };
      expect(resumePausedQueue(released, requestId, 7)).toBeNull();
      expect(clearPausedQueue(released, requestId, 7)).toBeNull();
    },
  );
});

describe("paused queue send gate", () => {
  it("requires a fresh, explicit choice even when there are no held items", () => {
    expect(resolveSendDispositionGate({ ...state.pausedQueue, heldCount: 0 })).toEqual({
      kind: "disposition_required",
      pauseVersion: 7,
      heldCount: 0,
    });
    expect(
      resolveSendDispositionGate(state.pausedQueue, {
        kind: "clear_and_send",
        expectedPauseVersion: 6,
      }),
    ).toEqual({ kind: "stale_pause_version" });
  });

  it.each(["resume_then_send", "clear_and_send"] as const)(
    "encodes the chosen %s disposition in the native send",
    (kind) => {
      const gate = resolveSendDispositionGate(state.pausedQueue, { kind, expectedPauseVersion: 7 });
      expect(gate).toEqual({
        kind: "ready",
        heldQueueDisposition: { action: kind, expectedPauseVersion: 7 },
      });
      if (gate.kind !== "ready" || !gate.heldQueueDisposition)
        throw new Error("Expected a native disposition");
      expect(
        makeMainSendEnvelope({
          requestId,
          botId,
          text: "Send next",
          heldQueueDisposition: gate.heldQueueDisposition,
        }).payload.heldQueueDisposition,
      ).toEqual({ action: kind, expectedPauseVersion: 7 });
    },
  );

  it("does not carry a held queue choice into a running binding", () => {
    const sibling = {
      ...state,
      scope: { kind: "room_member", botId, roomId },
      pausedQueue: { isPaused: false, pauseVersion: 7, heldCount: 0 },
    } satisfies ConversationQueueState;
    expect(
      resolveSendDispositionGate(sibling.pausedQueue, {
        kind: "clear_and_send",
        expectedPauseVersion: 7,
      }),
    ).toEqual({ kind: "ready", heldQueueDisposition: undefined });
    expect(resolveSendDispositionGate(state.pausedQueue)).toEqual({
      kind: "disposition_required",
      pauseVersion: 7,
      heldCount: 1,
    });
  });
});

describe("queue receipt outcomes", () => {
  function receipt(
    outcome: CommandReceipt<"main.cancelQueuedItem">["outcome"],
  ): CommandReceipt<"main.cancelQueuedItem"> {
    return {
      requestId,
      receiptId: ReceiptId.make("receipt"),
      command: "main.cancelQueuedItem",
      outcome,
      createdAt: "2026-11-30T00:00:00.000Z",
    };
  }

  it("recognizes a native success receipt", () => {
    expect(
      classifyQueueReceiptOutcome(
        receipt({
          kind: "success",
          value: {
            botId,
            conversationId: ConversationId.make("main"),
            bindingId: BindingId.make("main-binding"),
            threadId: ThreadId.make("main-thread"),
          },
        }),
      ),
    ).toEqual({ kind: "success" });
  });

  it.each([
    [
      { _tag: "version_conflict", expectedVersion: 4, actualVersion: 5 },
      { kind: "conflict", reason: "version_conflict" },
    ],
    [{ _tag: "target_invalidated" }, { kind: "conflict", reason: "target_invalidated" }],
    [{ _tag: "unknown_outcome", requestId }, { kind: "unknown" }],
    [{ _tag: "permission_denied" }, { kind: "error" }],
  ] as const)("preserves the native $0._tag outcome", (error, expected) => {
    expect(classifyQueueReceiptOutcome(receipt({ kind: "error", error }))).toEqual(expected);
  });
});
