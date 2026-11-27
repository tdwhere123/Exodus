import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  MessageId as NativeMessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "../../protocol/identity/baseSchemas.ts";
import { OrchestrationV2TurnItem } from "../../execution/engine/v2TurnItems.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../../protocol/command/primitives.ts";
import { ForkAnchorL1 } from "../fork/fork.ts";
import { AnchorId, BindingId, BotId, ConversationId, EntityVersion, WorkItemId } from "../../protocol/identity/ids.ts";
import { CompactionId, HandoffId } from "../segment/segments.ts";
import { WorkItemStatus, WorkWaitingReason } from "../../work/item/work.ts";

export const ChapterCreateMarkCommand = "chapter.createMark";
export const ChapterRenameMarkCommand = "chapter.renameMark";
export const ChapterDeleteMarkCommand = "chapter.deleteMark";

export const ChapterUserCommands = [
  ChapterCreateMarkCommand,
  ChapterRenameMarkCommand,
  ChapterDeleteMarkCommand,
] as const;

export const ChapterAnchorKind = Schema.Literals([
  "user_mark",
  "project_switch",
  "date_boundary",
  "compaction_hint",
]);
export type ChapterAnchorKind = typeof ChapterAnchorKind.Type;

export const TimelineAnchorKind = Schema.Literals([
  "user_mark",
  "project_switch",
  "date_boundary",
  "compaction_hint",
  "fork_cut_point",
  "worker_dispatch",
]);
export type TimelineAnchorKind = typeof TimelineAnchorKind.Type;

