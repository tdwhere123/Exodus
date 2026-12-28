import { canReadRegisteredProject } from "@exodus/client-runtime/protocol/projection";
import {
  selectActiveRoomMembers,
  selectRoomCoordinator,
} from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotId, ConversationId, ProjectId, RoomId } from "@exodus/contracts/protocol/identity";
import type { ConversationDraft } from "../target/interactionTargetTypes";

import { extractStructuredMentions } from "../controls/composerMentions";
import type { ConversationQueueState } from "../queue/queueTypes";
import type { InteractionTargetStore } from "../target/interactionTargetStore";
import type { RoomComposerTargetBinding } from "./composerTypes";

type RoomRecipientInput = Pick<
  RoomComposerTargetBinding,
  | "activeMemberBotIds"
  | "coordinatorBotId"
  | "explicitRecipientBotIds"
  | "roomRecipientSelectionInvalid"
>;

export function projectRoomRecipientMembership(state: DomainProjectionState, roomId: RoomId) {
  const members = selectActiveRoomMembers(state, roomId).flatMap(({ botId }) => {
    const bot = state.bots[botId];
    return bot?.lifecycle === "active" ? [bot] : [];
  });
  const coordinatorView = selectRoomCoordinator(state, roomId);
  const coordinator = coordinatorView?.isValid ? coordinatorView.bot : null;
  return {
    members,
    coordinator,
    activeMemberBotIds: members.map(({ botId }) => botId),
    coordinatorBotId: coordinator?.botId ?? null,
  };
}

export function roomDraftRecipients(draft: ConversationDraft | undefined) {
  const selected = draft?.roomRecipientBotIds ?? [];
  return draft?.replyBotId ? [...new Set([draft.replyBotId, ...selected])] : selected;
}

export function roomProjectRecipients(
  state: DomainProjectionState,
  memberIds: readonly BotId[],
  projectId: ProjectId | null,
) {
  return new Set(
    memberIds.filter((id) => projectId !== null && canReadRegisteredProject(state, id, projectId)),
  );
}

export function resolveEffectiveRoomRecipients(
  input: RoomRecipientInput & { readonly mentionedBotIds?: readonly BotId[] | undefined },
  text: string,
) {
  const mentionRanges: { readonly botId: BotId; readonly start: number; readonly end: number }[] =
    [];
  const extracted =
    input.mentionedBotIds !== undefined && text === ""
      ? {
          plainText: "",
          mentionedBotIds: input.mentionedBotIds,
          filePaths: [],
          roomMentions: [],
          messageContext: undefined,
        }
      : extractStructuredMentions(text, "room", (botId, start, end) =>
          mentionRanges.push({ botId, start, end }),
        );
  const mentionedIds = input.mentionedBotIds ?? extracted.mentionedBotIds;
  const explicitBotIds = [...new Set([...mentionedIds, ...input.explicitRecipientBotIds])];
  const active = new Set(input.activeMemberBotIds);
  const unavailableBotIds = explicitBotIds.filter((id) => !active.has(id));
  const coordinator = input.coordinatorBotId;
  const defaultBotIds = coordinator !== null && active.has(coordinator) ? [coordinator] : [];
  const blockedReason =
    input.roomRecipientSelectionInvalid === true
      ? ("blocked_invalid_recipient_selection" as const)
      : unavailableBotIds.length > 0
        ? ("blocked_removed_recipient" as const)
        : explicitBotIds.length === 0 && defaultBotIds.length === 0
          ? ("no_active_coordinator" as const)
          : null;
  return {
    extracted,
    mentionRanges,
    explicitBotIds,
    unavailableBotIds,
    recipientBotIds:
      blockedReason !== null ? [] : explicitBotIds.length === 0 ? defaultBotIds : explicitBotIds,
    blockedReason,
  };
}

export type EffectiveRoomRecipients = ReturnType<typeof resolveEffectiveRoomRecipients>;

