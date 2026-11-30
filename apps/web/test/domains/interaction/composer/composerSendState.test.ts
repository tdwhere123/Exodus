import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ChatAttachment, ComposerContextRecord } from "@exodus/contracts/content";
import type { CommandError, CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ReceiptId,
  RequestId,
  RoomId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { RoomMessage } from "@exodus/contracts/conversation";
import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  shouldSuppressSubmitForIme,
  type ImeKeyboardEventLike,
} from "~/domains/interaction/controls/composerMentions";
import type { ConversationQueueState } from "~/domains/interaction/queue/queueTypes";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import {
  deriveComposerModelSummary,
  deriveComposerTargetBinding,
  deriveConversationQueueStateFromThread,
  deriveMentionBotsFromProjection,
  resolveComposerThreadId,
} from "~/domains/interaction/composer/composerProjection";
import {
  applyComposerMentionSelection,
  buildComposerModelUpdateEnvelope,
  buildComposerScopeModelSelection,
  buildComposerSendEnvelope,
  classifyComposerDispatchResult,
  classifyComposerSendReceipt,
  createDefaultQueueState,
  executeComposerSend,
  formatSelectionChipLabel,
  getComposerQueueScopeKey,
  getComposerScopeKey,
  getKnownComposerBots,
  handleComposerTextareaKeyDown,
  insertComposerDraftTranscript,
  resolveComposerSubmitEligibility,
} from "~/domains/interaction/composer/composerSendState";
import type {
  ComposerTargetBinding,
  ForkComposerTargetBinding,
  MainComposerTargetBinding,
  RoomComposerTargetBinding,
} from "~/domains/interaction/composer/composerTypes";

function makeMemoryStorage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
  };
}

const BOT_ALPHA = BotId.make("bot-alpha");
const BOT_BETA = BotId.make("bot-beta");
const CONV_MAIN = ConversationId.make("conv-main");
const CONV_FORK = ConversationId.make("conv-fork");
const CONV_ROOM = ConversationId.make("conv-room");
const ROOM_ONE = RoomId.make("room-one");
const PROJECT_ONE = ProjectId.make("project-one");
const BINDING_ALPHA = BindingId.make("binding-alpha");
const RUN_ACTIVE = RunId.make("run-active");
const REQ_1 = RequestId.make("req-1");
const PROVIDER_MAIN = ProviderInstanceId.make("provider-pi");

const MAIN_TARGET: MainComposerTargetBinding = {
  kind: "main",
  conversationId: CONV_MAIN,
  botId: BOT_ALPHA,
  targetLabel: "Alpha",
  projectName: null,
  projectId: null,
  expectedVersion: 3,
  botVersion: 7,
};

const FORK_TARGET: ForkComposerTargetBinding = {
  kind: "fork",
  conversationId: CONV_FORK,
  forkConversationId: CONV_FORK,
  botId: BOT_ALPHA,
  targetLabel: "Research fork",
  projectName: "Exodus",
  projectId: PROJECT_ONE,
  expectedVersion: EntityVersion.make(2),
};

