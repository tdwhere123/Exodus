import type { ChatAttachment, ComposerContextRecord } from "@exodus/contracts/content";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
} from "@exodus/contracts/protocol/command";
import {
  EnvironmentId,
  MessageId,
  ReceiptId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import { RoomMessage } from "@exodus/contracts/conversation";
import { makeRoomMessage } from "../../conversation/room/delivery/roomDeliveryFixtures";
import { projectComposerContextForProvider } from "@exodus/shared/composerContextReferences";

import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ConversationQueueState } from "~/domains/interaction/queue/queueTypes";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";

import {
  buildComposerModelUpdateEnvelope,
  buildComposerSendEnvelope,
  createDefaultQueueState,
  resolveComposerSubmitEligibility,
} from "~/domains/interaction/composer/composerSendState";
import {
  classifyComposerDispatchResult,
  classifyComposerSendReceipt,
  executeComposerSend,
  getComposerSendScope,
  retryComposerSend,
} from "~/domains/interaction/send/composerSubmission";
import type { ComposerTargetBinding } from "~/domains/interaction/composer/composerTypes";
import {
  makeMemoryStorage,
  BOT_ALPHA,
  BOT_BETA,
  CONV_MAIN,
  CONV_FORK,
  CONV_ROOM,
  ROOM_ONE,
  PROJECT_ONE,
  BINDING_ALPHA,
  RUN_ACTIVE,
  REQ_1,
  PROVIDER_MAIN,
  MAIN_TARGET,
  FORK_TARGET,
  ROOM_TARGET,
} from "./composer.test-fixtures";

function makePausedQueueState(
  target: ComposerTargetBinding,
  overrides: Partial<ConversationQueueState> = {},
): ConversationQueueState {
  const base = createDefaultQueueState(target);
  return {
    ...base,
    ...overrides,
  };
}

function makeReceipt<C extends CommandReceipt["command"], T>(
  command: C,
  value: T,
): Extract<CommandReceipt, { readonly command: C }> {
  return {
    receiptId: ReceiptId.make("receipt-1"),
    requestId: REQ_1,
    command,
    createdAt: "2026-11-30T00:00:00.000Z",
    outcome: { kind: "success", value },
  } as unknown as Extract<CommandReceipt, { readonly command: C }>;
}

const ROOM_REPLY_MSG_ID = Schema.decodeSync(RoomMessage.fields.messageId)("msg-9");

