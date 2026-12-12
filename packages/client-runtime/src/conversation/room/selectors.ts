import type { Bot, BotId, RoomId } from "@exodus/contracts/protocol/identity";
import type {
  MessageId,
  RecipientDelivery,
  Room,
  RoomMember,
  RoomMessage,
} from "@exodus/contracts/conversation";

import {
  roomMemberKey,
  type DomainProjectionState,
} from "../../protocol/projection/projectionReducer.ts";

export interface RoomCoordinatorView {
  readonly roomId: RoomId;
  readonly botId: BotId;
  readonly bot: Bot | null;
  readonly member: RoomMember | null;
  readonly isValid: boolean;
}

function resolveDeliveryRoomId(
  state: DomainProjectionState,
  delivery: RecipientDelivery,
): RoomId | undefined {
  if (delivery.roomId !== undefined) return delivery.roomId;
  const messageRoomId = state.roomMessages[delivery.messageId]?.roomId;
  if (messageRoomId !== undefined) return messageRoomId;
  const binding = state.bindings[delivery.bindingId];
  if (binding === undefined || binding.conversationId === null) return undefined;
  const conversation = state.conversations[binding.conversationId];
  return conversation?.kind === "room" ? conversation.roomId : undefined;
}

function resolveDeliveryBotId(
  state: DomainProjectionState,
  delivery: RecipientDelivery,
): BotId | undefined {
  return delivery.recipientBotId ?? state.bindings[delivery.bindingId]?.botId;
}

export function selectRooms(state: DomainProjectionState): ReadonlyArray<Room> {
  return Object.values(state.rooms).sort(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) || left.roomId.localeCompare(right.roomId),
  );
}

export function selectRoomById(state: DomainProjectionState, roomId: RoomId): Room | undefined {
  return state.rooms[roomId];
}

export function selectActiveRoomMembers(
  state: DomainProjectionState,
  roomId: RoomId,
): ReadonlyArray<RoomMember> {
  return Object.values(state.roomMembers)
    .filter((member) => member.roomId === roomId && member.status === "active")
    .sort(
      (left, right) =>
        left.joinedAt.localeCompare(right.joinedAt) || left.botId.localeCompare(right.botId),
    );
}

export function selectRoomCoordinator(
  state: DomainProjectionState,
  roomId: RoomId,
): RoomCoordinatorView | null {
  const room = state.rooms[roomId];
  if (room === undefined) return null;
  const bot = state.bots[room.coordinatorBotId] ?? null;
  const member = state.roomMembers[roomMemberKey(roomId, room.coordinatorBotId)] ?? null;
  const isValid =
    bot !== null && bot.lifecycle === "active" && member !== null && member.status === "active";
  return {
    roomId,
    botId: room.coordinatorBotId,
    bot,
    member,
    isValid,
  };
}

function compareRoomMessages(left: RoomMessage, right: RoomMessage) {
  return (
    left.seq - right.seq ||
    left.createdAt.localeCompare(right.createdAt) ||
    left.messageId.localeCompare(right.messageId)
  );
}

export function selectRoomTimelineMessages(
  state: DomainProjectionState,
  roomId: RoomId,
): ReadonlyArray<RoomMessage> {
  return Object.values(state.roomMessages)
    .filter((message) => message.roomId === roomId)
    .sort(compareRoomMessages);
}

interface RoomContactSummary {
  room: Room;
  latestMessage?: RoomMessage;
  firstRejection?: RecipientDelivery;
  running: boolean;
}

