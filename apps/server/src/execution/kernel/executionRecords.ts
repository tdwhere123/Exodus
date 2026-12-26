import {
  ExecutionConversationMessageJson,
  ExecutionRunJson,
  ExecutionRuntimeRequestJson,
  type ExecutionConversationMessage,
  type ExecutionDomainEvent,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import type * as Statement from "effect/sql/Statement";
import { isSearchEligibleMessage, normalizeMessageSearchText } from "./messageSearchIndex.ts";
import { syncUsageLedgerInTx } from "../usage/usageLedger.ts";

export const encodeRunPayload = Schema.encodeEffect(Schema.fromJsonString(ExecutionRunJson));
const encodeRestartCancelledBackgroundWork = Schema.encodeEffect(
  Schema.fromJsonString(ExecutionRunJson.fields.restartCancelledBackgroundWork),
);
const encodeRunOutput = Schema.encodeEffect(Schema.fromJsonString(ExecutionRunJson.fields.output));
const encodeRuntimeRequestPayload = Schema.encodeEffect(
  Schema.fromJsonString(ExecutionRuntimeRequestJson),
);
const encodeMessagePayload = Schema.encodeEffect(
  Schema.fromJsonString(ExecutionConversationMessageJson),
);

// The event sink supplies the transaction.
export const upsertRun = Effect.fn("ExecutionRecords.upsertRun")(function* (
  sql: SqlClient.SqlClient,
  event: Extract<ExecutionDomainEvent, { readonly type: "run.created" | "run.updated" }>,
) {
  const keepRecordedRunField = (payload: Statement.Fragment, path: string) => sql`
    CASE
      WHEN json_type(excluded.payload_json, ${path}) IS NULL
        AND json_type(exodus_runs.payload_json, ${path}) IS NOT NULL
      THEN json_set(
        ${payload},
        ${path},
        json_extract(exodus_runs.payload_json, ${path})
      )
      ELSE ${payload}
    END
  `;

  // Only a submission sets the output; a lifecycle write carries it as it was when read.
  const keepRecordedRunOutput = (payload: Statement.Fragment) => sql`
    CASE
      WHEN json_type(exodus_runs.payload_json, '$.output') IS NOT NULL
      THEN json_set(
        ${payload},
        '$.output',
        json_extract(exodus_runs.payload_json, '$.output')
      )
      ELSE ${payload}
    END
  `;

  const payloadJson = yield* encodeRunPayload(event.payload);
  yield* sql`
      INSERT INTO exodus_runs (
        run_id,
        thread_id,
        ordinal,
        provider,
        provider_instance_id,
        provider_thread_id,
        status,
        requested_at,
        completed_at,
        payload_json
      )
      VALUES (
        ${event.payload.id},
        ${event.payload.threadId},
        ${event.payload.ordinal},
        ${event.payload.providerInstanceId},
        ${event.payload.providerInstanceId},
        ${event.payload.providerThreadId},
        ${event.payload.status},
        ${DateTime.formatIso(event.payload.requestedAt)},
        ${event.payload.completedAt === null ? null : DateTime.formatIso(event.payload.completedAt)},
        ${payloadJson}
      )
      ON CONFLICT(run_id)
      DO UPDATE SET
        thread_id = excluded.thread_id,
        ordinal = excluded.ordinal,
        provider = excluded.provider,
        provider_instance_id = excluded.provider_instance_id,
        provider_thread_id = excluded.provider_thread_id,
        status = excluded.status,
        requested_at = excluded.requested_at,
        completed_at = excluded.completed_at,
        payload_json = ${keepRecordedRunOutput(
          keepRecordedRunField(
            keepRecordedRunField(sql`excluded.payload_json`, "$.delegatedCompletion"),
            "$.restartCancelledBackgroundWork",
          ),
        )}
    `;
  yield* syncUsageLedgerInTx({ runId: event.payload.id }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
});

export const cancelRunBackgroundWork = Effect.fn("ExecutionRecords.cancelRunBackgroundWork")(
  function* (
    sql: SqlClient.SqlClient,
    event: Extract<ExecutionDomainEvent, { readonly type: "run.background-work-cancelled" }>,
  ) {
    // Only this field changes, so a concurrent lifecycle write is never regressed.
    const workJson = yield* encodeRestartCancelledBackgroundWork(
      event.payload.restartCancelledBackgroundWork,
    );
    yield* sql`
      UPDATE exodus_runs
      SET payload_json = json_set(
        payload_json,
        '$.restartCancelledBackgroundWork',
        json(${workJson})
      )
      WHERE run_id = ${event.payload.runId} AND thread_id = ${event.threadId}
    `;
  },
);

export const submitRunOutput = Effect.fn("ExecutionRecords.submitRunOutput")(function* (
  sql: SqlClient.SqlClient,
  event: Extract<ExecutionDomainEvent, { readonly type: "run.output-submitted" }>,
) {
  // Only this field changes, so a concurrent lifecycle write is never regressed.
  const outputJson = yield* encodeRunOutput(event.payload.output);
  yield* sql`
      UPDATE exodus_runs
      SET payload_json = json_set(payload_json, '$.output', json(${outputJson}))
      WHERE run_id = ${event.payload.runId} AND thread_id = ${event.threadId}
    `;
});

export const upsertRuntimeRequest = Effect.fn("ExecutionRecords.upsertRuntimeRequest")(function* (
  sql: SqlClient.SqlClient,
  event: Extract<ExecutionDomainEvent, { readonly type: "runtime-request.updated" }>,
) {
  const payloadJson = yield* encodeRuntimeRequestPayload(event.payload);
  yield* sql`
      INSERT INTO exodus_runtime_interactions (
        runtime_request_id,
        thread_id,
        node_id,
        run_id,
        provider_turn_id,
        kind,
        status,
        created_at,
        resolved_at,
        payload_json
      )
      VALUES (
        ${event.payload.id},
        ${event.threadId},
        ${event.payload.nodeId},
        ${event.runId ?? null},
        ${event.payload.providerTurnId},
        ${event.payload.kind},
        ${event.payload.status},
        ${DateTime.formatIso(event.payload.createdAt)},
        ${event.payload.resolvedAt === null ? null : DateTime.formatIso(event.payload.resolvedAt)},
        ${payloadJson}
      )
      ON CONFLICT(runtime_request_id)
      DO UPDATE SET
        thread_id = excluded.thread_id,
        node_id = excluded.node_id,
        run_id = COALESCE(exodus_runtime_interactions.run_id, excluded.run_id),
        provider_turn_id = excluded.provider_turn_id,
        kind = excluded.kind,
        status = excluded.status,
        created_at = excluded.created_at,
        resolved_at = excluded.resolved_at,
        payload_json = excluded.payload_json
    `;
});

export const upsertMessageRow = Effect.fn("ExecutionRecords.upsertMessageRow")(function* (
  sql: SqlClient.SqlClient,
  message: ExecutionConversationMessage,
  isSubagentThread: Effect.Effect<boolean, SqlError>,
) {
  // Don't read thread lineage or normalize text on every streaming delta.
  const searchText = isSearchEligibleMessage(message)
    ? normalizeMessageSearchText(message, {
        isSubagentThread: yield* isSubagentThread,
      })
    : null;
  const payloadJson = yield* encodeMessagePayload(message);
  const createdAt = DateTime.formatIso(message.createdAt);
  const updatedAt = DateTime.formatIso(message.updatedAt);
  yield* sql`
      INSERT INTO exodus_messages (
        message_id,
        thread_id,
        run_id,
        node_id,
        role,
        streaming,
        created_at,
        updated_at,
        payload_json,
        search_text
      )
      VALUES (
        ${message.id},
        ${message.threadId},
        ${message.runId},
        ${message.nodeId},
        ${message.role},
        ${message.streaming ? 1 : 0},
        ${createdAt},
        ${updatedAt},
        ${payloadJson},
        ${searchText}
      )
      ON CONFLICT(message_id)
      DO UPDATE SET
        thread_id = excluded.thread_id,
        run_id = excluded.run_id,
        node_id = excluded.node_id,
        role = excluded.role,
        streaming = excluded.streaming,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        payload_json = excluded.payload_json,
        search_text = excluded.search_text
    `;
});