describe("composerSendState envelope builders", () => {
  it("sends a selected prepare-only Main task, never silently downgrading an incompatible request", () => {
    const target = { ...MAIN_TARGET, projectId: PROJECT_ONE, expectedVersion: 3 };
    const input = {
      target,
      requestId: REQ_1,
      text: "Prepare a review",
      fileTaskReview: true as const,
      queueState: createDefaultQueueState(target),
    };
    expect(buildComposerSendEnvelope(input)).toMatchObject({
      kind: "ready",
      envelope: {
        command: "main.send",
        expectedVersion: 3,
        payload: { fileTaskReview: true, text: "Prepare a review" },
      },
    });
    expect(
      buildComposerSendEnvelope({ ...input, target: { ...target, projectId: null } }),
    ).toMatchObject({ kind: "error" });
    expect(buildComposerSendEnvelope({ ...input, steerTargetRunId: RUN_ACTIVE })).toMatchObject({
      kind: "error",
    });
    expect(buildComposerSendEnvelope({ ...input, matterId: "other" })).toMatchObject({
      kind: "error",
    });
    expect(buildComposerSendEnvelope({ ...input, fileTaskReview: undefined })).toMatchObject({
      kind: "ready",
    });
  });

  it("blocks stale drafts at submission and sends a confirmed target without steering", async () => {
    const store = createInteractionTargetStore({ storage: null });
    const target = { ...MAIN_TARGET, currentMatterId: "b" };
    const dispatchEnvelope = vi.fn().mockResolvedValue(
      makeReceipt("main.send", {
        messageId: "continued",
        steeredTargetRunId: null,
      }),
    );
    const input = {
      store,
      target,
      requestId: REQ_1,
      queueState: createDefaultQueueState(target),
      dispatchEnvelope,
    };
    store.setDraftText(CONV_MAIN, "Private note", undefined, 2);
    expect(await executeComposerSend(input)).toMatchObject({
      status: "error",
      reason: "version_conflict",
    });
    const retained = store.getDraft(CONV_MAIN);
    expect(retained?.text).toBe("Private note");
    store.setMainDraftTarget(CONV_MAIN, retained, { expectedVersion: 3, matterId: "a" });
    expect(await executeComposerSend({ ...input, steerTargetRunId: RUN_ACTIVE })).toMatchObject({
      status: "error",
      reason: "target_invalidated",
    });
    expect(dispatchEnvelope).not.toHaveBeenCalled();
    await executeComposerSend(input);
    expect(dispatchEnvelope.mock.calls[0]?.[0]).toEqual({
      requestId: REQ_1,
      command: "main.send",
      expectedVersion: 3,
      payload: { botId: BOT_ALPHA, matterId: "a", text: "Private note" },
    });
  });

  it("builds a native Main send envelope with attachments, selection context, and steer run id", () => {
    const built = buildComposerSendEnvelope({
      target: MAIN_TARGET,
      requestId: REQ_1,
      text: "Inspect @{bot:bot-alpha:Alpha} [app.ts](src/app.ts)",
      attachments: [
        {
          attachmentId: "att-img",
          name: "mockup.png",
          mimeType: "image/png",
          sizeBytes: 2048,
        },
        {
          attachmentId: "att-txt",
          name: "notes.txt",
          mimeType: "text/plain",
          sizeBytes: 1,
        },
      ],
      selection: {
        resource: { kind: "file", projectId: PROJECT_ONE, path: "src/app.ts" },
        label: "app.ts",
        excerpt: "const x = 1;",
        range: { startLine: 10, endLine: 14 },
      },
      queueState: makePausedQueueState(MAIN_TARGET),
      steerTargetRunId: RUN_ACTIVE,
    });

    expect(built.kind).toBe("ready");
    if (built.kind !== "ready") return;
    expect(built.envelope.command).toBe("main.send");
    if (built.envelope.command !== "main.send") return;
    expect(built.envelope.payload.botId).toBe(BOT_ALPHA);
    expect(built.envelope.expectedVersion).toBe(3);
    expect(built.envelope.payload.steerTargetRunId).toBe(RUN_ACTIVE);
    expect(built.envelope.payload.attachments).toEqual<ChatAttachment[]>([
      { type: "image", id: "att-img", name: "mockup.png", mimeType: "image/png", sizeBytes: 2048 },
      { type: "file", id: "att-txt", name: "notes.txt", mimeType: "text/plain", sizeBytes: 1 },
    ]);
    const records =
      built.envelope.payload.composerContext?.records ?? ([] as ComposerContextRecord[]);
    expect(records.some((record) => record.kind === "selection")).toBe(true);
    expect(records.some((record) => record.kind === "mention")).toBe(true);
  });

  it("builds a Fork send envelope using fork.sendMessage without touching main", () => {
    const built = buildComposerSendEnvelope({
      target: FORK_TARGET,
      requestId: REQ_1,
      text: "Check fork isolation",
      queueState: makePausedQueueState(FORK_TARGET),
    });

    expect(built.kind).toBe("ready");
    if (built.kind !== "ready") return;
    expect(built.envelope.command).toBe("fork.sendMessage");
    if (built.envelope.command !== "fork.sendMessage") return;
    expect(built.envelope.payload.forkConversationId).toBe(CONV_FORK);
    expect(built.envelope.payload.text).toBe("Check fork isolation");
  });

  const selection = {
    resource: { kind: "file" as const, projectId: PROJECT_ONE, path: "src/parse.ts" },
    label: "parse.ts",
    excerpt: "export const parse = () => 42;",
    range: { startLine: 3, endLine: 3 },
  };

  it.each([
    ["text with selection", { text: "Explain these lines", selection }, "selection"],
    ["selection only", { text: "", selection }, "selection"],
    ["file mention", { text: "Review [lexer.ts](src/lexer.ts)" }, "mention"],
    [
      "attachment with selection",
      {
        text: "Compare these",
        selection,
        attachments: [
          { attachmentId: "att-log", name: "run.log", mimeType: "text/plain", sizeBytes: 9 },
        ],
      },
      "selection",
    ],
  ] as const)("preserves the same Main and Fork execution context for %s", (_name, input, kind) => {
    const main = buildComposerSendEnvelope({
      ...input,
      requestId: REQ_1,
      target: MAIN_TARGET,
      queueState: createDefaultQueueState(MAIN_TARGET),
    });
    const fork = buildComposerSendEnvelope({
      ...input,
      requestId: REQ_1,
      target: FORK_TARGET,
      queueState: createDefaultQueueState(FORK_TARGET),
    });
    if (
      main.kind !== "ready" ||
      main.envelope.command !== "main.send" ||
      fork.kind !== "ready" ||
      fork.envelope.command !== "fork.sendMessage"
    )
      throw new Error("Both composer targets must admit the draft");
    const { text, attachments, composerContext } = main.envelope.payload;
    expect({
      text: fork.envelope.payload.text,
      attachments: fork.envelope.payload.attachments,
      composerContext: fork.envelope.payload.composerContext,
    }).toEqual({ text, attachments, composerContext });
    expect(composerContext?.records).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind })]),
    );
    const providerText = projectComposerContextForProvider({
      text,
      records: composerContext?.records ?? [],
    });
    if ("selection" in input) {
      expect(composerContext?.records.find((record) => record.kind === "selection")).toMatchObject({
        payload: {
          resource: selection.resource,
          excerpt: selection.excerpt,
          range: selection.range,
        },
      });
      expect(providerText).toContain(selection.resource.path);
      expect(providerText).toContain(selection.excerpt);
    } else {
      expect(providerText).toContain("path: src/lexer.ts");
    }
  });

  it("builds a Room send envelope with deduplicated structured mentions and explicit recipients", () => {
    const built = buildComposerSendEnvelope({
      target: ROOM_TARGET,
      requestId: REQ_1,
      text: "Ask @{bot:bot-alpha:Alpha} to review",
      botLabelsById: { [BOT_ALPHA]: "Alpha", [BOT_BETA]: "Beta" },
      replyToMessageId: ROOM_REPLY_MSG_ID,
      queueState: makePausedQueueState(ROOM_TARGET),
    });

    expect(built.kind).toBe("ready");
    if (built.kind !== "ready") return;
    expect(built.envelope.command).toBe("room.sendMessage");
    if (built.envelope.command !== "room.sendMessage") return;
    expect(built.envelope.payload.roomId).toBe(ROOM_ONE);
    expect(built.envelope.payload.replyToMessageId).toBe(ROOM_REPLY_MSG_ID);
    expect(built.envelope.payload.mentions).toEqual([
      { kind: "bot", botId: BOT_ALPHA, label: "Alpha" },
      { kind: "bot", botId: BOT_BETA, label: "Beta" },
    ]);
  });

  it("enforces paused-queue disposition gating and stale pauseVersion rejection", () => {
    const pausedQueueState = makePausedQueueState(ROOM_TARGET, {
      pausedQueue: { isPaused: true, pauseVersion: 5, heldCount: 2 },
    });

    const missing = buildComposerSendEnvelope({
      target: ROOM_TARGET,
      requestId: REQ_1,
      text: "Hold check",
      queueState: pausedQueueState,
    });
    expect(missing).toEqual({
      kind: "disposition_required",
      pauseVersion: 5,
      heldCount: 2,
      scopeKey: `${CONV_ROOM}:room:${ROOM_ONE}:member:${BOT_ALPHA}`,
    });

    const stale = buildComposerSendEnvelope({
      target: ROOM_TARGET,
      requestId: REQ_1,
      text: "Hold check",
      queueState: pausedQueueState,
      chosenDisposition: { kind: "resume_then_send", expectedPauseVersion: 4 },
    });
    expect(stale.kind).toBe("stale_pause_version");

    const ready = buildComposerSendEnvelope({
      target: ROOM_TARGET,
      requestId: REQ_1,
      text: "Hold check",
      queueState: pausedQueueState,
      chosenDisposition: { kind: "clear_and_send", expectedPauseVersion: 5 },
    });
    expect(ready.kind).toBe("ready");
    if (ready.kind !== "ready" || ready.envelope.command !== "room.sendMessage") return;
    expect(ready.envelope.payload.heldQueueDispositions).toEqual([
      {
        botId: BOT_ALPHA,
        bindingId: BINDING_ALPHA,
        action: "clear_and_send",
        expectedPauseVersion: 5,
      },
    ]);
  });

  it("isolates model updates to Main default vs Fork override and disables Room override", () => {
    const selection = { instanceId: PROVIDER_MAIN, model: "claude-sonnet-4", effort: "high" };

    const mainEnv = buildComposerModelUpdateEnvelope(MAIN_TARGET, selection, REQ_1);
    expect(mainEnv?.command).toBe("main.updateModel");
    if (mainEnv?.command === "main.updateModel") {
      expect(mainEnv.payload.botId).toBe(BOT_ALPHA);
      expect(mainEnv.expectedVersion).toBe(7);
      expect(mainEnv.payload.defaultModel).toEqual(selection);
    }

    const forkEnv = buildComposerModelUpdateEnvelope(FORK_TARGET, selection, REQ_1);
    expect(forkEnv?.command).toBe("fork.updateModelOverride");
    if (forkEnv?.command === "fork.updateModelOverride") {
      expect(forkEnv.payload.forkConversationId).toBe(CONV_FORK);
      expect(forkEnv.payload.modelOverride).toEqual(selection);
    }

    expect(buildComposerModelUpdateEnvelope(FORK_TARGET, null, REQ_1)).toMatchObject({
      command: "fork.updateModelOverride",
      payload: {
        expectedVersion: FORK_TARGET.expectedVersion,
        forkConversationId: CONV_FORK,
        modelOverride: null,
      },
    });
    for (const update of [selection, null]) {
      expect(
        buildComposerModelUpdateEnvelope({ ...FORK_TARGET, expectedVersion: null }, update, REQ_1),
      ).toBeNull();
      expect(
        buildComposerModelUpdateEnvelope(
          { ...FORK_TARGET, canUpdateModelOverride: false },
          update,
          REQ_1,
        ),
      ).toBeNull();
    }
    expect(buildComposerModelUpdateEnvelope(MAIN_TARGET, null, REQ_1)).toBeNull();
    expect(buildComposerModelUpdateEnvelope(ROOM_TARGET, selection, REQ_1)).toBeNull();
    expect(buildComposerModelUpdateEnvelope(null, selection, REQ_1)).toBeNull();
  });
});

