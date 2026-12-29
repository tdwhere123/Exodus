import {
  EventId,
  ExecutionBindingProjection,
  RequestId,
  type CommandId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { DomainEvent } from "@exodus/contracts/protocol/projection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const decodeBinding = Schema.decodeUnknownEffect(ExecutionBindingProjection);

export const invalidatePromotedScratchBindings = Effect.fn(
  "ExodusExecution.invalidatePromotedScratchBindings",
)(function* (threadId: ThreadId, commandId: CommandId, at: DateTime.Utc) {
  const sql = yield* SqlClient.SqlClient;
  const occurredAt = DateTime.formatIso(at);
  const rows = yield* sql`
    UPDATE exodus_execution_bindings
    SET status = 'invalidated', invalidation_reason = 'project_promoted',
        version = version + 1, updated_at = ${occurredAt}
    WHERE thread_id = ${threadId} AND project_id IS NULL AND status = 'valid'
    RETURNING binding_id AS bindingId, conversation_id AS conversationId, bot_id AS botId,
              kind, generation, project_id AS projectId, matter_id AS matterId, thread_id AS threadId, status, version,
              invalidation_reason AS invalidationReason,
              created_at AS createdAt, updated_at AS updatedAt
  `;
  return yield* Effect.forEach(rows, (row) =>
    decodeBinding(row).pipe(
      Effect.map((value): DomainEvent => ({
        eventId: EventId.make(uuidV4Unsafe()),
        requestId: RequestId.make(commandId),
        occurredAt,
        change: { kind: "upsert", entity: { entity: "binding", value } },
      })),
    ),
  );
});
