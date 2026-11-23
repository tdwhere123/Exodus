import { DomainProjectionSnapshot, type ProjectionCursor } from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

const decodeSnapshot = Schema.decodeUnknownEffect(DomainProjectionSnapshot);

export const readSnapshot = Effect.fn("ExodusProjection.readSnapshot")(function* (
  sql: SqlClient.SqlClient,
  cursor: ProjectionCursor,
) {
  const bots = yield* sql<
    {
      readonly isMain: number;
      readonly instanceId: string | null;
      readonly model: string | null;
      readonly effort: string | null;
    } & Readonly<Record<string, unknown>>
  >`
    SELECT bot_id AS botId, name, avatar, identity_color AS identityColor, lifecycle,
           deletion_barrier_at AS deletionBarrierAt, is_main AS isMain,
           default_provider_instance_id AS instanceId, default_model AS model, default_effort AS effort,
           version, created_at AS createdAt, updated_at AS updatedAt
    FROM exodus_bots ORDER BY bot_id
  `;
  const grants = yield* sql`
    SELECT bot_id AS botId, project_id AS projectId, status, revision,
           created_at AS createdAt, updated_at AS updatedAt
    FROM exodus_bot_project_grants ORDER BY bot_id, project_id
  `;
  const conversations = yield* sql`
    SELECT conversation_id AS conversationId, kind, bot_id AS botId, room_id AS roomId,
           version, created_at AS createdAt, updated_at AS updatedAt
    FROM exodus_conversations ORDER BY conversation_id
  `;
  const bindings = yield* sql`
    SELECT binding_id AS bindingId, conversation_id AS conversationId, bot_id AS botId, kind,
           generation, project_id AS projectId, thread_id AS threadId, status, version,
           created_at AS createdAt, updated_at AS updatedAt
    FROM exodus_execution_bindings ORDER BY binding_id
  `;
  const pointers = yield* sql`
    SELECT b.binding_kind AS kind, b.conversation_id AS conversationId, c.room_id AS roomId,
           b.bot_id AS botId, b.scope_project_id AS scopeProjectId, b.binding_id AS bindingId,
           b.version, b.updated_at AS updatedAt
    FROM exodus_current_bindings AS b
    JOIN exodus_conversations AS c ON c.conversation_id = b.conversation_id
    ORDER BY b.binding_id
  `;
  return yield* decodeSnapshot({
    cursor,
    bots: bots.map(({ isMain, instanceId, model, effort, ...row }) => ({
      ...row,
      isMain: isMain === 1,
      defaultModel: instanceId === null ? null : { instanceId, model, effort },
    })),
    grants,
    conversations,
    bindings,
    currentBindings: pointers.map(
      ({ kind, conversationId, roomId, botId, scopeProjectId, ...row }) => ({
        ...row,
        scope:
          kind === "room_member"
            ? { kind: "room_member", roomId, botId, scopeProjectId }
            : { kind: "conversation", conversationId },
      }),
    ),
  });
});