describe("composerSendState receipt classification & draft persistence", () => {
  it("classifies accepted, queued, error, project_grant_required, and unknown receipts strictly", () => {
    const runningReceipt = makeReceipt("main.send", {
      messageId: MessageId.make("m-1"),
      steeredTargetRunId: null,
    });
    expect(classifyComposerSendReceipt(runningReceipt)).toEqual({
      kind: "accepted_running",
      accepted: true,
      messageId: "m-1",
    });

    expect(classifyComposerSendReceipt(runningReceipt, { activeRunPresent: true })).toEqual({
      kind: "accepted_queued",
      accepted: true,
      messageId: "m-1",
    });

    const steeredReceipt = makeReceipt("main.send", {
      messageId: MessageId.make("m-2"),
      steeredTargetRunId: RUN_ACTIVE,
    });
    expect(classifyComposerSendReceipt(steeredReceipt, { activeRunPresent: true }).kind).toBe(
      "accepted_running",
    );

    const grantReceipt = makeReceipt("fork.sendMessage", {
      kind: "project_grant_required",
      message: "Approve project access first.",
    });
    expect(classifyComposerSendReceipt(grantReceipt)).toEqual({
      kind: "error",
      accepted: false,
      reason: "project_grant_required",
      message: "Approve project access first.",
    });

    const unknownRoomReceipt = makeReceipt("room.sendMessage", {
      message: { messageId: MessageId.make("m-3") },
      deliveries: [{ botId: BOT_ALPHA, status: "unknown" }],
    });
    expect(classifyComposerSendReceipt(unknownRoomReceipt)).toEqual({
      kind: "unknown",
      accepted: false,
    });

    const rejectedRoomReceipt = makeReceipt("room.sendMessage", {
      message: { messageId: MessageId.make("m-4") },
      deliveries: [{ botId: BOT_ALPHA, status: "rejected" }],
    });
    expect(classifyComposerSendReceipt(rejectedRoomReceipt)).toEqual({
      kind: "error",
      accepted: false,
      reason: "delivery_rejected",
    });

    const unknownOutcomeResult = AsyncResult.fail({
      _tag: "unknown_outcome",
      requestId: REQ_1,
    } as CommandError);
    expect(classifyComposerDispatchResult(unknownOutcomeResult)).toEqual({
      kind: "unknown",
      accepted: false,
      requestId: REQ_1,
    });

    const modelReceipt = {
      receiptId: ReceiptId.make("receipt-model"),
      requestId: REQ_1,
      command: "main.send" as const,
      createdAt: "2026-11-30T00:00:00.000Z",
      outcome: {
        kind: "error" as const,
        error: {
          _tag: "configuration_unavailable" as const,
          detail: { _tag: "model_readiness" as const, reason: "model_unavailable" as const },
        },
      },
    };
    expect(classifyComposerSendReceipt(modelReceipt)).toEqual({
      kind: "error",
      accepted: false,
      reason: "model_unavailable",
    });

    const workspaceReceipt = {
      receiptId: ReceiptId.make("receipt-workspace"),
      requestId: REQ_1,
      command: "main.send" as const,
      createdAt: "2026-11-30T00:00:00.000Z",
      outcome: {
        kind: "error" as const,
        error: { _tag: "configuration_unavailable" as const },
      },
    };
    expect(classifyComposerSendReceipt(workspaceReceipt)).toEqual({
      kind: "error",
      accepted: false,
      reason: "configuration_unavailable",
    });
    expect(
      classifyComposerDispatchResult(AsyncResult.fail(modelReceipt.outcome.error as CommandError)),
    ).toMatchObject({ kind: "error", reason: "model_unavailable" });
  });

  it("keeps the first Room draft and surfaces model readiness instead of a workspace error", async () => {
    const store = createInteractionTargetStore({ storage: makeMemoryStorage() });
    const target = {
      ...ROOM_TARGET,
      projectId: null,
      projectName: null,
      explicitRecipientBotIds: [],
      recipientBotIds: [BOT_ALPHA],
      recipientBindings: [],
    };
    const text = "Can we plan the first meeting?";
    store.setDraftText(CONV_ROOM, text);
    const dispatchEnvelope = vi.fn(async (_envelope: CommandEnvelope) =>
      AsyncResult.fail({
        _tag: "configuration_unavailable",
        detail: { _tag: "model_readiness", reason: "unconfigured" },
      } satisfies CommandError),
    );

    const result = await executeComposerSend({
      target,
      store,
      requestId: REQ_1,
      queueState: createDefaultQueueState(target),
      dispatchEnvelope,
    });

    expect(dispatchEnvelope).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ command: "room.sendMessage" }),
    );
    expect(result).toMatchObject({
      status: "dispatched",
      classification: { kind: "error", reason: "unconfigured", accepted: false },
    });
    expect(store.getComposerSendState(getComposerSendScope(null, CONV_ROOM))).toMatchObject({
      phase: "error",
      reason: "unconfigured",
    });
    expect(store.getDraft(CONV_ROOM)?.text).toBe(text);
  });

  it("hands off an accepted Fork message using the exact Host message ID without touching Main", async () => {
    const store = createInteractionTargetStore({ storage: null });
    store.setDraftText(CONV_MAIN, "Main stays here");
    store.setDraftText(CONV_FORK, "Fork draft");
    const scope = getComposerSendScope(null, CONV_FORK);
    const result = await executeComposerSend({
      target: FORK_TARGET,
      store,
      requestId: REQ_1,
      queueState: createDefaultQueueState(FORK_TARGET),
      dispatchEnvelope: vi.fn().mockResolvedValue(
        makeReceipt("fork.sendMessage", {
          kind: "accepted",
          messageId: MessageId.make("fork-receipt"),
        }),
      ),
    });
    expect(result).toMatchObject({
      status: "dispatched",
      classification: { accepted: true, messageId: "fork-receipt" },
    });
    expect(store.getAcceptedHandoffs(scope)).toEqual([
      { requestId: REQ_1, messageId: "fork-receipt", text: "Fork draft", attachments: [] },
    ]);
    expect(store.getDraft(CONV_MAIN)?.text).toBe("Main stays here");
    expect(store.getDraft(CONV_FORK)?.text ?? "").toBe("");
    expect(store.getAcceptedHandoffs(getComposerSendScope(null, CONV_MAIN))).toEqual([]);
    store.reconcileAcceptedHandoffs(scope, new Set(["different-id"]));
    expect(store.getAcceptedHandoffs(scope)).toHaveLength(1);
    store.reconcileAcceptedHandoffs(scope, new Set(["fork-receipt"]));
    expect(store.getAcceptedHandoffs(scope)).toHaveLength(0);
  });

  it.each([false, true])(
    "keeps a Room receipt visible without changing delivery or run state (record-only=%s)",
    async (recordOnly) => {
      const store = createInteractionTargetStore({ storage: null });
      const target = recordOnly
        ? {
            ...ROOM_TARGET,
            coordinatorBotId: null,
            explicitRecipientBotIds: [],
            recipientBotIds: [],
          }
        : { ...ROOM_TARGET, explicitRecipientBotIds: [], recipientBotIds: [BOT_ALPHA] };
      const roomMessage = makeRoomMessage(2, {
        roomId: ROOM_ONE,
        bodyText: "Stored Room body",
        replyToMessageId: ROOM_REPLY_MSG_ID,
        recordOnly,
      });
      store.setDraftText(CONV_ROOM, "Room draft");
      store.setDraftRoomRecordOnly(CONV_ROOM, recordOnly);
      const scope = getComposerSendScope(null, CONV_ROOM);
      const result = await executeComposerSend({
        target,
        store,
        requestId: REQ_1,
        queueState: createDefaultQueueState(target),
        dispatchEnvelope: vi.fn().mockResolvedValue(
          makeReceipt("room.sendMessage", {
            message: roomMessage,
            deliveries: [],
          }),
        ),
      });
      expect(result).toMatchObject({
        status: "dispatched",
        classification: { accepted: true, messageId: roomMessage.messageId },
      });
      expect(store.getAcceptedHandoffs(scope)).toEqual([
        {
          requestId: REQ_1,
          messageId: roomMessage.messageId,
          text: "Stored Room body",
          attachments: [],
          roomId: ROOM_ONE,
          replyToMessageId: ROOM_REPLY_MSG_ID,
        },
      ]);
      expect(store.getComposerSendState(scope)?.phase).toBe(
        recordOnly ? "idle" : "accepted_running",
      );
      expect(store.getDraft(CONV_ROOM)?.text ?? "").toBe("");
    },
  );

  it.each(["rejected", "unknown"] as const)(
    "does not fabricate a Room handoff for %s recipient delivery",
    async (status) => {
      const store = createInteractionTargetStore({ storage: null });
      store.setDraftText(CONV_ROOM, "Room draft");
      const scope = getComposerSendScope(null, CONV_ROOM);
      const target = { ...ROOM_TARGET, explicitRecipientBotIds: [], recipientBotIds: [BOT_ALPHA] };
      const result = await executeComposerSend({
        target,
        store,
        requestId: REQ_1,
        queueState: createDefaultQueueState(target),
        dispatchEnvelope: vi.fn().mockResolvedValue(
          makeReceipt("room.sendMessage", {
            message: makeRoomMessage(2, { roomId: ROOM_ONE }),
            deliveries: [{ status }],
          }),
        ),
      });
      expect(result).toMatchObject({
        status: "dispatched",
        classification: { accepted: false, kind: status === "unknown" ? "unknown" : "error" },
      });
      expect(store.getAcceptedHandoffs(scope)).toEqual([]);
      expect(store.getDraft(CONV_ROOM)?.text).toBe("Room draft");
    },
  );

  it("clears draft ONLY on accepted receipt and preserves concurrent edits made while sending", async () => {
    const store = createInteractionTargetStore({ storage: makeMemoryStorage() });
    store.setDraftText(CONV_MAIN, "Initial prompt");
    const phases: string[] = [];

    const errorDispatch = vi.fn(async () => ({
      kind: "error" as const,
      accepted: false as const,
      reason: "command_rejected",
    }));
    await executeComposerSend({
      target: MAIN_TARGET,
      store,
      requestId: REQ_1,
      queueState: makePausedQueueState(MAIN_TARGET),
      dispatchEnvelope: errorDispatch,
      onPhaseChange: (state) => phases.push(state.phase),
    });
    expect(phases).toEqual(["sending", "error"]);
    expect(store.getDraft(CONV_MAIN)?.text).toBe("Initial prompt");

    const snapshot = store.getDraft(CONV_MAIN);
    const inFlightEditDispatch = vi.fn(async () => {
      store.setDraftText(CONV_MAIN, "Follow-up started while sending");
      return { kind: "accepted_running" as const, accepted: true as const };
    });
    await executeComposerSend({
      target: MAIN_TARGET,
      store,
      requestId: REQ_1,
      submittedDraft: snapshot,
      queueState: makePausedQueueState(MAIN_TARGET),
      dispatchEnvelope: inFlightEditDispatch,
    });
    expect(store.getDraft(CONV_MAIN)?.text).toBe("Follow-up started while sending");

    const cleanDispatch = vi.fn(async () => ({
      kind: "accepted_queued" as const,
      accepted: true as const,
    }));
    await executeComposerSend({
      target: MAIN_TARGET,
      store,
      requestId: REQ_1,
      queueState: makePausedQueueState(MAIN_TARGET),
      dispatchEnvelope: cleanDispatch,
    });
    expect(store.getDraft(CONV_MAIN)).toBeUndefined();
  });

  it("reconciles an uncertain compact using its original binding and request, not the draft", async () => {
    const storage = makeMemoryStorage();
    const store = createInteractionTargetStore({ storage });
    const scope = getComposerSendScope(null, CONV_MAIN);
    store.setDraftText(CONV_MAIN, "Keep this text");
    const dispatch = vi.fn(async (_envelope: CommandEnvelope) => {
      throw new Error("Lost connection after sending");
    });
    const compact = {
      target: MAIN_TARGET,
      store,
      submittedDraft: null,
      text: "/compact",
      requestId: REQ_1,
      queueState: createDefaultQueueState(MAIN_TARGET),
      dispatchEnvelope: dispatch,
    };
    await executeComposerSend(compact);
    expect(store.getComposerSendState(scope)?.phase).toBe("unknown");
    expect(await executeComposerSend(compact)).toEqual({ status: "blocked" });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({
      command: "main.send",
      expectedVersion: 3,
      requestId: REQ_1,
      payload: { botId: BOT_ALPHA, text: "/compact" },
    });
    store.flushPersistence();
    const reloaded = createInteractionTargetStore({ storage });
    const retry = vi.fn(async () => ({
      kind: "accepted_running" as const,
      accepted: true as const,
      messageId: "compact-result",
    }));
    await retryComposerSend(reloaded, scope, retry);
    expect(retry).toHaveBeenCalledExactlyOnceWith(dispatch.mock.calls[0]?.[0]);
    expect(reloaded.getDraft(CONV_MAIN)?.text).toBe("Keep this text");
    expect(reloaded.getComposerSendState(scope)).toEqual({
      phase: "accepted_running",
      requestId: REQ_1,
      compaction: { messageId: "compact-result", expectedVersion: 3 },
    });
  });

  it("freezes fresh sends and replays the original envelope while an outcome is uncertain", async () => {
    const storage = makeMemoryStorage();
    const store = createInteractionTargetStore({ storage });
    store.setDraftText(CONV_MAIN, "Original message");
    const scope = getComposerSendScope(null, CONV_MAIN);
    const queueState = createDefaultQueueState(MAIN_TARGET);
    const stateAtDispatch = vi.fn();
    const unknownDispatch = vi.fn(async (_envelope: CommandEnvelope) => {
      stateAtDispatch(createInteractionTargetStore({ storage }).getComposerSendState(scope));
      return { kind: "unknown" as const, accepted: false as const };
    });
    await executeComposerSend({
      target: MAIN_TARGET,
      store,
      requestId: REQ_1,
      queueState,
      dispatchEnvelope: unknownDispatch,
    });
    expect(stateAtDispatch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        phase: "unknown",
        requestId: REQ_1,
        submission: expect.objectContaining({ envelope: unknownDispatch.mock.calls[0]?.[0] }),
      }),
    );
    expect(store.getComposerSendState(scope)).toMatchObject({ phase: "unknown", requestId: REQ_1 });
    expect(
      resolveComposerSubmitEligibility({
        target: MAIN_TARGET,
        draft: store.getDraft(CONV_MAIN),
        queueState,
        sendPhase: "unknown",
      }).canSubmit,
    ).toBe(false);

    const freshRequest = RequestId.make("fresh-request");
    const reloaded = createInteractionTargetStore({ storage });
    expect(reloaded.getComposerSendState(scope)).toMatchObject({
      phase: "unknown",
      requestId: REQ_1,
    });
    expect(
      await executeComposerSend({
        target: MAIN_TARGET,
        store: reloaded,
        requestId: freshRequest,
        queueState,
        dispatchEnvelope: unknownDispatch,
      }),
    ).toEqual({ status: "blocked" });
    expect(unknownDispatch).toHaveBeenCalledTimes(1);

    reloaded.setDraftText(CONV_MAIN, "A newer draft");
    const retry = vi.fn(async () => ({
      kind: "accepted_running" as const,
      accepted: true as const,
    }));
    reloaded.flushPersistence();
    vi.spyOn(storage, "setItem").mockImplementationOnce(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });
    expect(await retryComposerSend(reloaded, scope, retry)).toMatchObject({
      kind: "error",
      reason: "storage_write_failed",
    });
    expect(retry).not.toHaveBeenCalled();
    expect(reloaded.getComposerSendState(scope)).toMatchObject({
      phase: "unknown",
      requestId: REQ_1,
      retryBlockedReason: "storage_write_failed",
    });
    await retryComposerSend(reloaded, scope, retry);
    expect(retry).toHaveBeenCalledExactlyOnceWith(unknownDispatch.mock.calls[0]?.[0]);
    expect(retry).toHaveBeenCalledWith(expect.objectContaining({ requestId: REQ_1 }));
    expect(reloaded.getComposerSendState(scope)?.phase).toBe("accepted_running");
    expect(reloaded.getDraft(CONV_MAIN)?.text).toBe("A newer draft");
  });
});

