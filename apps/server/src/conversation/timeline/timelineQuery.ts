import {
  PositiveInt,
  type MessageId,
  type ConversationId,
} from "@exodus/contracts/protocol/identity";
import {
  type TimelineAnchorL1,
  type TimelineQueryError,
  type TimelineRoomHistoryRequest,
  type TimelineRoomHistoryResponse,
  type TimelineRulerRequest,
  type TimelineRulerResponse,
  type TimelineSearchRequest,
  type TimelineSearchResponse,
  type TimelineWindowAroundRequest,
  type TimelineWindowAroundResponse,
  type TimelineWindowItem,
} from "@exodus/contracts/conversation";
import { ExecutionRuntimeRequest } from "@exodus/contracts/execution";
import { EXODUS_TIMELINE_QUERY_METHODS } from "@exodus/contracts/protocol/rpc";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import { resolveExodusMcpToolId } from "@exodus/shared/exodusMcpToolPresentation";
import { htmlRenderFromToolItem } from "@exodus/shared/toolOutput";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { readTimelineBotBatchCards } from "../../bot/identity/botBatchRead.ts";
import { projectTurnItemForWire } from "../../execution/history/WireProjection.ts";
import { decodeTurnItemPayload, encodeIdList } from "../../execution/projection/codecs.ts";
import {
  readChapterAnchorByIdInTx,
  readConversationMetaInTx,
  type ConversationTimelineEntry,
} from "../chapter/chapterStore.ts";
import {
  readThreadMessageSourceRefsInTx,
  matchesIsoTimeBounds,
  searchConversationHistoryInTx,
  searchRoomHistoryInTx,
  summarizeTurnItemPreview,
  validateIsoTimeBounds,
} from "./earlyHistorySearch.ts";
import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import type { VerifiedHumanPrincipal } from "../../access/session/HumanPrincipal.ts";
import { readTimelineHandoffDetailsInTx } from "../handoff/timelineHandoffDetails.ts";
import { computeRulerBuckets } from "./rulerBuckets.ts";
import { readRoomTimelineContentInTx } from "../room/timeline/roomTimelineContent.ts";
import { readRoomHistoryWindowInTx } from "../room/timeline/roomHistoryQuery.ts";
import { projectMatterMessagePreview } from "./matterTimeline.ts";
import { loadTimelineReadContextInTx, resolveAnchorEntryIndex } from "./timelineReadContext.ts";
import {
  decodeTimelineWindowCursor,
  encodeTimelineWindowCursor,
  readTimelineSnapshotVersionInTx,
} from "./timelineCursor.ts";

const DEFAULT_RULER_BUCKETS = 64;
const DEFAULT_BEFORE_COUNT = 20;
const DEFAULT_AFTER_COUNT = 20;
const DEFAULT_CURSOR_LIMIT = 40;
const DEFAULT_SEARCH_LIMIT = 50;

interface TurnPayloadRow {
  readonly transfer_from: TimelineWindowItem["bindingId"] | null;
  readonly turn_item_id: string;
  readonly snapshot_binding_id: string | null;
  readonly snapshot_generation: number | null;
  readonly snapshot_project_id: string | null;
  readonly accepted_cwd: string | null;
  readonly started_host: string | null;
  readonly started_cwd: string | null;
  readonly completed_user_run_id: string | null;
  readonly payload_json: string;
}

interface RuntimeRequestStatusRow {
  readonly runtime_request_id: string;
  readonly status: string;
}

const decodeRuntimeRequestStatus = Schema.decodeUnknownOption(
  ExecutionRuntimeRequest.fields.status,
);

interface ResolvedWindowSlice {
  readonly anchor: TimelineAnchorL1 | null;
  readonly targetIndex: number;
  readonly startIndex: number;
  readonly endIndex: number;
}

const isTimelineQueryError = (error: unknown): error is TimelineQueryError =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  (error._tag === "anchor_not_found" ||
    error._tag === "conversation_not_found" ||
    error._tag === "turn_item_not_found" ||
    error._tag === "invalid_timeline_cursor" ||
    error._tag === "room_not_found");

