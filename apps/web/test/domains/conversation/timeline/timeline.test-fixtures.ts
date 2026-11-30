import type {
  ConversationReadState,
  TimelineWindowAroundResponse,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { OrchestrationV2TurnItem } from "@exodus/contracts/execution";
import {
  BindingId,
  ConversationId,
  MessageId,
  type ProviderThreadId,
  Revision,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";

export const conversationId = ConversationId.make("conversation");
export const firstBinding = BindingId.make("binding-one");
export const secondBinding = BindingId.make("binding-two");
export const createdAt = "2026-01-01T10:00:00.000Z";
const firstRun = RunId.make("run-one");

export function turnItemBase(
  id: string,
  ordinal: number,
  bindingId = firstBinding,
  {
    status = "completed",
    completedAt = DateTime.makeUnsafe(createdAt),
    providerThreadId = null,
  }: {
    readonly status?: OrchestrationV2TurnItem["status"];
    readonly completedAt?: DateTime.Utc | null;
    readonly providerThreadId?: ProviderThreadId | null;
  } = {},
) {
  const timestamp = DateTime.makeUnsafe(createdAt);
  return {
    id: TurnItemId.make(id),
    threadId: ThreadId.make(`thread:${bindingId}`),
    runId: firstRun,
    nodeId: null,
    providerThreadId,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status,
    title: null,
    startedAt: timestamp,
    completedAt,
    updatedAt: timestamp,
  };
}

export function timelineItem(
  id: string,
  displayOrder: number,
  bindingId = firstBinding,
  {
    type = "assistant_message",
    text = id,
    status = "completed",
    streaming = false,
    providerThreadId = null,
  }: {
    readonly type?: "user_message" | "assistant_message";
    readonly text?: string;
    readonly status?: OrchestrationV2TurnItem["status"];
    readonly streaming?: boolean;
    readonly providerThreadId?: ProviderThreadId | null;
  } = {},
): TimelineWindowItem {
  const turnItemId = TurnItemId.make(id);
  const threadId = ThreadId.make(`thread:${bindingId}`);
  const messageId = MessageId.make(`message:${id}`);
  const timestamp = DateTime.makeUnsafe(createdAt);
  const base = turnItemBase(id, displayOrder, bindingId, {
    status,
    completedAt: streaming ? null : timestamp,
    providerThreadId,
  });
  const item: OrchestrationV2TurnItem =
    type === "user_message"
      ? {
          ...base,
          type,
          createdBy: "user",
          creationSource: "web",
          inputIntent: "turn_start",
          messageId,
          text,
          attachments: [],
        }
      : {
          ...base,
          type,
          messageId,
          text,
          streaming,
        };
  return {
    conversationId,
    bindingId,
    bindingGeneration: bindingId === firstBinding ? 1 : 2,
    threadId,
    runId: firstRun,
    projectId: null,
    turnItemId,
    messageId,
    displayOrder,
    textPreview: text,
    createdAt,
    item,
  };
}

export function timelineWindow(
  items: readonly TimelineWindowItem[],
  fields: Partial<TimelineWindowAroundResponse> = {},
): TimelineWindowAroundResponse {
  return {
    conversationId,
    snapshotVersion: 1,
    totalVisibleTurns: items.length,
    items,
    anchor: null,
    targetDisplayOrder: items.at(-1)?.displayOrder ?? 0,
    anchorsInWindow: [],
    hasOlder: false,
    hasNewer: false,
    olderCursor: null,
    newerCursor: null,
    ...fields,
  };
}

export function readState(fields: Partial<ConversationReadState> = {}): ConversationReadState {
  return {
    conversationId,
    conversationKind: "main",
    cursor: null,
    firstUnreadAnchor: null,
    unreadCount: 0,
    version: Revision.make(1),
    lastDeviceSource: null,
    markedAt: null,
    updatedAt: createdAt,
    ...fields,
  };
}
