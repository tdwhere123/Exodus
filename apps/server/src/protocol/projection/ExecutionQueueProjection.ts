import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { Fragment } from "effect/sql/Statement";
import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";

// Display only. An explicit decision overrides the default for a registered local project.
// Execution still uses the access service and the live binding.
export const projectedProjectReadable = (
  sql: SqlClient.SqlClient,
  botId: Fragment,
  projectId: Fragment,
) => sql`
  COALESCE((SELECT g.status = 'active' FROM exodus_bot_project_grants AS g
    WHERE g.bot_id=${botId} AND g.project_id=${projectId}),
    EXISTS (SELECT 1 FROM exodus_projects p WHERE p.project_id=${projectId}
      AND p.deleted_at IS NULL AND p.project_id NOT LIKE 'exodus-isolated-worker:%'))`;

// Match RoomMemberQueueControl's effective project scope. An ungranted member
// can use only its separate projectless binding, never the project queue.
const queueBindingVisible = (sql: SqlClient.SqlClient) => sql`
  binding.status = 'valid' AND (
    binding.kind IN ('bot_main', 'bot_fork') OR (
      binding.kind = 'room_member' AND EXISTS (
        SELECT 1 FROM exodus_rooms AS room
        JOIN exodus_room_members AS member ON member.room_id = room.room_id
        JOIN exodus_bots AS bot ON bot.bot_id = member.bot_id
        WHERE room.conversation_id = binding.conversation_id AND member.bot_id = binding.bot_id
          AND member.status = 'active' AND bot.lifecycle = 'active'
          AND binding.project_id IS (CASE WHEN ${projectedProjectReadable(sql, sql`member.bot_id`, sql`room.project_id`)} THEN room.project_id END)
      )
    )
  )`;

// Both readers expose only the presence of a result constraint. A schema can
// contain user text and must never be forwarded to a queue subscriber.
export const queueRunPayload = (sql: SqlClient.SqlClient) => sql`
  CASE WHEN json_type(payload_json, '$.outputSchema') IS NULL THEN payload_json
       ELSE json_set(payload_json, '$.outputSchema', json('true')) END`;

export const queueThreadVisible = (sql: SqlClient.SqlClient, threadId: Fragment) => sql`
  EXISTS (SELECT 1 FROM exodus_execution_bindings AS binding
          JOIN exodus_current_bindings AS current ON current.binding_id = binding.binding_id
          WHERE binding.thread_id = ${threadId} AND ${queueBindingVisible(sql)})`;

const queueProjection = (sql: SqlClient.SqlClient) => ({
  visible: sql`aggregate_kind = 'thread' AND application_event_version = 2
    AND event_type IN ('run.created', 'run.updated')
    AND ${queueThreadVisible(sql, sql`exodus_domain_events.stream_id`)}`,
  change: sql`CASE WHEN json_extract(payload_json, '$.status') IN ('queued', 'preparing', 'starting', 'running', 'waiting')
    THEN json_object('kind', 'upsert', 'entity', json_object(
      'entity', 'execution_run', 'value', json_object('run', json(${queueRunPayload(sql)}), 'version', sequence)))
    ELSE json_object('kind', 'remove', 'key', json_object(
      'entity', 'execution_run', 'runId', json_extract(payload_json, '$.id')), 'version', sequence)
    END`,
});

// Bind the same journal and commit subscription, changing only which rows are projected.
// Filter before LIMIT so private events never consume a page or change cursor semantics.
export const withExecutionQueueProjection = Effect.updateService(
  OrchestrationEventStore,
  (events) => ({
    ...events,
    readExodusEventsPage: (input) =>
      events.readExodusEventsPage({ ...input, projection: queueProjection }),
  }),
);
