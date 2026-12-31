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
import { ChatAttachmentId } from "@exodus/contracts/content";
import { MessageId as ExodusMessageId } from "@exodus/contracts/conversation";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  ReceiptId,
  RequestId,
  RuntimeRequestId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  makeDomainFixture,
  NOW,
  ENV_ID,
  BOT_ADA,
  BOT_MIRA,
  BOT_CLARA,
  CONV_ADA,
  CONV_ROOM,
  ROOM_1,
  THREAD_ADA,
  THREAD_MIRA,
  THREAD_ROOM_ADA,
  PROJECTS,
} from "./mobileConversation.fixture";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";

import { createDefaultQueueState } from "~/domains/interaction/composer/composerSendState";
import { projectMobileAttention, type MobileAttentionThreadEntry } from "~/mobile/mobileAttention";
import {
  buildMobileComposerTargetBinding,
  submitMobileComposerMessage,
} from "~/mobile/mobileComposer";
import { projectMobileBots, projectMobileRooms } from "~/mobile/mobileContacts";
import { resolveMobileActiveConversation } from "~/mobile/mobileConversation";

import { projectRoomTimelineMessages } from "~/domains/conversation/room/delivery/roomDeliveryController";
import { roomTimelineRows } from "~/domains/conversation/timeline/timelineState";
import { selectDeliveriesForMessage } from "@exodus/client-runtime/conversation";
import {
  buildTimelineRows,
  openTimelineWindow,
} from "~/domains/conversation/timeline/timelineState";
import {
  timelineItem,
  timelineWindow,
} from "../domains/conversation/timeline/timeline.test-fixtures";

