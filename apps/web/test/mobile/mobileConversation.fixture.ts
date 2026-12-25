import {
  currentBindingKey,
  emptyDomainProjectionState,
  roomMemberKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { MessageId as ExodusMessageId } from "@exodus/contracts/conversation";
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
  Revision,
  RoomId,
  SourceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
export const NOW = IsoDateTime.make("2026-12-25T10:00:00.000Z");

export const ENV_ID = EnvironmentId.make("env-1");
const PROJ_1 = ProjectId.make("proj-alpha");
const PROJ_2 = ProjectId.make("proj-beta");
const PROJ_SCRATCH = ProjectId.make("proj-scratch");

export const BOT_ADA = BotId.make("bot-ada");
export const BOT_MIRA = BotId.make("bot-mira");
export const BOT_CLARA = BotId.make("bot-clara");

export const CONV_ADA = ConversationId.make("conv-ada");
export const CONV_MIRA = ConversationId.make("conv-mira");
const CONV_CLARA = ConversationId.make("conv-clara");
export const CONV_ROOM = ConversationId.make("conv-room-1");
export const ROOM_1 = RoomId.make("room-1");

const BIND_ADA = BindingId.make("bind-ada");
const BIND_MIRA = BindingId.make("bind-mira");
const BIND_CLARA = BindingId.make("bind-clara");
const BIND_ROOM_ADA = BindingId.make("bind-room-ada");

export const THREAD_ADA = ThreadId.make("thr-ada");
export const THREAD_MIRA = ThreadId.make("thr-mira");
const THREAD_CLARA = ThreadId.make("thr-clara");
export const THREAD_ROOM_ADA = ThreadId.make("thr-room-ada");

export const PROVIDER_ID = ProviderInstanceId.make("prov-anthropic");

export const PROJECTS = [
  { id: PROJ_1, title: "Alpha Repo", isScratch: false },
  { id: PROJ_2, title: "Beta Repo", isScratch: false },
  { id: PROJ_SCRATCH, title: "Scratch", isScratch: true },
] as const;

export function makeDomainFixture(): DomainProjectionState {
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