export const ChapterAnchorMetadata = Schema.Struct({
  compactionId: Schema.optionalKey(CompactionId),
  piEntryId: Schema.optionalKey(TrimmedNonEmptyString),
  beforeTokenCount: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
  afterTokenCount: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
  summaryPreview: Schema.optionalKey(Schema.String),
  handoffId: Schema.optionalKey(HandoffId),
  previousProjectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
  dateKey: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ChapterAnchorMetadata = typeof ChapterAnchorMetadata.Type;

export const ChapterAnchor = Schema.Struct({
  anchorId: AnchorId,
  conversationId: ConversationId,
  bindingId: BindingId,
  threadId: ThreadId,
  turnItemId: Schema.NullOr(TurnItemId),
  kind: ChapterAnchorKind,
  title: TrimmedNonEmptyString,
  projectId: Schema.NullOr(ProjectId),
  displayOrder: NonNegativeInt,
  anchoredAt: IsoDateTime,
  metadata: ChapterAnchorMetadata,
  deletedAt: Schema.NullOr(IsoDateTime),
  version: EntityVersion,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type ChapterAnchor = typeof ChapterAnchor.Type;
export const ChapterAnchorProjection = ChapterAnchor;
export type ChapterAnchorProjection = ChapterAnchor;

export const CreateChapterMarkPayload = strictCommandStruct({
  conversationId: ConversationId,
  bindingId: BindingId,
  turnItemId: Schema.NullOr(TurnItemId),
  title: TrimmedNonEmptyString,
});
export type CreateChapterMarkPayload = typeof CreateChapterMarkPayload.Type;

export const RenameChapterMarkPayload = strictCommandStruct({
  anchorId: AnchorId,
  title: TrimmedNonEmptyString,
  expectedVersion: EntityVersion,
});
export type RenameChapterMarkPayload = typeof RenameChapterMarkPayload.Type;

export const DeleteChapterMarkPayload = strictCommandStruct({
  anchorId: AnchorId,
  expectedVersion: EntityVersion,
});
export type DeleteChapterMarkPayload = typeof DeleteChapterMarkPayload.Type;

export const ChapterCommandDescriptors = {
  [ChapterCreateMarkCommand]: defineCommandDescriptor({
    command: ChapterCreateMarkCommand,
    precondition: {},
    payload: CreateChapterMarkPayload,
    result: ChapterAnchor,
  }),
  [ChapterRenameMarkCommand]: defineCommandDescriptor({
    command: ChapterRenameMarkCommand,
    precondition: {},
    payload: RenameChapterMarkPayload,
    result: ChapterAnchor,
  }),
  [ChapterDeleteMarkCommand]: defineCommandDescriptor({
    command: ChapterDeleteMarkCommand,
    precondition: {},
    payload: DeleteChapterMarkPayload,
    result: ChapterAnchor,
  }),
} as const;

export const ChapterCommand = Schema.Union([
  makeCommandEnvelopeSchema(ChapterCommandDescriptors[ChapterCreateMarkCommand]),
  makeCommandEnvelopeSchema(ChapterCommandDescriptors[ChapterRenameMarkCommand]),
  makeCommandEnvelopeSchema(ChapterCommandDescriptors[ChapterDeleteMarkCommand]),
]);
export type ChapterCommand = typeof ChapterCommand.Type;

export const TimelineWindowCursor = TrimmedNonEmptyString.pipe(
  Schema.brand("ExodusTimelineWindowCursor"),
);
export type TimelineWindowCursor = typeof TimelineWindowCursor.Type;

export interface TimelineWindowCursorPayload {
  readonly v: 1;
  readonly conversationId: ConversationId;
  readonly snapshotVersion: number;
  readonly displayOrder: number;
  readonly bindingId: BindingId;
  readonly threadId: ThreadId;
  readonly turnItemId: TurnItemId;
}

const TIMELINE_CURSOR_MAX_LENGTH = 4_096;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function encodeBase64UrlUtf8(input: string): string {
  const bytes = textEncoder.encode(input);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64UrlUtf8(input: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const remainder = padded.length % 4;
  if (remainder === 1) return null;
  const base64 = remainder === 0 ? padded : padded + "=".repeat(4 - remainder);
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) {
      bytes[index] = binary.charCodeAt(index);
    }
    return textDecoder.decode(bytes);
  } catch {
    return null;
  }
}

export function encodeTimelineWindowCursor(
  payload: Omit<TimelineWindowCursorPayload, "v">,
): TimelineWindowCursor {
  const encoded = encodeBase64UrlUtf8(
    JSON.stringify({
      v: 1,
      conversationId: payload.conversationId,
      snapshotVersion: payload.snapshotVersion,
      displayOrder: payload.displayOrder,
      bindingId: payload.bindingId,
      threadId: payload.threadId,
      turnItemId: payload.turnItemId,
    } satisfies TimelineWindowCursorPayload),
  );
  return TimelineWindowCursor.make(encoded);
}

export function decodeTimelineWindowCursor(cursor: string): TimelineWindowCursorPayload | null {
  if (cursor.length === 0 || cursor.length > TIMELINE_CURSOR_MAX_LENGTH) return null;
  const utf8 = decodeBase64UrlUtf8(cursor);
  if (utf8 === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8) as unknown;
  } catch {
    return null;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("v" in parsed) ||
    parsed.v !== 1 ||
    !("conversationId" in parsed) ||
    typeof parsed.conversationId !== "string" ||
    parsed.conversationId.trim().length === 0 ||
    !("snapshotVersion" in parsed) ||
    typeof parsed.snapshotVersion !== "number" ||
    !Number.isInteger(parsed.snapshotVersion) ||
    parsed.snapshotVersion < 0 ||
    !("displayOrder" in parsed) ||
    typeof parsed.displayOrder !== "number" ||
    !Number.isInteger(parsed.displayOrder) ||
    parsed.displayOrder < 0 ||
    !("bindingId" in parsed) ||
    typeof parsed.bindingId !== "string" ||
    parsed.bindingId.trim().length === 0 ||
    !("threadId" in parsed) ||
    typeof parsed.threadId !== "string" ||
    parsed.threadId.trim().length === 0 ||
    !("turnItemId" in parsed) ||
    typeof parsed.turnItemId !== "string" ||
    parsed.turnItemId.trim().length === 0
  ) {
    return null;
  }
  return {
    v: 1,
    conversationId: ConversationId.make(parsed.conversationId),
    snapshotVersion: parsed.snapshotVersion,
    displayOrder: parsed.displayOrder,
    bindingId: BindingId.make(parsed.bindingId),
    threadId: ThreadId.make(parsed.threadId),
    turnItemId: TurnItemId.make(parsed.turnItemId),
  };
}

export const TimelineRulerRequest = Schema.Struct({
  conversationId: ConversationId,
  bucketCount: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 512 }))),
});
export type TimelineRulerRequest = typeof TimelineRulerRequest.Type;

