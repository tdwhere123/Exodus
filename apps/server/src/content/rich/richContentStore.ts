import {
  RoomId,
  type IsoDateTime,
  type ProjectId,
  type ThreadId,
  type BindingId,
  type BotId,
  type ConversationId,
  type EntityVersion,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  RichChoiceSubmitPayload,
  RichFormSubmitPayload,
  RichUiPersistedComponent,
  RichViewActionReceipt,
  RichViewRecord,
  type RichActionId,
  type RichFormFieldValue,
  type RichServerActionKind,
  type RichViewAuthor,
  type RichViewId,
  type RichViewStatus,
} from "@exodus/contracts/content";
import { SourceRevisionRef } from "@exodus/contracts/source";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  threadHtmlRenderAttachmentIds,
  toSafeThreadAttachmentSegment,
} from "../attachment/attachmentStore.ts";
import { RichContentSources } from "./richContentSources.ts";
import { displayableSubmittedFormValues } from "./richContentValidation.ts";
import {
  richContinuationEffectId,
  richContinuationEffectIdPrefix,
} from "./richContinuationIdentity.ts";
import { canonicalJsonDigest } from "../../protocol/command/CommandReceipts.ts";

const decodeViewRecord = Schema.decodeUnknownSync(RichViewRecord);
const decodeStoredViewRecord = Schema.decodeUnknownSync(
  Schema.Struct({
    ...RichViewRecord.fields,
    components: Schema.fromJsonString(RichViewRecord.fields.components),
    referencedSources: Schema.fromJsonString(RichViewRecord.fields.referencedSources),
  }),
);
const encodePersistedComponentsJson = Schema.encodeSync(
  Schema.fromJsonString(Schema.Array(RichUiPersistedComponent)),
);
const encodeReferencedSourcesJson = Schema.encodeSync(
  Schema.fromJsonString(Schema.Array(SourceRevisionRef)),
);
const encodeActionReceiptJson = Schema.encodeSync(Schema.fromJsonString(RichViewActionReceipt));
const decodeActionReceiptJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(RichViewActionReceipt),
);
const encodePayloadJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodePayloadJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));
const decodePayloadOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const decodeChoicePayloadOption = Schema.decodeUnknownOption(RichChoiceSubmitPayload);

function withSavedChoice(
  receipt: RichViewActionReceipt,
  payloadJson: string,
): RichViewActionReceipt {
  if (receipt.actionKind !== "choice_submit" || receipt.submittedSelection !== undefined) {
    return receipt;
  }
  const payload = decodePayloadOption(payloadJson);
  if (Option.isNone(payload)) return receipt;
  const choice = decodeChoicePayloadOption(payload.value);
  return Option.isSome(choice)
    ? { ...receipt, submittedSelection: choice.value.selectedOptionIds }
    : receipt;
}

const decodeFormPayloadOption = Schema.decodeUnknownOption(RichFormSubmitPayload);
const decodeComponentsOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(RichUiPersistedComponent)),
);

function submittedValuesFromDurableRecord(
  actionKind: string,
  componentId: string,
  payloadJson: string,
  componentsJson: string,
): Readonly<Record<string, RichFormFieldValue>> | undefined {
  if (actionKind !== "form_submit") return undefined;
  const payload = decodePayloadOption(payloadJson);
  if (Option.isNone(payload)) return undefined;
  const form = decodeFormPayloadOption(payload.value);
  if (Option.isNone(form)) return undefined;
  const components = decodeComponentsOption(componentsJson);
  if (Option.isNone(components)) return undefined;
  const component = components.value.find(
    (entry) => entry.kind === "form" && entry.componentId === componentId,
  );
  if (component === undefined || component.kind !== "form") return undefined;
  return displayableSubmittedFormValues(component.fields, form.value.values);
}
const decodeTurnPayloadJsonOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      toolName: Schema.optionalKey(Schema.NullOr(Schema.String)),
      output: Schema.optionalKey(Schema.Unknown),
    }),
  ),
);
const decodeCallerContext = Schema.decodeUnknownSync(ExecutionCallerContext);