export function selectRoomContactSummaries(
  state: DomainProjectionState,
  runningThreadIds: ReadonlySet<string>,
): ReadonlyArray<Readonly<RoomContactSummary>> {
  const byRoom = new Map<RoomId, RoomContactSummary>();
  for (const room of selectRooms(state)) {
    byRoom.set(room.roomId, { room, running: false });
  }
  if (byRoom.size === 0) return [];

  for (const message of Object.values(state.roomMessages)) {
    const summary = byRoom.get(message.roomId);
    if (!summary || message.publicationStatus === "deleted") continue;
    if (summary.latestMessage && compareRoomMessages(summary.latestMessage, message) > 0) continue;
    if (message.bodyText.trim()) summary.latestMessage = message;
  }

  for (const delivery of Object.values(state.recipientDeliveries)) {
    // A binding alone does not place a receipt in the Room's visible history.
    const roomId = delivery.roomId ?? state.roomMessages[delivery.messageId]?.roomId;
    if (roomId === undefined) continue;
    const summary = byRoom.get(roomId);
    if (!summary) continue;
    if (delivery.status === "rejected") {
      summary.firstRejection ??= delivery;
    } else if (
      delivery.status === "native_accepted" &&
      delivery.nativeAcceptance !== null &&
      runningThreadIds.has(delivery.nativeAcceptance.threadId)
    ) {
      summary.running = true;
    }
  }
  return [...byRoom.values()];
}

export function selectDeliveriesForMessage(
  state: DomainProjectionState,
  messageId: MessageId,
): ReadonlyArray<RecipientDelivery> {
  return Object.values(state.recipientDeliveries)
    .filter((delivery) => delivery.messageId === messageId)
    .sort((left, right) => {
      const leftBot = resolveDeliveryBotId(state, left) ?? "";
      const rightBot = resolveDeliveryBotId(state, right) ?? "";
      return (
        (left.createdAt ?? "").localeCompare(right.createdAt ?? "") ||
        leftBot.localeCompare(rightBot) ||
        left.deliveryId.localeCompare(right.deliveryId)
      );
    });
}

export function selectRoomDeliveriesByMember(
  state: DomainProjectionState,
  roomId: RoomId,
  botId: BotId,
): ReadonlyArray<RecipientDelivery> {
  return Object.values(state.recipientDeliveries)
    .filter(
      (delivery) =>
        resolveDeliveryRoomId(state, delivery) === roomId &&
        resolveDeliveryBotId(state, delivery) === botId,
    )
    .sort((left, right) => {
      const leftSeq = state.roomMessages[left.messageId]?.seq ?? Number.MAX_SAFE_INTEGER;
      const rightSeq = state.roomMessages[right.messageId]?.seq ?? Number.MAX_SAFE_INTEGER;
      return (
        leftSeq - rightSeq ||
        (left.createdAt ?? "").localeCompare(right.createdAt ?? "") ||
        left.deliveryId.localeCompare(right.deliveryId)
      );
    });
}

export function canRetryDelivery(
  delivery: RecipientDelivery,
  state?: DomainProjectionState,
): boolean {
  if (delivery.status !== "rejected") return false;
  if (state === undefined) return true;

  const message = state.roomMessages[delivery.messageId];
  if (message !== undefined && message.publicationStatus === "deleted") return false;

  const roomId = resolveDeliveryRoomId(state, delivery);
  const botId = resolveDeliveryBotId(state, delivery);
  if (roomId !== undefined && botId !== undefined) {
    const member = state.roomMembers[roomMemberKey(roomId, botId)];
    if (member !== undefined && member.status !== "active") return false;
    if (roomId in state.rooms && member === undefined) return false;
  }
  if (botId !== undefined) {
    const bot = state.bots[botId];
    if (bot !== undefined && bot.lifecycle !== "active") return false;
  }
  return true;
}

export function canCancelDelivery(
  delivery: RecipientDelivery,
  options?: {
    readonly nativeRunStatus?:
      | "queued"
      | "running"
      | "completed"
      | "failed"
      | "cancelled"
      | "interrupted";
  },
): boolean {
  if (delivery.status === "accepted" || delivery.status === "dispatching") return true;
  if (delivery.status === "native_accepted") {
    return options?.nativeRunStatus === "queued";
  }
  return false;
}