const mapUnexpectedToInternalFault = <A, E, R>(
  effect: Effect.Effect<A, E | TimelineQueryError | InternalFault, R>,
): Effect.Effect<A, TimelineQueryError | InternalFault, R> =>
  effect.pipe(
    Effect.mapError((error): TimelineQueryError | InternalFault =>
      isTimelineQueryError(error) ? error : { _tag: "internal_fault" },
    ),
  );

function findNearestEntryIndex(
  entries: ReadonlyArray<ConversationTimelineEntry>,
  displayOrder: number,
): number {
  if (entries.length === 0) return 0;
  const clamped = Math.max(0, Math.min(displayOrder, entries.length - 1));
  return clamped;
}

const sliceWindowByAnchorInTx = Effect.fn("ExodusTimelineQuery.sliceByAnchor")(function* (
  sql: SqlClient.SqlClient,
  request: Extract<TimelineWindowAroundRequest, { readonly anchorId: unknown }>,
  entries: ReadonlyArray<ConversationTimelineEntry>,
  resolvedAnchors: ReadonlyArray<TimelineAnchorL1>,
): Effect.fn.Return<ResolvedWindowSlice, TimelineQueryError | SqlError | Schema.SchemaError> {
  let anchor = resolvedAnchors.find((item) => item.anchorId === request.anchorId);
  if (anchor === undefined) {
    if (request.matterId !== undefined) {
      return yield* Effect.fail({
        _tag: "anchor_not_found",
        conversationId: request.conversationId,
        anchorId: request.anchorId,
      } as const);
    }
    const stored = yield* readChapterAnchorByIdInTx(sql, request.anchorId);
    if (
      stored === undefined ||
      stored.conversationId !== request.conversationId ||
      stored.deletedAt !== null
    ) {
      return yield* Effect.fail({
        _tag: "anchor_not_found",
        conversationId: request.conversationId,
        anchorId: request.anchorId,
      } as const);
    }
    anchor = stored;
  }
  let targetIndex =
    resolveAnchorEntryIndex(entries, anchor) ?? findNearestEntryIndex(entries, anchor.displayOrder);
  const before = request.beforeCount ?? DEFAULT_BEFORE_COUNT;
  const after = request.afterCount ?? DEFAULT_AFTER_COUNT;
  return {
    anchor,
    targetIndex,
    startIndex: entries.length === 0 ? 0 : Math.max(0, targetIndex - before),
    endIndex: entries.length === 0 ? 0 : Math.min(entries.length, targetIndex + after + 1),
  };
});

function sliceWindowByTurnItem(
  request: Extract<TimelineWindowAroundRequest, { readonly bindingId: unknown }>,
  entries: ReadonlyArray<ConversationTimelineEntry>,
): Effect.Effect<ResolvedWindowSlice, TimelineQueryError> {
  const targetIndex = entries.findIndex(
    (entry) => entry.bindingId === request.bindingId && entry.turnItemId === request.turnItemId,
  );
  if (targetIndex < 0) {
    return Effect.fail({
      _tag: "turn_item_not_found",
      conversationId: request.conversationId,
      bindingId: request.bindingId,
      turnItemId: request.turnItemId,
    } as const);
  }
  const before = request.beforeCount ?? DEFAULT_BEFORE_COUNT;
  const after = request.afterCount ?? DEFAULT_AFTER_COUNT;
  return Effect.succeed({
    anchor: null,
    targetIndex,
    startIndex: Math.max(0, targetIndex - before),
    endIndex: Math.min(entries.length, targetIndex + after + 1),
  });
}

