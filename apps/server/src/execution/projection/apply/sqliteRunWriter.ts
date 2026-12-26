import {
  isQueuedProviderThreadPlaceholder,
  type ExecutionDomainEvent,
} from "@exodus/contracts/execution";
import type { NodeId, ProviderThreadId, ThreadId } from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  decodeProviderThreadPayload,
  decodeProviderTurnPayload,
  encodeNodePayload,
  encodeThreadUpdatedAt,
  encodeProviderSessionPayload,
  encodeProviderThreadPayload,
  encodeProviderTurnPayload,
  encodeRunAttemptPayload,
  encodeSubagentPayload,
  type PayloadRow,
} from "../codecs.ts";
import { attributePendingBackgroundTasks, upsertProviderTurn } from "./providerRunHelpers.ts";
import { syncUsageLedgerInTx } from "../../usage/usageLedger.ts";

export type ExecutionProjectionEvent = Extract<
  ExecutionDomainEvent,
  {
    readonly type:
      | "run-attempt.created"
      | "run-attempt.updated"
      | "node.updated"
      | "subagent.updated"
      | "provider-session.attached"
      | "provider-session.updated"
      | "provider-session.detached"
      | "provider-thread.updated"
      | "provider-turn.updated";
  }
>;

const upsertRunAttempt = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  event: Extract<
    ExecutionProjectionEvent,
    { readonly type: "run-attempt.created" | "run-attempt.updated" }
  >,
) {
  const payloadJson = yield* encodeRunAttemptPayload(event.payload);
  yield* sql`
    INSERT INTO exodus_run_attempts (attempt_id, thread_id, payload_json)
    VALUES (${event.payload.id}, ${event.threadId}, ${payloadJson})
    ON CONFLICT(attempt_id) DO UPDATE SET
      thread_id = excluded.thread_id,
      payload_json = excluded.payload_json
  `;
  yield* syncUsageLedgerInTx({ runId: event.payload.runId }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
});

const upsertNode = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  event: Extract<ExecutionProjectionEvent, { readonly type: "node.updated" }>,
  nodeReads: Map<NodeId, string | undefined> | undefined,
) {
  const payloadJson = yield* encodeNodePayload(event.payload);
  yield* sql`
    INSERT INTO exodus_execution_nodes (node_id, thread_id, payload_json)
    VALUES (${event.payload.id}, ${event.payload.threadId}, ${payloadJson})
    ON CONFLICT(node_id) DO UPDATE SET
      thread_id = excluded.thread_id,
      payload_json = excluded.payload_json
  `;
  nodeReads?.set(event.payload.id, payloadJson);
  if (event.payload.runId !== null)
    yield* syncUsageLedgerInTx({ runId: event.payload.runId }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    );
});

const upsertProviderSession = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  event: Extract<
    ExecutionProjectionEvent,
    { readonly type: "provider-session.attached" | "provider-session.updated" }
  >,
) {
  const payloadJson = yield* encodeProviderSessionPayload(event.payload);
  yield* sql`
    INSERT INTO exodus_runtime_sessions (provider_session_id, thread_id, payload_json)
    VALUES (${event.payload.id}, ${event.threadId}, ${payloadJson})
    ON CONFLICT(provider_session_id) DO UPDATE SET
      thread_id = excluded.thread_id,
      payload_json = excluded.payload_json
  `;
  if (event.type === "provider-session.attached") {
    yield* sql`
      INSERT INTO exodus_runtime_session_bindings (
        provider_session_id,
        thread_id
      )
      VALUES (${event.payload.id}, ${event.threadId})
      ON CONFLICT(provider_session_id, thread_id) DO NOTHING
    `;
  }
});

const syncThreadActiveProviderThread = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  providerThreadId: ProviderThreadId,
  appThreadId: ThreadId,
  updatedAt: DateTime.Utc,
) {
  const timestamp = yield* encodeThreadUpdatedAt(updatedAt);
  yield* sql`
    UPDATE exodus_threads
    SET payload_json = json_set(payload_json, '$.activeProviderThreadId', ${providerThreadId}, '$.updatedAt', ${timestamp})
    WHERE thread_id = ${appThreadId}
  `;
});

const upsertProviderThread = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  event: Extract<ExecutionProjectionEvent, { readonly type: "provider-thread.updated" }>,
) {
  const existingRows = (event.payload.pendingBackgroundTasks ?? []).some(
    (task) => task.runId === undefined,
  )
    ? yield* sql<PayloadRow>`
        SELECT payload_json
        FROM exodus_runtime_threads
        WHERE provider_thread_id = ${event.payload.id}
        LIMIT 1
      `
    : [];
  const existing = existingRows[0];
  const payloadJson = yield* encodeProviderThreadPayload(
    attributePendingBackgroundTasks(
      event.payload,
      existing === undefined
        ? undefined
        : yield* decodeProviderThreadPayload(existing.payload_json),
      event.runId,
    ),
  );
  yield* sql`
    INSERT INTO exodus_runtime_threads (provider_thread_id, payload_json)
    VALUES (${event.payload.id}, ${payloadJson})
    ON CONFLICT(provider_thread_id) DO UPDATE SET
      payload_json = excluded.payload_json
  `;
  if (event.payload.appThreadId !== null && !isQueuedProviderThreadPlaceholder(event.payload)) {
    yield* syncThreadActiveProviderThread(
      sql,
      event.payload.id,
      event.payload.appThreadId,
      event.payload.updatedAt,
    );
  }
});