export const TimelineRulerBucket = Schema.Struct({
  bucketIndex: NonNegativeInt,
  startOffset: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  endOffset: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  startDisplayOrder: NonNegativeInt,
  endDisplayOrder: NonNegativeInt,
  turnCount: PositiveInt,
  representativeAnchorId: Schema.NullOr(AnchorId),
  representativeBindingId: BindingId,
  representativeThreadId: ThreadId,
  representativeTurnItemId: TurnItemId,
  projectIds: Schema.Array(ProjectId),
}).check(
  Schema.makeFilter(
    (bucket) =>
      bucket.endOffset >= bucket.startOffset && bucket.endDisplayOrder >= bucket.startDisplayOrder,
    { expected: "monotonic ruler bucket bounds" },
  ),
);
export type TimelineRulerBucket = typeof TimelineRulerBucket.Type;

export const WorkerDispatchAnchorL1 = Schema.Struct({
  anchorId: AnchorId,
  conversationId: ConversationId,
  bindingId: BindingId,
  threadId: ThreadId,
  turnItemId: Schema.NullOr(TurnItemId),
  kind: Schema.Literal("worker_dispatch"),
  title: TrimmedNonEmptyString,
  projectId: Schema.NullOr(ProjectId),
  displayOrder: NonNegativeInt,
  anchoredAt: IsoDateTime,
  workItemId: WorkItemId,
  responsibleBotId: BotId,
  workStatus: WorkItemStatus,
  waitingReason: Schema.NullOr(WorkWaitingReason),
});
export type WorkerDispatchAnchorL1 = typeof WorkerDispatchAnchorL1.Type;

export const TimelineAnchorL1 = Schema.Union([ChapterAnchor, ForkAnchorL1, WorkerDispatchAnchorL1]);
export type TimelineAnchorL1 = typeof TimelineAnchorL1.Type;

export const TimelineRulerResponse = Schema.Struct({
  conversationId: ConversationId,
  snapshotVersion: NonNegativeInt,
  totalVisibleTurns: NonNegativeInt,
  buckets: Schema.Array(TimelineRulerBucket),
  anchors: Schema.Array(TimelineAnchorL1),
});
export type TimelineRulerResponse = typeof TimelineRulerResponse.Type;

export const TimelineWindowAroundRequest = Schema.Union([
  Schema.Struct({
    conversationId: ConversationId,
    anchorId: AnchorId,
    beforeCount: Schema.optionalKey(NonNegativeInt),
    afterCount: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    conversationId: ConversationId,
    bindingId: BindingId,
    turnItemId: TurnItemId,
    beforeCount: Schema.optionalKey(NonNegativeInt),
    afterCount: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    conversationId: ConversationId,
    cursor: TimelineWindowCursor,
    direction: Schema.Literals(["older", "newer"]),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  }),
]);
export type TimelineWindowAroundRequest = typeof TimelineWindowAroundRequest.Type;

export const TimelineWindowItem = Schema.Struct({
  displayOrder: NonNegativeInt,
  conversationId: ConversationId,
  bindingId: BindingId,
  bindingGeneration: PositiveInt,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  turnItemId: TurnItemId,
  runId: Schema.NullOr(RunId),
  messageId: Schema.NullOr(NativeMessageId),
  item: OrchestrationV2TurnItem,
  textPreview: Schema.String,
  createdAt: IsoDateTime,
});
export type TimelineWindowItem = typeof TimelineWindowItem.Type;