it("quarantines in-flight sends through disconnect and requires explicit recovery by the same owner", async () => {
  const storage = makeMemoryStorage();
  const store = createInteractionTargetStore({ storage, session: "unknown" });
  const environmentId = EnvironmentId.make("local");
  const owner = { environmentId, localSubjectId: "owner", canSend: true };
  const scope = getComposerSendScope(environmentId, CONV_MAIN);
  const response = Promise.withResolvers<{ kind: "accepted_running"; accepted: true }>();
  const dispatchEnvelope = vi.fn((_envelope: CommandEnvelope) => response.promise);
  const input = {
    environmentId,
    store,
    target: MAIN_TARGET,
    queueState: createDefaultQueueState(MAIN_TARGET),
    requestId: REQ_1,
    dispatchEnvelope,
  };
  expect(await executeComposerSend(input)).toEqual({ status: "blocked" });
  store.setSession(owner);
  store.setDraftText(CONV_MAIN, "original");
  const original = store.getDraft(CONV_MAIN);
  const pending = executeComposerSend(input);
  store.setSession("unknown");
  expect(retryComposerSend(store, scope, dispatchEnvelope)).toBeNull();
  store.setSession({ ...owner, localSubjectId: "other" });
  store.setDraftText(CONV_MAIN, "other");
  expect(await executeComposerSend({ ...input, submittedDraft: original })).toEqual({
    status: "blocked",
  });
  expect(store.getComposerSendState(scope)).toBeUndefined();
  response.resolve({ kind: "accepted_running", accepted: true });
  await pending;
  expect(store.getDraft(CONV_MAIN)?.text).toBe("other");
  store.setSession({ ...owner, canSend: false });
  expect(retryComposerSend(store, scope, dispatchEnvelope)).toBeNull();
  store.setSession(owner);
  expect(store.getDraft(CONV_MAIN)?.text).toBe("original");
  expect(store.getComposerSendState(scope)?.phase).toBe("unknown");
  expect(dispatchEnvelope).toHaveBeenCalledTimes(1);
  await retryComposerSend(store, scope, dispatchEnvelope);
  expect(dispatchEnvelope).toHaveBeenCalledTimes(2);
  expect(dispatchEnvelope.mock.calls[1]).toEqual(dispatchEnvelope.mock.calls[0]);
});