const upsertProviderTurnRow = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  event: Extract<ExecutionProjectionEvent, { readonly type: "provider-turn.updated" }>,
) {
  const existingRows =
    event.payload.tokenUsage === undefined
      ? yield* sql<PayloadRow>`
          SELECT payload_json
          FROM exodus_runtime_turns
          WHERE provider_turn_id = ${event.payload.id}
          LIMIT 1
        `
      : [];
  const existing = existingRows[0];
  const providerTurn =
    existing === undefined
      ? event.payload
      : upsertProviderTurn(
          [yield* decodeProviderTurnPayload(existing.payload_json)],
          event.payload,
        )[0]!;
  const payloadJson = yield* encodeProviderTurnPayload(providerTurn);
  yield* sql`
    INSERT INTO exodus_runtime_turns (provider_turn_id, thread_id, payload_json)
    VALUES (${event.payload.id}, ${event.threadId}, ${payloadJson})
    ON CONFLICT(provider_turn_id) DO UPDATE SET
      thread_id = excluded.thread_id,
      payload_json = excluded.payload_json
  `;
  const owners = yield* sql<{ readonly runId: string }>`
    SELECT run_id AS runId FROM exodus_run_attempts WHERE attempt_id = ${providerTurn.runAttemptId}
    UNION SELECT run_id AS runId FROM exodus_execution_nodes
      WHERE node_id = ${providerTurn.nodeId} AND run_id IS NOT NULL
  `;
  for (const owner of owners)
    yield* syncUsageLedgerInTx({ runId: owner.runId }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    );
});

export function makeSqliteRunWriter(sql: SqlClient.SqlClient) {
  const writeExecutionEvent = Effect.fnUntraced(function* (
    event: ExecutionProjectionEvent,
    nodeReads: Map<NodeId, string | undefined> | undefined,
  ) {
    switch (event.type) {
      case "run-attempt.created":
      case "run-attempt.updated":
        return yield* upsertRunAttempt(sql, event);
      case "node.updated":
        return yield* upsertNode(sql, event, nodeReads);
      case "subagent.updated":
        return yield* upsertSubagent(sql, event, nodeReads);
      case "provider-session.attached":
      case "provider-session.updated":
        return yield* upsertProviderSession(sql, event);
      case "provider-session.detached":
        return yield* sql`
          DELETE FROM exodus_runtime_session_bindings
          WHERE provider_session_id = ${event.payload.providerSessionId}
            AND thread_id = ${event.threadId}
        `;
      case "provider-thread.updated":
        return yield* upsertProviderThread(sql, event);
      case "provider-turn.updated":
        return yield* upsertProviderTurnRow(sql, event);
    }
  });

  return { writeExecutionEvent } as const;
}

const upsertSubagent = Effect.fn("ProjectionStore.projectDelegatedTask")(function* (
  sql: SqlClient.SqlClient,
  event: Extract<ExecutionProjectionEvent, { readonly type: "subagent.updated" }>,
  nodeReads: Map<NodeId, string | undefined> | undefined,
) {
  const payloadJson = yield* encodeSubagentPayload(event.payload);
  yield* sql`
      INSERT INTO exodus_runtime_subagents (subagent_id, thread_id, payload_json)
      VALUES (${event.payload.id}, ${event.payload.threadId}, ${payloadJson})
      ON CONFLICT(subagent_id) DO UPDATE SET
        thread_id = excluded.thread_id,
        payload_json = CASE
          WHEN json_type(excluded.payload_json, '$.completionDelivery') IS NULL
            AND json_type(exodus_runtime_subagents.payload_json, '$.completionDelivery') IS NOT NULL
          THEN json_set(
            excluded.payload_json,
            '$.completionDelivery',
            json_extract(
              exodus_runtime_subagents.payload_json,
              '$.completionDelivery'
            )
          )
          ELSE excluded.payload_json
        END
    `;
  // Mirror projectDelegatedTask in the same transaction. A policy change or
  // a delivery receipt must not touch the timeline's activity timestamp.
  const task = event.payload;
  const completedAt =
    task.completedAt === null ? null : yield* encodeThreadUpdatedAt(task.completedAt);
  const updatedAt = yield* encodeThreadUpdatedAt(task.updatedAt);
  const bindChild = task.completedAt !== null && task.childThreadId !== null ? 1 : 0;
  yield* sql`
      UPDATE exodus_execution_nodes
      SET payload_json = json_set(payload_json, '$.status', ${task.status}, '$.completedAt', ${completedAt},
        '$.providerThreadId', CASE WHEN ${bindChild} THEN ${task.providerThreadId} ELSE provider_thread_id END)
      WHERE node_id = ${task.id} AND thread_id = ${task.threadId} AND kind = 'subagent'
        AND (status IS NOT ${task.status} OR completed_at IS NOT ${completedAt}
          OR (${bindChild} AND provider_thread_id IS NOT ${task.providerThreadId}))
    `;
  nodeReads?.delete(task.id);
  yield* sql`
      UPDATE exodus_timeline_items
      SET payload_json = json_set(payload_json, '$.status', ${task.status}, '$.completedAt', ${completedAt},
        '$.updatedAt', ${updatedAt}, '$.result', ${task.result})
      WHERE node_id = ${task.id} AND thread_id = ${task.threadId} AND type = 'subagent'
        AND json_extract(payload_json, '$.subagentId') = ${task.id}
        AND (status IS NOT ${task.status} OR json_extract(payload_json, '$.completedAt') IS NOT ${completedAt}
          OR json_extract(payload_json, '$.result') IS NOT ${task.result})
    `;
});