function sliceWindowByCursor(
  request: Extract<TimelineWindowAroundRequest, { readonly cursor: unknown }>,
  entries: ReadonlyArray<ConversationTimelineEntry>,
): Effect.Effect<ResolvedWindowSlice, TimelineQueryError> {
  const cursorPayload = decodeTimelineWindowCursor(request.cursor);
  if (
    cursorPayload === null ||
    cursorPayload.conversationId !== request.conversationId ||
    (cursorPayload.matterId ?? null) !== (request.matterId ?? null)
  ) {
    return Effect.fail({
      _tag: "invalid_timeline_cursor",
      conversationId: request.conversationId,
    } as const);
  }
  const limit = request.limit ?? DEFAULT_CURSOR_LIMIT;
  const matchedIndex = entries.findIndex(
    (entry) =>
      entry.bindingId === cursorPayload.bindingId &&
      (request.matterId === undefined || entry.threadId === cursorPayload.threadId) &&
      entry.turnItemId === cursorPayload.turnItemId,
  );
  if (request.matterId !== undefined && matchedIndex < 0) {
    return Effect.fail({
      _tag: "invalid_timeline_cursor",
      conversationId: request.conversationId,
    } as const);
  }
  if (request.direction === "older") {
    const endIndex =
      matchedIndex >= 0
        ? matchedIndex
        : entries.filter((entry) => entry.displayOrder < cursorPayload.displayOrder).length;
    const startIndex = Math.max(0, endIndex - limit);
    return Effect.succeed({
      anchor: null,
      targetIndex: endIndex > startIndex ? endIndex - 1 : Math.max(0, startIndex - 1),
      startIndex,
      endIndex,
    });
  }
  const firstAfter =
    matchedIndex >= 0
      ? matchedIndex + 1
      : entries.findIndex((entry) => entry.displayOrder > cursorPayload.displayOrder);
  const startIndex = firstAfter < 0 ? entries.length : firstAfter;
  const endIndex = Math.min(entries.length, startIndex + limit);
  return Effect.succeed({
    anchor: null,
    targetIndex: startIndex < entries.length ? startIndex : Math.max(0, entries.length - 1),
    startIndex,
    endIndex,
  });
}

const resolveWindowSliceInTx = Effect.fn("ExodusTimelineQuery.resolveWindowSlice")(function* (
  sql: SqlClient.SqlClient,
  request: Exclude<TimelineWindowAroundRequest, { roomMessageId: unknown }>,
  entries: ReadonlyArray<ConversationTimelineEntry>,
  resolvedAnchors: ReadonlyArray<TimelineAnchorL1>,
) {
  if ("anchorId" in request) {
    return yield* sliceWindowByAnchorInTx(sql, request, entries, resolvedAnchors);
  }
  if ("bindingId" in request) {
    return yield* sliceWindowByTurnItem(request, entries);
  }
  return yield* sliceWindowByCursor(request, entries);
});

function projectRunLocation(
  conversationKind: "main" | "fork" | "room",
  entry: ConversationTimelineEntry,
  decoded: Effect.Success<ReturnType<typeof decodeTurnItemPayload>>,
  row: TurnPayloadRow,
): TimelineWindowItem["runLocation"] {
  if (
    conversationKind === "room" ||
    entry.projectId === null ||
    entry.runId === null ||
    decoded.runId !== entry.runId ||
    decoded.threadId !== entry.threadId ||
    (decoded.type !== "user_message" && decoded.type !== "assistant_message")
  )
    return undefined;
  if (
    row.snapshot_binding_id !== entry.bindingId ||
    row.snapshot_generation !== entry.bindingGeneration ||
    row.snapshot_project_id !== entry.projectId
  )
    return { acceptedCwd: null };
  return {
    acceptedCwd: row.accepted_cwd,
    ...(row.started_host && row.started_cwd
      ? { started: { host: row.started_host, cwd: row.started_cwd } }
      : {}),
  };
}