describe("C4 recovery reconciliation for persisted business rejections", () => {
  it("unfreezes, preserves draft, and surfaces the error when retry returns a correlated persisted business rejection receipt", async () => {
    const storage = makeMemoryStorage();
    const store = createInteractionTargetStore({ storage });
    const scope = getComposerSendScope(null, CONV_MAIN);
    const queueState = createDefaultQueueState(MAIN_TARGET);
    store.setDraftText(CONV_MAIN, "Draft that must survive rejection");

    const initialDispatch = vi.fn(async (_envelope: CommandEnvelope) => {
      throw new Error("Connection dropped before response");
    });
    await executeComposerSend({
      target: MAIN_TARGET,
      store,
      requestId: REQ_1,
      queueState,
      dispatchEnvelope: initialDispatch,
    });
    expect(store.getComposerSendState(scope)?.phase).toBe("unknown");

    const persistedRejectionReceipt = {
      receiptId: ReceiptId.make("receipt-persisted-reject"),
      requestId: REQ_1,
      command: "main.send" as const,
      createdAt: "2026-11-30T00:00:00.000Z",
      outcome: {
        kind: "error" as const,
        error: {
          _tag: "configuration_unavailable" as const,
          message: "Model is unavailable in this workspace.",
          detail: { _tag: "model_readiness" as const, reason: "model_unavailable" as const },
        },
      },
    };
    const retryDispatch = vi.fn(async () => AsyncResult.success(persistedRejectionReceipt));
    const retryClassification = await retryComposerSend(store, scope, retryDispatch);

    expect(retryClassification).toEqual({
      kind: "error",
      accepted: false,
      reason: "model_unavailable",
      message: "Model is unavailable in this workspace.",
    });
    expect(store.getComposerSendState(scope)).toEqual({
      phase: "error",
      requestId: REQ_1,
      reason: "model_unavailable",
      message: "Model is unavailable in this workspace.",
    });
    expect(store.getDraft(CONV_MAIN)?.text).toBe("Draft that must survive rejection");
    // Reloading from storage confirms the frozen submission record was cleared.
    const reloaded = createInteractionTargetStore({ storage });
    expect(reloaded.getComposerSendState(scope)).toBeUndefined();
    expect(reloaded.getDraft(CONV_MAIN)?.text).toBe("Draft that must survive rejection");
  });

  it("stays unknown during retry for transport, permission, internal_fault, mismatched requestId, or non-receipt failures", async () => {
    const cases: ReadonlyArray<{
      readonly name: string;
      readonly result: () => Promise<Parameters<typeof classifyComposerDispatchResult>[0]>;
    }> = [
      {
        name: "transport failure",
        result: async () => {
          throw new Error("socket closed");
        },
      },
      {
        name: "EnvironmentAuthorizationError without receipt",
        result: async () =>
          AsyncResult.fail({ _tag: "EnvironmentAuthorizationError" } as unknown as CommandError),
      },
      {
        name: "bare CommandError failure without CommandReceipt",
        result: async () =>
          AsyncResult.fail({ _tag: "target_invalidated" } as unknown as CommandError),
      },
      {
        name: "permission_denied receipt",
        result: async () =>
          AsyncResult.success({
            receiptId: ReceiptId.make("receipt-perm"),
            requestId: REQ_1,
            command: "main.send" as const,
            createdAt: "2026-11-30T00:00:00.000Z",
            outcome: { kind: "error" as const, error: { _tag: "permission_denied" as const } },
          }),
      },
      {
        name: "internal_fault receipt",
        result: async () =>
          AsyncResult.success({
            receiptId: ReceiptId.make("receipt-fault"),
            requestId: REQ_1,
            command: "main.send" as const,
            createdAt: "2026-11-30T00:00:00.000Z",
            outcome: { kind: "error" as const, error: { _tag: "internal_fault" as const } },
          }),
      },
      {
        name: "mismatched requestId receipt",
        result: async () =>
          AsyncResult.success({
            receiptId: ReceiptId.make("receipt-mismatch"),
            requestId: RequestId.make("other-request-id"),
            command: "main.send" as const,
            createdAt: "2026-11-30T00:00:00.000Z",
            outcome: { kind: "error" as const, error: { _tag: "target_invalidated" as const } },
          }),
      },
      {
        name: "unverified raw classification error",
        result: async () => ({
          kind: "error" as const,
          accepted: false as const,
          reason: "target_invalidated",
        }),
      },
    ];

    for (const testCase of cases) {
      const storage = makeMemoryStorage();
      const store = createInteractionTargetStore({ storage });
      const scope = getComposerSendScope(null, CONV_MAIN);
      store.setDraftText(CONV_MAIN, `Draft for ${testCase.name}`);
      await executeComposerSend({
        target: MAIN_TARGET,
        store,
        requestId: REQ_1,
        queueState: createDefaultQueueState(MAIN_TARGET),
        dispatchEnvelope: vi.fn(async () => ({
          kind: "unknown" as const,
          accepted: false as const,
        })),
      });
      const retryResult = await retryComposerSend(store, scope, vi.fn(testCase.result));
      expect(retryResult, testCase.name).toEqual({
        kind: "unknown",
        accepted: false,
        requestId: REQ_1,
      });
      expect(store.getComposerSendState(scope)?.phase, testCase.name).toBe("unknown");
      expect(store.getDraft(CONV_MAIN)?.text, testCase.name).toBe(`Draft for ${testCase.name}`);
    }
  });

  it("reconciles fork.sendMessage and room.sendMessage persisted rejections and normalizes unknown retries", async () => {
    const targets = [
      {
        name: "fork.sendMessage",
        target: FORK_TARGET,
        conversationId: CONV_FORK,
        command: "fork.sendMessage" as const,
      },
      {
        name: "room.sendMessage",
        target: {
          ...ROOM_TARGET,
          explicitRecipientBotIds: [BOT_ALPHA],
          recipientBotIds: [BOT_ALPHA],
        },
        conversationId: CONV_ROOM,
        command: "room.sendMessage" as const,
        draftText: "Ask @{bot:bot-alpha:Alpha} for room.sendMessage",
      },
    ];

    for (const entry of targets) {
      const storage = makeMemoryStorage();
      const store = createInteractionTargetStore({ storage });
      const scope = getComposerSendScope(null, entry.conversationId);
      const draftText =
        "draftText" in entry && entry.draftText ? entry.draftText : "Draft for " + entry.name;
      store.setDraftText(entry.conversationId, draftText);

      await executeComposerSend({
        target: entry.target,
        store,
        requestId: REQ_1,
        botLabelsById: { [BOT_ALPHA]: "Alpha", [BOT_BETA]: "Beta" },
        queueState: makePausedQueueState(entry.target),
        dispatchEnvelope: vi.fn(async () => ({
          kind: "unknown" as const,
          accepted: false as const,
        })),
      });
      expect(store.getComposerSendState(scope)?.phase, entry.name).toBe("unknown");

      const mismatchedResult = await retryComposerSend(
        store,
        scope,
        vi.fn(async () =>
          AsyncResult.success({
            receiptId: ReceiptId.make("rcpt-mismatch-" + entry.name),
            requestId: RequestId.make("req-other"),
            command: entry.command,
            createdAt: "2026-11-30T00:00:00.000Z",
            outcome: {
              kind: "error" as const,
              error: { _tag: "target_invalidated" as const },
            },
          }),
        ),
      );
      expect(mismatchedResult, entry.name).toEqual({
        kind: "unknown",
        accepted: false,
        requestId: REQ_1,
      });
      expect(store.getComposerSendState(scope)?.phase, entry.name).toBe("unknown");

      const persistedRejection = await retryComposerSend(
        store,
        scope,
        vi.fn(async () =>
          AsyncResult.success({
            receiptId: ReceiptId.make("rcpt-reject-" + entry.name),
            requestId: REQ_1,
            command: entry.command,
            createdAt: "2026-11-30T00:00:00.000Z",
            outcome: {
              kind: "error" as const,
              error: {
                _tag: "configuration_unavailable" as const,
                reason: "model_unavailable" as const,
                message: entry.name + " model unavailable",
              },
            },
          }),
        ),
      );
      expect(persistedRejection, entry.name).toEqual({
        kind: "error",
        accepted: false,
        reason: "configuration_unavailable",
        message: entry.name + " model unavailable",
      });
      expect(store.getComposerSendState(scope), entry.name).toEqual({
        phase: "error",
        requestId: REQ_1,
        reason: "configuration_unavailable",
        message: entry.name + " model unavailable",
      });
      expect(store.getDraft(entry.conversationId)?.text, entry.name).toBe(draftText);
    }
  });
});
