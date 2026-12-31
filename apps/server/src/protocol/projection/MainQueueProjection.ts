import { ExecutionBindingProjection } from "@exodus/contracts/protocol/identity";
import type { DomainProjectionDelta } from "@exodus/contracts/protocol/projection";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { projectedBindingColumns, projectedProjectReadable } from "./ExecutionQueueProjection.ts";
import { readMainQueueRunsInTx } from "./ProjectionSnapshotPages.ts";

const decodeBinding = Schema.decodeUnknownEffect(ExecutionBindingProjection);

// Derive a snapshot of one *current* Main queue at the pointer's existing journal
// sequence. A later queue mutation would make that historical view ambiguous;
// do not send today's queue at yesterday's cursor.
export const readMainQueueDeltaInTx = Effect.fn("ExodusProjection.readMainQueueDelta")(function* (
  sql: SqlClient.SqlClient,
  event: DomainProjectionDelta["event"],
  sequence: number,
) {
  const change = event.change;
  if (change.kind !== "upsert" || change.entity.entity !== "current_binding") return undefined;
  const pointer = change.entity.value;
  if (pointer.scope.kind !== "conversation") return undefined;
  const conversationId = pointer.scope.conversationId;
  const [row] = yield* sql`
      SELECT ${projectedBindingColumns(sql)}
      FROM exodus_execution_bindings AS b
      WHERE b.binding_id = ${pointer.bindingId} AND b.conversation_id = ${conversationId}
        AND b.kind = 'bot_main' AND b.environment_id = 'local' AND b.status = 'valid'
        AND b.invalidation_reason IS NULL
        AND (b.project_id IS NULL OR (
          ${projectedProjectReadable(sql, sql`b.bot_id`, sql`b.project_id`)}
          AND EXISTS (SELECT 1 FROM exodus_projects p WHERE p.project_id = b.project_id
                      AND p.deleted_at IS NULL)
        ))
        AND EXISTS (
          SELECT 1 FROM exodus_current_bindings AS current
          JOIN exodus_conversations AS c ON c.conversation_id = current.conversation_id
          JOIN exodus_bots AS bot ON bot.bot_id = c.bot_id
          WHERE current.binding_id = b.binding_id AND current.conversation_id = b.conversation_id
            AND current.binding_kind = 'bot_main' AND current.bot_id = b.bot_id
            AND current.version = ${pointer.version} AND current.updated_at = ${pointer.updatedAt}
            AND c.kind = 'main' AND c.bot_id = b.bot_id
            AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
        )
    `;
  if (row === undefined) return undefined;
  const binding = yield* decodeBinding(row).pipe(Effect.orElseSucceed(() => undefined));
  if (!binding) return undefined;
  // The run table changes its queue-visible fields only on these journal events.
  // Output submission / cancelled-background-work metadata are not queue fields.
  const [later] = yield* sql`
      SELECT 1 FROM exodus_domain_events
      WHERE aggregate_kind = 'thread' AND stream_id = ${binding.threadId}
        AND sequence > ${sequence} AND event_type IN ('run.created', 'run.updated')
      LIMIT 1
    `;
  if (later) return undefined;
  // An invalidation emitted after the pointer (for example a handoff replacement)
  // can belong to the same committed transaction. Preserve that resync barrier,
  // rather than briefly treating a departed binding as still usable.
  const [laterBoundaryChange] = yield* sql`
      SELECT 1 FROM exodus_domain_events
      WHERE aggregate_kind = 'exodus' AND sequence > ${sequence}
        AND (
          (json_extract(payload_json, '$.entity.entity') = 'binding'
            AND json_extract(payload_json, '$.entity.value.conversationId') = ${conversationId}
            AND json_extract(payload_json, '$.entity.value.status') = 'invalidated')
          OR json_extract(payload_json, '$.key.entity') = 'binding'
          OR (json_extract(payload_json, '$.entity.entity') = 'grant'
            AND json_extract(payload_json, '$.entity.value.botId') = ${binding.botId})
          OR (json_extract(payload_json, '$.key.entity') = 'grant'
            AND json_extract(payload_json, '$.key.botId') = ${binding.botId})
        )
      LIMIT 1
    `;
  if (laterBoundaryChange) return undefined;
  const executionRuns = yield* readMainQueueRunsInTx(sql, binding.threadId, sequence).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  if (executionRuns === undefined) return undefined;
  return { binding, executionRuns };
});