const readWindowPayloadsInTx = Effect.fn("ExodusTimelineQuery.readWindowPayloads")(function* (
  sql: SqlClient.SqlClient,
  slicedEntries: ReadonlyArray<ConversationTimelineEntry>,
) {
  const encodedIds = encodeIdList(slicedEntries.map((entry) => entry.turnItemId));
  const payloadRows = yield* sql<TurnPayloadRow>`
    SELECT item.turn_item_id, item.payload_json,
      transfer.source_binding_id AS transfer_from,
      CASE WHEN run.status = 'completed' AND run.completed_at IS NOT NULL THEN run.run_id END AS completed_user_run_id,
      snapshot.binding_id AS snapshot_binding_id, snapshot.binding_generation AS snapshot_generation,
      json_extract(snapshot.snapshot_json, '$.projectId') AS snapshot_project_id,
      json_extract(snapshot.snapshot_json, '$.workspaceIdentity.cwd') AS accepted_cwd,
      json_extract(run.payload_json, '$.executionLocation.host') AS started_host,
      json_extract(run.payload_json, '$.executionLocation.cwd') AS started_cwd
    FROM exodus_timeline_items AS item
    LEFT JOIN exodus_runs AS run
      ON item.type IN ('user_message', 'assistant_message')
      AND run.run_id = item.run_id AND run.thread_id = item.thread_id
    LEFT JOIN exodus_execution_snapshots AS snapshot
      ON snapshot.run_id = run.run_id AND snapshot.thread_id = run.thread_id
    LEFT JOIN exodus_main_context_transfers AS transfer
      ON transfer.target_snapshot_id = snapshot.snapshot_id AND transfer.target_binding_id = snapshot.binding_id
      AND item.type = 'user_message'
      AND json_extract(run.payload_json, '$.userMessageId') = json_extract(item.payload_json, '$.messageId')
    WHERE item.turn_item_id IN (SELECT value FROM json_each(${encodedIds}))
  `;
  return new Map(payloadRows.map((row) => [row.turn_item_id, row]));
});

