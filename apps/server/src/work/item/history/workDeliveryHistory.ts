import {
  WorkDeliveryHistoryCursor,
  type WorkDeliveryHistoryRequest,
  type WorkDeliveryHistoryResponse,
  WorkDeliveryHistoryRow,
} from "@exodus/contracts/work";
import { DeliveryId, NonNegativeInt, type WorkItemId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import {
  isVerifiedHumanPrincipal,
  type VerifiedHumanPrincipal,
} from "../../../access/session/HumanPrincipal.ts";
import { ServerEnvironment } from "../../../platform/identity/ServerEnvironmentTag.ts";
import { OrchestrationEventStore } from "../../../platform/sqlite/OrchestrationEventStore.ts";
import { canonicalJsonDigest } from "../../../protocol/command/UnifiedCommandReceiptStore.ts";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import { humanVisibleWorkPredicate } from "./workHotProjection.ts";
import { readWorkHistoryBoundaryInTx } from "./workHistoryRevision.ts";
import { canonicalWorkOrderKey } from "./workOrdering.ts";

const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const CursorPayload = Schema.Struct({
  version: Schema.Literal(1),
  scopeDigest: digest,
  snapshotSequence: NonNegativeInt,
  pivot: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("id"), id: DeliveryId }),
    Schema.Struct({ kind: Schema.Literal("legacy"), digest }),
  ]),
});
type CursorPayload = typeof CursorPayload.Type;
const decodePayload = Schema.decodeUnknownOption(CursorPayload);
const decodeRow = Schema.decodeUnknownEffect(WorkDeliveryHistoryRow);
const decodeCursor = (raw: WorkDeliveryHistoryCursor) => {
  try {
    const bytes = Buffer.from(raw, "base64url");
    return bytes.toString("base64url") === raw
      ? Option.getOrUndefined(decodePayload(JSON.parse(bytes.toString("utf8"))))
      : undefined;
  } catch {
    return undefined;
  }
};
const encodeCursor = (payload: CursorPayload) =>
  WorkDeliveryHistoryCursor.make(
    Buffer.from(JSON.stringify(payload), "utf8").toString("base64url"),
  );

type PageKey = {
  readonly deliveryId: DeliveryId;
  readonly workItemId: WorkItemId;
  readonly publishedAt: string;
};
const scopeForRequest = (sql: SqlClient.SqlClient, request: WorkDeliveryHistoryRequest) => sql`
  FROM exodus_work_deliveries AS d JOIN exodus_work_items AS w ON w.work_item_id = d.work_item_id
  WHERE ${humanVisibleWorkPredicate(sql, sql`w.responsible_bot_id`)}
    AND w.status IN ('completed','cancelled')
    AND d.kind IN ('result_published','archived_late_result','cancelled_notice')
    ${request.botId === undefined ? sql`` : sql`AND w.responsible_bot_id = ${request.botId}`}
    ${request.projectId === undefined ? sql`` : sql`AND w.project_id = ${request.projectId}`}`;
const keyColumns = (sql: SqlClient.SqlClient) => sql`
  d.delivery_id AS deliveryId, d.work_item_id AS workItemId, d.published_at AS publishedAt`;

const readDeliveryPageKeys = Effect.fn("WorkDeliveryHistory.pageKeys")(function* (
  sql: SqlClient.SqlClient,
  request: WorkDeliveryHistoryRequest,
  pivot: CursorPayload["pivot"] | undefined,
) {
  const scope = scopeForRequest(sql, request);
  const [legacy] = yield* sql`SELECT 1 ${scope}
    AND NOT (${canonicalWorkOrderKey(sql, sql`d.delivery_id`, sql`d.published_at`)}) LIMIT 1`;
  if (legacy) {
    // Match the existing ActivityFeed comparator for historical/imported identifiers.
    const metadata =
      yield* sql<PageKey>`SELECT ${keyColumns(sql)} ${scope} ORDER BY d.delivery_id ASC`;
    const ordered = metadata.toSorted(
      (left, right) =>
        right.publishedAt.localeCompare(left.publishedAt) ||
        left.deliveryId.localeCompare(right.deliveryId),
    );
    let start = 0;
    if (pivot !== undefined) {
      if (pivot.kind !== "legacy") return undefined;
      const matched = ordered.flatMap((key, index) =>
        canonicalJsonDigest(key.deliveryId) === pivot.digest ? [index] : [],
      );
      if (matched.length !== 1) return undefined;
      start = matched[0]! + 1;
    }
    return { keys: ordered.slice(start, start + request.limit + 1), legacy: true };
  }
  if (pivot?.kind === "legacy") return undefined;
  const pivotRow =
    pivot === undefined
      ? undefined
      : (yield* sql<PageKey>`SELECT ${keyColumns(sql)} ${scope} AND d.delivery_id = ${pivot.id}`)[0];
  if (pivot !== undefined && !pivotRow) return undefined;
  const keys = yield* sql<PageKey>`SELECT ${keyColumns(sql)} ${scope}
    ${
      pivotRow === undefined
        ? sql``
        : sql`AND (d.published_at < ${pivotRow.publishedAt} OR
      (d.published_at = ${pivotRow.publishedAt} AND d.delivery_id > ${pivotRow.deliveryId}))`
    }
    ORDER BY d.published_at DESC, d.delivery_id ASC LIMIT ${request.limit + 1}`;
  return { keys, legacy: false };
});