export const TimelineWindowAroundResponse = Schema.Struct({
  conversationId: ConversationId,
  snapshotVersion: NonNegativeInt,
  totalVisibleTurns: NonNegativeInt,
  anchor: Schema.NullOr(TimelineAnchorL1),
  targetDisplayOrder: NonNegativeInt,
  items: Schema.Array(TimelineWindowItem),
  anchorsInWindow: Schema.Array(TimelineAnchorL1),
  olderCursor: Schema.NullOr(TimelineWindowCursor),
  newerCursor: Schema.NullOr(TimelineWindowCursor),
  hasOlder: Schema.Boolean,
  hasNewer: Schema.Boolean,
});
export type TimelineWindowAroundResponse = typeof TimelineWindowAroundResponse.Type;

export const TimelineSearchRequest = Schema.Struct({
  conversationId: ConversationId,
  query: TrimmedNonEmptyString,
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  cursor: Schema.optionalKey(Schema.NullOr(TimelineWindowCursor)),
  order: Schema.optionalKey(Schema.Literals(["chronological", "newest_first"])),
});
export type TimelineSearchRequest = typeof TimelineSearchRequest.Type;

export const TimelineTurnItemType = Schema.Literals([
  "notification",
  "user_message",
  "assistant_message",
  "reasoning",
  "proposed_plan",
  "todo_list",
  "user_input_request",
  "file_change",
  "command_execution",
  "file_search",
  "web_search",
  "approval_request",
  "checkpoint",
  "run_interrupt_request",
  "run_interrupt_result",
  "system_notice",
  "error",
  "compaction",
  "handoff",
  "fork",
  "thread_created",
  "secret_request",
  "link_request",
  "subagent",
  "dynamic_tool",
]) satisfies Schema.Schema<OrchestrationV2TurnItem["type"]>;
export type TimelineTurnItemType = typeof TimelineTurnItemType.Type;

export const TimelineSearchHit = Schema.Struct({
  displayOrder: NonNegativeInt,
  conversationId: ConversationId,
  bindingId: BindingId,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  turnItemId: TurnItemId,
  runId: Schema.NullOr(RunId),
  messageId: Schema.NullOr(NativeMessageId),
  itemType: TimelineTurnItemType,
  snippet: Schema.String,
  matchCount: PositiveInt,
  anchorId: Schema.NullOr(AnchorId),
  createdAt: IsoDateTime,
});
export type TimelineSearchHit = typeof TimelineSearchHit.Type;

export const TimelineSearchResponse = Schema.Struct({
  conversationId: ConversationId,
  snapshotVersion: NonNegativeInt,
  query: TrimmedNonEmptyString,
  totalHits: NonNegativeInt,
  hits: Schema.Array(TimelineSearchHit),
  hasMore: Schema.Boolean,
});
export type TimelineSearchResponse = typeof TimelineSearchResponse.Type;

export const TimelineAnchorNotFoundError = Schema.TaggedStruct("anchor_not_found", {
  conversationId: ConversationId,
  anchorId: AnchorId,
});
export type TimelineAnchorNotFoundError = typeof TimelineAnchorNotFoundError.Type;

export const TimelineConversationNotFoundError = Schema.TaggedStruct("conversation_not_found", {
  conversationId: ConversationId,
});
export type TimelineConversationNotFoundError = typeof TimelineConversationNotFoundError.Type;

export const TimelineTargetNotFoundError = Schema.TaggedStruct("turn_item_not_found", {
  conversationId: ConversationId,
  bindingId: BindingId,
  turnItemId: TurnItemId,
});
export type TimelineTargetNotFoundError = typeof TimelineTargetNotFoundError.Type;

export const TimelineInvalidCursorError = Schema.TaggedStruct("invalid_timeline_cursor", {
  conversationId: ConversationId,
});
export type TimelineInvalidCursorError = typeof TimelineInvalidCursorError.Type;

export const TimelineQueryError = Schema.Union([
  TimelineAnchorNotFoundError,
  TimelineConversationNotFoundError,
  TimelineTargetNotFoundError,
  TimelineInvalidCursorError,
]);
export type TimelineQueryError = typeof TimelineQueryError.Type;
