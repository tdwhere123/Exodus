import {
  makeTimelineRoomHistoryRequest,
  makeTimelineWindowAroundTurnItemRequest,
} from "@exodus/client-runtime/conversation/timeline";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  MessageId,
  type RoomMessage,
  type TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { HistoryLinkTarget } from "@exodus/shared/historyLinks";

import type { TimelineQueries } from "../timeline/timelineQueries";
import { resolveHistoryJumpPlan, resolveRoomCitation } from "./historyNavigation";

export interface HistoryExcerpt {
  readonly author: "user" | "bot" | "system" | "worker";
  readonly name?: string | undefined;
  readonly text: string;
  readonly createdAt: string;
}

export interface HistoryPreview {
  readonly source?: string | undefined;
  readonly before?: HistoryExcerpt | undefined;
  readonly original: HistoryExcerpt;
  readonly after?: HistoryExcerpt | undefined;
}

export type ReadHistoryPreview = (
  target: HistoryLinkTarget,
  signal: AbortSignal,
) => Promise<HistoryPreview | null>;

function excerpt(
  row: TimelineWindowItem | undefined,
  name: string | undefined,
): HistoryExcerpt | undefined {
  if (!row) return;
  const { item, createdAt } = row;
  switch (item.type) {
    case "user_message":
      return {
        author:
          item.createdBy === "system" ? "system" : item.createdBy === "agent" ? "bot" : "user",
        text: item.text,
        createdAt,
      };
    case "assistant_message":
      return item.streaming ? undefined : { author: "bot", name, text: item.text, createdAt };
    case "proposed_plan":
      return { author: "bot", name, text: item.markdown, createdAt };
    case "system_notice":
      return { author: "system", text: item.message, createdAt };
    case "compaction":
    case "handoff":
    case "notification":
      return { author: "system", text: item.summary ?? "", createdAt };
  }
}

export async function readHistoryPreview(
  domainState: DomainProjectionState,
  readWindow: TimelineQueries["windowAround"],
  target: HistoryLinkTarget,
  signal: AbortSignal,
  readRoomHistory?: TimelineQueries["roomHistory"],
): Promise<HistoryPreview | null> {
  const conversation = domainState.conversations[target.conversationId];
  if (!conversation) return null;
  if (conversation.kind === "room") {
    let location = resolveRoomCitation(domainState, target);
    if (
      !location &&
      readRoomHistory &&
      (target.roomSeq !== undefined || target.messageId !== undefined)
    ) {
      const response = await readRoomHistory(
        makeTimelineRoomHistoryRequest({
          roomId: conversation.roomId,
          ...(target.roomSeq !== undefined ? { aroundSeq: target.roomSeq } : {}),
          ...(target.messageId !== undefined
            ? { messageId: MessageId.make(target.messageId) }
            : {}),
          beforeCount: 1,
          afterCount: 1,
        }),
        signal,
      );
      const committed: Array<RoomMessage> = response.messages.filter(
        (message) => message.publicationStatus === "committed",
      );
      const index = committed.findIndex(
        (message) =>
          (target.roomSeq === undefined || message.seq === target.roomSeq) &&
          (target.messageId === undefined || message.messageId === target.messageId) &&
          (target.sourceId === undefined || message.sourceId === target.sourceId) &&
          (target.revision === undefined || message.revision === target.revision),
      );
      if (index >= 0) location = { messages: committed, index };
    }
    if (!location) return null;
    const { messages, index } = location;
    const at = (position: number): HistoryExcerpt | undefined => {
      const message = messages[position];
      if (!message) return;
      const { author, bodyText, createdAt } = message;
      return {
        author: author.kind,
        name: author.kind === "bot" ? domainState.bots[author.botId]?.name : undefined,
        text: bodyText,
        createdAt,
      };
    };
    const original = at(index);
    return original
      ? {
          source: domainState.rooms[conversation.roomId]?.name,
          before: at(index - 1),
          original,
          after: at(index + 1),
        }
      : null;
  }
  const plan = resolveHistoryJumpPlan({ target, domainState });
  if (
    plan.kind !== "anchor" ||
    !("bindingId" in plan.anchor) ||
    (conversation.kind !== "main" && conversation.kind !== "fork")
  )
    return null;
  const { anchor, conversationId } = plan;
  const result = await readWindow(
    makeTimelineWindowAroundTurnItemRequest({
      conversationId,
      ...anchor,
      beforeCount: 1,
      afterCount: 1,
    }),
    signal,
  );
  if (result.conversationId !== conversationId) return null;
  const index = result.items.findIndex(
    (row) =>
      row.conversationId === conversationId &&
      row.bindingId === anchor.bindingId &&
      row.turnItemId === anchor.turnItemId &&
      (target.messageId === undefined || row.messageId === target.messageId),
  );
  const source = domainState.bots[conversation.botId]?.name;
  const at = (position: number) => {
    const row = result.items[position];
    return row?.conversationId === conversationId && row.bindingId === anchor.bindingId
      ? excerpt(row, source)
      : undefined;
  };
  const original = at(index);
  return original ? { source, before: at(index - 1), original, after: at(index + 1) } : null;
}