const materializeWindowItemsInTx = Effect.fn("ExodusTimelineQuery.materializeItems")(function* (
  sql: SqlClient.SqlClient,
  slicedEntries: ReadonlyArray<ConversationTimelineEntry>,
  conversationKind: "main" | "fork" | "room" = "room",
  previewOnly = false,
) {
  if (slicedEntries.length === 0) return [] as ReadonlyArray<TimelineWindowItem>;
  const payloadById = yield* readWindowPayloadsInTx(sql, slicedEntries);
  const messages: MessageId[] = [];
  const userMessages: MessageId[] = [];
  const decodedEntries: Array<{
    readonly entry: ConversationTimelineEntry;
    readonly decoded: Effect.Success<ReturnType<typeof decodeTurnItemPayload>>;
    readonly userRunCompleted: boolean;
    readonly runLocation: TimelineWindowItem["runLocation"];
  }> = [];
  const runtimeRequestIds = new Set<string>();
  for (const entry of slicedEntries) {
    const row = payloadById.get(entry.turnItemId);
    if (row === undefined) continue;
    const decoded = yield* decodeTurnItemPayload(row.payload_json);
    if (entry.messageId && !entry.messageStreaming) {
      messages.push(entry.messageId);
      if (decoded.type === "user_message") userMessages.push(entry.messageId);
    }
    const userRunCompleted =
      decoded.type === "user_message" &&
      decoded.inputIntent !== "steer" &&
      decoded.status === "completed" &&
      decoded.completedAt !== null &&
      decoded.threadId === entry.threadId &&
      entry.runId !== null &&
      decoded.runId === entry.runId &&
      row.completed_user_run_id === entry.runId;
    const runLocation = projectRunLocation(conversationKind, entry, decoded, row);
    decodedEntries.push({ entry, decoded, userRunCompleted, runLocation });
    if (decoded.type === "approval_request" || decoded.type === "user_input_request") {
      runtimeRequestIds.add(decoded.requestId);
    }
  }
  const runtimeRequestStatusById = new Map<string, ExecutionRuntimeRequest["status"]>();
  if (runtimeRequestIds.size > 0) {
    const encodedRequestIds = encodeIdList([...runtimeRequestIds]);
    const statusRows = yield* sql<RuntimeRequestStatusRow>`
      SELECT runtime_request_id, status
      FROM exodus_runtime_interactions
      WHERE runtime_request_id IN (SELECT value FROM json_each(${encodedRequestIds}))
    `;
    for (const row of statusRows) {
      const status = decodeRuntimeRequestStatus(row.status);
      if (Option.isSome(status)) runtimeRequestStatusById.set(row.runtime_request_id, status.value);
    }
  }
  const botBatchCards =
    conversationKind === "main" && !previewOnly
      ? yield* readTimelineBotBatchCards({
          conversationId: slicedEntries[0]!.conversationId,
          messageIds: userMessages,
        })
      : undefined;
  const sources = yield* readThreadMessageSourceRefsInTx(sql, messages);
  const items: Array<TimelineWindowItem> = [];
  for (const { entry, decoded, userRunCompleted, runLocation } of decodedEntries) {
    const id = entry.messageStreaming ? null : entry.messageId;
    const botBatchResults =
      id && decoded.type === "user_message" ? botBatchCards?.get(id) : undefined;
    const projected = previewOnly
      ? projectMatterMessagePreview(decoded)
      : projectTurnItemForWire(decoded);
    const sourceRef = id ? sources.get(`${entry.threadId}:${id}`) : undefined;
    const contextTransferFrom =
      conversationKind === "main" && !previewOnly
        ? payloadById.get(entry.turnItemId)?.transfer_from
        : undefined;
    const runtimeRequestStatus =
      decoded.type === "approval_request" || decoded.type === "user_input_request"
        ? runtimeRequestStatusById.get(decoded.requestId)
        : undefined;
    items.push({
      displayOrder: entry.displayOrder,
      conversationId: entry.conversationId,
      bindingId: entry.bindingId,
      bindingGeneration: PositiveInt.make(entry.bindingGeneration),
      threadId: entry.threadId,
      projectId: entry.projectId,
      turnItemId: entry.turnItemId,
      runId: entry.runId,
      messageId: entry.messageId,
      item: projected,
      ...(contextTransferFrom ? { contextTransferFrom } : {}),
      ...(sourceRef ? { sourceRef } : {}),
      ...(!previewOnly && runLocation ? { runLocation } : {}),
      ...(!previewOnly && userRunCompleted ? { userRunCompleted: true as const } : {}),
      ...(runtimeRequestStatus === undefined ? {} : { runtimeRequestStatus }),
      ...(botBatchResults === undefined ? {} : { botBatchResults }),
      textPreview: summarizeTurnItemPreview(decoded),
      createdAt: entry.createdAt,
    });
  }
  return items;
});

const readRoomMessageWindowInTx = Effect.fn("ExodusTimelineQuery.readRoomMessageWindow")(function* (
  sql: SqlClient.SqlClient,
  request: Extract<TimelineWindowAroundRequest, { roomMessageId: unknown }>,
) {
  const { conversationId } = request;
  const { entries, uploadedAttachments } = yield* readRoomTimelineContentInTx(sql, request);
  const materialized = yield* materializeWindowItemsInTx(sql, entries);
  const nativeMessage = materialized.find(({ item }) => item.type === "user_message");
  const roomAttachments =
    nativeMessage?.item.type === "user_message"
      ? nativeMessage.item.attachments
      : uploadedAttachments;
  const roomAttachmentsReady = nativeMessage?.item.type === "user_message";
  const items = materialized.filter(({ item }) =>
    item.type === "assistant_message"
      ? Boolean(item.attachments?.length)
      : item.type === "dynamic_tool"
        ? resolveExodusMcpToolId(item.toolName) === "exodus_ui" ||
          htmlRenderFromToolItem(item) !== undefined
        : item.type === "secret_request" || item.type === "link_request",
  );
  return {
    conversationId,
    snapshotVersion: yield* readTimelineSnapshotVersionInTx(
      sql,
      conversationId,
      entries.map(({ threadId }) => threadId),
    ),
    totalVisibleTurns: items.length,
    anchor: null,
    targetDisplayOrder: 0,
    items,
    roomAttachments,
    roomAttachmentsReady,
    anchorsInWindow: [],
    olderCursor: null,
    newerCursor: null,
    hasOlder: false,
    hasNewer: false,
  } satisfies TimelineWindowAroundResponse;
});

