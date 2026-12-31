import type { WorkHistoryRequest } from "@exodus/contracts/work";
import type { BotId, WorkItemId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { Fragment } from "effect/sql/Statement";
import { canonicalJsonDigest } from "../../../protocol/command/UnifiedCommandReceiptStore.ts";
import { humanVisibleWorkPredicate } from "./workHotProjection.ts";
import {
  canonicalWorkOrderKey,
  compareWorkCreated,
  compareWorkUpdated,
  compareWorkUpdatedTime,
  type WorkOrderKey,
} from "./workOrdering.ts";

type PageKey = WorkOrderKey & { readonly workItemId: WorkItemId };
export type WorkHistoryPivot =
  | { readonly kind: "id"; readonly id: WorkItemId }
  | { readonly kind: "legacy"; readonly digest: string };

const keyColumns = (sql: SqlClient.SqlClient) => sql`
  w.work_item_id AS workItemId, w.created_at AS createdAt, w.updated_at AS updatedAt`;

const visibleWork = (sql: SqlClient.SqlClient) => sql`
  FROM exodus_work_items AS w WHERE ${humanVisibleWorkPredicate(sql, sql`w.responsible_bot_id`)}`;

const filteredWork = (sql: SqlClient.SqlClient, input: WorkHistoryRequest) => {
  const filter = input.filter;
  return sql`${visibleWork(sql)}
    ${filter?.workItemId === undefined ? sql`` : sql`AND w.work_item_id = ${filter.workItemId}`}
    ${filter?.responsibleBotId === undefined ? sql`` : sql`AND w.responsible_bot_id = ${filter.responsibleBotId}`}
    ${input.responsibleBotId === undefined ? sql`` : sql`AND w.responsible_bot_id = ${input.responsibleBotId}`}
    ${filter?.originConversationId === undefined ? sql`` : sql`AND w.origin_conversation_id = ${filter.originConversationId}`}
    ${filter?.projectId === undefined ? sql`` : sql`AND w.project_id = ${filter.projectId}`}
    ${filter?.status === undefined ? sql`` : sql`AND w.status = ${filter.status}`}
    ${input.dispatcher === "all" ? sql`` : sql`AND w.origin_initiator_kind = ${input.dispatcher}`}
  `;
};

const completedWork = (sql: SqlClient.SqlClient, input: WorkHistoryRequest) => sql`
  ${filteredWork(sql, input)} AND w.status IN ('completed','cancelled')`;

function canonicalOrder(sql: SqlClient.SqlClient, input: WorkHistoryRequest) {
  const created = canonicalWorkOrderKey(sql, sql`w.work_item_id`, sql`w.created_at`);
  return input.order === "created_asc"
    ? created
    : sql`${created} AND ${canonicalWorkOrderKey(sql, sql`w.work_item_id`, sql`w.updated_at`)}`;
}

function afterKey(sql: SqlClient.SqlClient, input: WorkHistoryRequest, pivot: PageKey | undefined) {
  if (pivot === undefined) return sql``;
  const afterCreated = sql`(w.created_at, w.work_item_id) > (${pivot.createdAt}, ${pivot.workItemId})`;
  return input.order === "created_asc"
    ? sql`AND ${afterCreated}`
    : sql`AND (w.updated_at < ${pivot.updatedAt} OR (w.updated_at = ${pivot.updatedAt} AND ${afterCreated}))`;
}

const readPageKeys = Effect.fn("WorkHistory.pageKeys")(function* (
  sql: SqlClient.SqlClient,
  input: WorkHistoryRequest,
  pivot: WorkHistoryPivot | undefined,
) {
  const scope = completedWork(sql, input);
  const [legacy] = yield* sql`SELECT 1 ${scope} AND NOT (${canonicalOrder(sql, input)}) LIMIT 1`;
  if (legacy) {
    // Preserve the existing display comparator for historical/imported keys without
    // hydrating their goals, receipts, or attempts merely to determine an order.
    // Start from the canonical snapshot ID order so locale-equivalent legacy
    // IDs retain the same stable tie order as the old snapshot projection.
    const metadata =
      yield* sql<PageKey>`SELECT ${keyColumns(sql)} ${scope} ORDER BY w.work_item_id ASC`;
    const ordered =
      input.order === "updated_time_desc"
        ? metadata.toSorted(compareWorkCreated).toSorted(compareWorkUpdatedTime)
        : metadata.toSorted(
            input.order === "created_asc" ? compareWorkCreated : compareWorkUpdated,
          );
    let start = 0;
    if (pivot !== undefined) {
      // Legacy identifiers can be arbitrarily long. Keep cursors bounded and verify
      // the pivot digest against precisely one authorized, matching metadata row.
      if (pivot.kind !== "legacy") return undefined;
      const matched = ordered.flatMap((row, index) =>
        canonicalJsonDigest(row.workItemId) === pivot.digest ? [index] : [],
      );
      if (matched.length !== 1) return undefined;
      start = matched[0]! + 1;
    }
    return { keys: ordered.slice(start, start + input.limit + 1), legacy: true };
  }
  if (pivot !== undefined && pivot.kind !== "id") return undefined;
  const [pivotRow] =
    pivot === undefined
      ? []
      : yield* sql<PageKey>`
    SELECT ${keyColumns(sql)} ${scope} AND w.work_item_id = ${pivot.id}`;
  if (pivot !== undefined && !pivotRow) return undefined;
  const order: Fragment =
    input.order === "created_asc"
      ? sql`w.created_at ASC, w.work_item_id ASC`
      : sql`w.updated_at DESC, w.created_at ASC, w.work_item_id ASC`;
  const keys =
    yield* sql<PageKey>`SELECT ${keyColumns(sql)} ${scope} ${afterKey(sql, input, pivotRow)}
    ORDER BY ${order} LIMIT ${input.limit + 1}`;
  return { keys, legacy: false };
});

const readCounts = Effect.fn("WorkHistory.counts")(function* (
  sql: SqlClient.SqlClient,
  input: WorkHistoryRequest,
) {
  const [counts] = yield* sql<{
    readonly totalCount: number;
    readonly filteredCount: number;
    readonly completedCount: number;
  }>`SELECT
    (SELECT COUNT(*) ${visibleWork(sql)}) AS totalCount,
    (SELECT COUNT(*) ${filteredWork(sql, input)}) AS filteredCount,
    (SELECT COUNT(*) ${completedWork(sql, input)}) AS completedCount`;
  if (!counts) return yield* Effect.die("Work history count row unavailable");
  const bots = yield* sql<{ readonly botId: BotId }>`
    SELECT DISTINCT w.responsible_bot_id AS botId ${visibleWork(sql)} ORDER BY w.responsible_bot_id`;
  return { ...counts, responsibleBotIds: bots.map((row) => row.botId) };
});

export const readWorkHistoryPageKeysInTx = Effect.fn("WorkHistory.page")(function* (
  sql: SqlClient.SqlClient,
  input: WorkHistoryRequest,
  pivot: WorkHistoryPivot | undefined,
) {
  const page = yield* readPageKeys(sql, input, pivot);
  if (page === undefined) return undefined;
  const keys = page.keys.slice(0, input.limit);
  const last = keys.at(-1);
  const nextPivot: WorkHistoryPivot | null =
    page.keys.length > input.limit && last !== undefined
      ? page.legacy
        ? { kind: "legacy", digest: canonicalJsonDigest(last.workItemId) }
        : { kind: "id", id: last.workItemId }
      : null;
  return {
    keys,
    nextPivot,
    ...(yield* readCounts(sql, input)),
  };
});
