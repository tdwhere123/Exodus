import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  HistoryContextToolName,
  HistoryReadToolName,
  HistorySearchToolName,
  type BotHistoryContextInput,
  type BotHistoryContextResult,
  type BotHistoryReadInput,
  type BotHistoryReadResult,
  type BotHistorySearchInput,
  type BotHistorySearchResult,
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
import { lookupFormalSource, openHistorySourceReader } from "../../source/reader/SourceReader.ts";
import { readUnifiedBodyPage } from "../../source/reader/UnifiedSourceReader.ts";
import {
  compareSearchHitRecords,
  decodeBotHistoryCursor,
  encodeBotHistoryCursor,
  loadTimelineHistoryIndexInTx,
  matchHistoryRecords,
  readTimelineHistoryPageInTx,
  readTimelineHistoryContextInTx,
  validateTimeBounds,
  type HistoryRecordPosition,
  type MaterializedHistoryRecord,
  type SearchHitRecord,
} from "./historyEntries.ts";
import {
  forEachRoomHistoryBatchInTx,
  readRoomHistoryContextInTx,
  readRoomHistoryPageInTx,
} from "./roomHistoryEntries.ts";
import type { HistoryContextTarget } from "./historyTimelinePaging.ts";
import {
  historyRecordInaccessible,
  invalidRequest,
  isBotHistoryError,
  loadAuthorizedConversationsInTx,
  loadRequestedHistoryInTx,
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
const HISTORY_PAYLOAD_BATCH_SIZE = 100;

const mapUnexpectedToFault = <A, E, R>(
  effect: Effect.Effect<A, E | BotHistoryError, R>,
): Effect.Effect<A, BotHistoryError, R> =>
  effect.pipe(
    Effect.mapError((error): BotHistoryError =>
      isBotHistoryError(error) ? error : { _tag: "internal_fault" },
    ),
  );

type ResolvedSourceLocator = (
  | { readonly kind: "thread_message"; readonly threadId: string; readonly messageId: string }
  | { readonly kind: "room_message"; readonly roomId: string; readonly messageId: string }
) & { readonly verifyAccess: Effect.Effect<void, BotHistoryError> };

const readFormalHistoryBodyPage = (_sql: SqlClient.SqlClient) =>
  Effect.fn("BotHistoryService.readFormalBodyPage")(
    function* (source: SourceRef, range: { readonly offset: number; readonly limit: number }) {
      if (source.publicationStatus !== "committed") return { kind: "not_found" } as const;
      const page = yield* readUnifiedBodyPage(source, range).pipe(
        NodeSqliteClient.readOnly,
        Effect.provideService(SqlClient.SqlClient, _sql),
      );
      if (page.kind === "digest_mismatch" || page.kind === "deleted") {
        return { kind: "revision_mismatch" } as const;
      }
      return page;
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
    return yield* Effect.fail(historyRecordInaccessible());
  }
  // Resolve the locator first; read no source body until its anchor passes the Main matter gate.
  const verifyAccess = Effect.gen(function* () {
    const reader = yield* openHistorySourceReader({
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
    if (read.kind !== "page") return yield* Effect.fail(historyRecordInaccessible());
  });
  if (source.locator.kind === "thread_message") {
    return {
      kind: "thread_message",
      threadId: source.locator.threadId,
      messageId: source.locator.messageId,
      verifyAccess,
    };
  }
  if (source.locator.kind === "room_message") {
    return {
      kind: "room_message",
      roomId: source.locator.roomId,
      messageId: source.locator.messageId,
      verifyAccess,
    };
  }
  return yield* Effect.fail(historyRecordInaccessible());
});

function sliceReadPage(input: {
  readonly conversation: AuthorizedHistoryConversation;
  readonly records: ReadonlyArray<HistoryRecordPosition>;
  readonly direction: "older" | "newer";
  readonly cursor: string | null | undefined;
  readonly limit: number;
  readonly mainScope: string | undefined;
}): Effect.Effect<
  Omit<BotHistoryReadResult, "entries"> & {
    readonly positions: ReadonlyArray<HistoryRecordPosition>;
  },
  BotHistoryError
> {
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
      decoded.conversationId !== conversation.conversationId ||
      decoded.mainScope !== input.mainScope
    ) {
      return Effect.fail(invalidRequest("Invalid history read cursor."));
    }
    const matched = records.findIndex((record) => record.positionKey === decoded.positionKey);
    if (matched < 0)
      return Effect.fail(invalidRequest("History read cursor is no longer accessible."));
    const pivot = matched;
    startIndex = direction === "older" ? Math.max(0, pivot - limit) : matched + 1;
    endIndex = direction === "older" ? pivot : Math.min(records.length, startIndex + limit);
  }
  const positions = records.slice(startIndex, endIndex);
  return Effect.succeed(
    buildReadPage({
      conversation,
      positions,
      hasOlder: startIndex > 0,
      hasNewer: endIndex < records.length,
      mainScope: input.mainScope,
    }),
  );
}