export function roomRecordConflict(
  routing: EffectiveRoomRecipients,
  hasAttachments: boolean,
  hasContext: boolean,
  hasQueueAction: boolean,
) {
  return (
    routing.explicitBotIds.length > 0 ||
    routing.blockedReason === "blocked_invalid_recipient_selection" ||
    routing.extracted.messageContext !== undefined ||
    hasAttachments ||
    hasContext ||
    hasQueueAction
  );
}

export function toggleRoomDraftRecipient(
  store: InteractionTargetStore,
  conversationId: ConversationId,
  membership: Pick<RoomRecipientInput, "activeMemberBotIds" | "coordinatorBotId">,
  botId: string,
) {
  const draft = store.getDraft(conversationId);
  const text = draft?.text ?? "";
  const selectedIds = draft?.roomRecipientBotIds ?? [];
  const routing = resolveEffectiveRoomRecipients(
    { ...membership, explicitRecipientBotIds: roomDraftRecipients(draft) },
    text,
  );
  if (routing.explicitBotIds.some((id) => id === botId)) {
    const mentions = routing.mentionRanges.filter((mention) => mention.botId === botId);
    const remainingText = mentions.reduceRight(
      (next, { start, end }) => next.slice(0, start) + next.slice(end),
      text,
    );
    store.setDraftRoomRecipientBotIds(
      conversationId,
      selectedIds.filter((id) => id !== botId),
      {
        ...(mentions.length > 0 ? { text: remainingText } : {}),
        removeReplyRecipient: draft?.replyBotId === botId,
      },
    );
    return;
  }
  const memberId = membership.activeMemberBotIds.find((id) => id === botId);
  if (memberId !== undefined) {
    store.setDraftRoomRecipientBotIds(conversationId, [...selectedIds, memberId]);
  }
}

export function matchesRoomRecipientQueue(
  roomId: RoomId,
  routing: EffectiveRoomRecipients,
  scope: ConversationQueueState["scope"],
) {
  return (
    scope.kind === "room_member" &&
    scope.roomId === roomId &&
    scope.botId === routing.recipientBotIds[0]
  );
}

export interface ParsedRoomDraftRouting {
  readonly recordOnly: boolean;
  readonly roomRecipientBotIds: readonly BotId[] | undefined;
  readonly roomRecipientSelectionInvalid: true | undefined;
  readonly mentionedBotIds: readonly BotId[];
}

const EMPTY_ROOM_DRAFT_ROUTING: ParsedRoomDraftRouting = {
  recordOnly: false,
  roomRecipientBotIds: undefined,
  roomRecipientSelectionInvalid: undefined,
  mentionedBotIds: [],
};

export function serializeRoomDraftRoutingKey(
  store: InteractionTargetStore,
  conversationId: ConversationId | null,
  isRoomConversation: boolean,
): string {
  if (!isRoomConversation || conversationId === null) return "";
  const current = store.getDraft(conversationId);
  if (!current) return "";
  const mentionedBotIds = extractStructuredMentions(current.text ?? "", "room").mentionedBotIds;
  return JSON.stringify([
    roomDraftRecipients(current),
    current.roomRecipientSelectionInvalid === true,
    mentionedBotIds,
    current.recordOnly === true,
  ]);
}

export function parseRoomDraftRoutingKey(key: string): ParsedRoomDraftRouting {
  if (key === "") return EMPTY_ROOM_DRAFT_ROUTING;
  const [explicitIds, invalid, mentionedIds, recordOnly] = JSON.parse(key) as readonly [
    readonly BotId[] | null,
    boolean,
    readonly BotId[],
    boolean,
  ];
  return {
    recordOnly,
    roomRecipientBotIds: explicitIds ?? undefined,
    roomRecipientSelectionInvalid: invalid ? true : undefined,
    mentionedBotIds: mentionedIds,
  };
}