function buildWindowResponse(input: {
  readonly conversationId: ConversationId;
  readonly snapshotVersion: number;
  readonly entries: ReadonlyArray<ConversationTimelineEntry>;
  readonly resolvedAnchors: ReadonlyArray<TimelineAnchorL1>;
  readonly slice: ResolvedWindowSlice;
  readonly items: ReadonlyArray<TimelineWindowItem>;
  readonly matterId?: string;
}): TimelineWindowAroundResponse {
  const { conversationId, snapshotVersion, entries, resolvedAnchors, slice, items } = input;
  const slicedEntries = entries.slice(slice.startIndex, slice.endIndex);
  const firstEntry = slicedEntries[0];
  const lastEntry = slicedEntries[slicedEntries.length - 1];
  const hasOlder = slice.startIndex > 0;
  const hasNewer = slice.endIndex < entries.length;
  const minOrder = firstEntry?.displayOrder ?? slice.targetIndex;
  const maxOrder = lastEntry?.displayOrder ?? slice.targetIndex;
  const anchorsInWindow = resolvedAnchors.filter(
    (anchor) => anchor.displayOrder >= minOrder && anchor.displayOrder <= maxOrder,
  );
  const targetEntry = entries[slice.targetIndex];
  const targetDisplayOrder = targetEntry?.displayOrder ?? slice.targetIndex;

  return {
    conversationId,
    snapshotVersion,
    totalVisibleTurns: entries.length,
    anchor: slice.anchor,
    targetDisplayOrder,
    items,
    anchorsInWindow,
    olderCursor:
      hasOlder && firstEntry !== undefined
        ? encodeTimelineWindowCursor({
            conversationId,
            snapshotVersion,
            displayOrder: firstEntry.displayOrder,
            bindingId: firstEntry.bindingId,
            threadId: firstEntry.threadId,
            turnItemId: firstEntry.turnItemId,
            ...(input.matterId === undefined ? {} : { matterId: input.matterId }),
          })
        : null,
    newerCursor:
      hasNewer && lastEntry !== undefined
        ? encodeTimelineWindowCursor({
            conversationId,
            snapshotVersion,
            displayOrder: lastEntry.displayOrder,
            bindingId: lastEntry.bindingId,
            threadId: lastEntry.threadId,
            turnItemId: lastEntry.turnItemId,
            ...(input.matterId === undefined ? {} : { matterId: input.matterId }),
          })
        : null,
    hasOlder,
    hasNewer,
  };
}

export class TimelineQuery extends Context.Service<
  TimelineQuery,
  {
    readonly readRuler: (
      req: TimelineRulerRequest,
    ) => Effect.Effect<TimelineRulerResponse, TimelineQueryError | InternalFault>;
    readonly windowAround: (
      req: TimelineWindowAroundRequest,
      principal?: VerifiedHumanPrincipal,
    ) => Effect.Effect<TimelineWindowAroundResponse, TimelineQueryError | InternalFault>;
    readonly searchHistory: (
      req: TimelineSearchRequest,
      principal?: VerifiedHumanPrincipal,
    ) => Effect.Effect<TimelineSearchResponse, TimelineQueryError | InternalFault>;
    readonly readRoomHistory: (
      req: TimelineRoomHistoryRequest,
    ) => Effect.Effect<TimelineRoomHistoryResponse, TimelineQueryError | InternalFault>;
  }