function buildReadPage<P extends { readonly positionKey: string }>(input: {
  readonly conversation: AuthorizedHistoryConversation;
  readonly positions: ReadonlyArray<P>;
  readonly hasOlder: boolean;
  readonly hasNewer: boolean;
  readonly mainScope: string | undefined;
}) {
  const { conversation, positions, hasOlder, hasNewer } = input;
  const first = positions[0];
  const last = positions.at(-1);
  return {
    conversationId: conversation.conversationId,
    conversationKind: conversation.kind,
    conversationTitle: conversation.title,
    positions,
    olderCursor:
      hasOlder && first !== undefined
        ? encodeBotHistoryCursor({
            v: 2,
            kind: "read",
            conversationId: conversation.conversationId,
            positionKey: first.positionKey,
            ...(input.mainScope === undefined ? {} : { mainScope: input.mainScope }),
          })
        : null,
    newerCursor:
      hasNewer && last !== undefined
        ? encodeBotHistoryCursor({
            v: 2,
            kind: "read",
            conversationId: conversation.conversationId,
            positionKey: last.positionKey,
            ...(input.mainScope === undefined ? {} : { mainScope: input.mainScope }),
          })
        : null,
    hasOlder,
    hasNewer,
  };
}

function findContextTargetIndex(
  records: ReadonlyArray<HistoryRecordPosition>,
  matcher: HistoryContextTarget,
): number {
  if (matcher.bindingId !== undefined && matcher.turnItemId !== undefined) {
    return records.findIndex(
      (record) =>
        record.bindingId === matcher.bindingId && record.turnItemId === matcher.turnItemId,
    );
  }
  if (matcher.roomSeq !== undefined) {
    return records.findIndex((record) => record.roomSeq === matcher.roomSeq);
  }
  if (matcher.messageId !== undefined) {
    return records.findIndex(
      (record) =>
        record.messageId === matcher.messageId &&
        (matcher.bindingId === undefined || record.bindingId === matcher.bindingId),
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
    readonly matcher: HistoryContextTarget;
  },
  BotHistoryError | SqlError
> {
  if (verifiedSource !== undefined) {
    if (verifiedSource.kind === "room_message") {
      const room = authorized.find(
        (item) => item.kind === "room" && item.roomId === verifiedSource.roomId,
      );
      if (room === undefined) {
        return yield* Effect.fail(historyRecordInaccessible());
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
      return yield* Effect.fail(historyRecordInaccessible());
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
    return yield* Effect.fail(historyRecordInaccessible());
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

function makeSearchHitAccumulator(
  query: string,
  order: "newest_first" | "chronological",
  limit: number,
  cursor: ReturnType<typeof decodeBotHistoryCursor>,
) {
  let totalHits = 0;
  let retained: Array<SearchHitRecord> = [];
  const retain = (records: ReadonlyArray<MaterializedHistoryRecord>) => {
    const hits = matchHistoryRecords(records, query);
    totalHits += hits.length;
    for (const candidate of hits) {
      if (
        cursor?.kind === "search" &&
        compareSearchHitRecords(
          candidate,
          {
            sortTimeMs: cursor.sortTimeMs,
            conversationId: ConversationId.make(cursor.conversationId),
            positionKey: cursor.positionKey,
          },
          order,
        ) <= 0
      )
        continue;
      retained.push(candidate);
    }
    retained.sort((left, right) => compareSearchHitRecords(left, right, order));
    retained = retained.slice(0, limit + 1);
  };
  return { retain, finish: () => ({ retained, totalHits }) };
}

const executeSearchInTx = Effect.fn("BotHistoryService.executeSearchInTx")(function* (
  sql: SqlClient.SqlClient,
  caller: ExecutionCallerContext,
  principal: BotHistoryPrincipal,
  input: BotHistorySearchInput,
  order: "newest_first" | "chronological",
  limit: number,
  cursor: ReturnType<typeof decodeBotHistoryCursor>,
) {
  if (
    input.topic !== undefined &&
    (input.scope !== undefined ||
      input.conversationId !== undefined ||
      input.bindingId !== undefined)
  )
    return yield* Effect.fail(
      invalidRequest("Use topic without a scope or conversation or segment ID."),
    );
  const {
    conversations: authorized,
    activeProjectIds,
    mainScope,
    topicBindingId,
  } = yield* loadRequestedHistoryInTx(sql, caller, principal, input.topic);
  const bindingId = topicBindingId ?? input.bindingId;
  const scoped = yield* selectScopedConversations({
    authorized,
    caller,
    scope: input.scope,
    conversationId: input.conversationId,
  });
  if (cursor !== null && cursor.mainScope !== mainScope) {
    return yield* Effect.fail(
      invalidRequest("History search cursor belongs to a different Main scope."),
    );
  }
  let cursorFound = cursor === null;
  const { retain, finish } = makeSearchHitAccumulator(input.query, order, limit, cursor);
  for (const conversation of scoped) {
    if (conversation.kind === "room") {
      yield* forEachRoomHistoryBatchInTx(
        sql,
        conversation,
        {
          ...(bindingId === undefined ? {} : { bindingId }),
          ...(input.from === undefined ? {} : { from: input.from }),
          ...(input.to === undefined ? {} : { to: input.to }),
          limit: HISTORY_PAYLOAD_BATCH_SIZE,
        },
        (records) => {
          if (cursor?.kind === "search" && conversation.conversationId === cursor.conversationId) {
            cursorFound ||= records.some(
              (record) =>
                record.positionKey === cursor.positionKey &&
                record.sortTimeMs === cursor.sortTimeMs,
            );
          }
          retain(records);
        },
      );
      continue;
    }
    const index = yield* loadTimelineHistoryIndexInTx(sql, conversation, {
      activeProjectIds,
      ...(bindingId === undefined ? {} : { bindingId }),
      ...(input.from === undefined ? {} : { from: input.from }),
      ...(input.to === undefined ? {} : { to: input.to }),
    });
    if (cursor?.kind === "search" && conversation.conversationId === cursor.conversationId) {
      cursorFound ||= index.positions.some(
        (position) =>
          position.positionKey === cursor.positionKey && position.sortTimeMs === cursor.sortTimeMs,
      );
    }
    // Keep payloads to a batch and retained search results to one page plus lookahead.
    for (let offset = 0; offset < index.positions.length; offset += HISTORY_PAYLOAD_BATCH_SIZE) {
      const records = yield* index.read(
        index.positions.slice(offset, offset + HISTORY_PAYLOAD_BATCH_SIZE),
      );
      retain(records);
    }
  }
  if (!cursorFound) {
    return yield* Effect.fail(invalidRequest("History search cursor is no longer accessible."));
  }
  const { retained, totalHits } = finish();
  const page = retained.slice(0, limit);
  const hasMore = retained.length > limit;
  const last = page[page.length - 1];
  return {
    query: input.query,
    totalHits,
    hits: page.map((item) => item.hit),
    nextCursor:
      hasMore && last !== undefined
        ? encodeBotHistoryCursor({
            v: 2,
            kind: "search",
            sortTimeMs: last.sortTimeMs,
            conversationId: last.conversationId,
            positionKey: last.positionKey,
            ...(mainScope === undefined ? {} : { mainScope }),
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
    const caller = yield* resolveAuthorizedHistoryCaller(
      authorization,
      principal,
      HistorySearchToolName,
    );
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
        .withTransaction(executeSearchInTx(sql, caller, principal, input, order, limit, cursor))
        .pipe(NodeSqliteClient.readOnly, Effect.provideService(SqlClient.SqlClient, sql)),
    );
  });

  const read = Effect.fn("BotHistoryService.read")(function* (
    principal: BotHistoryPrincipal,
    input: BotHistoryReadInput,
  ) {
    yield* validateTimeBounds(input.from, input.to);
    const caller = yield* resolveAuthorizedHistoryCaller(
      authorization,
      principal,
      HistoryReadToolName,
    );
    const direction = input.direction ?? "older";
    const limit = input.limit ?? DEFAULT_READ_LIMIT;
    return yield* mapUnexpectedToFault(
      sql
        .withTransaction(
          Effect.gen(function* () {
            const {
              conversations: authorized,
              activeProjectIds,
              mainScope,
            } = yield* loadAuthorizedConversationsInTx(sql, caller);
            const [conversation] = yield* selectScopedConversations({
              authorized,
              caller,
              scope: "all",
              conversationId: input.conversationId,
            });
            if (conversation === undefined) {
              return yield* Effect.fail(historyRecordInaccessible());
            }
            const decoded = input.cursor == null ? null : decodeBotHistoryCursor(input.cursor);
            if (
              input.cursor != null &&
              (decoded === null ||
                decoded.kind !== "read" ||
                decoded.conversationId !== conversation.conversationId ||
                decoded.mainScope !== mainScope)
            )
              return yield* Effect.fail(invalidRequest("Invalid history read cursor."));
            const boundedInput = {
              activeProjectIds,
              ...(input.bindingId === undefined ? {} : { bindingId: input.bindingId }),
              ...(input.from === undefined ? {} : { from: input.from }),
              ...(input.to === undefined ? {} : { to: input.to }),
              positionKey: decoded?.positionKey ?? null,
              direction,
              limit,
            };
            const boundedPage =
              conversation.kind === "room"
                ? yield* readRoomHistoryPageInTx(sql, conversation, boundedInput)
                : yield* readTimelineHistoryPageInTx(sql, conversation, boundedInput);
            if (boundedPage !== undefined) {
              const { positions: _, ...page } = buildReadPage({
                conversation,
                positions: boundedPage.records,
                hasOlder: boundedPage.hasOlder,
                hasNewer: boundedPage.hasNewer,
                mainScope,
              });
              return { ...page, entries: boundedPage.records.map((record) => record.entry) };
            }
            const index = yield* loadTimelineHistoryIndexInTx(sql, conversation, {
              activeProjectIds,
              ...(input.bindingId === undefined ? {} : { bindingId: input.bindingId }),
              ...(input.from === undefined ? {} : { from: input.from }),
              ...(input.to === undefined ? {} : { to: input.to }),
            });
            const { positions, ...page } = yield* sliceReadPage({
              conversation,
              records: index.positions,
              direction,
              cursor: input.cursor,
              limit,
              mainScope,
            });
            const records = yield* index.read(positions);
            return { ...page, entries: records.map((record) => record.entry) };
          }),
        )
        .pipe(NodeSqliteClient.readOnly),
    );
  });

  const context = Effect.fn("BotHistoryService.context")(function* (
    principal: BotHistoryPrincipal,
    input: BotHistoryContextInput,
  ) {
    const caller = yield* resolveAuthorizedHistoryCaller(
      authorization,
      principal,
      HistoryContextToolName,
    );
    const beforeCount = input.beforeCount ?? DEFAULT_CONTEXT_BEFORE;
    const afterCount = input.afterCount ?? DEFAULT_CONTEXT_AFTER;
    if (input.sourceId === undefined && input.conversationId === undefined) {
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
            const {
              conversations: authorized,
              activeProjectIds,
              topicBindingId,
            } = yield* loadRequestedHistoryInTx(sql, caller, principal, input.topic);
            const verifiedSource =
              input.sourceId === undefined
                ? undefined
                : yield* verifyHistorySourceLocator(sql, authorization, caller, input.sourceId);
            const { conversation, matcher } = yield* resolveContextTargetInTx(
              sql,
              caller,
              authorized,
              input,
              verifiedSource,
            );
            const boundedInput = {
              activeProjectIds,
              ...(topicBindingId === undefined ? {} : { bindingId: topicBindingId }),
              target: matcher,
              beforeCount,
              afterCount,
            };
            if (conversation.kind === "room" && topicBindingId !== undefined)
              return yield* Effect.fail(historyRecordInaccessible());
            const bounded =
              conversation.kind === "room"
                ? yield* readRoomHistoryContextInTx(sql, conversation, boundedInput)
                : yield* readTimelineHistoryContextInTx(sql, conversation, boundedInput);
            if (bounded !== undefined) {
              if (verifiedSource !== undefined) yield* verifiedSource.verifyAccess;
              const entries = (yield* bounded.read()).map((record) => record.entry);
              return {
                conversationId: conversation.conversationId,
                conversationKind: conversation.kind,
                conversationTitle: conversation.title,
                targetIndex: bounded.targetIndex,
                target: entries[bounded.targetIndex]!,
                entries,
                hasOlder: bounded.hasOlder,
                hasNewer: bounded.hasNewer,
              } satisfies BotHistoryContextResult;
            }
            const index = yield* loadTimelineHistoryIndexInTx(sql, conversation, {
              activeProjectIds,
              ...(topicBindingId === undefined ? {} : { bindingId: topicBindingId }),
            });
            const targetIdx = findContextTargetIndex(index.positions, matcher);
            if (targetIdx < 0) {
              return yield* Effect.fail(historyRecordInaccessible());
            }
            if (verifiedSource !== undefined) yield* verifiedSource.verifyAccess;
            const start = Math.max(0, targetIdx - beforeCount);
            const end = Math.min(index.positions.length, targetIdx + afterCount + 1);
            const records = yield* index.read(index.positions.slice(start, end));
            return {
              conversationId: conversation.conversationId,
              conversationKind: conversation.kind,
              conversationTitle: conversation.title,
              targetIndex: targetIdx - start,
              target: records[targetIdx - start]!.entry,
              entries: records.map((record) => record.entry),
              hasOlder: start > 0,
              hasNewer: end < index.positions.length,
            } satisfies BotHistoryContextResult;
          }),
        )
        .pipe(NodeSqliteClient.readOnly, Effect.provideService(SqlClient.SqlClient, sql)),
    );
  });

  return BotHistoryService.of({ search, read, context });
});

export const layer = Layer.effect(BotHistoryService, make);
