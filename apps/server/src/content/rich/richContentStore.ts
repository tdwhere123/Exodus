import {
  RichPrimitiveStateMap,
  RichUiPersistedNode,
  RichViewActionReceipt,
  RichViewActionCommandPayload,
  RichViewRecord,
  type RichActionId,
  type RichPrimitiveStateValue,
  type RichSavedViewsScope,
  type RichServerActionKind,
  type RichViewAuthor,
  type RichViewId,
  type RichViewStatus,
} from "@exodus/contracts/content";
import {
  type ConversationId,
  type EntityVersion,
  type IsoDateTime,
  type ProjectId,
  type RoomId,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { SourceRevisionRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { canonicalJsonDigest } from "../../protocol/command/CommandReceipts.ts";
import { displayableSubmittedValues } from "./richContentValidation.ts";
import {
  richContinuationEffectId,
  richContinuationEffectIdPrefix,
} from "./richContinuationIdentity.ts";

const decodeViewRecord = Schema.decodeUnknownSync(RichViewRecord);
const decodeStoredViewRecord = Schema.decodeUnknownSync(
  Schema.Struct({
    ...RichViewRecord.fields,
    state: Schema.fromJsonString(RichViewRecord.fields.state),
    nodes: Schema.fromJsonString(RichViewRecord.fields.nodes),
    referencedSources: Schema.fromJsonString(RichViewRecord.fields.referencedSources),
  }),
);
const encodeStateJson = Schema.encodeSync(Schema.fromJsonString(RichPrimitiveStateMap));
const encodePersistedNodesJson = Schema.encodeSync(
  Schema.fromJsonString(Schema.Array(RichUiPersistedNode)),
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
const decodeServerPayloadOption = Schema.decodeUnknownOption(
  RichViewActionCommandPayload.fields.envelope.fields.payload,
);
const decodeNodesOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(RichUiPersistedNode)),
);

function submittedValuesFromDurableRecord(
  componentId: string,
  payloadJson: string,
  nodesJson: string,
): Readonly<Record<string, RichPrimitiveStateValue>> | undefined {
  const payload = decodePayloadOption(payloadJson);
  if (Option.isNone(payload)) return undefined;
  const parsed = decodeServerPayloadOption(payload.value);
  if (Option.isNone(parsed)) return undefined;
  const nodes = decodeNodesOption(nodesJson);
  if (Option.isNone(nodes)) return undefined;
  return displayableSubmittedValues(nodes.value, componentId, parsed.value.values);
}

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
  readonly stateJson: string;
  readonly nodesJson: string;
  readonly referencedSourcesJson: string;
  readonly savedName: string | null;
  readonly pinned: number;
  readonly reusable: number;
  readonly savedAt: string | null;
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
  state_json AS stateJson,
  nodes_json AS nodesJson,
  referenced_sources_json AS referencedSourcesJson,
  saved_name AS savedName,
  pinned,
  reusable,
  saved_at AS savedAt,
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
    state: row.stateJson,
    nodes: row.nodesJson,
    referencedSources: row.referencedSourcesJson,
    savedName: row.savedName,
    pinned: row.pinned === 1,
    reusable: row.reusable === 1,
    savedAt: row.savedAt,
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
  readonly state: Readonly<Record<string, RichPrimitiveStateValue>>;
  readonly nodes: ReadonlyArray<RichUiPersistedNode>;
  readonly referencedSources: ReadonlyArray<SourceRevisionRef>;
  readonly savedName: string | null;
  readonly pinned: boolean;
  readonly reusable: boolean;
  readonly savedAt: IsoDateTime | null;
  readonly status: RichViewStatus;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
  readonly deletedAt: IsoDateTime | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  const authorBotId = input.author.kind === "bot" ? input.author.botId : null;
  const stateJson = encodeStateJson(input.state);
  const nodesJson = encodePersistedNodesJson(input.nodes);
  const referencedSourcesJson = encodeReferencedSourcesJson(input.referencedSources);
  const pinnedInt = input.pinned ? 1 : 0;
  const reusableInt = input.reusable ? 1 : 0;

  yield* sql`
    INSERT INTO exodus_ui_views (
      view_id, author_kind, author_bot_id, origin_binding_id, conversation_id,
      room_id, work_item_id, project_id, source_version, title,
      state_json, nodes_json, referenced_sources_json,
      saved_name, pinned, reusable, saved_at,
      status, created_at, updated_at, deleted_at
    ) VALUES (
      ${input.viewId}, ${input.author.kind}, ${authorBotId}, ${input.author.originBindingId},
      ${input.conversationId}, ${input.roomId}, ${input.workItemId}, ${input.projectId},
      ${input.sourceVersion}, ${input.title},
      ${stateJson}, ${nodesJson}, ${referencedSourcesJson},
      ${input.savedName}, ${pinnedInt}, ${reusableInt}, ${input.savedAt},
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
    state: input.state,
    nodes: input.nodes,
    referencedSources: input.referencedSources,
    savedName: input.savedName,
    pinned: input.pinned,
    reusable: input.reusable,
    savedAt: input.savedAt,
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

export const listSavedViews = Effect.fn("RichContentStore.listSavedViews")(function* (input: {
  readonly conversationId?: ConversationId;
  readonly scope: RichSavedViewsScope;
  readonly pinnedOnly: boolean;
}) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<RichViewRow>`
    SELECT ${sql.unsafe(VIEW_SELECT_COLUMNS)}
    FROM exodus_ui_views
    WHERE status <> 'deleted'
      AND (saved_name IS NOT NULL OR pinned = 1 OR reusable = 1)
    ORDER BY pinned DESC, saved_at DESC, created_at DESC, view_id ASC
  `;
  return rows
    .filter((row) => {
      if (input.pinnedOnly && row.pinned !== 1) return false;
      if (input.scope === "conversation") {
        return input.conversationId !== undefined && row.conversationId === input.conversationId;
      }
      if (input.scope === "reusable") return row.reusable === 1;
      return (
        row.reusable === 1 ||
        input.conversationId === undefined ||
        row.conversationId === input.conversationId
      );
    })
    .map(decodeViewRow);
});

export const updateViewRevision = Effect.fn("RichContentStore.updateViewRevision")(
  function* (input: {
    readonly viewId: RichViewId;
    readonly title: string | null;
    readonly state: Readonly<Record<string, RichPrimitiveStateValue>>;
    readonly nodes: ReadonlyArray<RichUiPersistedNode>;
    readonly referencedSources: ReadonlyArray<SourceRevisionRef>;
    readonly updatedAt: IsoDateTime;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const stateJson = encodeStateJson(input.state);
    const nodesJson = encodePersistedNodesJson(input.nodes);
    const referencedSourcesJson = encodeReferencedSourcesJson(input.referencedSources);
    const [row] = yield* sql<RichViewRow>`
    UPDATE exodus_ui_views
    SET
      title = ${input.title},
      state_json = ${stateJson},
      nodes_json = ${nodesJson},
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

export const updateViewSaveMetadata = Effect.fn("RichContentStore.updateViewSaveMetadata")(
  function* (input: {
    readonly viewId: RichViewId;
    readonly savedName: string | null;
    readonly pinned: boolean;
    readonly reusable: boolean;
    readonly savedAt: IsoDateTime | null;
    readonly updatedAt: IsoDateTime;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<RichViewRow>`
      UPDATE exodus_ui_views
      SET
        saved_name = ${input.savedName},
        pinned = ${input.pinned ? 1 : 0},
        reusable = ${input.reusable ? 1 : 0},
        saved_at = ${input.savedAt},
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
  const [row] = yield* sql<{ readonly viewId: string }>`
    UPDATE exodus_ui_views
    SET
      status = ${input.status},
      updated_at = ${input.now},
      deleted_at = CASE WHEN ${input.status} = 'deleted' THEN ${deletedAt} ELSE deleted_at END
    WHERE view_id = ${input.viewId} AND status <> 'deleted'
    RETURNING view_id AS viewId
  `;
  return row !== undefined;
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
  const receipt = decodeActionReceiptJson(row.resultJson);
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
      readonly nodesJson: string;
      readonly effectStatus: string | null;
      readonly commandStatus: string | null;
    }>`
      SELECT
        receipt.result_json AS resultJson,
        receipt.payload_json AS payloadJson,
        view.nodes_json AS nodesJson,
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
      const base = withContinuationDispatch(decoded.value, row.effectStatus, row.commandStatus);
      const values = submittedValuesFromDurableRecord(
        base.componentId,
        row.payloadJson,
        row.nodesJson,
      );
      receipts.push(values === undefined ? base : { ...base, submittedValues: values });
    }
    return receipts;
  },
);
