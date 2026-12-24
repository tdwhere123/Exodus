import { sameDomainRecords } from "../../protocol/projection/projection.ts";
import type { Bot, BotId, RoomId } from "@exodus/contracts/protocol/identity";
import type {
  MessageId,
  RecipientDelivery,
  Room,
  RoomMember,
  RoomMessage,
} from "@exodus/contracts/conversation";

import {
  currentBindingKey,
  grantKey,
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

// A previous binding may still have a running turn during a segment change.
export function selectActiveRoomMemberBindings(state: DomainProjectionState, roomId: RoomId) {
  const room = state.rooms[roomId];
  if (!room) return [];
  return Object.values(state.bindings).filter(
    (binding) =>
      binding.kind === "room_member" &&
      binding.conversationId === room.conversationId &&
      state.roomMembers[roomMemberKey(roomId, binding.botId)]?.status === "active",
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

// Check both sides so insertions, removals and moves between rooms are visible.
function sameRows<T>(
  previous: Readonly<Record<string, T>>,
  next: Readonly<Record<string, T>>,
  belongs: (row: T) => boolean,
) {
  if (previous === next) return true;
  for (const key of Object.keys(previous)) {
    const row = previous[key]!;
    if (row !== next[key] && belongs(row)) return false;
  }
  for (const key of Object.keys(next)) {
    const row = next[key]!;
    if (row !== previous[key] && belongs(row)) return false;
  }
  return true;
}

// Compare immutable records without constructing a partial DomainProjectionState.
// A delivery can refer to a historical binding or a Bot no longer in the room.
export function sameRoomTimelineRecords(
  previous: DomainProjectionState,
  next: DomainProjectionState,
  roomId: RoomId,
): boolean {
  const room = previous.rooms[roomId];
  if (
    room !== next.rooms[roomId] ||
    previous.resync !== next.resync ||
    previous.pendingSnapshot !== next.pendingSnapshot
  )
    return false;
  if (
    !sameRows(previous.roomMembers, next.roomMembers, (member) => member.roomId === roomId) ||
    !sameRows(previous.roomMessages, next.roomMessages, (message) => message.roomId === roomId) ||
    !sameRows(
      previous.recipientDeliveries,
      next.recipientDeliveries,
      (delivery) => previous.roomMessages[delivery.messageId]?.roomId === roomId,
    ) ||
    (room &&
      !sameRows(
        previous.bindings,
        next.bindings,
        (binding) =>
          binding.kind === "room_member" && binding.conversationId === room.conversationId,
      ))
  )
    return false;

  if (previous.roomMessages !== next.roomMessages) {
    // The invitation guard reads the parent by id before checking its room.
    for (const message of Object.values(previous.roomMessages)) {
      const parent = message.replyToMessageId;
      if (
        message.roomId === roomId &&
        parent !== null &&
        previous.roomMessages[parent] !== next.roomMessages[parent]
      )
        return false;
    }
  }
  if (sameDomainRecords(previous, next, ["bots", "bindings", "grants", "currentBindings"]))
    return true;

  const bots = new Set<BotId>();
  for (const member of Object.values(previous.roomMembers)) {
    if (member.roomId === roomId && member.status === "active") bots.add(member.botId);
  }
  for (const message of Object.values(previous.roomMessages)) {
    if (message.roomId !== roomId) continue;
    if (message.author.kind === "bot") bots.add(message.author.botId);
    for (const mention of message.mentions) if (mention.kind === "bot") bots.add(mention.botId);
  }
  for (const delivery of Object.values(previous.recipientDeliveries)) {
    if (previous.roomMessages[delivery.messageId]?.roomId !== roomId) continue;
    if (previous.bindings[delivery.bindingId] !== next.bindings[delivery.bindingId]) return false;
    const botId = resolveDeliveryBotId(previous, delivery);
    if (botId !== undefined) bots.add(botId);
  }
  for (const botId of bots) {
    if (previous.bots[botId] !== next.bots[botId]) return false;
    if (!room) continue;
    if (room.projectId !== null) {
      const key = grantKey(botId, room.projectId);
      if (previous.grants[key] !== next.grants[key]) return false;
    }
    const key = currentBindingKey({
      kind: "room_member",
      roomId,
      botId,
      scopeProjectId: room.projectId,
    });
    const pointer = previous.currentBindings[key];
    if (pointer !== next.currentBindings[key]) return false;
    if (pointer && previous.bindings[pointer.bindingId] !== next.bindings[pointer.bindingId])
      return false;
  }
  return true;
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
    // Contact previews also supply search hits. Only the timeline shows partial replies.
    if (!summary || message.publicationStatus !== "committed") continue;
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

function deliveryVersion(delivery: RecipientDelivery): number {
  return delivery.version ?? delivery.messageRevision;
}

/** Overlays on-demand Room history pages with live projection deltas for one Room. */
export function mergeRoomHistoryIntoProjection(
  state: DomainProjectionState,
  roomId: RoomId,
  history: {
    readonly messages: ReadonlyArray<RoomMessage>;
    readonly recipientDeliveries: ReadonlyArray<RecipientDelivery>;
    readonly mode: "live" | "anchored";
  },
): DomainProjectionState {
  const roomMessages: Record<string, RoomMessage> = {};
  const recipientDeliveries: Record<string, RecipientDelivery> = {};

  for (const [id, message] of Object.entries(state.roomMessages)) {
    if (message.roomId !== roomId) roomMessages[id] = message;
  }
  let oldestSeq: number | null = null;
  const windowMessageIds = new Set<string>();
  for (const message of history.messages) {
    if (message.roomId !== roomId) continue;
    if (oldestSeq === null || message.seq < oldestSeq) {
      oldestSeq = message.seq;
    }
    windowMessageIds.add(message.messageId);
    const live = state.roomMessages[message.messageId];
    roomMessages[message.messageId] =
      live !== undefined && live.revision >= message.revision ? live : message;
  }
  if (history.mode === "live") {
    for (const [id, message] of Object.entries(state.roomMessages)) {
      if (message.roomId !== roomId) continue;
      // Avoid silently stitching out-of-window historical snapshot messages before oldestSeq
      // into the live window (which would create a silent history gap).
      if (oldestSeq !== null && message.seq < oldestSeq) continue;
      const existing = roomMessages[id];
      if (existing === undefined || message.revision >= existing.revision) {
        roomMessages[id] = message;
        windowMessageIds.add(id);
      }
    }
  }

  for (const [id, delivery] of Object.entries(state.recipientDeliveries)) {
    const deliveryRoomId = resolveDeliveryRoomId(state, delivery);
    if (deliveryRoomId !== roomId) recipientDeliveries[id] = delivery;
  }
  for (const delivery of history.recipientDeliveries) {
    if (delivery.roomId !== undefined && delivery.roomId !== roomId) continue;
    const live = state.recipientDeliveries[delivery.deliveryId];
    recipientDeliveries[delivery.deliveryId] =
      live !== undefined && deliveryVersion(live) >= deliveryVersion(delivery) ? live : delivery;
  }
  for (const [id, delivery] of Object.entries(state.recipientDeliveries)) {
    const deliveryRoomId = resolveDeliveryRoomId(state, delivery);
    if (deliveryRoomId !== roomId) continue;
    if (history.mode === "anchored" && !windowMessageIds.has(delivery.messageId)) continue;
    const existing = recipientDeliveries[id];
    if (existing === undefined || deliveryVersion(delivery) >= deliveryVersion(existing)) {
      recipientDeliveries[id] = delivery;
    }
  }

  return {
    ...state,
    roomMessages,
    recipientDeliveries,
  };
}
