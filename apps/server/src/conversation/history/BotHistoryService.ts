import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type {
  BotHistoryContextInput,
  BotHistoryContextResult,
  BotHistoryReadInput,
  BotHistoryReadResult,
  BotHistorySearchInput,
  BotHistorySearchResult,
} from "@exodus/contracts/conversation";
import { BindingId, ConversationId, type SourceId } from "@exodus/contracts/protocol/identity";
import type { SourceRef } from "@exodus/contracts/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";
import { lookupFormalSource, openSourceReader } from "../../source/reader/SourceReader.ts";
import {
  compareSearchHitRecords,
  decodeBotHistoryCursor,
  encodeBotHistoryCursor,
  loadConversationHistoryRecordsInTx,
  matchHistoryRecords,
  validateTimeBounds,
  type MaterializedHistoryRecord,
  type SearchHitRecord,
} from "./historyEntries.ts";
import {
  capabilityDenied,
  historyNotFound,
  invalidRequest,
  isBotHistoryError,
  loadAuthorizedConversationsInTx,
  resolveAuthorizedHistoryCaller,
  selectScopedConversations,
  type AuthorizedHistoryConversation,
  type BotHistoryError,
  type BotHistoryPrincipal,
} from "./historyScope.ts";

const DEFAULT_SEARCH_LIMIT = 20;
const DEFAULT_READ_LIMIT = 20;
const DEFAULT_CONTEXT_BEFORE = 5;
const DEFAULT_CONTEXT_AFTER = 5;

const mapUnexpectedToFault = <A, E, R>(
  effect: Effect.Effect<A, E | BotHistoryError, R>,
): Effect.Effect<A, BotHistoryError, R> =>
  effect.pipe(
    Effect.mapError((error): BotHistoryError =>
      isBotHistoryError(error) ? error : { _tag: "internal_fault" },
    ),
  );

type ResolvedSourceLocator =
  | { readonly kind: "thread_message"; readonly threadId: string; readonly messageId: string }
  | { readonly kind: "room_message"; readonly roomId: string; readonly messageId: string };

interface ContextTargetMatcher {
  readonly bindingId?: BindingId;
  readonly turnItemId?: string;
  readonly roomSeq?: number;
  readonly messageId?: string;
}

const readFormalHistoryBodyPage = (sql: SqlClient.SqlClient) =>
  Effect.fn("BotHistoryService.readFormalBodyPage")(
    function* (source: SourceRef, range: { readonly offset: number; readonly limit: number }) {
      let bodyText: string | undefined;
      if (source.locator.kind === "thread_message") {
        const [row] = yield* sql<{ readonly text: string | null }>`
          SELECT json_extract(payload_json, '$.text') AS text
          FROM orchestration_v2_projection_messages
          WHERE thread_id = ${source.locator.threadId}
            AND message_id = ${source.locator.messageId}
          LIMIT 1
        `.pipe(NodeSqliteClient.readOnly);
        bodyText = row?.text ?? undefined;
      } else if (source.locator.kind === "room_message") {
        const [row] = yield* sql<{ readonly body_text: string }>`
          SELECT body_text
          FROM exodus_room_messages
          WHERE room_id = ${source.locator.roomId}
            AND message_id = ${source.locator.messageId}
            AND publication_status = 'committed'
          LIMIT 1
        `.pipe(NodeSqliteClient.readOnly);
        bodyText = row?.body_text;
      }
      if (bodyText === undefined) return { kind: "not_found" } as const;
      const text = bodyText.slice(range.offset, range.offset + range.limit);
      return { kind: "page" as const, text, hasMore: range.offset + text.length < bodyText.length };
    },
    Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
  );

