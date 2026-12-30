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
import { ExecutionRun, ExecutionRuntimeRequest } from "../../execution/records/runs.ts";
import { ChatAttachment } from "../../content/attachment/chatAttachment.ts";
import { TimelineBotBatchResultCard } from "../../bot/identity/bots.ts";
import { ExecutionTurnItem } from "../../execution/records/timeline.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../../protocol/command/primitives.ts";
import { ForkAnchorL1 } from "../fork/fork.ts";
import {
  AnchorId,
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  MessageId,
  RoomId,
  WorkItemId,
} from "../../protocol/identity/ids.ts";
import { RecipientDelivery, RoomMessage } from "../room/room.ts";
import { CompactionId, HandoffId } from "../segment/segments.ts";
import { SourceRevisionRef } from "../../source/catalog/sources.ts";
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
    matterId: Schema.optionalKey(TrimmedNonEmptyString),
    roomMessageId: MessageId,
  }),
  Schema.Struct({
    conversationId: ConversationId,
    matterId: Schema.optionalKey(TrimmedNonEmptyString),
    anchorId: AnchorId,
    includeHandoffDetails: Schema.optionalKey(Schema.Boolean),
    beforeCount: Schema.optionalKey(NonNegativeInt),
    afterCount: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    conversationId: ConversationId,
    matterId: Schema.optionalKey(TrimmedNonEmptyString),
    bindingId: BindingId,
    turnItemId: TurnItemId,
    beforeCount: Schema.optionalKey(NonNegativeInt),
    afterCount: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    conversationId: ConversationId,
    matterId: Schema.optionalKey(TrimmedNonEmptyString),
    cursor: TimelineWindowCursor,
    direction: Schema.Literals(["older", "newer"]),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  }),
]);
export type TimelineWindowAroundRequest = typeof TimelineWindowAroundRequest.Type;

export const TimelineWindowItem = Schema.Struct({
  /** Present only on a Main request redispatched by the host. */
  contextTransferFrom: Schema.optionalKey(BindingId),
  sourceRef: Schema.optionalKey(SourceRevisionRef),
  displayOrder: NonNegativeInt,
  conversationId: ConversationId,
  bindingId: BindingId,
  bindingGeneration: PositiveInt,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  turnItemId: TurnItemId,
  runId: Schema.NullOr(RunId),
  messageId: Schema.NullOr(NativeMessageId),
  item: ExecutionTurnItem,
  /** This binding's own historical run only. Neither value follows the current project. */
  runLocation: Schema.optionalKey(
    Schema.Struct({
      acceptedCwd: Schema.NullOr(TrimmedNonEmptyString),
      started: ExecutionRun.fields.executionLocation,
    }),
  ),
  /** Only a Host-confirmed completed run, not just a persisted user message. */
  userRunCompleted: Schema.optionalKey(Schema.Literal(true)),
  runtimeRequestStatus: Schema.optionalKey(ExecutionRuntimeRequest.fields.status),
  /** Scoped Host receipts anchored to the native user request; never read from tool output. */
  botBatchResults: Schema.optionalKey(
    Schema.Array(TimelineBotBatchResultCard).check(Schema.isMaxLength(16)),
  ),
  textPreview: Schema.String,
  createdAt: IsoDateTime,
});
export type TimelineWindowItem = typeof TimelineWindowItem.Type;

export const TimelineHandoffDetails = Schema.Struct({
  status: Schema.Literals(["pending", "delivered", "unavailable"]),
  summary: Schema.NullOr(Schema.String),
  sources: Schema.Array(
    Schema.Struct({
      bindingId: BindingId,
      turnItemId: TurnItemId,
      author: Schema.Literals(["user", "assistant"]),
      preview: Schema.optionalKey(Schema.String),
    }),
  ),
  hasOmissions: Schema.Boolean,
});
export type TimelineHandoffDetails = typeof TimelineHandoffDetails.Type;

export const TimelineWindowAroundResponse = Schema.Struct({
  conversationId: ConversationId,
  snapshotVersion: NonNegativeInt,
  totalVisibleTurns: NonNegativeInt,
  anchor: Schema.NullOr(TimelineAnchorL1),
  targetDisplayOrder: NonNegativeInt,
  items: Schema.Array(TimelineWindowItem),
  roomAttachments: Schema.optionalKey(Schema.Array(ChatAttachment)),
  roomAttachmentsReady: Schema.optionalKey(Schema.Boolean),
  anchorsInWindow: Schema.Array(TimelineAnchorL1),
  handoffDetails: Schema.optionalKey(TimelineHandoffDetails),
  olderCursor: Schema.NullOr(TimelineWindowCursor),
  newerCursor: Schema.NullOr(TimelineWindowCursor),
  hasOlder: Schema.Boolean,
  hasNewer: Schema.Boolean,
});
export type TimelineWindowAroundResponse = typeof TimelineWindowAroundResponse.Type;

export const TimelineSearchRequest = Schema.Struct({
  conversationId: ConversationId,
  matterId: Schema.optionalKey(TrimmedNonEmptyString),
  query: TrimmedNonEmptyString,
  from: Schema.optionalKey(IsoDateTime),
  to: Schema.optionalKey(IsoDateTime),
  bindingId: Schema.optionalKey(BindingId),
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
]) satisfies Schema.Schema<ExecutionTurnItem["type"]>;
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
  roomSeq: Schema.optionalKey(PositiveInt),
  sourceRef: Schema.optionalKey(Schema.NullOr(SourceRevisionRef)),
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

export const TimelineRoomHistoryRequest = Schema.Struct({
  roomId: RoomId,
  beforeSeq: Schema.optionalKey(PositiveInt),
  afterSeq: Schema.optionalKey(PositiveInt),
  aroundSeq: Schema.optionalKey(PositiveInt),
  messageId: Schema.optionalKey(MessageId),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  beforeCount: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
  afterCount: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
  includeDeleted: Schema.optionalKey(Schema.Boolean),
});
export type TimelineRoomHistoryRequest = typeof TimelineRoomHistoryRequest.Type;

export const TimelineRoomHistoryResponse = Schema.Struct({
  roomId: RoomId,
  nextSeq: PositiveInt,
  messages: Schema.Array(RoomMessage),
  recipientDeliveries: Schema.Array(RecipientDelivery),
  hasOlder: Schema.Boolean,
  hasNewer: Schema.Boolean,
  oldestSeq: Schema.NullOr(PositiveInt),
  newestSeq: Schema.NullOr(PositiveInt),
});
export type TimelineRoomHistoryResponse = typeof TimelineRoomHistoryResponse.Type;

export const TimelineInvalidCursorError = Schema.TaggedStruct("invalid_timeline_cursor", {
  conversationId: ConversationId,
});
export type TimelineInvalidCursorError = typeof TimelineInvalidCursorError.Type;

export const TimelineRoomNotFoundError = Schema.TaggedStruct("room_not_found", {
  roomId: RoomId,
});
export type TimelineRoomNotFoundError = typeof TimelineRoomNotFoundError.Type;

export const TimelineQueryError = Schema.Union([
  TimelineAnchorNotFoundError,
  TimelineConversationNotFoundError,
  TimelineTargetNotFoundError,
  TimelineInvalidCursorError,
  TimelineRoomNotFoundError,
]);
export type TimelineQueryError = typeof TimelineQueryError.Type;
