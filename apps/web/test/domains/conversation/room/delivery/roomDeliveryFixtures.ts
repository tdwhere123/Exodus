import {
  currentBindingKey,
  emptyDomainProjectionState,
  roomMemberKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import {
  MessageId,
  type RecipientDelivery,
  type RoomMember,
  type RoomMessage,
} from "@exodus/contracts/conversation";
import {
  BindingId,
  BotId,
  CommandId,
  ConversationId,
  DeliveryId,
  EntityVersion,
  NonNegativeInt,
  PositiveInt,
  ProviderInstanceId,
  Revision,
  RoomId,
  RunAttemptId,
  RunId,
  SourceId,
  ThreadId,
  type Bot,
} from "@exodus/contracts/protocol/identity";

import type { RoomDeliveryRun } from "~/domains/conversation/room/delivery/roomDeliveryController";

const now = "2026-11-30T00:00:00.000Z";
export const roomId = RoomId.make("room");
const conversationId = ConversationId.make("room-conversation");
export const coordinatorId = BotId.make("coordinator");
export const adaId = BotId.make("ada");
export const linId = BotId.make("lin");
export const renId = BotId.make("ren");

export function makeRoomMessage(seq: number, patch: Partial<RoomMessage> = {}): RoomMessage {
  return {
    messageId: MessageId.make(`message-${seq}`),
    roomId,
    seq: PositiveInt.make(seq),
    author: { kind: "user" },
    sourceId: SourceId.make(`source-${seq}`),
    revision: Revision.make(1),
    publicationStatus: "committed",
    replyToMessageId: null,
    mentions: [],
    bodyText: "test-message",
    nativeSource: null,
    createdAt: now,
    updatedAt: now,
    ...patch,
  };
}

export const message = makeRoomMessage(1);

function makeBot(botId: BotId, name: string): Bot {
  return {
    botId,
    name,
    avatar: null,
    identityColor: "default",
    defaultModel: null,
    lifecycle: "active",
    deletionBarrierAt: null,
    isMain: false,
    version: EntityVersion.make(1),
    createdAt: now,
    updatedAt: now,
  };
}

export function makeRoomMember(botId: BotId, status: RoomMember["status"] = "active"): RoomMember {
  const fields = { roomId, botId, revision: Revision.make(1), joinedAt: now, updatedAt: now };
  return status === "active"
    ? { ...fields, status, removedAt: null }
    : { ...fields, status, removedAt: now };
}

function makeBinding(botId: BotId) {
  return {
    bindingId: BindingId.make(`binding-${botId}`),
    conversationId,
    botId,
    kind: "room_member",
    generation: PositiveInt.make(1),
    projectId: null,
    threadId: ThreadId.make(`thread-${botId}`),
    status: "valid",
    invalidationReason: null,
    version: EntityVersion.make(1),
    createdAt: now,
    updatedAt: now,
  } as const;
}

export function makeRun(
  botId: BotId,
  status: RoomDeliveryRun["status"] = "running",
): RoomDeliveryRun {
  return {
    id: RunId.make(`run-${botId}`),
    threadId: makeBinding(botId).threadId,
    activeAttemptId: RunAttemptId.make(`attempt-${botId}`),
    startedAt: null,
    status,
  };
}

export function makeDelivery(
  botId: BotId,
  status: RecipientDelivery["status"],
  version = 1,
): RecipientDelivery {
  const binding = makeBinding(botId);
  const run = makeRun(botId);
  const fields = {
    deliveryId: DeliveryId.make(`delivery-${botId}`),
    roomId,
    messageId: message.messageId,
    messageRevision: message.revision,
    recipientBotId: botId,
    bindingId: binding.bindingId,
    commandId: CommandId.make(`command-${botId}`),
    retryCount: NonNegativeInt.make(0),
    version: EntityVersion.make(version),
    createdAt: now,
    updatedAt: now,
    frozenInput: {
      bindingGeneration: binding.generation,
      modelSelection: { instanceId: ProviderInstanceId.make("pi"), model: "test", effort: null },
      sources: [],
    },
  };
  if (status === "native_accepted") {
    return { ...fields, status, nativeAcceptance: { threadId: run.threadId, runId: run.id } };
  }
  return { ...fields, status, nativeAcceptance: null };
}

export function makeRoomState(
  deliveries: readonly RecipientDelivery[] = [],
): DomainProjectionState {
  const bots = [
    makeBot(coordinatorId, "Coordinator"),
    makeBot(adaId, "Ada"),
    makeBot(linId, "Lin"),
    makeBot(renId, "Ren"),
  ];
  return {
    ...emptyDomainProjectionState,
    rooms: {
      [roomId]: {
        roomId,
        conversationId,
        name: "Room",
        coordinatorBotId: coordinatorId,
        projectId: null,
        nextSeq: PositiveInt.make(2),
        revision: Revision.make(1),
        createdAt: now,
        updatedAt: now,
      },
    },
    bots: Object.fromEntries(bots.map((bot) => [bot.botId, bot])),
    roomMembers: Object.fromEntries(
      bots.map(({ botId }) => [roomMemberKey(roomId, botId), makeRoomMember(botId)]),
    ),
    bindings: Object.fromEntries(
      bots.map(({ botId }) => {
        const binding = makeBinding(botId);
        return [binding.bindingId, binding];
      }),
    ),
    currentBindings: Object.fromEntries(
      bots.map(({ botId }) => {
        const binding = makeBinding(botId);
        const scope = { kind: "room_member", roomId, botId, scopeProjectId: null } as const;
        return [
          currentBindingKey(scope),
          { scope, bindingId: binding.bindingId, version: binding.version, updatedAt: now },
        ];
      }),
    ),
    roomMessages: { [message.messageId]: message },
    recipientDeliveries: Object.fromEntries(
      deliveries.map((delivery) => [delivery.deliveryId, delivery]),
    ),
  };
}

export function makeInvitationState() {
  const invitation = makeRoomMessage(2, {
    author: { kind: "bot", botId: coordinatorId },
    mentions: [{ kind: "bot", botId: adaId }],
    replyToMessageId: message.messageId,
    bodyText: "Please review.",
  });
  const delivery = makeDelivery(adaId, "native_accepted");
  const receipt = {
    ...delivery,
    messageId: invitation.messageId,
    frozenInput: {
      ...delivery.frozenInput,
      sources: [{ sourceId: invitation.sourceId, revision: invitation.revision }],
    },
  };
  const base = makeRoomState([receipt]);
  const state: DomainProjectionState = {
    ...base,
    roomMessages: { ...base.roomMessages, [invitation.messageId]: invitation },
  };
  return { state, invitation, receipt };
}