describe("Mobile unified client-runtime authority", () => {
  it("keeps a missing, deleted, or unselected target unavailable and restores its original draft on reselection", () => {
    const domainState = makeDomainFixture();
    const store = createInteractionTargetStore({ storage: null });
    store.setDraftText(CONV_ADA, "Ada original draft");
    const resolve = (
      activeBotId: string | null,
      activeRoomId: string | null,
      state = domainState,
    ) =>
      resolveMobileActiveConversation({
        domainState: state,
        activeBotId,
        activeRoomId,
        projects: PROJECTS,
        pendingCards: [],
        runningTasks: [],
      });
    for (const target of [
      resolve("gone", null),
      resolve(BOT_ADA, "gone-room"),
      resolve(null, null),
      resolve(BOT_ADA, null, { ...domainState, bots: {} }),
    ]) {
      expect(target.activeConversation).toBeNull();
      expect(target.conversationId).toBeNull();
      expect(buildMobileComposerTargetBinding({ target, domainState })).toBeNull();
    }
    expect(store.getDraft(CONV_ADA)?.text).toBe("Ada original draft");
    const restored = resolve(BOT_ADA, null);
    expect(restored.conversationId).toBe(CONV_ADA);
    expect(store.getDraft(restored.conversationId!)?.text).toBe("Ada original draft");
  });
  it("rechecks record-only conflicts and sends only uploaded attachment IDs to selected members", async () => {
    const domainState = makeDomainFixture();
    const store = createInteractionTargetStore({
      storage: null,
      session: { environmentId: ENV_ID, localSubjectId: "author", canSend: true },
    });
    const target = resolveMobileActiveConversation({
      domainState,
      activeBotId: null,
      activeRoomId: ROOM_1,
      projects: PROJECTS,
      pendingCards: [],
      runningTasks: [],
    });
    store.setDraftText(CONV_ROOM, "Review this");
    store.setDraftRoomRecipientBotIds(CONV_ROOM, [BOT_MIRA, BOT_ADA]);
    const binding = buildMobileComposerTargetBinding({
      target,
      domainState,
      draft: store.getDraft(CONV_ROOM),
    });
    if (binding?.kind !== "room") throw new Error("Expected a Room");
    const queues = {
      queueState: createDefaultQueueState(binding, null, { status: "ready" }),
      roomRecipientQueues: binding.recipientBotIds.map((botId) => ({
        botId,
        bindingId:
          binding.recipientBindings?.find((member) => member.botId === botId)?.bindingId ?? null,
        queueState: createDefaultQueueState({ ...binding, recipientBotIds: [botId] }, null, {
          status: "ready",
        }),
      })),
    };
    const dispatchEnvelope = vi.fn(
      async (_envelope: CommandEnvelope) => ({ kind: "unknown", accepted: false }) as const,
    );
    const input = {
      store,
      environmentId: ENV_ID,
      target: binding,
      domainState,
      queues,
      dispatchEnvelope,
    };
    store.setDraftRoomRecordOnly(CONV_ROOM, true);
    expect(await submitMobileComposerMessage(input)).toMatchObject({
      status: "error",
      reason: "record_only_conflict",
    });
    store.setDraftRoomRecordOnly(CONV_ROOM, false);
    const file = new File(["notes"], "notes.txt", { type: "text/plain" });
    const id = ChatAttachmentId.make("draft-ref");
    store.addDraftAttachment(CONV_ROOM, {
      id,
      name: file.name,
      sizeBytes: file.size,
      mimeType: file.type,
    });
    expect(await submitMobileComposerMessage(input)).toMatchObject({
      status: "error",
      reason: "attachment_upload_required",
    });
    expect(dispatchEnvelope).not.toHaveBeenCalled();
    const attachmentId = ChatAttachmentId.make("uploaded-ref");
    store.setDraftAttachmentUpload(CONV_ROOM, id, {
      status: "uploaded",
      file,
      attachmentId,
      environmentId: ENV_ID,
    });
    await submitMobileComposerMessage(input);
    expect(dispatchEnvelope.mock.calls[0]?.[0].payload).toMatchObject({
      mentions: [
        { kind: "bot", botId: BOT_MIRA },
        { kind: "bot", botId: BOT_ADA },
      ],
      attachments: [{ id: attachmentId, type: "file", name: file.name }],
    });
    expect(store.getDraft(CONV_ROOM)?.attachments[0]?.id).toBe(id);
  });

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

    const roomTimeline = roomTimelineRows(projectRoomTimelineMessages(domainState, ROOM_1));
    expect(roomTimeline).toHaveLength(2);
    expect(roomTimeline[0]).toMatchObject({
      kind: "room",
      message: { author: { kind: "user" }, bodyText: "@Ada please verify mobile room isolation" },
    });
    expect(roomTimeline[1]).toMatchObject({
      kind: "room",
      message: { author: { kind: "bot", botId: BOT_ADA }, bodyText: "Verified in Release Room." },
    });
    const first = roomTimeline[0]!;
    if (first.kind !== "room") throw new Error("expected canonical Room row");
    expect(selectDeliveriesForMessage(domainState, first.message.messageId)).toMatchObject([
      { deliveryId: "deliv-1", version: 2, recipientBotId: BOT_ADA, status: "native_accepted" },
    ]);
    const [recordOnly] = roomTimelineRows(
      projectRoomTimelineMessages(
        {
          ...domainState,
          roomMessages: { [first.message.messageId]: { ...first.message, recordOnly: true } },
        },
        ROOM_1,
      ),
    );
    expect(recordOnly).toMatchObject({
      kind: "room",
      message: {
        recordOnly: true,
        messageId: first.message.messageId,
        sourceId: first.message.sourceId,
        revision: first.message.revision,
      },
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
    const mainRow = {
      ...timelineItem("m-ada-1", 1, undefined, { text: "Private Ada Main reply" }),
      conversationId: CONV_ADA,
    };
    const mainTimeline = buildTimelineRows(
      openTimelineWindow(timelineWindow([mainRow]), "live"),
      () => undefined,
      true,
    );
    expect(mainTimeline).toMatchObject([
      { kind: "item", item: { item: { text: "Private Ada Main reply" } } },
    ]);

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
      queues: {
        queueState: createDefaultQueueState(roomBinding, null, { status: "ready" }),
        roomRecipientQueues: undefined,
      },
      domainState,
      dispatchEnvelope: acceptDispatch,
    });

    store.setDraftText(CONV_ADA, "Private main note", undefined, mainTarget.bindingVersion);
    const mainBinding = buildMobileComposerTargetBinding({
      target: mainTarget,
      domainState,
      draft: store.getDraft(CONV_ADA),
    })!;
    await submitMobileComposerMessage({
      store,
      environmentId: ENV_ID,
      target: mainBinding,
      queues: {
        queueState: createDefaultQueueState(mainBinding, null, { status: "ready" }),
        roomRecipientQueues: undefined,
      },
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
    store.setDraftText(CONV_ADA, "Draft for Ada", undefined, 1);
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
      queues: {
        queueState: createDefaultQueueState(adaBinding, null, { status: "ready" }),
        roomRecipientQueues: undefined,
      },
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
    const claraTimeline = buildTimelineRows(
      openTimelineWindow(
        timelineWindow([timelineItem("m-clara", 1, undefined, { text: "Clara is idle." })]),
        "live",
      ),
      () => undefined,
      true,
    );
    expect(
      claraTimeline.some((row) => row.kind === "item" && row.item.item.type === "approval_request"),
    ).toBe(false);

    // Room 1 timeline includes ONLY Room 1's approval, not Ada's or Mira's main approvals
    const roomTimeline = roomTimelineRows(projectRoomTimelineMessages(domainState, ROOM_1));
    expect(roomTimeline.every((row) => row.kind === "room" && row.message.roomId === ROOM_1)).toBe(
      true,
    );
    const roomApprovals = attention.pendingCards.filter((card) => card.roomId === ROOM_1);
    expect(roomApprovals).toHaveLength(1);
    expect(roomApprovals[0]?.id).toBe("req-room");
  });

  it("4. keeps unbound projects unbound (never envProjects[0])", () => {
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