>()("@exodus/server/conversation/timeline/timelineQuery") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const authorization = Option.getOrUndefined(yield* Effect.serviceOption(SourceAuthorization));

  const readRuler = Effect.fn("ExodusTimelineQuery.readRuler")(function* (
    request: TimelineRulerRequest,
  ) {
    return yield* mapUnexpectedToInternalFault(
      sql
        .withTransaction(
          Effect.gen(function* () {
            const { timeline, resolvedChapterAnchors, resolvedAnchors, snapshotVersion } =
              yield* loadTimelineReadContextInTx(sql, request.conversationId);
            const buckets = computeRulerBuckets({
              entries: timeline.entries,
              anchors: resolvedChapterAnchors,
              bucketCount: request.bucketCount ?? DEFAULT_RULER_BUCKETS,
            });
            return {
              conversationId: request.conversationId,
              snapshotVersion,
              totalVisibleTurns: timeline.entries.length,
              buckets,
              anchors: resolvedAnchors,
            } satisfies TimelineRulerResponse;
          }),
        )
        .pipe(NodeSqliteClient.readOnly),
    );
  });

  const windowAround = Effect.fn("ExodusTimelineQuery.windowAround")(function* (
    request: TimelineWindowAroundRequest,
    principal?: VerifiedHumanPrincipal,
  ) {
    if ("roomMessageId" in request) {
      if (request.matterId !== undefined)
        return yield* Effect.fail({
          _tag: "conversation_not_found",
          conversationId: request.conversationId,
        } as const);
      return yield* mapUnexpectedToInternalFault(
        sql
          .withTransaction(readRoomMessageWindowInTx(sql, request))
          .pipe(NodeSqliteClient.readOnly, Effect.provideService(SqlClient.SqlClient, sql)),
      );
    }
    return yield* mapUnexpectedToInternalFault(
      sql
        .withTransaction(
          Effect.gen(function* () {
            const { timeline, resolvedAnchors, snapshotVersion } =
              yield* loadTimelineReadContextInTx(
                sql,
                request.conversationId,
                request.matterId === undefined
                  ? undefined
                  : { matterId: request.matterId, principal, authorization },
              );
            const slice = yield* resolveWindowSliceInTx(
              sql,
              request,
              timeline.entries,
              resolvedAnchors,
            );
            const items = yield* materializeWindowItemsInTx(
              sql,
              timeline.entries.slice(slice.startIndex, slice.endIndex),
              timeline.conversation.kind,
              request.matterId !== undefined,
            );
            const response = buildWindowResponse({
              conversationId: request.conversationId,
              snapshotVersion,
              entries: timeline.entries,
              resolvedAnchors,
              slice,
              items,
              ...(request.matterId === undefined ? {} : { matterId: request.matterId }),
            });
            if (
              request.matterId !== undefined ||
              !("includeHandoffDetails" in request) ||
              request.includeHandoffDetails !== true ||
              slice.anchor?.kind !== "project_switch"
            )
              return response;
            const handoffDetails = yield* readTimelineHandoffDetailsInTx(
              sql,
              slice.anchor,
              timeline.entries,
              authorization,
            ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
            return { ...response, handoffDetails };
          }),
        )
        .pipe(NodeSqliteClient.readOnly, Effect.provideService(SqlClient.SqlClient, sql)),
    );
  });

  const searchHistory = Effect.fn("ExodusTimelineQuery.searchHistory")(function* (
    request: TimelineSearchRequest,
    principal?: VerifiedHumanPrincipal,
  ) {
    if (!validateIsoTimeBounds(request.from, request.to).ok) {
      return yield* Effect.fail({
        _tag: "invalid_timeline_cursor",
        conversationId: request.conversationId,
      } as const);
    }
    return yield* mapUnexpectedToInternalFault(
      sql
        .withTransaction(
          Effect.gen(function* () {
            const cursorPayload =
              request.cursor === undefined || request.cursor === null
                ? null
                : decodeTimelineWindowCursor(request.cursor);
            if (
              request.cursor !== undefined &&
              request.cursor !== null &&
              (cursorPayload === null ||
                cursorPayload.conversationId !== request.conversationId ||
                (cursorPayload.matterId ?? null) !== (request.matterId ?? null))
            ) {
              return yield* Effect.fail({
                _tag: "invalid_timeline_cursor",
                conversationId: request.conversationId,
              } as const);
            }
            const conversation = yield* readConversationMetaInTx(sql, request.conversationId);
            if (
              conversation === undefined ||
              (request.matterId !== undefined && conversation.kind !== "main")
            ) {
              return yield* Effect.fail({
                _tag: "conversation_not_found",
                conversationId: request.conversationId,
              } as const);
            }
            if (conversation.kind === "room") {
              return yield* searchRoomHistoryInTx(sql, {
                conversationId: request.conversationId,
                query: request.query,
                ...(request.from === undefined ? {} : { from: request.from }),
                ...(request.to === undefined ? {} : { to: request.to }),
                ...(request.bindingId === undefined ? {} : { bindingId: request.bindingId }),
                limit: request.limit ?? DEFAULT_SEARCH_LIMIT,
                order: request.order ?? "chronological",
                cursor: cursorPayload,
              });
            }
            const { timeline, resolvedChapterAnchors, snapshotVersion } =
              yield* loadTimelineReadContextInTx(
                sql,
                request.conversationId,
                request.matterId === undefined
                  ? undefined
                  : { matterId: request.matterId, principal, authorization },
              );
            const cursorEntry =
              request.matterId === undefined || cursorPayload === null
                ? undefined
                : timeline.entries.find(
                    (entry) =>
                      entry.bindingId === cursorPayload.bindingId &&
                      entry.threadId === cursorPayload.threadId &&
                      entry.turnItemId === cursorPayload.turnItemId &&
                      (request.bindingId === undefined || entry.bindingId === request.bindingId) &&
                      matchesIsoTimeBounds(entry.createdAt, request.from, request.to),
                  );
            if (
              request.matterId !== undefined &&
              cursorPayload !== null &&
              cursorEntry === undefined
            ) {
              return yield* Effect.fail({
                _tag: "invalid_timeline_cursor",
                conversationId: request.conversationId,
              } as const);
            }
            return yield* searchConversationHistoryInTx(sql, {
              conversationId: request.conversationId,
              snapshotVersion,
              entries: timeline.entries,
              anchors: resolvedChapterAnchors,
              query: request.query,
              ...(request.from === undefined ? {} : { from: request.from }),
              ...(request.to === undefined ? {} : { to: request.to }),
              ...(request.bindingId === undefined ? {} : { bindingId: request.bindingId }),
              limit: request.limit ?? DEFAULT_SEARCH_LIMIT,
              order: request.order ?? "chronological",
              cursor:
                cursorEntry === undefined || cursorPayload === null
                  ? cursorPayload
                  : { ...cursorPayload, displayOrder: cursorEntry.displayOrder },
            });
          }),
        )
        .pipe(NodeSqliteClient.readOnly, Effect.provideService(SqlClient.SqlClient, sql)),
    );
  });

  const readRoomHistory = Effect.fn("ExodusTimelineQuery.readRoomHistory")(function* (
    request: TimelineRoomHistoryRequest,
  ) {
    return yield* mapUnexpectedToInternalFault(
      sql.withTransaction(readRoomHistoryWindowInTx(sql, request)).pipe(NodeSqliteClient.readOnly),
    );
  });

  return TimelineQuery.of({ readRuler, windowAround, searchHistory, readRoomHistory });
});

export const layer = Layer.effect(TimelineQuery, make);

export const makeTimelineRpcHandlers = (
  service: TimelineQuery["Service"],
  principal: Effect.Effect<VerifiedHumanPrincipal | undefined> = Effect.undefined,
) => ({
  [EXODUS_TIMELINE_QUERY_METHODS.ruler]: service.readRuler,
  [EXODUS_TIMELINE_QUERY_METHODS.windowAround]: (request: TimelineWindowAroundRequest) =>
    Effect.flatMap(principal, (identity) => service.windowAround(request, identity)),
  [EXODUS_TIMELINE_QUERY_METHODS.search]: (request: TimelineSearchRequest) =>
    Effect.flatMap(principal, (identity) => service.searchHistory(request, identity)),
  [EXODUS_TIMELINE_QUERY_METHODS.roomHistory]: service.readRoomHistory,
});
