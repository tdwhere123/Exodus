// @effect-diagnostics nodeBuiltinImport:off - verifies mobile CSS files have zero raw color literals on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  createInteractionTargetStore,
  getComposerSendScope,
  retryComposerSend,
} from "@exodus/client-runtime/conversation/composer";
import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import {
  currentBindingKey,
  emptyDomainProjectionState,
  roomMemberKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { MessageId as ExodusMessageId } from "@exodus/contracts/conversation";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  BindingId,
  BotId,
  CommandId,
  ConversationId,
  DeliveryId,
  EntityVersion,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ProviderInstanceId,
  ReceiptId,
  RequestId,
  Revision,
  RoomId,
  RuntimeRequestId,
  SourceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";

import { projectMobileAttention, type MobileAttentionThreadEntry } from "~/mobile/mobileAttention";
import {
  buildMobileComposerTargetBinding,
  resolveMobileSessionModelSelection,
  submitMobileComposerMessage,
} from "~/mobile/mobileComposer";
import { projectMobileBots, projectMobileRooms } from "~/mobile/mobileContacts";
import {
  projectMainConversationTimeline,
  projectRoomConversationTimeline,
  resolveMobileActiveConversation,
} from "~/mobile/mobileConversation";

const NOW = IsoDateTime.make("2026-12-25T10:00:00.000Z");

const ENV_ID = EnvironmentId.make("env-1");
const PROJ_1 = ProjectId.make("proj-alpha");
const PROJ_2 = ProjectId.make("proj-beta");
const PROJ_SCRATCH = ProjectId.make("proj-scratch");

const BOT_ADA = BotId.make("bot-ada");
const BOT_MIRA = BotId.make("bot-mira");
const BOT_CLARA = BotId.make("bot-clara");

const CONV_ADA = ConversationId.make("conv-ada");
const CONV_MIRA = ConversationId.make("conv-mira");
const CONV_CLARA = ConversationId.make("conv-clara");
const CONV_ROOM = ConversationId.make("conv-room-1");
const ROOM_1 = RoomId.make("room-1");

const BIND_ADA = BindingId.make("bind-ada");
const BIND_MIRA = BindingId.make("bind-mira");
const BIND_CLARA = BindingId.make("bind-clara");
const BIND_ROOM_ADA = BindingId.make("bind-room-ada");

const THREAD_ADA = ThreadId.make("thr-ada");
const THREAD_MIRA = ThreadId.make("thr-mira");
const THREAD_CLARA = ThreadId.make("thr-clara");
const THREAD_ROOM_ADA = ThreadId.make("thr-room-ada");

const PROVIDER_ID = ProviderInstanceId.make("prov-anthropic");

const PROJECTS = [
  { id: PROJ_1, title: "Alpha Repo", isScratch: false },
  { id: PROJ_2, title: "Beta Repo", isScratch: false },
  { id: PROJ_SCRATCH, title: "Scratch", isScratch: true },
] as const;

function makeDomainFixture(): DomainProjectionState {
  const roomMsg1 = ExodusMessageId.make("rmsg-1");
  const roomMsg2 = ExodusMessageId.make("rmsg-2");
  const delivery1 = DeliveryId.make("deliv-1");
  const scopeAda = { kind: "conversation", conversationId: CONV_ADA } as const;
  const scopeMira = { kind: "conversation", conversationId: CONV_MIRA } as const;
  const scopeClara = { kind: "conversation", conversationId: CONV_CLARA } as const;
  const scopeRoomAda = {
    kind: "room_member",
    roomId: ROOM_1,
    botId: BOT_ADA,
    scopeProjectId: null,
  } as const;

  return {
    ...emptyDomainProjectionState,
    bots: {
      [BOT_ADA]: {
        botId: BOT_ADA,
        name: "Ada",
        avatar: "ada",
        identityColor: "grove",
        lifecycle: "active",
        deletionBarrierAt: null,
        isMain: true,
        defaultModel: { instanceId: PROVIDER_ID, model: "claude-sonnet-4.5", effort: "medium" },
        version: EntityVersion.make(3),
        createdAt: NOW,
        updatedAt: NOW,
      },
      [BOT_MIRA]: {
        botId: BOT_MIRA,
        name: "Mira",
        avatar: "mira",
        identityColor: "ocean",
        lifecycle: "active",
        deletionBarrierAt: null,
        isMain: false,
        defaultModel: { instanceId: PROVIDER_ID, model: "claude-opus-4.5", effort: "high" },
        version: EntityVersion.make(2),
        createdAt: NOW,
        updatedAt: NOW,
      },
      [BOT_CLARA]: {
        botId: BOT_CLARA,
        name: "Clara",
        avatar: "clara",
        identityColor: "ember",
        lifecycle: "active",
        deletionBarrierAt: null,
        isMain: false,
        defaultModel: { instanceId: PROVIDER_ID, model: "claude-sonnet-4.5", effort: "low" },
        version: EntityVersion.make(1),
        createdAt: NOW,
        updatedAt: NOW,
      },
    },
    conversations: {
      [CONV_ADA]: {
        conversationId: CONV_ADA,
        kind: "main",
        botId: BOT_ADA,
        version: EntityVersion.make(1),
        createdAt: NOW,
        updatedAt: NOW,
      },
      [CONV_MIRA]: {
        conversationId: CONV_MIRA,
        kind: "main",
        botId: BOT_MIRA,
        version: EntityVersion.make(1),
        createdAt: NOW,
        updatedAt: NOW,
      },
      [CONV_CLARA]: {
        conversationId: CONV_CLARA,
        kind: "main",
        botId: BOT_CLARA,
        version: EntityVersion.make(1),
        createdAt: NOW,
        updatedAt: NOW,
      },
      [CONV_ROOM]: {
        conversationId: CONV_ROOM,
        kind: "room",
        roomId: ROOM_1,
        version: EntityVersion.make(1),
        createdAt: NOW,
        updatedAt: NOW,
      },
    },
    bindings: {
      [BIND_ADA]: {
        bindingId: BIND_ADA,
        kind: "bot_main",
        conversationId: CONV_ADA,
        botId: BOT_ADA,
        projectId: PROJ_2,
        threadId: THREAD_ADA,
        generation: PositiveInt.make(1),
        status: "valid",
        invalidationReason: null,
        version: EntityVersion.make(1),
        createdAt: NOW,
        updatedAt: NOW,
      },
      [BIND_MIRA]: {
        bindingId: BIND_MIRA,
        kind: "bot_main",
        conversationId: CONV_MIRA,
        botId: BOT_MIRA,
        projectId: null,
        threadId: THREAD_MIRA,
        generation: PositiveInt.make(1),
        status: "valid",
        invalidationReason: null,
        version: EntityVersion.make(1),
        createdAt: NOW,
        updatedAt: NOW,
      },
      [BIND_CLARA]: {
        bindingId: BIND_CLARA,
        kind: "bot_main",
        conversationId: CONV_CLARA,
        botId: BOT_CLARA,
        projectId: PROJ_SCRATCH,
        threadId: THREAD_CLARA,
        generation: PositiveInt.make(1),
        status: "valid",
        invalidationReason: null,
        version: EntityVersion.make(1),
        createdAt: NOW,
        updatedAt: NOW,
      },
      [BIND_ROOM_ADA]: {
        bindingId: BIND_ROOM_ADA,
        kind: "room_member",
        conversationId: CONV_ROOM,
        botId: BOT_ADA,
        projectId: null,
        threadId: THREAD_ROOM_ADA,
        generation: PositiveInt.make(1),
        status: "valid",
        invalidationReason: null,
        version: EntityVersion.make(1),
        createdAt: NOW,
        updatedAt: NOW,
      },
    },
    currentBindings: {
      [currentBindingKey(scopeAda)]: {
        scope: scopeAda,
        bindingId: BIND_ADA,
        version: EntityVersion.make(1),
        updatedAt: NOW,
      },
      [currentBindingKey(scopeMira)]: {
        scope: scopeMira,
        bindingId: BIND_MIRA,
        version: EntityVersion.make(1),
        updatedAt: NOW,
      },
      [currentBindingKey(scopeClara)]: {
        scope: scopeClara,
        bindingId: BIND_CLARA,
        version: EntityVersion.make(1),
        updatedAt: NOW,
      },
      [currentBindingKey(scopeRoomAda)]: {
        scope: scopeRoomAda,
        bindingId: BIND_ROOM_ADA,
        version: EntityVersion.make(1),
        updatedAt: NOW,
      },
    },
    rooms: {
      [ROOM_1]: {
        roomId: ROOM_1,
        conversationId: CONV_ROOM,
        name: "Release Room",
        coordinatorBotId: BOT_ADA,
        projectId: null,
        nextSeq: PositiveInt.make(3),
        revision: Revision.make(1),
        createdAt: NOW,
        updatedAt: NOW,
      },
    },
    roomMembers: {
      [roomMemberKey(ROOM_1, BOT_ADA)]: {
        roomId: ROOM_1,
        botId: BOT_ADA,
        status: "active",
        revision: Revision.make(1),
        joinedAt: NOW,
        removedAt: null,
        updatedAt: NOW,
      },
      [roomMemberKey(ROOM_1, BOT_MIRA)]: {
        roomId: ROOM_1,
        botId: BOT_MIRA,
        status: "active",
        revision: Revision.make(1),
        joinedAt: NOW,
        removedAt: null,
        updatedAt: NOW,
      },
    },
    roomMessages: {
      [roomMsg1]: {
        messageId: roomMsg1,
        roomId: ROOM_1,
        seq: PositiveInt.make(1),
        author: { kind: "user" },
        sourceId: SourceId.make("src-room-1"),
        revision: Revision.make(1),
        publicationStatus: "committed",
        replyToMessageId: null,
        mentions: [{ kind: "bot", botId: BOT_ADA, label: "Ada" }],
        bodyText: "@Ada please verify mobile room isolation",
        nativeSource: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
      [roomMsg2]: {
        messageId: roomMsg2,
        roomId: ROOM_1,
        seq: PositiveInt.make(2),
        author: { kind: "bot", botId: BOT_ADA },
        sourceId: SourceId.make("src-room-2"),
        revision: Revision.make(1),
        publicationStatus: "committed",
        replyToMessageId: roomMsg1,
        mentions: [],
        bodyText: "Verified in Release Room.",
        nativeSource: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    },
    recipientDeliveries: {
      [delivery1]: {
        deliveryId: delivery1,
        roomId: ROOM_1,
        messageId: roomMsg1,
        messageRevision: Revision.make(1),
        recipientBotId: BOT_ADA,
        bindingId: BIND_ROOM_ADA,
        frozenInput: {
          bindingGeneration: PositiveInt.make(1),
          modelSelection: {
            instanceId: PROVIDER_ID,
            model: "claude-sonnet-4.5",
            effort: "medium",
          },
          sources: [],
        },
        commandId: CommandId.make("cmd-room-1"),
        status: "native_accepted",
        nativeAcceptance: { threadId: THREAD_ROOM_ADA, runId: null },
        errorCode: null,
        errorMessage: null,
        retryCount: NonNegativeInt.make(0),
        version: EntityVersion.make(2),
        createdAt: NOW,
        updatedAt: NOW,
      },
    },
  };
}

describe("Mobile unified client-runtime authority", () => {
  it("1. isolates Room timeline, deliveries (with version/identity), and send envelopes from Bot Main", async () => {
    const domainState = makeDomainFixture();

    const roomTarget = resolveMobileActiveConversation({
      domainState,
      activeBotId: BOT_ADA,
      activeRoomId: ROOM_1,
      projects: PROJECTS,
      pendingCards: [],
      runningTasks: [],
    });
    expect(roomTarget.kind).toBe("room");
    expect(roomTarget.conversationId).toBe(CONV_ROOM);
    expect(roomTarget.activeConversation?.kind).toBe("room");
    expect(roomTarget.activeConversation?.title).toBe("Release Room");

    const roomTimeline = projectRoomConversationTimeline({
      domainState,
      roomId: ROOM_1,
      roomPendingCards: [],
      pendingBadgeLabel: "待审批",
    });
    expect(roomTimeline).toHaveLength(2);
    expect(roomTimeline[0]).toMatchObject({
      kind: "user",
      text: "@Ada please verify mobile room isolation",
      deliveries: [
        {
          deliveryId: "deliv-1",
          version: 2,
          recipientBotId: BOT_ADA,
          recipientName: "Ada",
          status: "native_accepted",
        },
      ],
    });
    expect(roomTimeline[1]).toMatchObject({
      kind: "assistant",
      authorName: "Ada",
      text: "Verified in Release Room.",
    });

    // Main Bot timeline is completely isolated from Room messages
    const mainTarget = resolveMobileActiveConversation({
      domainState,
      activeBotId: BOT_ADA,
      activeRoomId: null,
      projects: PROJECTS,
      pendingCards: [],
      runningTasks: [],
    });
    expect(mainTarget.kind).toBe("main");
    expect(mainTarget.conversationId).toBe(CONV_ADA);
    const mainTimeline = projectMainConversationTimeline({
      projection: {
        messages: [{ id: "m-ada-1", role: "assistant", text: "Private Ada Main reply" }],
        turnItems: [],
        runtimeRequests: [],
      },
      liveApprovals: [],
      approvalLabels: {
        pending: "待审批",
        completed: "已处理",
        cancelled: "已取消",
        expired: "已过期",
        fallbackTitle: "审批",
      },
    });
    expect(mainTimeline.map((item) => item.text)).toEqual(["Private Ada Main reply"]);

    // Verify send envelope targets room.sendMessage for Room and main.send for Main
    const store = createInteractionTargetStore({
      storage: null,
      session: { environmentId: ENV_ID, localSubjectId: "user-1", canSend: true },
    });
    const dispatched: CommandEnvelope[] = [];
    const acceptDispatch = async (envelope: CommandEnvelope): Promise<CommandReceipt> => {
      dispatched.push(envelope);
      return {
        receiptId: ReceiptId.make("rcpt-1"),
        requestId: envelope.requestId,
        command: envelope.command,
        acceptedAt: NOW,
        outcome: {
          kind: "success",
          value:
            envelope.command === "room.sendMessage"
              ? {
                  message: { messageId: ExodusMessageId.make("rmsg-new") },
                  deliveries: [],
                }
              : {
                  messageId: "m-new",
                  steeredTargetRunId: null,
                },
        },
      } as unknown as CommandReceipt;
    };

    store.setDraftText(CONV_ROOM, "Ship room update");
    const roomBinding = buildMobileComposerTargetBinding({
      target: roomTarget,
      domainState,
      draft: store.getDraft(CONV_ROOM),
    })!;
    await submitMobileComposerMessage({
      store,
      environmentId: ENV_ID,
      target: roomBinding,
      domainState,
      dispatchEnvelope: acceptDispatch,
    });

    store.setDraftText(CONV_ADA, "Private main note");
    const mainBinding = buildMobileComposerTargetBinding({
      target: mainTarget,
      domainState,
      draft: store.getDraft(CONV_ADA),
    })!;
    await submitMobileComposerMessage({
      store,
      environmentId: ENV_ID,
      target: mainBinding,
      domainState,
      dispatchEnvelope: acceptDispatch,
    });

    expect(dispatched.map((env) => env.command)).toEqual(["room.sendMessage", "main.send"]);
    expect(dispatched[0]?.payload).toMatchObject({ roomId: ROOM_1 });
    expect(dispatched[1]?.payload).toMatchObject({ botId: BOT_ADA });
  });

  it("2. persists per-conversation drafts across switches and clears drafts ONLY on accepted receipt", async () => {
    const domainState = makeDomainFixture();
    const store = createInteractionTargetStore({
      storage: null,
      session: { environmentId: ENV_ID, localSubjectId: "user-1", canSend: true },
    });

    // Drafts persist independently per conversation across switches
    store.setDraftText(CONV_ADA, "Draft for Ada");
    store.setDraftText(CONV_ROOM, "Draft for Release Room");
    expect(store.getDraft(CONV_ADA)?.text).toBe("Draft for Ada");
    expect(store.getDraft(CONV_ROOM)?.text).toBe("Draft for Release Room");

    const adaTarget = resolveMobileActiveConversation({
      domainState,
      activeBotId: BOT_ADA,
      activeRoomId: null,
      projects: PROJECTS,
      pendingCards: [],
      runningTasks: [],
    });
    const adaBinding = buildMobileComposerTargetBinding({
      target: adaTarget,
      domainState,
      draft: store.getDraft(CONV_ADA),
    })!;
    const sendScope = getComposerSendScope(ENV_ID, CONV_ADA);

    // Unknown outcome keeps draft intact and enters honest "unknown" recovery phase
    const unknownResult = await submitMobileComposerMessage({
      store,
      environmentId: ENV_ID,
      target: adaBinding,
      domainState,
      requestId: RequestId.make("req-unknown-1"),
      dispatchEnvelope: async () => {
        throw new Error("socket closed");
      },
    });
    expect(unknownResult.status).toBe("dispatched");
    if (unknownResult.status === "dispatched") {
      expect(unknownResult.classification.kind).toBe("unknown");
    }
    expect(store.getDraft(CONV_ADA)?.text).toBe("Draft for Ada");
    expect(store.getComposerSendState(sendScope)?.phase).toBe("unknown");

    // Reconciling via retryComposerSend clears draft ONLY once an accepted receipt arrives
    const retryDispatch = vi.fn(
      async (envelope: CommandEnvelope): Promise<CommandReceipt> =>
        ({
          receiptId: ReceiptId.make("rcpt-ok"),
          requestId: envelope.requestId,
          command: envelope.command,
          acceptedAt: NOW,
          outcome: {
            kind: "success",
            value: { messageId: "m-accepted", steeredTargetRunId: null },
          },
        }) as unknown as CommandReceipt,
    );
    const retryOutcome = await retryComposerSend(store, sendScope, retryDispatch);
    expect(retryDispatch).toHaveBeenCalledTimes(1);
    expect(retryOutcome?.accepted).toBe(true);
    expect(store.getDraft(CONV_ADA)).toBeUndefined();
    expect(store.getDraft(CONV_ROOM)?.text).toBe("Draft for Release Room");
  });

  it("3. aggregates pending attention across ALL Bots & Rooms without injecting into unrelated chats", () => {
    const domainState = makeDomainFixture();
    const mkPendingThread = (
      threadId: ThreadId,
      title: string,
      requestId: string,
    ): MobileAttentionThreadEntry => ({
      id: threadId,
      title,
      updatedAt: NOW,
      source: { pendingRuntimeRequest: null },
      runtimeRequests: [
        {
          id: RuntimeRequestId.make(requestId),
          threadId,
          runId: null,
          nodeId: null,
          kind: "command",
          status: "pending",
          responseCapability: { type: "live" },
          title: `Approve ${title}`,
          prompt: `run ${title}`,
          createdAt: DateTime.makeUnsafe("2026-12-25T10:00:00.000Z"),
          escalatedToUserAt: null,
        } as never,
      ],
      userInputs: [],
      turnItems: [{ requestId: RuntimeRequestId.make(requestId), status: "pending" }],
      approvals: [
        {
          requestId: RuntimeRequestId.make(requestId),
          threadId,
          runId: null,
          title: `Approve ${title}`,
          prompt: `run ${title}`,
          createdAt: NOW,
          responseCapability: "live",
        } as never,
      ],
    });

    const attention = projectMobileAttention({
      domainState,
      observationState: emptyObservationProjectionState,
      threads: [
        mkPendingThread(THREAD_ADA, "Ada Main", "req-ada"),
        mkPendingThread(THREAD_MIRA, "Mira Main", "req-mira"),
        mkPendingThread(THREAD_ROOM_ADA, "Release Room", "req-room"),
      ],
      projects: PROJECTS,
      labels: {
        justNow: "刚刚",
        allow: "允许",
        running: "运行中",
        workspaceTask: "工作区任务",
        fallbackSource: "工作区",
      },
    });

    // All three threads across 2 Bots + 1 Room are surfaced in Inbox attention
    expect(attention.pendingCards).toHaveLength(3);
    expect(attention.pendingCards.map((c) => c.id).toSorted()).toEqual([
      "req-ada",
      "req-mira",
      "req-room",
    ]);
    const roomCard = attention.pendingCards.find((c) => c.id === "req-room");
    expect(roomCard?.roomId).toBe(ROOM_1);
    expect(roomCard?.conversationId).toBe(CONV_ROOM);

    // Clara has NO pending approvals -> Clara's open timeline MUST NOT inject Ada's/Mira's pendingCards[0]
    const claraTimeline = projectMainConversationTimeline({
      projection: {
        messages: [{ id: "m-clara", role: "assistant", text: "Clara is idle." }],
        turnItems: [],
        runtimeRequests: [],
      },
      liveApprovals: [],
      approvalLabels: {
        pending: "待审批",
        completed: "已处理",
        cancelled: "已取消",
        expired: "已过期",
        fallbackTitle: "审批",
      },
    });
    expect(claraTimeline.some((item) => item.kind === "approval")).toBe(false);

    // Room 1 timeline includes ONLY Room 1's approval, not Ada's or Mira's main approvals
    const roomTimeline = projectRoomConversationTimeline({
      domainState,
      roomId: ROOM_1,
      roomPendingCards: attention.pendingCards.filter((card) => card.roomId === ROOM_1),
      pendingBadgeLabel: "待审批",
    });
    const roomApprovals = roomTimeline.filter((item) => item.kind === "approval");
    expect(roomApprovals).toHaveLength(1);
    expect(roomApprovals[0]?.approval?.id).toBe("req-room");
  });

  it("4. keeps unbound projects unbound (never envProjects[0]) and scopes in-chat model selection to the session", () => {
    const domainState = makeDomainFixture();

    const bots = projectMobileBots({
      domainState,
      projects: PROJECTS,
      pendingCards: [],
      runningTasks: [],
      labels: {
        waitingOnUser: "待你确认",
        running: "运行中",
        idle: "空闲",
        runningTaskSummary: "运行中",
        waitingForPrompt: "等待指令",
        defaultModel: "默认模型",
        online: "在线",
        roomSubtitleEmpty: "协作房间",
        formatRoomSubtitle: (names) => `${names} · 协作房间`,
      },
    });

    // Ada is bound to PROJ_2 ("Beta Repo"), NOT PROJECTS[0] ("Alpha Repo")
    expect(bots.find((b) => b.id === BOT_ADA)?.projectName).toBe("Beta Repo");
    // Mira has projectId: null -> stays null (unbound)
    expect(bots.find((b) => b.id === BOT_MIRA)?.projectName).toBeNull();
    // Clara has scratch project -> treated as unbound (null)
    expect(bots.find((b) => b.id === BOT_CLARA)?.projectName).toBeNull();

    // Unbound Room stays null in both contacts summary and active conversation (never "Alpha Repo")
    const rooms = projectMobileRooms({
      domainState,
      projects: PROJECTS,
      pendingCards: [],
      labels: {
        waitingOnUser: "待你确认",
        running: "运行中",
        idle: "空闲",
        runningTaskSummary: "运行中",
        waitingForPrompt: "等待指令",
        defaultModel: "默认模型",
        online: "在线",
        roomSubtitleEmpty: "协作房间",
        formatRoomSubtitle: (names) => `${names} · 协作房间`,
      },
    });
    expect(rooms[0]?.projectName).toBeNull();

    const roomTarget = resolveMobileActiveConversation({
      domainState,
      activeBotId: BOT_ADA,
      activeRoomId: ROOM_1,
      projects: PROJECTS,
      pendingCards: [],
      runningTasks: [],
    });
    expect(roomTarget.projectId).toBeNull();
    expect(roomTarget.projectName).toBeNull();

    // In-chat model selection overrides ONLY that conversation without mutating Bot's defaultModel
    const sessionModelByConversation = {
      [CONV_ADA]: { providerId: PROVIDER_ID, modelId: "claude-opus-4.5" },
    };
    const sessionEffortByConversation = {
      [CONV_ADA]: "high" as const,
    };

    const adaSession = resolveMobileSessionModelSelection({
      conversationId: CONV_ADA,
      botDefaultModelId: domainState.bots[BOT_ADA]!.defaultModel!.model,
      botDefaultEffort: "medium",
      sessionModelByConversation,
      sessionEffortByConversation,
    });
    expect(adaSession).toEqual({ activeModelId: "claude-opus-4.5", activeEffort: "high" });
    // Bot's persisted defaultModel remains completely unchanged
    expect(domainState.bots[BOT_ADA]?.defaultModel?.model).toBe("claude-sonnet-4.5");

    // Another conversation does not inherit Ada's session override
    const miraSession = resolveMobileSessionModelSelection({
      conversationId: CONV_MIRA,
      botDefaultModelId: "claude-sonnet-4.5",
      botDefaultEffort: "medium",
      sessionModelByConversation,
      sessionEffortByConversation,
    });
    expect(miraSession).toEqual({ activeModelId: "claude-sonnet-4.5", activeEffort: "medium" });
  });

  it("5. contains zero raw color literals or private --desk-* tokens across all mobile CSS and TSX", () => {
    const mobileDir = NodePath.resolve(
      NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
      "../../src/mobile",
    );
    const rawColorRe =
      /#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})\b|\brgba?\(|\bhsla?\(|\boklch\(|\boklab\(/iu;
    const files = NodeFS.readdirSync(mobileDir, { encoding: "utf8", recursive: true })
      .map((entry) => entry.replaceAll("\\", "/"))
      .filter((entry) => /\.(?:css|tsx?)$/u.test(entry))
      .toSorted();

    const violations: string[] = [];
    for (const relPath of files) {
      const content = NodeFS.readFileSync(NodePath.join(mobileDir, relPath), "utf8");
      const lines = content.split("\n");
      lines.forEach((line, index) => {
        if (rawColorRe.test(line) || /--desk-/u.test(line)) {
          violations.push(`${relPath}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });
});
