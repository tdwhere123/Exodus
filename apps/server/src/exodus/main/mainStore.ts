import { type ProjectId, ThreadId } from "@exodus/contracts";
import {
  BindingId,
  BotId,
  ConversationId,
  type DomainProjectionChange,
  EntityVersion,
  ExecutionBindingProjection,
} from "@exodus/contracts/exodus";
import { PositiveInt } from "@exodus/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

type PositiveIntValue = typeof PositiveInt.Type;

const decodePositive = Schema.decodeUnknownSync(PositiveInt);
const decodeVersion = Schema.decodeUnknownSync(EntityVersion);
const decodeBindingProjection = Schema.decodeUnknownSync(ExecutionBindingProjection);
const INITIAL_GENERATION = decodePositive(1);
const INITIAL_VERSION = decodeVersion(1);

export interface MainBindingRow {
  readonly bindingId: BindingId;
  readonly conversationId: ConversationId;
  readonly botId: BotId;
  readonly kind: "bot_main";
  readonly generation: PositiveIntValue;
  readonly projectId: ProjectId | null;
  readonly cwd: string;
  readonly threadId: ThreadId;
  readonly status: "valid" | "invalidated";
  readonly invalidationReason: string | null;
  readonly version: EntityVersion;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const readMainConversationInTx = Effect.fn("ExodusMainStore.readConversation")(function* (
  botId: BotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly conversationId: string;
    readonly version: number;
    readonly createdAt: string;
    readonly updatedAt: string;
  }>`
      SELECT
        conversation_id AS conversationId,
        version,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM exodus_conversations
      WHERE bot_id = ${botId} AND kind = 'main'
      LIMIT 1
    `;
  const row = rows[0];
  if (row === undefined) return undefined;
  return {
    conversationId: ConversationId.make(row.conversationId),
    botId,
    version: row.version as EntityVersion,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
});

export const readCurrentMainBindingInTx = Effect.fn("ExodusMainStore.readCurrentBinding")(
  function* (conversationId: ConversationId) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      readonly bindingId: string;
      readonly conversationId: string;
      readonly botId: string;
      readonly generation: number;
      readonly projectId: string | null;
      readonly cwd: string;
      readonly threadId: string;
      readonly status: "valid" | "invalidated";
      readonly invalidationReason: string | null;
      readonly version: number;
      readonly createdAt: string;
      readonly updatedAt: string;
    }>`
      SELECT
        b.binding_id AS bindingId,
        b.conversation_id AS conversationId,
        b.bot_id AS botId,
        b.generation AS generation,
        b.project_id AS projectId,
        b.cwd AS cwd,
        b.thread_id AS threadId,
        b.status AS status,
        b.invalidation_reason AS invalidationReason,
        b.version AS version,
        b.created_at AS createdAt,
        b.updated_at AS updatedAt
      FROM exodus_current_bindings AS cb
      JOIN exodus_execution_bindings AS b ON b.binding_id = cb.binding_id
      WHERE cb.conversation_id = ${conversationId} AND cb.binding_kind = 'bot_main'
      LIMIT 1
    `;
    const row = rows[0];
    if (row === undefined) return undefined;
    return {
      bindingId: BindingId.make(row.bindingId),
      conversationId: ConversationId.make(row.conversationId),
      botId: BotId.make(row.botId),
      kind: "bot_main",
      generation: row.generation as PositiveIntValue,
      projectId: row.projectId as ProjectId | null,
      cwd: row.cwd,
      threadId: ThreadId.make(row.threadId),
      status: row.status,
      invalidationReason: row.invalidationReason,
      version: row.version as EntityVersion,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    } satisfies MainBindingRow;
  },
);

export const hasActiveProjectGrantInTx = Effect.fn("ExodusMainStore.hasActiveGrant")(function* (
  botId: BotId,
  projectId: ProjectId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present
      FROM exodus_bot_project_grants
      WHERE bot_id = ${botId} AND project_id = ${projectId} AND status = 'active'
      LIMIT 1
    `;
  return rows.length > 0;
});

export const insertLazyMainBindingInTx = Effect.fn("ExodusMainStore.insertLazyBinding")(
  function* (input: {
    readonly bindingId: BindingId;
    readonly conversationId: ConversationId;
    readonly botId: BotId;
    readonly cwd: string;
    readonly threadId: ThreadId;
    readonly now: string;
  }) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO exodus_execution_bindings (
        binding_id,
        conversation_id,
        bot_id,
        kind,
        generation,
        project_id,
        cwd,
        thread_id,
        provider_thread_id,
        provider_session_id,
        status,
        invalidation_reason,
        version,
        created_at,
        updated_at
      ) VALUES (
        ${input.bindingId},
        ${input.conversationId},
        ${input.botId},
        'bot_main',
        1,
        NULL,
        ${input.cwd},
        ${input.threadId},
        NULL,
        NULL,
        'valid',
        NULL,
        1,
        ${input.now},
        ${input.now}
      )
    `;
    yield* sql`
      INSERT INTO exodus_current_bindings (
        binding_id,
        conversation_id,
        bot_id,
        binding_kind,
        scope_project_id,
        version,
        updated_at
      ) VALUES (
        ${input.bindingId},
        ${input.conversationId},
        ${input.botId},
        'bot_main',
        NULL,
        1,
        ${input.now}
      )
    `;
    const binding: MainBindingRow = {
      bindingId: input.bindingId,
      conversationId: input.conversationId,
      botId: input.botId,
      kind: "bot_main",
      generation: INITIAL_GENERATION,
      projectId: null,
      cwd: input.cwd,
      threadId: input.threadId,
      status: "valid",
      invalidationReason: null,
      version: INITIAL_VERSION,
      createdAt: input.now,
      updatedAt: input.now,
    };
    const projectionBinding = decodeBindingProjection({
      bindingId: binding.bindingId,
      conversationId: binding.conversationId,
      botId: binding.botId,
      kind: "bot_main",
      generation: binding.generation,
      projectId: null,
      threadId: binding.threadId,
      status: "valid",
      invalidationReason: null,
      version: binding.version,
      createdAt: binding.createdAt,
      updatedAt: binding.updatedAt,
    });
    const changes: ReadonlyArray<DomainProjectionChange> = [
      {
        kind: "upsert",
        entity: {
          entity: "binding",
          value: projectionBinding,
        },
      },
      {
        kind: "upsert",
        entity: {
          entity: "current_binding",
          value: {
            scope: { kind: "conversation", conversationId: input.conversationId },
            bindingId: input.bindingId,
            version: INITIAL_VERSION,
            updatedAt: input.now,
          },
        },
      },
    ];
    return { binding, changes };
  },
);