const ROOM_TARGET: RoomComposerTargetBinding = {
  kind: "room",
  conversationId: CONV_ROOM,
  roomId: ROOM_ONE,
  targetLabel: "Design Studio",
  projectName: "Exodus",
  projectId: PROJECT_ONE,
  recipientBotIds: [BOT_ALPHA, BOT_BETA],
  recipientBindings: [{ botId: BOT_ALPHA, bindingId: BINDING_ALPHA }],
};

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
  it("builds a native Main send envelope with attachments, selection context, and steer run id", () => {
    const built = buildComposerSendEnvelope({
      target: MAIN_TARGET,
      requestId: REQ_1,
      text: "Inspect @{bot:bot-alpha:Alpha} [app.ts](src/app.ts)",
      attachments: [
        {
          id: "att-img",
          name: "mockup.png",
          mimeType: "image/png",
          sizeBytes: 2048,
        },
        {
          id: "att-txt",
          name: "notes.txt",
          mimeType: "text/plain",
          sizeBytes: 0,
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

    expect(buildComposerModelUpdateEnvelope(FORK_TARGET, null, REQ_1)?.command).toBe(
      "fork.updateModelOverride",
    );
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
  });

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

    const unknownDispatch = vi.fn(async () => ({
      kind: "unknown" as const,
      accepted: false as const,
      requestId: REQ_1,
    }));
    await executeComposerSend({
      target: MAIN_TARGET,
      store,
      requestId: REQ_1,
      queueState: makePausedQueueState(MAIN_TARGET),
      dispatchEnvelope: unknownDispatch,
      onPhaseChange: (state) => phases.push(state.phase),
    });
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
});

describe("CJK IME Enter suppression, voice dictation, and queue/projection helpers", () => {
  it.each<{
    readonly label: string;
    readonly event: ImeKeyboardEventLike;
    readonly composing: boolean;
  }>([
    { label: "isComposing", event: { key: "Enter", isComposing: true }, composing: false },
    { label: "composing flag", event: { key: "Enter" }, composing: true },
    { label: "keyCode 229", event: { key: "Enter", keyCode: 229 }, composing: false },
    { label: "which 229", event: { key: "Enter", which: 229 }, composing: false },
    { label: "Process key", event: { key: "Process", isComposing: true }, composing: false },
  ])("suppresses submit during CJK IME composition ($label)", ({ event, composing }) => {
    const onSubmit = vi.fn();
    const preventDefault = vi.fn();
    expect(shouldSuppressSubmitForIme(event, composing)).toBe(true);
    const handled = handleComposerTextareaKeyDown({
      event: { ...event, preventDefault },
      composing,
      mentionOpen: false,
      mentionCount: 0,
      highlightedIndex: 0,
      onMoveHighlight: vi.fn(),
      onSelectMention: vi.fn(),
      onCloseMentions: vi.fn(),
      onSubmit,
    });
    expect(handled).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it("handles Enter submit, Shift+Enter newline, and mention selection", () => {
    const onSubmit = vi.fn();
    const onSelectMention = vi.fn();
    const preventDefault = vi.fn();

    expect(
      handleComposerTextareaKeyDown({
        event: { key: "Enter", shiftKey: false, preventDefault },
        composing: false,
        mentionOpen: false,
        mentionCount: 0,
        highlightedIndex: 0,
        onMoveHighlight: vi.fn(),
        onSelectMention,
        onCloseMentions: vi.fn(),
        onSubmit,
      }),
    ).toBe(true);
    expect(onSubmit).toHaveBeenCalledTimes(1);

    expect(
      handleComposerTextareaKeyDown({
        event: { key: "Enter", shiftKey: true, preventDefault },
        composing: false,
        mentionOpen: false,
        mentionCount: 0,
        highlightedIndex: 0,
        onMoveHighlight: vi.fn(),
        onSelectMention,
        onCloseMentions: vi.fn(),
        onSubmit,
      }),
    ).toBe(false);
    expect(onSubmit).toHaveBeenCalledTimes(1);

    handleComposerTextareaKeyDown({
      event: { key: "Enter", preventDefault },
      composing: false,
      mentionOpen: true,
      mentionCount: 2,
      highlightedIndex: 1,
      onMoveHighlight: vi.fn(),
      onSelectMention,
      onCloseMentions: vi.fn(),
      onSubmit,
    });
    expect(onSelectMention).toHaveBeenCalledWith(1);
  });

  it("inserts voice transcript, mention tokens, selection chip labels, and derives projections", () => {
    const store = createInteractionTargetStore({ storage: makeMemoryStorage() });
    store.setDraftText(CONV_MAIN, "Hello");
    expect(insertComposerDraftTranscript(store, CONV_MAIN, "world")).toBe(true);
    expect(store.getDraft(CONV_MAIN)?.text).toBe("Hello world");

    const updated = applyComposerMentionSelection({
      store,
      conversationId: CONV_MAIN,
      text: "Ask @al",
      trigger: { kind: "path", query: "al", rangeStart: 4, rangeEnd: 7 },
      candidate: {
        kind: "bot",
        botId: BOT_ALPHA,
        name: "Alpha",
        avatar: null,
        isMain: true,
      },
    });
    expect(updated.text).toBe("Ask @{bot:bot-alpha:Alpha} ");
    expect(store.getDraft(CONV_MAIN)?.text).toBe("Ask @{bot:bot-alpha:Alpha} ");

    expect(
      formatSelectionChipLabel({
        resource: { kind: "file", projectId: PROJECT_ONE, path: "src/app.ts" },
        label: "app.ts",
        excerpt: "line",
        range: { startLine: 4, endLine: 4 },
      }),
    ).toBe("app.ts L4");
    expect(getComposerScopeKey(MAIN_TARGET, { kind: "main", botId: BOT_ALPHA })).toBe(
      `${CONV_MAIN}:main:${BOT_ALPHA}`,
    );
    expect(getComposerQueueScopeKey({ kind: "fork", forkConversationId: CONV_FORK })).toBe(
      `fork:${CONV_FORK}`,
    );
    expect(
      resolveComposerSubmitEligibility({
        target: MAIN_TARGET,
        draft: undefined,
        sendPhase: "idle",
        queueState: makePausedQueueState(MAIN_TARGET, {
          activeRun: {
            runId: RUN_ACTIVE,
            attemptVersion: RunAttemptId.make("att-1"),
            canSteer: true,
          },
        }),
      }),
    ).toEqual({
      hasContent: false,
      canSubmit: false,
      showStopAsPrimary: true,
      showDedicatedStop: false,
    });
    expect(
      buildComposerScopeModelSelection(
        { instanceId: PROVIDER_MAIN, model: "gpt-5", effort: "low" },
        { effort: "high" },
      ),
    ).toEqual({ instanceId: PROVIDER_MAIN, model: "gpt-5", effort: "high" });
    expect(getKnownComposerBots(MAIN_TARGET, []).get(BOT_ALPHA)).toBe("Alpha");

    const domainState = emptyDomainProjectionState;
    expect(
      deriveComposerTargetBinding({
        domainState,
        activeTarget: { conversationId: CONV_MAIN },
        projects: [],
      }),
    ).toBeNull();
    expect(deriveComposerModelSummary(domainState, ROOM_TARGET)).toBeUndefined();
    expect(resolveComposerThreadId(domainState, null)).toBeNull();
    expect(deriveMentionBotsFromProjection(domainState)).toEqual([]);

    const fakeThread = {
      thread: {
        id: ThreadId.make("thread-1"),
        queuePause: { hold: { reason: "user" }, version: 3 },
      },
      messages: [{ id: MessageId.make("msg-q1"), text: "Queued one", attachments: [] }],
      runs: [
        {
          id: RUN_ACTIVE,
          status: "running",
          activeAttemptId: RunAttemptId.make("att-2"),
          ordinal: 1,
          userMessageId: MessageId.make("msg-r1"),
        },
        {
          id: RunId.make("run-q1"),
          status: "queued",
          activeAttemptId: null,
          queuePosition: 1,
          queueRevision: 4,
          ordinal: 2,
          userMessageId: MessageId.make("msg-q1"),
        },
      ],
      runtimeRequests: [{ status: "pending", kind: "user_input" }],
    } as unknown as OrchestrationV2ThreadProjection;

    const derivedQueue = deriveConversationQueueStateFromThread({
      target: MAIN_TARGET,
      thread: fakeThread,
      resourceWait: null,
    });
    expect(derivedQueue.openQuestionCount).toBe(1);
    expect(derivedQueue.queueState.activeRun?.canSteer).toBe(true);
    expect(derivedQueue.queueState.pausedQueue).toEqual({
      isPaused: true,
      pauseVersion: 3,
      heldCount: 1,
    });
  });
});