interface RichViewRow {
  readonly viewId: string;
  readonly authorKind: string;
  readonly authorBotId: string | null;
  readonly originBindingId: string | null;
  readonly conversationId: string;
  readonly roomId: string | null;
  readonly workItemId: string | null;
  readonly projectId: string | null;
  readonly sourceVersion: number;
  readonly title: string | null;
  readonly componentsJson: string;
  readonly referencedSourcesJson: string;
  readonly status: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

interface ActionReceiptRow {
  readonly actionId: string;
  readonly viewId: string;
  readonly sourceVersion: number;
  readonly payloadDigest: string;
  readonly actionKind: string;
  readonly payloadJson: string;
  readonly resultJson: string;
}

export interface StoredActionReceipt {
  readonly actionId: RichActionId;
  readonly viewId: RichViewId;
  readonly sourceVersion: EntityVersion;
  readonly payloadDigest: string;
  readonly actionKind: RichServerActionKind;
  readonly receipt: RichViewActionReceipt;
}

export interface LiveBotState {
  readonly lifecycle: string;
  readonly deletionBarrierAt: string | null;
}

export interface LiveConversationState {
  readonly kind: string;
  readonly botId: string | null;
  readonly roomId: string | null;
}

export interface LiveBindingState {
  readonly status: string;
  readonly invalidationReason: string | null;
  readonly caller: ExecutionCallerContext;
}

export interface BotCleanupDbResult {
  readonly deletedViewCount: number;
  readonly deletedReceiptCount: number;
  readonly privateThreadIds: ReadonlyArray<ThreadId>;
}

const VIEW_SELECT_COLUMNS = `
  view_id AS viewId,
  author_kind AS authorKind,
  author_bot_id AS authorBotId,
  origin_binding_id AS originBindingId,
  conversation_id AS conversationId,
  room_id AS roomId,
  work_item_id AS workItemId,
  project_id AS projectId,
  source_version AS sourceVersion,
  title,
  components_json AS componentsJson,
  referenced_sources_json AS referencedSourcesJson,
  status,
  created_at AS createdAt,
  updated_at AS updatedAt,
  deleted_at AS deletedAt
`;

export const computePayloadDigest = canonicalJsonDigest;

function decodeViewRow(row: RichViewRow): RichViewRecord {
  const author =
    row.authorKind === "bot"
      ? {
          kind: "bot" as const,
          botId: row.authorBotId,
          originBindingId: row.originBindingId,
        }
      : {
          kind: "system" as const,
          originBindingId: row.originBindingId,
        };
  return decodeStoredViewRecord({
    viewId: row.viewId,
    author,
    conversationId: row.conversationId,
    roomId: row.roomId,
    workItemId: row.workItemId,
    projectId: row.projectId,
    sourceVersion: row.sourceVersion,
    title: row.title,
    components: row.componentsJson,
    referencedSources: row.referencedSourcesJson,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  });
}

export const insertView = Effect.fn("RichContentStore.insertView")(function* (input: {
  readonly viewId: RichViewId;
  readonly author: RichViewAuthor;
  readonly conversationId: ConversationId;
  readonly roomId: RoomId | null;
  readonly workItemId: WorkItemId | null;
  readonly projectId: ProjectId | null;
  readonly sourceVersion: EntityVersion;
  readonly title: string | null;
  readonly components: ReadonlyArray<RichUiPersistedComponent>;
  readonly referencedSources: ReadonlyArray<SourceRevisionRef>;
  readonly status: RichViewStatus;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
  readonly deletedAt: IsoDateTime | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  const authorBotId = input.author.kind === "bot" ? input.author.botId : null;
  const componentsJson = encodePersistedComponentsJson(input.components);
  const referencedSourcesJson = encodeReferencedSourcesJson(input.referencedSources);

  yield* sql`
    INSERT INTO exodus_ui_views (
      view_id, author_kind, author_bot_id, origin_binding_id, conversation_id,
      room_id, work_item_id, project_id, source_version, title,
      components_json, referenced_sources_json, status, created_at, updated_at, deleted_at
    ) VALUES (
      ${input.viewId}, ${input.author.kind}, ${authorBotId}, ${input.author.originBindingId},
      ${input.conversationId}, ${input.roomId}, ${input.workItemId}, ${input.projectId},
      ${input.sourceVersion}, ${input.title}, ${componentsJson}, ${referencedSourcesJson},
      ${input.status}, ${input.createdAt}, ${input.updatedAt}, ${input.deletedAt}
    )
  `;

  return decodeViewRecord({
    viewId: input.viewId,
    author: input.author,
    conversationId: input.conversationId,
    roomId: input.roomId,
    workItemId: input.workItemId,
    projectId: input.projectId,
    sourceVersion: input.sourceVersion,
    title: input.title,
    components: input.components,
    referencedSources: input.referencedSources,
    status: input.status,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
    deletedAt: input.deletedAt,
  });
});

export const findViewById = Effect.fn("RichContentStore.findViewById")(function* (
  viewId: RichViewId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<RichViewRow>`
    SELECT ${sql.unsafe(VIEW_SELECT_COLUMNS)}
    FROM exodus_ui_views
    WHERE view_id = ${viewId}
    LIMIT 1
  `;
  return row === undefined ? undefined : decodeViewRow(row);
});

export const listViewsByConversation = Effect.fn("RichContentStore.listViewsByConversation")(
  function* (conversationId: ConversationId) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<RichViewRow>`
      SELECT ${sql.unsafe(VIEW_SELECT_COLUMNS)}
      FROM exodus_ui_views
      WHERE conversation_id = ${conversationId} AND status <> 'deleted'
      ORDER BY created_at ASC, view_id ASC
    `;
    return rows.map(decodeViewRow);
  },
);

export const updateViewRevision = Effect.fn("RichContentStore.updateViewRevision")(
  function* (input: {
    readonly viewId: RichViewId;
    readonly title: string | null;
    readonly components: ReadonlyArray<RichUiPersistedComponent>;
    readonly referencedSources: ReadonlyArray<SourceRevisionRef>;
    readonly updatedAt: IsoDateTime;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const componentsJson = encodePersistedComponentsJson(input.components);
    const referencedSourcesJson = encodeReferencedSourcesJson(input.referencedSources);
    const [row] = yield* sql<RichViewRow>`
    UPDATE exodus_ui_views
    SET
      title = ${input.title},
      components_json = ${componentsJson},
      referenced_sources_json = ${referencedSourcesJson},
      source_version = source_version + 1,
      status = 'active',
      updated_at = ${input.updatedAt}
    WHERE view_id = ${input.viewId} AND status <> 'deleted'
    RETURNING ${sql.unsafe(VIEW_SELECT_COLUMNS)}
  `;
    return row === undefined ? undefined : decodeViewRow(row);
  },
);

export const updateViewStatus = Effect.fn("RichContentStore.updateViewStatus")(function* (input: {
  readonly viewId: RichViewId;
  readonly status: "invalidated" | "deleted";
  readonly now: IsoDateTime;
}) {
  const sql = yield* SqlClient.SqlClient;
  const deletedAt = input.status === "deleted" ? input.now : null;
  const rows = yield* sql<{ readonly viewId: string }>`
    UPDATE exodus_ui_views
    SET status = ${input.status}, updated_at = ${input.now}, deleted_at = ${deletedAt}
    WHERE view_id = ${input.viewId} AND status <> 'deleted'
    RETURNING view_id AS viewId
  `;
  return rows.length > 0;
});

export const findActionReceipt = Effect.fn("RichContentStore.findActionReceipt")(function* (
  actionId: RichActionId,
  expectedDigest: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<ActionReceiptRow>`
    SELECT
      action_id AS actionId,
      view_id AS viewId,
      source_version AS sourceVersion,
      payload_digest AS payloadDigest,
      action_kind AS actionKind,
      payload_json AS payloadJson,
      result_json AS resultJson
    FROM exodus_ui_action_receipts
    WHERE action_id = ${actionId}
    LIMIT 1
  `;
  if (row === undefined) return undefined;
  const receipt = withSavedChoice(decodeActionReceiptJson(row.resultJson), row.payloadJson);
  // Older receipts serialized integer-like object keys in numeric order.
  const payloadDigest =
    row.payloadDigest === expectedDigest
      ? row.payloadDigest
      : canonicalJsonDigest({
          viewId: receipt.viewId,
          componentId: receipt.componentId,
          sourceVersion: receipt.sourceVersion,
          kind: receipt.actionKind,
          payload: decodePayloadJson(row.payloadJson),
        });
  return {
    actionId: receipt.actionId,
    viewId: receipt.viewId,
    sourceVersion: receipt.sourceVersion,
    payloadDigest,
    actionKind: receipt.actionKind,
    receipt,
  } satisfies StoredActionReceipt;
});

export const insertActionReceipt = Effect.fn("RichContentStore.insertActionReceipt")(
  function* (input: {
    readonly receipt: RichViewActionReceipt;
    readonly payloadDigest: string;
    readonly payload: unknown;
    readonly createdAt: IsoDateTime;
  }) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO exodus_ui_action_receipts (
        action_id, view_id, source_version, payload_digest, action_kind,
        payload_json, result_json, created_at
      ) VALUES (
        ${input.receipt.actionId},
        ${input.receipt.viewId},
        ${input.receipt.sourceVersion},
        ${input.payloadDigest},
        ${input.receipt.actionKind},
        ${encodePayloadJson(input.payload)},
        ${encodeActionReceiptJson(input.receipt)},
        ${input.createdAt}
      )
    `;
    return input.receipt;
  },
);

function withContinuationDispatch(
  receipt: RichViewActionReceipt,
  effectStatus: string | null,
  commandStatus: string | null,
): RichViewActionReceipt {
  if (receipt.continuation === null) return receipt;
  const continuationDispatch =
    commandStatus === "success"
      ? "sent"
      : effectStatus === "pending" || effectStatus === "running"
        ? "queued"
        : effectStatus !== null || commandStatus === "error"
          ? "failed"
          : "not_sent";
  return { ...receipt, continuationDispatch };
}

export const getContinuationDispatchStatus = Effect.fn(
  "RichContentStore.getContinuationDispatchStatus",
)(function* (receipt: RichViewActionReceipt) {
  if (receipt.continuation === null) return receipt;
  const id = richContinuationEffectId(receipt.actionId);
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly effectStatus: string | null;
    readonly commandStatus: string | null;
  }>`
      SELECT
        (SELECT status FROM orchestration_v2_effect_outbox WHERE effect_id = ${id}) AS effectStatus,
        (SELECT json_extract(outcome_json, '$.kind') FROM exodus_command_receipts WHERE request_id = ${id}) AS commandStatus
    `;
  return withContinuationDispatch(receipt, row?.effectStatus ?? null, row?.commandStatus ?? null);
});

export const listActionReceiptsForViews = Effect.fn("RichContentStore.listActionReceiptsForViews")(
  function* (viewIds: ReadonlyArray<string>) {
    if (viewIds.length === 0) return [];
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      readonly resultJson: string;
      readonly payloadJson: string;
      readonly actionKind: string;
      readonly componentsJson: string;
      readonly effectStatus: string | null;
      readonly commandStatus: string | null;
    }>`
      SELECT
        receipt.result_json AS resultJson,
        receipt.payload_json AS payloadJson,
        receipt.action_kind AS actionKind,
        view.components_json AS componentsJson,
        effect.status AS effectStatus,
        json_extract(command.outcome_json, '$.kind') AS commandStatus
      FROM exodus_ui_action_receipts AS receipt
      JOIN exodus_ui_views AS view ON view.view_id = receipt.view_id
      LEFT JOIN orchestration_v2_effect_outbox AS effect ON effect.effect_id = ${richContinuationEffectIdPrefix} || receipt.action_id
      LEFT JOIN exodus_command_receipts AS command ON command.request_id = ${richContinuationEffectIdPrefix} || receipt.action_id
      WHERE receipt.view_id IN ${sql.in(viewIds)}
      ORDER BY receipt.created_at
    `;
    const decodeReceipt = Schema.decodeUnknownOption(Schema.fromJsonString(RichViewActionReceipt));
    const receipts: RichViewActionReceipt[] = [];
    for (const row of rows) {
      const decoded = decodeReceipt(row.resultJson);
      if (Option.isNone(decoded)) continue;
      if (row.actionKind !== "form_submit") {
        receipts.push(
          withContinuationDispatch(
            withSavedChoice(decoded.value, row.payloadJson),
            row.effectStatus,
            row.commandStatus,
          ),
        );
        continue;
      }
      const answers = submittedValuesFromDurableRecord(
        row.actionKind,
        decoded.value.componentId,
        row.payloadJson,
        row.componentsJson,
      );
      if (answers === undefined) {
        const { submittedValues: _omitted, ...withoutAnswers } = decoded.value;
        receipts.push(withoutAnswers);
        continue;
      }
      receipts.push({ ...decoded.value, submittedValues: answers });
    }
    return receipts;
  },
);

export const readBotState = Effect.fn("RichContentStore.readBotState")(function* (botId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<LiveBotState>`
    SELECT lifecycle, deletion_barrier_at AS deletionBarrierAt
    FROM exodus_bots
    WHERE bot_id = ${botId}
    LIMIT 1
  `;
  return row;
});

export const readConversationState = Effect.fn("RichContentStore.readConversationState")(function* (
  conversationId: ConversationId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<LiveConversationState>`
      SELECT kind, bot_id AS botId, room_id AS roomId
      FROM exodus_conversations
      WHERE conversation_id = ${conversationId}
      LIMIT 1
    `;
  return row;
});

export const readRoomExists = Effect.fn("RichContentStore.readRoomExists")(function* (
  roomId: RoomId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly ok: number }>`
    SELECT 1 AS ok FROM exodus_rooms WHERE room_id = ${roomId} LIMIT 1
  `;
  return row !== undefined;
});

export const isRoomMemberActive = Effect.fn("RichContentStore.isRoomMemberActive")(function* (
  roomId: RoomId,
  botId: BotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly ok: number }>`
    SELECT 1 AS ok
    FROM exodus_room_members
    WHERE room_id = ${roomId} AND bot_id = ${botId} AND status = 'active'
    LIMIT 1
  `;
  return row !== undefined;
});

export const readBotViewContext = Effect.fn("RichContentStore.readBotViewContext")(function* (
  caller: ExecutionCallerContext,
) {
  const conversation = yield* readConversationState(caller.conversationId);
  if (conversation === undefined) return undefined;
  const context = {
    author: { kind: "bot", botId: caller.botId, originBindingId: caller.bindingId },
    conversationId: caller.conversationId,
    projectId: caller.projectId,
  } as const;
  if (caller.kind === "room_member") {
    if (conversation.roomId === null) return undefined;
    const roomId = RoomId.make(conversation.roomId);
    if (!(yield* isRoomMemberActive(roomId, caller.botId))) return undefined;
    return { ...context, roomId, workItemId: null };
  }
  if (caller.kind === "ephemeral_worker") {
    const attempt = yield* (yield* RichContentSources).readWorkAttemptByChildThread(
      caller.threadId,
    );
    if (attempt?.bindingId !== caller.bindingId) return undefined;
    return { ...context, roomId: null, workItemId: attempt.workItemId };
  }
  return { ...context, roomId: null, workItemId: null };
});

export const readCallerFromBinding = Effect.fn("RichContentStore.readCallerFromBinding")(function* (
  bindingId: BindingId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly bindingId: string;
    readonly conversationId: string;
    readonly botId: string;
    readonly kind: string;
    readonly generation: number;
    readonly projectId: string | null;
    readonly threadId: string;
    readonly status: string;
    readonly invalidationReason: string | null;
  }>`
      SELECT
        binding_id AS bindingId,
        conversation_id AS conversationId,
        bot_id AS botId,
        kind,
        generation,
        project_id AS projectId,
        thread_id AS threadId,
        status,
        invalidation_reason AS invalidationReason
      FROM exodus_execution_bindings
      WHERE binding_id = ${bindingId}
      LIMIT 1
    `;
  if (row === undefined) return undefined;
  return {
    status: row.status,
    invalidationReason: row.invalidationReason,
    caller: decodeCallerContext({
      bindingId: row.bindingId,
      conversationId: row.conversationId,
      botId: row.botId,
      kind: row.kind,
      generation: row.generation,
      projectId: row.projectId,
      threadId: row.threadId,
    }),
  } satisfies LiveBindingState;
});

export const readProjectGrantStatus = Effect.fn("RichContentStore.readProjectGrantStatus")(
  function* (botId: BotId, projectId: ProjectId) {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ readonly status: string }>`
      SELECT status
      FROM exodus_bot_project_grants
      WHERE bot_id = ${botId} AND project_id = ${projectId}
      LIMIT 1
    `;
    return row?.status;
  },
);

const deleteViewsWithReceiptsInTx = Effect.fn("RichContentStore.deleteViewsWithReceiptsInTx")(
  function* (viewIds: ReadonlyArray<RichViewId>) {
    const sql = yield* SqlClient.SqlClient;
    let deletedReceiptCount = 0;
    // Bound the SQL parameters and delete receipts before their parent views.
    for (const batch of Arr.chunksOf(viewIds, 500)) {
      const receipts = yield* sql`
        DELETE FROM exodus_ui_action_receipts
        WHERE view_id IN ${sql.in(batch)}
        RETURNING action_id
      `;
      deletedReceiptCount += receipts.length;
      yield* sql`DELETE FROM exodus_ui_views WHERE view_id IN ${sql.in(batch)}`;
    }
    return deletedReceiptCount;
  },
);

export const deletePrivateViewsForBotInTx = Effect.fn(
  "RichContentStore.deletePrivateViewsForBotInTx",
)(function* (botId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const threadRows = yield* sql<{ readonly threadId: ThreadId }>`
        SELECT DISTINCT eb.thread_id AS threadId
        FROM exodus_execution_bindings eb
        JOIN exodus_conversations c ON c.conversation_id = eb.conversation_id
        WHERE eb.bot_id = ${botId}
          AND c.room_id IS NULL
          AND eb.kind <> 'room_member'
      `;

      const viewRows = yield* sql<{ readonly viewId: RichViewId }>`
        SELECT view_id AS viewId
        FROM exodus_ui_views
        WHERE room_id IS NULL
          AND (
            author_bot_id = ${botId}
            OR conversation_id IN (
              SELECT conversation_id
              FROM exodus_conversations
              WHERE bot_id = ${botId} AND room_id IS NULL
            )
            OR work_item_id IN (
              SELECT work_item_id
              FROM exodus_work_items
              WHERE responsible_bot_id = ${botId}
                AND json_extract(origin_audience_json, '$.kind') = 'bot_private'
            )
          )
      `;

      return {
        deletedViewCount: viewRows.length,
        deletedReceiptCount: yield* deleteViewsWithReceiptsInTx(viewRows.map((row) => row.viewId)),
        privateThreadIds: threadRows.map((row) => row.threadId),
      } satisfies BotCleanupDbResult;
    }),
  );
});

export const deleteViewsForConversationInTx = Effect.fn(
  "RichContentStore.deleteViewsForConversationInTx",
)(function* (conversationId: ConversationId) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const threadRows = yield* sql<{ readonly threadId: ThreadId }>`
        SELECT DISTINCT thread_id AS threadId
        FROM exodus_execution_bindings
        WHERE conversation_id = ${conversationId}
      `;

      const viewRows = yield* sql<{ readonly viewId: RichViewId }>`
        SELECT view_id AS viewId
        FROM exodus_ui_views
        WHERE conversation_id = ${conversationId}
      `;

      return {
        deletedViewCount: viewRows.length,
        deletedReceiptCount: yield* deleteViewsWithReceiptsInTx(viewRows.map((row) => row.viewId)),
        privateThreadIds: threadRows.map((row) => row.threadId),
      } satisfies BotCleanupDbResult;
    }),
  );
});

export const findHtmlRenderAttachmentIdsForThreads = Effect.fn(
  "RichContentStore.findHtmlRenderAttachmentIdsForThreads",
)(function* (threadIds: ReadonlyArray<ThreadId>) {
  const sql = yield* SqlClient.SqlClient;
  const byThread = new Map<ThreadId, ReadonlyArray<string>>();

  for (const threadId of threadIds) {
    const rows = yield* sql<{ readonly payloadJson: string }>`
      SELECT payload_json AS payloadJson
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId} AND json_valid(payload_json)
    `;
    const items: Array<{
      readonly toolName: string | null | undefined;
      readonly output?: unknown;
    }> = [];
    for (const row of rows) {
      const parsed = decodeTurnPayloadJsonOption(row.payloadJson);
      if (Option.isSome(parsed) && typeof parsed.value.toolName === "string") {
        items.push({ toolName: parsed.value.toolName, output: parsed.value.output });
      }
    }
    const attachmentIds = threadHtmlRenderAttachmentIds(threadId, items);
    if (attachmentIds.length > 0) {
      byThread.set(threadId, attachmentIds);
    }
  }

  return byThread;
});

export const findProtectedAttachmentIdsForThreadSegments = Effect.fn(
  "RichContentStore.findProtectedAttachmentIdsForThreadSegments",
)(function* (targetThreadIds: ReadonlyArray<ThreadId>) {
  if (targetThreadIds.length === 0) return new Set<string>();
  const targetSet = new Set<string>(targetThreadIds);
  const targetSegments = new Set<string>();
  for (const threadId of targetThreadIds) {
    const segment = toSafeThreadAttachmentSegment(threadId);
    if (segment !== null) targetSegments.add(segment);
  }
  if (targetSegments.size === 0) return new Set<string>();

  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly threadId: ThreadId }>`
    SELECT DISTINCT thread_id AS threadId
    FROM exodus_execution_bindings
  `;
  const collidingThreads = rows
    .map((row) => row.threadId)
    .filter((threadId) => {
      if (targetSet.has(threadId)) return false;
      const segment = toSafeThreadAttachmentSegment(threadId);
      return segment !== null && targetSegments.has(segment);
    });
  if (collidingThreads.length === 0) return new Set<string>();

  const collidingIdsByThread = yield* findHtmlRenderAttachmentIdsForThreads(collidingThreads);
  const protectedIds = new Set<string>();
  for (const ids of collidingIdsByThread.values()) {
    for (const id of ids) protectedIds.add(id);
  }
  return protectedIds;
});