const verifyHistorySourceLocator = Effect.fn("BotHistoryService.verifySourceLocator")(function* (
  sql: SqlClient.SqlClient,
  authorization: SourceAuthorization.SourceAuthorization["Service"],
  caller: ExecutionCallerContext,
  sourceId: SourceId,
): Effect.fn.Return<ResolvedSourceLocator, BotHistoryError> {
  const source = yield* lookupFormalSource(sourceId).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
  );
  if (
    source === undefined ||
    source.deletedAt !== null ||
    source.publicationStatus !== "committed"
  ) {
    return yield* Effect.fail(historyNotFound("Referenced history source was not found."));
  }
  const isBotPrivateThread =
    source.owner.kind === "bot_private" && source.locator.kind === "thread_message";
  const isRoomMessage = source.owner.kind === "room" && source.locator.kind === "room_message";
  if (!isBotPrivateThread && !isRoomMessage) {
    return yield* Effect.fail(
      capabilityDenied("Referenced source is not a conversation history record."),
    );
  }
  if (isBotPrivateThread || caller.kind === "room_member") {
    const reader = yield* openSourceReader({
      caller,
      readBodyPage: readFormalHistoryBodyPage(sql),
    }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(SourceAuthorization.SourceAuthorization, authorization),
    );
    const read = yield* reader.read({
      sourceRef: source.sourceId,
      revision: source.revision,
      cursor: null,
      limit: 16_384,
    });
    if (read.kind === "unauthorized") {
      return yield* Effect.fail(
        capabilityDenied("This Bot is not authorized to read the requested history source."),
      );
    }
    if (read.kind !== "page") {
      return yield* Effect.fail(historyNotFound("Referenced history source could not be read."));
    }
  } else if (isRoomMessage) {
    const [membership] = yield* sql<{ readonly ok: number }>`
      SELECT 1 AS ok
      FROM exodus_room_members
      WHERE room_id = ${source.owner.roomId}
        AND bot_id = ${caller.botId}
        AND status = 'active'
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
    );
    if (membership === undefined) {
      return yield* Effect.fail(
        capabilityDenied("This Bot is not an active member of the requested Room."),
      );
    }
  }
  return source.locator.kind === "thread_message"
    ? {
        kind: "thread_message",
        threadId: source.locator.threadId,
        messageId: source.locator.messageId,
      }
    : { kind: "room_message", roomId: source.locator.roomId, messageId: source.locator.messageId };
});

function sliceReadPage(input: {
  readonly conversation: AuthorizedHistoryConversation;
  readonly records: ReadonlyArray<MaterializedHistoryRecord>;
  readonly direction: "older" | "newer";
  readonly cursor: string | null | undefined;
  readonly limit: number;
}): Effect.Effect<BotHistoryReadResult, BotHistoryError> {
  const { conversation, records, direction, limit } = input;
  let startIndex: number;
  let endIndex: number;
  if (input.cursor === undefined || input.cursor === null) {
    endIndex = direction === "older" ? records.length : Math.min(records.length, limit);
    startIndex = direction === "older" ? Math.max(0, endIndex - limit) : 0;
  } else {
    const decoded = decodeBotHistoryCursor(input.cursor);
    if (
      decoded === null ||
      decoded.kind !== "read" ||
      decoded.conversationId !== conversation.conversationId
    ) {
      return Effect.fail(invalidRequest("Invalid history read cursor."));
    }
    const matched = records.findIndex((record) => record.positionKey === decoded.positionKey);
    const pivot = matched >= 0 ? matched : Math.min(decoded.index, records.length);
    startIndex =
      direction === "older" ? Math.max(0, pivot - limit) : matched >= 0 ? matched + 1 : pivot;
    endIndex = direction === "older" ? pivot : Math.min(records.length, startIndex + limit);
  }
  const sliced = records.slice(startIndex, endIndex);
  const hasOlder = startIndex > 0;
  const hasNewer = endIndex < records.length;
  const first = sliced[0];
  const last = sliced[sliced.length - 1];
  return Effect.succeed({
    conversationId: conversation.conversationId,
    conversationKind: conversation.kind,
    conversationTitle: conversation.title,
    entries: sliced.map((record) => record.entry),
    olderCursor:
      hasOlder && first !== undefined
        ? encodeBotHistoryCursor({
            v: 1,
            kind: "read",
            conversationId: conversation.conversationId,
            positionKey: first.positionKey,
            index: startIndex,
          })
        : null,
    newerCursor:
      hasNewer && last !== undefined
        ? encodeBotHistoryCursor({
            v: 1,
            kind: "read",
            conversationId: conversation.conversationId,
            positionKey: last.positionKey,
            index: endIndex - 1,
          })
        : null,
    hasOlder,
    hasNewer,
  });
}

function findContextTargetIndex(
  records: ReadonlyArray<MaterializedHistoryRecord>,
  matcher: ContextTargetMatcher,
): number {
  if (matcher.bindingId !== undefined && matcher.turnItemId !== undefined) {
    return records.findIndex(
      (record) =>
        record.entry.bindingId === matcher.bindingId &&
        record.entry.turnItemId === matcher.turnItemId,
    );
  }
  if (matcher.roomSeq !== undefined) {
    return records.findIndex((record) => record.entry.roomSeq === matcher.roomSeq);
  }
  if (matcher.messageId !== undefined) {
    return records.findIndex(
      (record) =>
        record.entry.messageId === matcher.messageId &&
        (matcher.bindingId === undefined || record.entry.bindingId === matcher.bindingId),
    );
  }
  return -1;
}

const resolveContextTargetInTx = Effect.fn("BotHistoryService.resolveContextTargetInTx")(function* (
  sql: SqlClient.SqlClient,
  caller: ExecutionCallerContext,
  authorized: ReadonlyArray<AuthorizedHistoryConversation>,
  input: BotHistoryContextInput,
  verifiedSource: ResolvedSourceLocator | undefined,
): Effect.fn.Return<
  {
    readonly conversation: AuthorizedHistoryConversation;
    readonly matcher: ContextTargetMatcher;
  },
  BotHistoryError | SqlError
> {
  if (verifiedSource !== undefined) {
    if (verifiedSource.kind === "room_message") {
      const room = authorized.find(
        (item) => item.kind === "room" && item.roomId === verifiedSource.roomId,
      );
      if (room === undefined) {
        return yield* Effect.fail(
          capabilityDenied("Referenced history source is outside this Bot's scope."),
        );
      }
      return { conversation: room, matcher: { messageId: verifiedSource.messageId } };
    }
    const [bindingRow] = yield* sql<{
      readonly binding_id: string;
      readonly conversation_id: string;
    }>`
        SELECT binding_id, conversation_id
        FROM exodus_execution_bindings
        WHERE thread_id = ${verifiedSource.threadId}
          AND conversation_id IS NOT NULL
        LIMIT 1
      `;
    const conversation =
      bindingRow === undefined
        ? undefined
        : authorized.find((item) => item.conversationId === bindingRow.conversation_id);
    if (bindingRow === undefined || conversation === undefined) {
      return yield* Effect.fail(
        capabilityDenied("Referenced history source is outside this Bot's scope."),
      );
    }
    return {
      conversation,
      matcher: {
        bindingId: BindingId.make(bindingRow.binding_id),
        messageId: verifiedSource.messageId,
      },
    };
  }

  const [conversation] = yield* selectScopedConversations({
    authorized,
    caller,
    scope: "all",
    conversationId: input.conversationId,
  });
  if (conversation === undefined) {
    return yield* Effect.fail(
      capabilityDenied("Requested conversation is outside this Bot's history scope."),
    );
  }
  const hasTimelineTarget = input.bindingId !== undefined && input.turnItemId !== undefined;
  if (!hasTimelineTarget && input.roomSeq === undefined && input.messageId === undefined) {
    return yield* Effect.fail(
      invalidRequest(
        "Provide (bindingId + turnItemId), roomSeq, or messageId alongside conversationId.",
      ),
    );
  }
  return {
    conversation,
    matcher: {
      ...(input.bindingId === undefined ? {} : { bindingId: input.bindingId }),
      ...(input.turnItemId === undefined ? {} : { turnItemId: input.turnItemId }),
      ...(input.roomSeq === undefined ? {} : { roomSeq: input.roomSeq }),
      ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
    },
  };
});

const executeSearchInTx = Effect.fn("BotHistoryService.executeSearchInTx")(function* (
  sql: SqlClient.SqlClient,
  caller: ExecutionCallerContext,
  input: BotHistorySearchInput,
  order: "newest_first" | "chronological",
  limit: number,
  cursor: ReturnType<typeof decodeBotHistoryCursor>,
) {
  const authorized = yield* loadAuthorizedConversationsInTx(sql, caller);
  const scoped = yield* selectScopedConversations({
    authorized,
    caller,
    scope: input.scope,
    conversationId: input.conversationId,
  });
  const allHits: Array<SearchHitRecord> = [];
  for (const conversation of scoped) {
    const records = yield* loadConversationHistoryRecordsInTx(sql, conversation, {
      ...(input.bindingId === undefined ? {} : { bindingId: input.bindingId }),
      ...(input.from === undefined ? {} : { from: input.from }),
      ...(input.to === undefined ? {} : { to: input.to }),
    });
    allHits.push(...matchHistoryRecords(records, input.query));
  }
  allHits.sort((left, right) => compareSearchHitRecords(left, right, order));
  const afterCursor =
    cursor === null || cursor.kind !== "search"
      ? allHits
      : allHits.filter(
          (candidate) =>
            compareSearchHitRecords(
              candidate,
              {
                sortTimeMs: cursor.sortTimeMs,
                conversationId: ConversationId.make(cursor.conversationId),
                positionKey: cursor.positionKey,
              },
              order,
            ) > 0,
        );
  const page = afterCursor.slice(0, limit);
  const hasMore = afterCursor.length > limit;
  const last = page[page.length - 1];
  return {
    query: input.query,
    totalHits: allHits.length,
    hits: page.map((item) => item.hit),
    nextCursor:
      hasMore && last !== undefined
        ? encodeBotHistoryCursor({
            v: 1,
            kind: "search",
            sortTimeMs: last.sortTimeMs,
            conversationId: last.conversationId,
            positionKey: last.positionKey,
          })
        : null,
    hasMore,
  } satisfies BotHistorySearchResult;
});

export class BotHistoryService extends Context.Service<
  BotHistoryService,
  {
    readonly search: (
      principal: BotHistoryPrincipal,
      input: BotHistorySearchInput,
    ) => Effect.Effect<BotHistorySearchResult, BotHistoryError>;
    readonly read: (
      principal: BotHistoryPrincipal,
      input: BotHistoryReadInput,
    ) => Effect.Effect<BotHistoryReadResult, BotHistoryError>;
    readonly context: (
      principal: BotHistoryPrincipal,
      input: BotHistoryContextInput,
    ) => Effect.Effect<BotHistoryContextResult, BotHistoryError>;
  }
>()("@exodus/server/conversation/history/BotHistoryService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const authorization = yield* SourceAuthorization.SourceAuthorization;

  const search = Effect.fn("BotHistoryService.search")(function* (
    principal: BotHistoryPrincipal,
    input: BotHistorySearchInput,
  ) {
    yield* validateTimeBounds(input.from, input.to);
    const caller = yield* resolveAuthorizedHistoryCaller(authorization, principal);
    const order = input.order ?? "newest_first";
    const limit = input.limit ?? DEFAULT_SEARCH_LIMIT;
    const cursor =
      input.cursor === undefined || input.cursor === null
        ? null
        : decodeBotHistoryCursor(input.cursor);
    if (
      input.cursor !== undefined &&
      input.cursor !== null &&
      (cursor === null || cursor.kind !== "search")
    ) {
      return yield* Effect.fail(invalidRequest("Invalid history search cursor."));
    }
    return yield* mapUnexpectedToFault(
      sql
        .withTransaction(executeSearchInTx(sql, caller, input, order, limit, cursor))
        .pipe(NodeSqliteClient.readOnly),
    );
  });

  const read = Effect.fn("BotHistoryService.read")(function* (
    principal: BotHistoryPrincipal,
    input: BotHistoryReadInput,
  ) {
    yield* validateTimeBounds(input.from, input.to);
    const caller = yield* resolveAuthorizedHistoryCaller(authorization, principal);
    const direction = input.direction ?? "older";
    const limit = input.limit ?? DEFAULT_READ_LIMIT;
    return yield* mapUnexpectedToFault(
      sql
        .withTransaction(
          Effect.gen(function* () {
            const authorized = yield* loadAuthorizedConversationsInTx(sql, caller);
            const [conversation] = yield* selectScopedConversations({
              authorized,
              caller,
              scope: "all",
              conversationId: input.conversationId,
            });
            if (conversation === undefined) {
              return yield* Effect.fail(
                capabilityDenied("Requested conversation is outside this Bot's history scope."),
              );
            }
            const records = yield* loadConversationHistoryRecordsInTx(sql, conversation, {
              ...(input.bindingId === undefined ? {} : { bindingId: input.bindingId }),
              ...(input.from === undefined ? {} : { from: input.from }),
              ...(input.to === undefined ? {} : { to: input.to }),
            });
            return yield* sliceReadPage({
              conversation,
              records,
              direction,
              cursor: input.cursor,
              limit,
            });
          }),
        )
        .pipe(NodeSqliteClient.readOnly),
    );
  });

  const context = Effect.fn("BotHistoryService.context")(function* (
    principal: BotHistoryPrincipal,
    input: BotHistoryContextInput,
  ) {
    const caller = yield* resolveAuthorizedHistoryCaller(authorization, principal);
    const beforeCount = input.beforeCount ?? DEFAULT_CONTEXT_BEFORE;
    const afterCount = input.afterCount ?? DEFAULT_CONTEXT_AFTER;
    const verifiedSource =
      input.sourceId !== undefined
        ? yield* verifyHistorySourceLocator(sql, authorization, caller, input.sourceId)
        : undefined;
    if (verifiedSource === undefined && input.conversationId === undefined) {
      return yield* Effect.fail(
        invalidRequest(
          "Provide either sourceId, or conversationId with (bindingId + turnItemId), roomSeq, or messageId.",
        ),
      );
    }
    return yield* mapUnexpectedToFault(
      sql
        .withTransaction(
          Effect.gen(function* () {
            const authorized = yield* loadAuthorizedConversationsInTx(sql, caller);
            const { conversation, matcher } = yield* resolveContextTargetInTx(
              sql,
              caller,
              authorized,
              input,
              verifiedSource,
            );
            const records = yield* loadConversationHistoryRecordsInTx(sql, conversation);
            const targetIdx = findContextTargetIndex(records, matcher);
            if (targetIdx < 0) {
              return yield* Effect.fail(historyNotFound("Target history entry was not found."));
            }
            const start = Math.max(0, targetIdx - beforeCount);
            const end = Math.min(records.length, targetIdx + afterCount + 1);
            return {
              conversationId: conversation.conversationId,
              conversationKind: conversation.kind,
              conversationTitle: conversation.title,
              targetIndex: targetIdx - start,
              target: records[targetIdx]!.entry,
              entries: records.slice(start, end).map((record) => record.entry),
              hasOlder: start > 0,
              hasNewer: end < records.length,
            } satisfies BotHistoryContextResult;
          }),
        )
        .pipe(NodeSqliteClient.readOnly),
    );
  });

  return BotHistoryService.of({ search, read, context });
});

export const layer = Layer.effect(BotHistoryService, make);
