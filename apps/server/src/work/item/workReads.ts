import type {
  BindingId,
  ConversationId,
  DeliveryId,
  NodeId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { WorkItem } from "@exodus/contracts/work";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import * as SqlClient from "effect/sql/SqlClient";
import {
  projectWorkAttempt,
  toWorkAttempt,
  toWorkDelivery,
  toWorkItem,
  type WorkAttemptRow,
  type WorkDeliveryRow,
  type WorkItemRow,
} from "./workRowCodec.ts";
import {
  canonicalWorkOrderKey,
  compareLatestDelivery,
  type DeliveryOrderKey,
} from "./history/workOrdering.ts";
import { hotWorkGroup, humanVisibleWorkPredicate } from "./history/workHotProjection.ts";

const WORK_ITEM_COLUMNS = `
  CASE WHEN target_environment_id <> 'local' THEN (
    SELECT json_object(
      'requestId', r.request_id, 'botId', r.bot_id, 'environmentId', r.environment_id,
      'projectId', r.project_id, 'workItemId', r.work_item_id, 'status', r.status,
      'createdAt', r.created_at, 'updatedAt', r.updated_at
    ) FROM exodus_host_grant_requests r WHERE r.work_item_id = exodus_work_items.work_item_id
  ) END AS hostGrantJson,
  work_item_id AS workItemId, title, goal, completion_condition AS completionCondition, origin_conversation_id AS originConversationId, origin_binding_id AS originBindingId, origin_message_id AS originMessageId, origin_initiator_kind AS originInitiatorKind, origin_initiator_bot_id AS originInitiatorBotId, origin_delivery_id AS originDeliveryId, workflow_run_id AS workflowRunId, workflow_step_name AS workflowStepName, origin_audience_json AS originAudienceJson, responsible_bot_id AS responsibleBotId, project_id AS projectId, target_environment_id AS targetEnvironmentId, remote_project_id AS remoteProjectId, workspace_strategy AS workspaceStrategy, status, waiting_reason AS waitingReason, rejection_reason AS rejectionReason, causal_root_id AS causalRootId, causal_depth AS causalDepth, current_attempt_id AS currentAttemptId, result_source_id AS resultSourceId, result_source_revision AS resultSourceRevision, artifacts_json AS artifactsJson, version, created_at AS createdAt, updated_at AS updatedAt`;

const WORK_ATTEMPT_COLUMNS = `attempt_id AS attemptId, work_item_id AS workItemId, attempt_ordinal AS attemptOrdinal, binding_id AS bindingId, child_thread_id AS childThreadId, launch_mode AS launchMode, parent_run_id AS parentRunId, delegated_task_id AS delegatedTaskId, run_id AS runId, execution_snapshot_id AS executionSnapshotId, phase, terminal_outcome AS terminalOutcome, result_source_id AS resultSourceId, result_source_revision AS resultSourceRevision, failure_reason AS failureReason, is_archived_late_result AS isArchivedLateResult, target_environment_id AS targetEnvironmentId, remote_project_id AS remoteProjectId, workspace_strategy AS workspaceStrategy, dispatch_receipt_key AS dispatchReceiptKey, remote_run_json AS remoteRunJson, remote_allowed_tool_ids_json AS remoteAllowedToolIdsJson, completion_wake AS completionWake, version, created_at AS createdAt, updated_at AS updatedAt`;

const WORK_DELIVERY_COLUMNS = `delivery_id AS deliveryId, work_item_id AS workItemId, attempt_id AS attemptId, target_conversation_id AS targetConversationId, target_binding_id AS targetBindingId, kind, result_source_id AS resultSourceId, result_source_revision AS resultSourceRevision, published_at AS publishedAt, ui_delivered_at AS uiDeliveredAt, user_viewed_at AS userViewedAt, observed_by_run_id AS observedByRunId, observed_at AS observedAt, version`;

const readOneRow = Effect.fnUntraced(function* <Row, Result, E>(
  query: Effect.Effect<ReadonlyArray<Row>, SqlError>,
  decode: (row: Row) => Effect.Effect<Result, E>,
) {
  const [row] = yield* query;
  return row === undefined ? undefined : yield* decode(row);
});

export const readWorkItemInTx = Effect.fn("ExodusWorkStore.readWorkItem")(function* (
  workItemId: WorkItemId,
): Effect.fn.Return<WorkItem | undefined, SqlError | Schema.SchemaError, SqlClient.SqlClient> {
  const sql = yield* SqlClient.SqlClient;
  return yield* readOneRow(
    sql<WorkItemRow>`SELECT ${sql.unsafe(WORK_ITEM_COLUMNS)} FROM exodus_work_items WHERE work_item_id = ${workItemId}`,
    toWorkItem,
  );
});

/** The caller supplies a bounded list; scope is applied before any row is decoded. */
export const readHumanWorkRowsByIdsInTx = Effect.fn("ExodusWorkStore.readHumanRowsByIds")(
  function* (
    sql: SqlClient.SqlClient,
    ids: readonly WorkItemId[],
    scope?: {
      readonly conversationId: ConversationId;
      readonly bindingId?: BindingId;
    },
  ) {
    if (ids.length === 0) return [] as WorkItem[];
    const rows =
      yield* sql<WorkItemRow>`SELECT ${sql.unsafe(WORK_ITEM_COLUMNS)} FROM exodus_work_items
      WHERE work_item_id IN ${sql.in(ids)}
        AND ${humanVisibleWorkPredicate(sql, sql`exodus_work_items.responsible_bot_id`)}
        ${scope === undefined ? sql`` : sql`AND origin_conversation_id = ${scope.conversationId}`}
        ${scope?.bindingId === undefined ? sql`` : sql`AND origin_binding_id = ${scope.bindingId}`}`;
    const items = yield* Effect.forEach(rows, toWorkItem);
    const byId = new Map(items.map((item) => [item.workItemId, item]));
    return ids.flatMap((id) => {
      const item = byId.get(id);
      return item === undefined ? [] : [item];
    });
  },
);

export const readVisibleWorkItemsByIdsInTx = Effect.fn("ExodusWorkStore.readVisibleWorkItemsByIds")(
  function* (sql: SqlClient.SqlClient, ids: readonly WorkItemId[]) {
    const rows = yield* readHumanWorkRowsByIdsInTx(sql, ids);
    // A page first selects exactly these visible IDs in the SAME transaction.
    if (rows.length !== ids.length)
      return yield* Effect.fail({ _tag: "internal_fault" } satisfies InternalFault);
    return rows;
  },
);

export const readWorkAttemptInTx = Effect.fn("ExodusWorkStore.readWorkAttempt")(function* (
  attemptId: WorkAttemptId,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* readOneRow(
    sql<WorkAttemptRow>`SELECT ${sql.unsafe(WORK_ATTEMPT_COLUMNS)} FROM exodus_work_attempts WHERE attempt_id = ${attemptId}`,
    toWorkAttempt,
  );
});

// Domain reads treat malformed stored rows as defects. Snapshot consumers already
// receive a typed schema failure; preserve that boundary when reusing the codec.
const restoreSnapshotSchemaError = (cause: unknown) =>
  Schema.isSchemaError(cause) ? Effect.fail(cause) : Effect.die(cause);

export const readWorkItemPageInTx = Effect.fn("ExodusWorkStore.readItemPage")(function* (
  sql: SqlClient.SqlClient,
  after: WorkItemId | undefined,
  pageSize: number,
  hotOnly = false,
) {
  const rows = yield* sql<WorkItemRow>`
    SELECT ${sql.unsafe(WORK_ITEM_COLUMNS)} FROM exodus_work_items
    WHERE 1=1
    ${after === undefined ? sql`` : sql`AND work_item_id > ${after}`}
    ${hotOnly ? sql`AND ${hotWorkGroup(sql, sql`exodus_work_items.work_item_id`)}` : sql``}
    ORDER BY work_item_id LIMIT ${pageSize}
  `;
  return yield* Effect.forEach(rows, toWorkItem).pipe(
    Effect.catchDefect(restoreSnapshotSchemaError),
  );
});

export const readWorkAttemptProjectionPageInTx = Effect.fn(
  "ExodusWorkStore.readAttemptProjectionPage",
)(function* (
  sql: SqlClient.SqlClient,
  after: WorkAttemptId | undefined,
  pageSize: number,
  hotOnly = false,
) {
  const rows = yield* sql<WorkAttemptRow>`
      SELECT ${sql.unsafe(WORK_ATTEMPT_COLUMNS)} FROM exodus_work_attempts
      WHERE 1=1
      ${after === undefined ? sql`` : sql`AND attempt_id > ${after}`}
      ${hotOnly ? sql`AND ${hotWorkGroup(sql, sql`exodus_work_attempts.work_item_id`)}` : sql``}
      ORDER BY attempt_id LIMIT ${pageSize}
    `;
  return yield* Effect.forEach(rows, (row) =>
    Effect.map(toWorkAttempt(row), projectWorkAttempt),
  ).pipe(Effect.catchDefect(restoreSnapshotSchemaError));
});

export const readHotWorkDeliveryPageInTx = Effect.fn("ExodusWorkStore.readHotDeliveryPage")(
  function* (sql: SqlClient.SqlClient, after: DeliveryId | undefined, pageSize: number) {
    const rows = yield* sql<WorkDeliveryRow>`
    SELECT ${sql.unsafe(WORK_DELIVERY_COLUMNS)} FROM exodus_work_deliveries
      WHERE ${hotWorkGroup(sql, sql`exodus_work_deliveries.work_item_id`)}
      ${after === undefined ? sql`` : sql`AND delivery_id > ${after}`}
    ORDER BY delivery_id LIMIT ${pageSize}
  `;
    return yield* Effect.forEach(rows, toWorkDelivery).pipe(
      Effect.catchDefect(restoreSnapshotSchemaError),
    );
  },
);

export const readWorkAttemptByChildThreadInTx = Effect.fn(
  "ExodusWorkStore.readAttemptByChildThread",
)(function* (childThreadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  return yield* readOneRow(
    sql<WorkAttemptRow>`SELECT ${sql.unsafe(WORK_ATTEMPT_COLUMNS)} FROM exodus_work_attempts WHERE child_thread_id = ${childThreadId}`,
    toWorkAttempt,
  );
});

export const readWorkAttemptByDelegatedTaskInTx = Effect.fn(
  "ExodusWorkStore.readAttemptByDelegatedTask",
)(function* (delegatedTaskId: NodeId) {
  const sql = yield* SqlClient.SqlClient;
  return yield* readOneRow(
    sql<WorkAttemptRow>`SELECT ${sql.unsafe(WORK_ATTEMPT_COLUMNS)} FROM exodus_work_attempts WHERE delegated_task_id = ${delegatedTaskId}`,
    toWorkAttempt,
  );
});

export const readWorkDeliveryInTx = Effect.fn("ExodusWorkStore.readDelivery")(function* (
  deliveryId: DeliveryId,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* readOneRow(
    sql<WorkDeliveryRow>`SELECT ${sql.unsafe(WORK_DELIVERY_COLUMNS)} FROM exodus_work_deliveries WHERE delivery_id = ${deliveryId}`,
    toWorkDelivery,
  );
});

export const listWorkAttemptsForItemInTx = Effect.fn("ExodusWorkStore.listAttemptsForItem")(
  function* (workItemId: WorkItemId) {
    const sql = yield* SqlClient.SqlClient;
    const rows =
      yield* sql<WorkAttemptRow>`SELECT ${sql.unsafe(WORK_ATTEMPT_COLUMNS)} FROM exodus_work_attempts WHERE work_item_id = ${workItemId} ORDER BY attempt_ordinal ASC`;
    return yield* Effect.forEach(rows, toWorkAttempt);
  },
);

export const listWorkDeliveriesForItemInTx = Effect.fn("ExodusWorkStore.listDeliveriesForItem")(
  function* (workItemId: WorkItemId) {
    const sql = yield* SqlClient.SqlClient;
    const rows =
      yield* sql<WorkDeliveryRow>`SELECT ${sql.unsafe(WORK_DELIVERY_COLUMNS)} FROM exodus_work_deliveries WHERE work_item_id = ${workItemId} ORDER BY published_at ASC, delivery_id ASC`;
    return yield* Effect.forEach(rows, toWorkDelivery);
  },
);

// Same precedence as selectLatestWorkDeliveryForItem; limit the selected history read to one receipt.
export const readLatestWorkDeliveryInTx = Effect.fn("ExodusWorkStore.readLatestDelivery")(
  function* (workItemId: WorkItemId, currentAttemptId: WorkAttemptId | null) {
    const sql = yield* SqlClient.SqlClient;
    const [legacy] = yield* sql`SELECT 1 FROM exodus_work_deliveries
      WHERE work_item_id = ${workItemId} AND NOT (${canonicalWorkOrderKey(sql, sql`delivery_id`, sql`published_at`)})
      LIMIT 1`;
    if (legacy) {
      // Only the ordering keys of legacy receipts are needed to select an exact winner.
      const keys = yield* sql<DeliveryOrderKey & { readonly deliveryId: DeliveryId }>`
        SELECT delivery_id AS deliveryId, published_at AS publishedAt, attempt_id AS attemptId, kind
        FROM exodus_work_deliveries WHERE work_item_id = ${workItemId} ORDER BY delivery_id ASC`;
      // Old snapshot selectors take the last stable winner, including locale-equivalent
      // legacy IDs. Start in the same snapshot ID order rather than an arbitrary SQL plan.
      const compare = compareLatestDelivery(currentAttemptId);
      const winner = keys.toSorted((a, b) => -compare(a, b)).at(-1);
      return winner === undefined ? undefined : yield* readWorkDeliveryInTx(winner.deliveryId);
    }
    return yield* readOneRow(
      sql<WorkDeliveryRow>`SELECT ${sql.unsafe(WORK_DELIVERY_COLUMNS)} FROM exodus_work_deliveries
      WHERE work_item_id = ${workItemId}
      ORDER BY CASE WHEN attempt_id = ${currentAttemptId} AND kind <> 'archived_late_result' THEN 0
                    WHEN kind <> 'archived_late_result' THEN 1 ELSE 2 END,
               published_at DESC, delivery_id DESC LIMIT 1`,
      toWorkDelivery,
    );
  },
);

export const listWorkSnapshotInTx = Effect.fn("ExodusWorkStore.listSnapshot")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const itemRows =
    yield* sql<WorkItemRow>`SELECT ${sql.unsafe(WORK_ITEM_COLUMNS)} FROM exodus_work_items ORDER BY work_item_id ASC`;
  const attemptRows =
    yield* sql<WorkAttemptRow>`SELECT ${sql.unsafe(WORK_ATTEMPT_COLUMNS)} FROM exodus_work_attempts ORDER BY attempt_id ASC`;
  const deliveryRows =
    yield* sql<WorkDeliveryRow>`SELECT ${sql.unsafe(WORK_DELIVERY_COLUMNS)} FROM exodus_work_deliveries ORDER BY delivery_id ASC`;
  return {
    workItems: yield* Effect.forEach(itemRows, toWorkItem),
    workAttempts: yield* Effect.forEach(attemptRows, toWorkAttempt),
    workDeliveries: yield* Effect.forEach(deliveryRows, toWorkDelivery),
  };
});
