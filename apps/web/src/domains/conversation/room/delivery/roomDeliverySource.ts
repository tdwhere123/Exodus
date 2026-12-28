import { selectDeliveriesForMessage } from "@exodus/client-runtime/conversation";
import {
  currentBindingKey,
  canReadRegisteredProject,
  roomMemberKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { MessageId, RoomMessage } from "@exodus/contracts/conversation";
import type { BotId, RoomId } from "@exodus/contracts/protocol/identity";

/** Only a public invitation or reply-to-inviter can originate a delivery from a Bot.
 * Ordinary native replies, including literal @ text, aren't routing instructions. */
export function mayHaveRoomDeliveries(message: RoomMessage) {
  return (
    message.author.kind === "user" ||
    (message.author.kind === "bot" &&
      message.publicationStatus === "committed" &&
      message.nativeSource === null &&
      message.replyToMessageId !== null &&
      message.mentions.length === 1 &&
      message.mentions[0]?.kind === "bot")
  );
}

export function currentMemberBinding(state: DomainProjectionState, roomId: RoomId, botId: BotId) {
  const room = state.rooms[roomId];
  const bot = state.bots[botId];
  if (
    !room ||
    bot?.lifecycle !== "active" ||
    bot.deletionBarrierAt != null ||
    state.roomMembers[roomMemberKey(roomId, botId)]?.status !== "active" ||
    (room.projectId !== null && !canReadRegisteredProject(state, botId, room.projectId))
  )
    return;
  const pointer =
    state.currentBindings[
      currentBindingKey({
        kind: "room_member",
        roomId,
        botId,
        scopeProjectId: room.projectId,
      })
    ];
  const binding = pointer && state.bindings[pointer.bindingId];
  return binding?.status === "valid" &&
    binding.kind === "room_member" &&
    binding.conversationId === room.conversationId &&
    binding.projectId === room.projectId &&
    binding.botId === botId
    ? binding
    : undefined;
}

export function selectRoomMessageDeliveries(
  state: DomainProjectionState,
  roomId: RoomId,
  messageId: MessageId,
) {
  const message = state.roomMessages[messageId];
  if (
    message?.roomId !== roomId ||
    message.publicationStatus === "deleted" ||
    !mayHaveRoomDeliveries(message)
  )
    return [];
  if (message.author.kind === "user") {
    return selectDeliveriesForMessage(state, messageId).filter(
      (delivery) => delivery.roomId === undefined || delivery.roomId === roomId,
    );
  }
  // Only mount the peer's controls for the exact committed public delivery. The
  // Host remains authoritative for admission, grants, and response processing.
  const human =
    message.replyToMessageId === null ? undefined : state.roomMessages[message.replyToMessageId];
  const recipient = message.mentions[0];
  if (
    message.author.kind !== "bot" ||
    human?.roomId !== roomId ||
    human.author.kind !== "user" ||
    human.publicationStatus !== "committed" ||
    recipient?.kind !== "bot" ||
    recipient.botId === message.author.botId ||
    !currentMemberBinding(state, roomId, message.author.botId)
  )
    return [];
  const binding = currentMemberBinding(state, roomId, recipient.botId);
  if (!binding) return [];
  return selectDeliveriesForMessage(state, messageId).filter(
    (delivery) =>
      delivery.roomId === roomId &&
      delivery.messageRevision === message.revision &&
      delivery.recipientBotId === recipient.botId &&
      delivery.bindingId === binding.bindingId &&
      delivery.frozenInput.bindingGeneration === binding.generation &&
      delivery.frozenInput.sources.some(
        ({ sourceId, revision }) => sourceId === message.sourceId && revision === message.revision,
      ) &&
      (delivery.nativeAcceptance === null ||
        delivery.nativeAcceptance.threadId === binding.threadId),
  );
}