/** ACL and snapshot proof are the same as Work history; reads do not acknowledge or wake delivery. */
export const readWorkDeliveryHistory = Effect.fn("WorkDeliveryHistory.read")(function* (
  input: WorkDeliveryHistoryRequest,
  principal: VerifiedHumanPrincipal | undefined,
) {
  if (!isVerifiedHumanPrincipal(principal)) return { kind: "denied" } as const;
  const sql = yield* SqlClient.SqlClient;
  const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const events = yield* OrchestrationEventStore;
  const streamId = yield* Effect.scoped(
    events.subscribeExodusCommits.pipe(Effect.map((s) => s.streamId)),
  );
  const scopeDigest = canonicalJsonDigest([
    "work-delivery-history",
    environmentId,
    streamId,
    principal.sessionId,
    principal.subject,
    [...principal.scopes].sort(),
    input.botId ?? null,
    input.projectId ?? null,
    input.limit,
  ]);
  const cursor = input.cursor === undefined ? undefined : decodeCursor(input.cursor);
  if (input.cursor !== undefined && (!cursor || cursor.scopeDigest !== scopeDigest))
    return { kind: "invalid_cursor" } as const;
  return yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const { head, stale } = yield* readWorkHistoryBoundaryInTx(sql, cursor?.snapshotSequence);
        if (stale) return { kind: "stale_cursor" } as const;
        const page = yield* readDeliveryPageKeys(sql, input, cursor?.pivot);
        if (!page) return { kind: "invalid_cursor" } as const;
        const keys = page.keys.slice(0, input.limit);
        const metadata =
          keys.length === 0
            ? []
            : yield* sql<Record<string, unknown>>`SELECT
          d.delivery_id AS deliveryId, d.work_item_id AS workItemId,
          w.responsible_bot_id AS responsibleBotId, w.project_id AS projectId,
          w.origin_conversation_id AS originConversationId, d.target_conversation_id AS targetConversationId,
          COALESCE(w.title,w.goal) AS title, w.goal AS goal, d.kind AS kind, d.published_at AS publishedAt
          ${scopeForRequest(sql, input)} AND d.delivery_id IN ${sql.in(keys.map((key) => key.deliveryId))}`;
        const decoded = yield* Effect.forEach(metadata, (row) => decodeRow(row));
        const byId = new Map(decoded.map((row) => [row.deliveryId, row]));
        const rows = yield* Effect.forEach(keys, (key) => {
          const row = byId.get(key.deliveryId);
          if (!row || row.workItemId !== key.workItemId || row.publishedAt !== key.publishedAt)
            return Effect.fail({ _tag: "internal_fault" } satisfies InternalFault);
          return Effect.succeed(row);
        });
        const last = keys.at(-1);
        return {
          kind: "page",
          items: rows,
          asOfSequence: head,
          nextCursor:
            last && page.keys.length > input.limit
              ? encodeCursor({
                  version: 1,
                  scopeDigest,
                  snapshotSequence: cursor?.snapshotSequence ?? head,
                  pivot: page.legacy
                    ? { kind: "legacy", digest: canonicalJsonDigest(last.deliveryId) }
                    : { kind: "id", id: last.deliveryId },
                })
              : null,
        } satisfies WorkDeliveryHistoryResponse;
      }),
    )
    .pipe(NodeSqliteClient.readOnly);
});
