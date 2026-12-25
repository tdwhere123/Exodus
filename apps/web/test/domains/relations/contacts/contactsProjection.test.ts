import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import {
  currentBindingKey,
  emptyDomainProjectionState,
  grantKey,
  roomMemberKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import {
  MessageId,
  type RecipientDelivery,
  type RoomMessage,
} from "@exodus/contracts/conversation";
import type { ServerProvider } from "@exodus/contracts/host";
import {
  BindingId,
  BotId,
  CommandId,
  ConversationId,
  DeliveryId,
  EntityVersion,
  NonNegativeInt,
  ProjectGrantRequestId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  Revision,
  RoomId,
  RunId,
  SourceId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
  type Bot,
} from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  describePresenceJumpTarget,
  formatBotPresenceDimensions,
  mapDomainProjectionToContacts,
} from "~/domains/relations/contacts/contactsProjection";

const NOW = "2026-11-30T10:00:00.000Z";
const PROVIDER_ID = ProviderInstanceId.make("pi-default");

const readyProviders: ReadonlyArray<ServerProvider> = [
  {
    instanceId: PROVIDER_ID,
    driver: ProviderDriverKind.make("pi"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: NOW,
    models: [
      {
        slug: "claude-sonnet-4",
        name: "Claude Sonnet 4",
        shortName: "Sonnet 4",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  },
];

function makeBot(input: {
  id: string;
  name: string;
  avatar?: string | null;
  isMain?: boolean;
  lifecycle?: "active" | "archived" | "deleting" | "deleted";
  createdAt?: string;
  hasModel?: boolean;
}): Bot {
  const base = {
    botId: BotId.make(input.id),
    name: input.name,
    avatar: input.avatar === undefined ? "mira" : input.avatar,
    identityColor: "ember",
    defaultModel:
      input.hasModel === false
        ? null
        : { instanceId: PROVIDER_ID, model: "claude-sonnet-4", effort: "medium" },
    version: EntityVersion.make(1),
    createdAt: input.createdAt ?? NOW,
    updatedAt: NOW,
  };
  if (input.lifecycle === "archived") {
    return { ...base, lifecycle: "archived", deletionBarrierAt: null, isMain: false };
  }
  if (input.lifecycle === "deleting" || input.lifecycle === "deleted") {
    return { ...base, lifecycle: input.lifecycle, deletionBarrierAt: NOW, isMain: false };
  }
  return { ...base, lifecycle: "active", deletionBarrierAt: null, isMain: input.isMain ?? false };
}

describe("contactsProjection", () => {
  it("preserves all 6 presence dimensions simultaneously without collapsing busy/idle and keeps unknown unread as null", () => {
    const botId = BotId.make("bot-mira");
    const convId = ConversationId.make("conv-mira-main");
    const bindingId = BindingId.make("bind-mira-main");
    const threadId = ThreadId.make("thread-mira-main");
    const projectId = ProjectId.make("proj-exodus");
    const workWaitingId = WorkItemId.make("work-waiting");
    const workDoneId = WorkItemId.make("work-done");
    const deliveryId = DeliveryId.make("delivery-new");

    const domainState: DomainProjectionState = {
      ...emptyDomainProjectionState,
      bots: { [botId]: makeBot({ id: botId, name: "Mira", avatar: "mira", isMain: true }) },
      grants: {
        [grantKey(botId, projectId)]: {
          botId,
          projectId,
          status: "active",
          revision: Revision.make(1),
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      conversations: {
        [convId]: {
          conversationId: convId,
          kind: "main",
          botId,
          version: EntityVersion.make(1),
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      bindings: {
        [bindingId]: {
          bindingId,
          conversationId: convId,
          botId,
          kind: "bot_main",
          generation: 1,
          projectId,
          threadId,
          status: "valid",
          invalidationReason: null,
          version: EntityVersion.make(1),
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      currentBindings: {
        [currentBindingKey({ kind: "conversation", conversationId: convId })]: {
          scope: { kind: "conversation", conversationId: convId },
          bindingId,
          version: EntityVersion.make(1),
          updatedAt: NOW,
        },
      },
      workItems: {
        [workWaitingId]: {
          workItemId: workWaitingId,
          title: "Audit design tokens",
          goal: "Audit design tokens",
          completionCondition: "Report ready",
          origin: {
            conversationId: convId,
            bindingId,
            messageId: null,
            initiator: { kind: "bot", botId },
            audience: { kind: "user_private" },
          },
          responsibleBotId: botId,
          projectId,
          currentAttemptId: null,
          result: null,
          artifacts: [],
          status: "waiting",
          waitingReason: "project_grant_approval",
          version: EntityVersion.make(1),
          createdAt: NOW,
          updatedAt: NOW,
        },
        [workDoneId]: {
          workItemId: workDoneId,
          title: "Summarize release notes",
          goal: "Summarize release notes",
          completionCondition: "Notes posted",
          origin: {
            conversationId: convId,
            bindingId,
            messageId: null,
            initiator: { kind: "bot", botId },
            audience: { kind: "user_private" },
          },
          responsibleBotId: botId,
          projectId,
          currentAttemptId: WorkAttemptId.make("attempt-done"),
          result: null,
          artifacts: [],
          status: "completed",
          version: EntityVersion.make(2),
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      projectGrantRequests: {
        [ProjectGrantRequestId.make("pgr-audit")]: {
          requestId: ProjectGrantRequestId.make("pgr-audit"),
          targetKind: "worker_dispatch",
          botId,
          projectId,
          conversationId: convId,
          workItemId: workWaitingId,
          status: "pending",
          reason: "Audit design tokens",
          decidedAt: null,
          version: EntityVersion.make(1),
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      workDeliveries: {
        [deliveryId]: {
          deliveryId,
          workItemId: workDoneId,
          attemptId: WorkAttemptId.make("attempt-done"),
          targetConversationId: convId,
          targetBindingId: bindingId,
          kind: "result_published",
          result: null,
          publishedAt: NOW,
          uiDeliveredAt: NOW,
          userViewedAt: null,
          observedByRunId: null,
          observedAt: null,
          version: EntityVersion.make(1),
        },
      },
    };

    const result = mapDomainProjectionToContacts({
      domainState,
      observationState: emptyObservationProjectionState,
      providers: readyProviders,
      threads: [
        {
          id: threadId,
          source: { latestVisibleMessage: { text: "Deployed the latest build." } },
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          updatedAt: NOW,
          runtime: { status: "running", activeRunId: "run-1" },
          latestRun: { status: "running" },
          runs: [
            { id: RunId.make("run-1"), status: "running" },
            { id: RunId.make("run-2"), status: "queued" },
            { id: RunId.make("run-3"), status: "queued" },
          ],
          queuePause: {
            hold: {
              reason: "user_paused",
              pausedAt: NOW,
            },
          } as never,
        },
      ],
    });

    expect(result.mainBotId).toBe(botId);
    expect(result.activeBots).toHaveLength(1);
    const mira = result.activeBots[0]!;
    expect(mira.portraitSrc).toBeTruthy();
    expect(mira.latestMessagePreview).toBe("Deployed the latest build.");
    expect(result.messagePreviews.get(convId)).toBe(mira.latestMessagePreview);
    expect(mira.opticalCenter).toBeTruthy();
    expect(mira.unreadCount).toBeNull();
    expect(mira.chatting).toBe(true);
    expect(mira.blockingReason).toBe("Audit design tokens");
    expect(mira.resultPreview).toBe("Summarize release notes");

    const presence = mira.presence!;
    expect(presence.dimensions.conversation.isRunning).toBe(true);
    expect(presence.dimensions.conversation.isPausedQueue).toBe(true);
    expect(presence.dimensions.conversation.pausedQueueCount).toBe(2);
    expect(presence.dimensions.backgroundWork.waitingApprovalCount).toBe(1);
    expect(presence.dimensions.pendingAttention.count).toBeGreaterThanOrEqual(1);
    expect(presence.dimensions.newOutcomes.count).toBe(1);
    expect(presence.dimensions.unread).toEqual({ status: "unknown" });
    expect(presence.dimensions.lifecycle.state).toBe("active");

    const rows = formatBotPresenceDimensions(presence);
    expect(rows.map((row) => row.key)).toEqual([
      "conversation",
      "backgroundWork",
      "pendingAttention",
      "newOutcomes",
      "unread",
      "lifecycle",
    ]);
    expect(rows.find((row) => row.key === "conversation")?.value).toContain("Replying");
    expect(rows.find((row) => row.key === "conversation")?.value).toContain("Queue paused (2)");
    expect(rows.find((row) => row.key === "backgroundWork")?.value).toContain(
      "1 awaiting approval",
    );
    expect(rows.find((row) => row.key === "unread")?.value).toBe("Unknown");
    expect(presence.jumpTargets.map((target) => target.kind)).toEqual(
      expect.arrayContaining([
        "pending_attention",
        "paused_queue",
        "background_work",
        "new_outcome",
      ]),
    );
    expect(
      describePresenceJumpTarget(
        presence,
        presence.jumpTargets.find((target) => target.kind === "paused_queue")!,
      ),
    ).toBe("Paused queue (2)");
  });

  it("orders Main Bot first, active Bots next, archived Bots separated, excludes deleted Bots, and maps Rooms with active members and coordinator", () => {
    const mainId = BotId.make("bot-main");
    const activeId = BotId.make("bot-active");
    const archivedId = BotId.make("bot-archived");
    const deletedId = BotId.make("bot-deleted");
    const mainConvId = ConversationId.make("conv-main");
    const roomId = RoomId.make("room-design");
    const roomConvId = ConversationId.make("conv-room-design");
    const projectId = ProjectId.make("proj-exodus");
    const messageId = MessageId.make("msg-1");

    const domainState: DomainProjectionState = {
      ...emptyDomainProjectionState,
      bots: {
        [activeId]: makeBot({
          id: activeId,
          name: "Ren",
          avatar: "ren",
          createdAt: "2026-11-01T00:00:00.000Z",
        }),
        [archivedId]: makeBot({
          id: archivedId,
          name: "OldBot",
          avatar: null,
          lifecycle: "archived",
          createdAt: "2026-11-02T00:00:00.000Z",
        }),
        [deletedId]: makeBot({
          id: deletedId,
          name: "GoneBot",
          avatar: null,
          lifecycle: "deleted",
          createdAt: "2026-11-03T00:00:00.000Z",
        }),
        [mainId]: makeBot({
          id: mainId,
          name: "Mira",
          avatar: "mira",
          isMain: true,
          createdAt: "2026-11-04T00:00:00.000Z",
        }),
      },
      conversations: {
        [mainConvId]: {
          conversationId: mainConvId,
          kind: "main",
          botId: mainId,
          version: EntityVersion.make(1),
          createdAt: NOW,
          updatedAt: NOW,
        },
        [roomConvId]: {
          conversationId: roomConvId,
          kind: "room",
          roomId,
          version: EntityVersion.make(1),
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      conversationReadStates: {
        [mainConvId]: {
          conversationId: mainConvId,
          conversationKind: "main",
          cursor: null,
          unreadCount: 4,
          firstUnreadAnchor: null,
          lastDeviceSource: null,
          version: Revision.make(1),
          markedAt: null,
          updatedAt: NOW,
        },
        [roomConvId]: {
          conversationId: roomConvId,
          conversationKind: "room",
          cursor: null,
          unreadCount: 2,
          firstUnreadAnchor: null,
          lastDeviceSource: null,
          version: Revision.make(1),
          markedAt: null,
          updatedAt: NOW,
        },
      },
      rooms: {
        [roomId]: {
          roomId,
          conversationId: roomConvId,
          name: "Design Studio",
          coordinatorBotId: mainId,
          projectId,
          nextSeq: 2,
          revision: Revision.make(1),
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      roomMembers: {
        [roomMemberKey(roomId, mainId)]: {
          roomId,
          botId: mainId,
          status: "active",
          revision: Revision.make(1),
          joinedAt: "2026-11-01T00:00:00.000Z",
          removedAt: null,
          updatedAt: NOW,
        },
        [roomMemberKey(roomId, activeId)]: {
          roomId,
          botId: activeId,
          status: "active",
          revision: Revision.make(1),
          joinedAt: "2026-11-02T00:00:00.000Z",
          removedAt: null,
          updatedAt: NOW,
        },
        [roomMemberKey(roomId, archivedId)]: {
          roomId,
          botId: archivedId,
          status: "removed",
          revision: Revision.make(2),
          joinedAt: "2026-11-01T00:00:00.000Z",
          removedAt: NOW,
          updatedAt: NOW,
        },
      },
      roomMessages: {
        [messageId]: {
          messageId,
          roomId,
          seq: 1,
          author: { kind: "user" },
          sourceId: SourceId.make("src-1"),
          revision: Revision.make(1),
          publicationStatus: "committed",
          replyToMessageId: null,
          mentions: [],
          bodyText: "Let's review the token contrast.",
          nativeSource: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      recipientDeliveries: {
        "deliv-room-1": {
          deliveryId: DeliveryId.make("deliv-room-1"),
          roomId,
          messageId,
          messageRevision: Revision.make(1),
          recipientBotId: activeId,
          bindingId: BindingId.make("bind-room-ren"),
          frozenInput: {
            bindingGeneration: 1,
            modelSelection: {
              instanceId: PROVIDER_ID,
              model: "claude-sonnet-4",
              effort: null,
            },
            sources: [],
          },
          commandId: CommandId.make("cmd-1"),
          retryCount: NonNegativeInt.make(0),
          version: EntityVersion.make(1),
          createdAt: NOW,
          updatedAt: NOW,
          status: "dispatching",
          nativeAcceptance: null,
        },
      },
    };

    const result = mapDomainProjectionToContacts({
      domainState,
      providers: readyProviders,
      projects: [{ id: projectId, title: "Exodus" }],
    });

    expect(result.bots.map((item) => item.id)).toEqual([mainId, activeId, archivedId]);
    expect(result.activeBots.map((item) => item.id)).toEqual([mainId, activeId]);
    expect(result.archivedBots.map((item) => item.id)).toEqual([archivedId]);
    expect(result.activeBots[0]?.unreadCount).toBe(4);
    expect(result.activeBots[1]?.unreadCount).toBeNull();
    expect(result.conversationIdByBotId.get(mainId)).toBe(mainConvId);
    expect(result.botIdByConversationId.get(mainConvId)).toBe(mainId);

    expect(result.rooms).toHaveLength(1);
    const room = result.rooms[0]!;
    expect(room.id).toBe(roomId);
    expect(room.conversationId).toBe(roomConvId);
    expect(room.coordinatorId).toBe(mainId);
    expect(room.members.map((member) => member.id)).toEqual([mainId, activeId]);
    expect(room.projectName).toBe("Exodus");
    expect(room.unreadCount).toBe(2);
    expect(room.latestMessagePreview).toBe("Let's review the token contrast.");
    expect(room.running).toBe(false);
    expect(result.conversationIdByRoomId.get(roomId)).toBe(roomConvId);

    const threadId = ThreadId.make("room-projection-thread");
    const runId = RunId.make("room-projection-run");
    const delivery = domainState.recipientDeliveries["deliv-room-1"]!;
    const bindingId = delivery.bindingId!;
    const scope = {
      kind: "room_member",
      roomId,
      botId: activeId,
      scopeProjectId: projectId,
    } as const;
    const accepted: DomainProjectionState = {
      ...domainState,
      bindings: {
        [bindingId]: {
          bindingId,
          conversationId: roomConvId,
          botId: activeId,
          kind: "room_member",
          generation: 1,
          projectId,
          threadId,
          status: "valid",
          invalidationReason: null,
          version: EntityVersion.make(1),
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      currentBindings: {
        [currentBindingKey(scope)]: {
          scope,
          bindingId,
          version: EntityVersion.make(1),
          updatedAt: NOW,
        },
      },
      recipientDeliveries: {
        "deliv-room-1": {
          ...delivery,
          status: "native_accepted",
          nativeAcceptance: { threadId, runId },
        },
      },
    };
    const projectPresence = (status: string, id = threadId) =>
      mapDomainProjectionToContacts({
        domainState: accepted,
        threads: [
          {
            id,
            hasPendingApprovals: false,
            hasPendingUserInput: false,
            updatedAt: NOW,
            latestRun: { status, runId },
          },
        ],
      });
    expect(projectPresence("completed").rooms[0]?.running).toBe(false);
    expect(projectPresence("queued").rooms[0]?.running).toBe(false);
    expect(projectPresence("interrupted").rooms[0]?.running).toBe(false);
    expect(projectPresence("running", ThreadId.make("unrelated-thread")).rooms[0]?.running).toBe(
      false,
    );
    const runningRoom = projectPresence("running");
    expect(runningRoom.rooms[0]?.running).toBe(true);
    const bot = runningRoom.bots.find(({ id }) => id === activeId);
    expect(bot?.presence?.dimensions.conversation.isRunning).toBe(true);
    expect(bot).toMatchObject({ running: false, chatting: false });
    expect(bot?.runningPreview).toBeUndefined();
  });

  it("summarizes several Rooms in one pass without mixing timeline order or delivery state", () => {
    const makeRoom = (id: string) => ({
      roomId: RoomId.make(id),
      conversationId: ConversationId.make(`conv-${id}`),
      name: id,
      coordinatorBotId: BotId.make("coordinator"),
      projectId: null,
      nextSeq: 10,
      revision: Revision.make(1),
      createdAt: NOW,
      updatedAt: NOW,
    });
    const a = makeRoom("a");
    const b = makeRoom("b");
    const c = makeRoom("c");
    const message = (
      roomId: RoomId,
      id: string,
      seq: number,
      bodyText: string,
      createdAt = NOW,
    ): RoomMessage => ({
      roomId,
      messageId: MessageId.make(id),
      seq,
      bodyText,
      createdAt,
      author: { kind: "user" },
      sourceId: SourceId.make(`src-${id}`),
      revision: Revision.make(1),
      publicationStatus: "committed",
      replyToMessageId: null,
      mentions: [],
      nativeSource: null,
      updatedAt: NOW,
    });
    const threadId = ThreadId.make("active");
    const runId = RunId.make("active-run");
    const receipt = (id: string) => ({
      deliveryId: DeliveryId.make(id),
      roomId: a.roomId,
      messageId: MessageId.make("winner"),
      messageRevision: Revision.make(1),
      recipientBotId: BotId.make("bot-room"),
      bindingId: BindingId.make("room-binding"),
      commandId: CommandId.make(`command-${id}`),
      retryCount: NonNegativeInt.make(0),
      version: EntityVersion.make(1),
      createdAt: NOW,
      updatedAt: NOW,
      frozenInput: {
        bindingGeneration: 1,
        modelSelection: { instanceId: PROVIDER_ID, model: "test", effort: null },
        sources: [],
      },
      status: "rejected" as const,
      nativeAcceptance: null,
    });
    let messageScans = 0;
    let deliveryScans = 0;
    const domainState: DomainProjectionState = {
      ...emptyDomainProjectionState,
      rooms: { c, b, a },
      roomMessages: new Proxy<Record<string, RoomMessage>>(
        {
          winner: message(a.roomId, "winner", 3, "  latest  "),
          older: message(a.roomId, "older", 3, "earlier id"),
          z: message(a.roomId, "z", 3, "earlier time", "2026-11-29T10:00:00.000Z"),
          later: message(a.roomId, "later", 2, "lower seq", "2026-12-01T10:00:00.000Z"),
          deleted: { ...message(a.roomId, "deleted", 4, "gone"), publicationStatus: "deleted" },
          partial: { ...message(a.roomId, "partial", 5, "draft"), publicationStatus: "publishing" },
          blank: message(a.roomId, "blank", 5, "  \n "),
          other: message(b.roomId, "other", 8, "other room"),
        },
        {
          ownKeys(target) {
            messageScans++;
            return Reflect.ownKeys(target);
          },
        },
      ),
      recipientDeliveries: new Proxy<Record<string, RecipientDelivery>>(
        {
          first: { ...receipt("first"), errorMessage: "  first reason " },
          second: { ...receipt("second"), errorMessage: "second reason" },
          explicit: { ...receipt("explicit"), roomId: b.roomId, errorMessage: "  " },
          active: {
            ...receipt("active"),
            status: "native_accepted",
            nativeAcceptance: { threadId, runId },
          },
          orphan: {
            ...receipt("orphan"),
            roomId: RoomId.make("absent-room"),
            messageId: MessageId.make("absent"),
          },
        },
        {
          ownKeys(target) {
            deliveryScans++;
            return Reflect.ownKeys(target);
          },
        },
      ),
    };
    const { rooms } = mapDomainProjectionToContacts({
      domainState,
      threads: [
        {
          id: threadId,
          latestRun: { status: "running", runId },
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          updatedAt: NOW,
        },
      ],
    });
    expect(rooms).toMatchObject([
      { id: a.roomId, latestMessagePreview: "latest", failedReason: "first reason", running: true },
      {
        id: b.roomId,
        latestMessagePreview: "other room",
        failedReason: "Delivery failed",
        running: false,
      },
      { id: c.roomId, latestMessagePreview: null, running: false },
    ]);
    expect(rooms[2]?.failedReason).toBeUndefined();
    expect([messageScans, deliveryScans]).toEqual([1, 1]);
  });

  it("surfaces Room blockingReason from pending attention", () => {
    const botId = BotId.make("bot-lin");
    const botConvId = ConversationId.make("conv-lin");
    const roomId = RoomId.make("room-ops");
    const roomConvId = ConversationId.make("conv-room-ops");
    const projectId = ProjectId.make("proj-ops");

    const domainState: DomainProjectionState = {
      ...emptyDomainProjectionState,
      bots: {
        [botId]: {
          botId,
          name: "Lin",
          avatar: null,
          identityColor: "mint",
          defaultModel: {
            instanceId: PROVIDER_ID,
            model: "claude-sonnet-4",
            effort: null,
          },
          lifecycle: "active",
          isMain: true,
          version: EntityVersion.make(1),
          deletionBarrierAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      rooms: {
        [roomId]: {
          roomId,
          conversationId: roomConvId,
          name: "Ops Room",
          projectId,
          coordinatorBotId: botId,
          nextSeq: 1,
          revision: Revision.make(1),
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      roomMembers: {
        [roomMemberKey(roomId, botId)]: {
          roomId,
          botId,
          status: "active",
          revision: Revision.make(1),
          joinedAt: NOW,
          removedAt: null,
          updatedAt: NOW,
        },
      },
      conversations: {
        [botConvId]: {
          conversationId: botConvId,
          kind: "main",
          botId,
          version: EntityVersion.make(1),
          createdAt: NOW,
          updatedAt: NOW,
        },
        [roomConvId]: {
          conversationId: roomConvId,
          kind: "room",
          roomId,
          version: EntityVersion.make(1),
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      projectGrantRequests: {
        [ProjectGrantRequestId.make("pgr-room-1")]: {
          requestId: ProjectGrantRequestId.make("pgr-room-1"),
          targetKind: "worker_dispatch",
          botId,
          projectId,
          conversationId: roomConvId,
          workItemId: null,
          status: "pending",
          reason: "Grant repo access for Ops Room",
          decidedAt: null,
          version: EntityVersion.make(1),
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
    };

    const result = mapDomainProjectionToContacts({
      domainState,
      observationState: emptyObservationProjectionState,
      providers: readyProviders,
    });

    expect(result.rooms[0]?.blockingReason).toBe("Lin awaits project permission");
  });
});
