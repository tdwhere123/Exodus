import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "../../protocol/identity/baseSchemas.ts";
import { BindingId, ConversationId, SourceId } from "../../protocol/identity/ids.ts";
import { SourceAuthor, SourceRevisionRef } from "../../source/catalog/sources.ts";
import { ConversationKind } from "../read-cursor/readCursor.ts";

export const HistorySearchToolName = "exodus_history_search";
export const HistoryReadToolName = "exodus_history_read";
export const HistoryContextToolName = "exodus_history_context";

export const BotHistoryToolNames = [
  HistorySearchToolName,
  HistoryReadToolName,
  HistoryContextToolName,
] as const;

export const BotHistoryCursor = TrimmedNonEmptyString.pipe(Schema.brand("ExodusBotHistoryCursor"));
export type BotHistoryCursor = typeof BotHistoryCursor.Type;

export const BotHistoryScope = Schema.Literals(["all", "current", "main", "rooms", "forks"]);
export type BotHistoryScope = typeof BotHistoryScope.Type;

export const BotHistoryOrder = Schema.Literals(["newest_first", "chronological"]);
export type BotHistoryOrder = typeof BotHistoryOrder.Type;

export const BotHistoryReadDirection = Schema.Literals(["older", "newer"]);
export type BotHistoryReadDirection = typeof BotHistoryReadDirection.Type;

const BotHistoryRecordBaseFields = {
  conversationId: ConversationId,
  conversationKind: ConversationKind,
  conversationTitle: TrimmedNonEmptyString,
  bindingId: Schema.NullOr(BindingId),
  projectId: Schema.NullOr(ProjectId),
  turnItemId: Schema.NullOr(TurnItemId),
  messageId: Schema.NullOr(TrimmedNonEmptyString),
  roomSeq: Schema.NullOr(PositiveInt),
  author: SourceAuthor,
  createdAt: IsoDateTime,
  sourceRef: Schema.NullOr(SourceRevisionRef),
  link: TrimmedNonEmptyString,
} as const;

export const BotHistorySearchHit = Schema.Struct({
  ...BotHistoryRecordBaseFields,
  snippet: Schema.String,
  matchCount: PositiveInt,
});
export type BotHistorySearchHit = typeof BotHistorySearchHit.Type;

export const BotHistoryEntry = Schema.Struct({
  ...BotHistoryRecordBaseFields,
  text: Schema.String,
});
export type BotHistoryEntry = typeof BotHistoryEntry.Type;

const requestedTopic = Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(500)));

export const BotHistorySearchInput = Schema.Struct({
  topic: requestedTopic,
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
  from: Schema.optionalKey(IsoDateTime),
  to: Schema.optionalKey(IsoDateTime),
  scope: Schema.optionalKey(BotHistoryScope),
  conversationId: Schema.optionalKey(ConversationId),
  bindingId: Schema.optionalKey(BindingId),
  order: Schema.optionalKey(BotHistoryOrder),
  cursor: Schema.optionalKey(Schema.NullOr(BotHistoryCursor)),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
});
export type BotHistorySearchInput = typeof BotHistorySearchInput.Type;

export const BotHistorySearchResult = Schema.Struct({
  query: TrimmedNonEmptyString,
  totalHits: NonNegativeInt,
  hits: Schema.Array(BotHistorySearchHit),
  nextCursor: Schema.NullOr(BotHistoryCursor),
  hasMore: Schema.Boolean,
});
export type BotHistorySearchResult = typeof BotHistorySearchResult.Type;

export const BotHistoryReadInput = Schema.Struct({
  conversationId: ConversationId,
  bindingId: Schema.optionalKey(BindingId),
  from: Schema.optionalKey(IsoDateTime),
  to: Schema.optionalKey(IsoDateTime),
  direction: Schema.optionalKey(BotHistoryReadDirection),
  cursor: Schema.optionalKey(Schema.NullOr(BotHistoryCursor)),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
});
export type BotHistoryReadInput = typeof BotHistoryReadInput.Type;

export const BotHistoryReadResult = Schema.Struct({
  conversationId: ConversationId,
  conversationKind: ConversationKind,
  conversationTitle: TrimmedNonEmptyString,
  entries: Schema.Array(BotHistoryEntry),
  olderCursor: Schema.NullOr(BotHistoryCursor),
  newerCursor: Schema.NullOr(BotHistoryCursor),
  hasOlder: Schema.Boolean,
  hasNewer: Schema.Boolean,
});
export type BotHistoryReadResult = typeof BotHistoryReadResult.Type;

export const BotHistoryContextInput = Schema.Struct({
  topic: requestedTopic,
  conversationId: Schema.optionalKey(ConversationId),
  bindingId: Schema.optionalKey(BindingId),
  turnItemId: Schema.optionalKey(TurnItemId),
  roomSeq: Schema.optionalKey(PositiveInt),
  messageId: Schema.optionalKey(TrimmedNonEmptyString),
  sourceId: Schema.optionalKey(SourceId),
  beforeCount: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 20 }))),
  afterCount: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 20 }))),
});
export type BotHistoryContextInput = typeof BotHistoryContextInput.Type;

export const BotHistoryContextResult = Schema.Struct({
  conversationId: ConversationId,
  conversationKind: ConversationKind,
  conversationTitle: TrimmedNonEmptyString,
  targetIndex: NonNegativeInt,
  target: BotHistoryEntry,
  entries: Schema.Array(BotHistoryEntry),
  hasOlder: Schema.Boolean,
  hasNewer: Schema.Boolean,
});
export type BotHistoryContextResult = typeof BotHistoryContextResult.Type;
