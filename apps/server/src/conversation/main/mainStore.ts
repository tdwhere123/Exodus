import {
  ThreadId,
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  ExecutionBindingProjection,
  PositiveInt,
  type ProjectId,
  type RunId,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { cancelPendingMainSwitchRequestsInTx } from "../../access/project-grants/projectGrantRequestStore.ts";
import { checkWorkLocationSwitchInTx } from "../../workspace/location/workLocationPolicy.ts";
import { mainMessageDigest } from "../../source/reader/mainMessageSources.ts";

type PositiveIntValue = typeof PositiveInt.Type;

const decodePositive = Schema.decodeUnknownSync(PositiveInt);
const decodeVersion = Schema.decodeUnknownSync(EntityVersion);
const decodeBindingProjection = Schema.decodeUnknownSync(ExecutionBindingProjection);
const INITIAL_VERSION = decodeVersion(1);

export const readOriginalMainRequestInTx = Effect.fn("MainContext.originalRequest")(function* (
  runId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [source] = yield* sql<{ botId: BotId; bindingId: BindingId; text: string; digest: string }>`
    SELECT b.bot_id AS botId, b.binding_id AS bindingId, json_extract(m.payload_json,'$.text') AS text, ref.digest
    FROM exodus_execution_snapshots s
    JOIN exodus_execution_bindings b ON b.binding_id = s.binding_id AND b.generation = s.binding_generation
    JOIN exodus_runs r ON r.run_id = s.run_id AND r.thread_id = b.thread_id
    JOIN exodus_messages m ON m.message_id = json_extract(r.payload_json, '$.userMessageId') AND m.run_id = r.run_id
    JOIN exodus_source_refs ref ON ref.source_id = 'main-message:' || m.message_id AND ref.native_scope_id = b.thread_id
    WHERE s.run_id = ${runId} AND b.kind='bot_main' AND b.status='valid' AND m.role='user'
      AND ref.author_kind='user' AND ref.deleted_at IS NULL AND ref.publication_status='committed'
      AND NOT EXISTS (SELECT 1 FROM exodus_main_context_transfers WHERE target_snapshot_id=s.snapshot_id)
      AND NOT EXISTS (SELECT 1 FROM exodus_runs newer WHERE newer.thread_id=r.thread_id AND newer.ordinal > r.ordinal)
  `;
  if (!source || !source.text?.trim() || source.digest !== mainMessageDigest(source.text))
    return undefined;
  return source;
});

export interface MainBindingRow {
  readonly bindingId: BindingId;
  readonly conversationId: ConversationId;
  readonly botId: BotId;
  readonly kind: "bot_main";
  readonly generation: PositiveIntValue;
  readonly projectId: ProjectId | null;
  readonly matterId: string | null;
  readonly environmentId: string;
  readonly cwd: string;
  readonly threadId: ThreadId;
  readonly status: "valid" | "invalidated";
  readonly invalidationReason: string | null;
  readonly version: EntityVersion;
  readonly createdAt: string;
  readonly updatedAt: string;
}

type BindingRecord = Omit<MainBindingRow, "kind">;

const bindingColumns = `
  b.binding_id AS bindingId, b.conversation_id AS conversationId, b.bot_id AS botId,
  b.generation, b.project_id AS projectId, b.matter_id AS matterId,
  b.environment_id AS environmentId, b.cwd, b.thread_id AS threadId,
  b.status, b.invalidation_reason AS invalidationReason, b.version,
  b.created_at AS createdAt, b.updated_at AS updatedAt
`;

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
    const [row] = yield* sql<
      BindingRecord & {
        readonly pointerVersion: EntityVersion;
        readonly pointerUpdatedAt: string;
      }
    >`
      SELECT ${sql.unsafe(bindingColumns)},
        cb.version AS pointerVersion, cb.updated_at AS pointerUpdatedAt
      FROM exodus_current_bindings AS cb
      JOIN exodus_execution_bindings AS b ON b.binding_id = cb.binding_id
      WHERE cb.conversation_id = ${conversationId} AND cb.binding_kind = 'bot_main'
      LIMIT 1
    `;
    return row === undefined ? undefined : { ...row, kind: "bot_main" as const };
  },
);

export const readMainSegmentInTx = Effect.fn("ExodusMainStore.readSegment")(function* (
  conversationId: ConversationId,
  botId: BotId,
  target:
    | { readonly bindingId: BindingId }
    | {
        readonly projectId: ProjectId | null;
        readonly matterId: string | null;
        readonly cwd?: string;
        readonly environmentId?: string;
      },
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<BindingRecord>`
    SELECT ${sql.unsafe(bindingColumns)} FROM exodus_execution_bindings AS b
    WHERE b.conversation_id = ${conversationId} AND b.bot_id = ${botId}
      AND b.kind = 'bot_main'
      AND ${
        "bindingId" in target
          ? sql`b.binding_id = ${target.bindingId}`
          : sql`b.project_id IS ${target.projectId} AND b.matter_id IS ${target.matterId}
              AND b.environment_id = ${target.environmentId ?? "local"}
              ${target.cwd === undefined ? sql`` : sql`AND b.cwd = ${target.cwd}`}`
      }
    ORDER BY b.generation DESC LIMIT 1
  `;
  // An invalid latest segment requires a fresh start. Only an explicit restore can select an older one.
  return row?.status === "valid" ? { ...row, kind: "bot_main" as const } : undefined;
});

export const nextMainGenerationInTx = Effect.fn("ExodusMainStore.nextGeneration")(function* (
  conversationId: ConversationId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly generation: number }>`
    SELECT COALESCE(MAX(generation), 0) + 1 AS generation
    FROM exodus_execution_bindings WHERE conversation_id = ${conversationId} AND kind = 'bot_main'
  `;
  return decodePositive(row!.generation);
});

export const assertMainMatterInTx = Effect.fn("ExodusMainStore.assertMatter")(function* (
  matterId: string | null,
) {
  if (matterId === null) return;
  const sql = yield* SqlClient.SqlClient;
  const [matter] = yield* sql`
    SELECT 1 FROM exodus_matters
    WHERE matter_id = ${matterId} AND status IN ('active', 'ongoing')
  `;
  if (matter === undefined) return yield* Effect.fail({ _tag: "target_invalidated" } as const);
});

export const invalidateMainReplayInTx = Effect.fn("ExodusMainStore.invalidateReplay")(function* (
  binding: MainBindingRow,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const reason = "handoff_source_changed";
  const version = decodeVersion(binding.version + 1);
  const { matterId, ...replayBinding } = binding;
  yield* sql`
    UPDATE exodus_execution_bindings SET status = 'invalidated',
      invalidation_reason = ${reason}, version = ${version}, updated_at = ${now}
    WHERE binding_id = ${binding.bindingId} AND status = 'valid'
  `;
  return {
    kind: "upsert",
    entity: {
      entity: "binding",
      value: decodeBindingProjection({
        ...replayBinding,
        ...(matterId === null ? {} : { matterId }),
        invalidationReason: reason,
        status: "invalidated",
        version,
        updatedAt: now,
      }),
    },
  } satisfies DomainProjectionChange;
});

export const readMainRunBindingInTx = Effect.fn("ExodusMainStore.readRunBinding")(function* (
  conversationId: ConversationId,
  botId: BotId,
  runId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<BindingRecord>`
    SELECT ${sql.unsafe(bindingColumns)} FROM exodus_execution_bindings AS b
    JOIN exodus_runs AS r ON r.thread_id = b.thread_id
    WHERE r.run_id = ${runId} AND b.conversation_id = ${conversationId}
      AND b.bot_id = ${botId} AND b.kind = 'bot_main'
  `;
  return row === undefined ? undefined : { ...row, kind: "bot_main" as const };
});

export { hasActiveProjectGrantInTx } from "../../access/project-grants/ProjectGrants.ts";

export const insertMainBindingInTx = Effect.fn("ExodusMainStore.insertBinding")(function* (input: {
  readonly bindingId: BindingId;
  readonly conversationId: ConversationId;
  readonly botId: BotId;
  readonly cwd: string;
  readonly threadId: ThreadId;
  readonly generation: PositiveIntValue;
  readonly projectId: ProjectId | null;
  readonly matterId?: string | null;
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
        matter_id,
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
        ${input.generation},
        ${input.projectId},
        ${input.matterId ?? null},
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
  const binding: MainBindingRow = {
    bindingId: input.bindingId,
    conversationId: input.conversationId,
    botId: input.botId,
    kind: "bot_main",
    generation: input.generation,
    projectId: input.projectId,
    matterId: input.matterId ?? null,
    environmentId: "local",
    cwd: input.cwd,
    threadId: input.threadId,
    status: "valid",
    invalidationReason: null,
    version: INITIAL_VERSION,
    createdAt: input.now,
    updatedAt: input.now,
  };
  const projectionBinding = decodeBindingProjection({
    workLocationCwd: binding.projectId === null ? null : binding.cwd,
    bindingId: binding.bindingId,
    conversationId: binding.conversationId,
    botId: binding.botId,
    kind: "bot_main",
    generation: binding.generation,
    projectId: binding.projectId,
    ...(binding.matterId === null ? {} : { matterId: binding.matterId }),
    environmentId: binding.environmentId,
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
  ];
  return { binding, changes };
});

export const switchMainPointerInTx = Effect.fn("ExodusMainStore.switchPointer")(function* (
  target: MainBindingRow,
  previous: AwaitedCurrentBinding | undefined,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const version = decodeVersion((previous?.pointerVersion ?? 0) + 1);
  yield* checkWorkLocationSwitchInTx(target.conversationId, target.bindingId);
  if (previous === undefined) {
    yield* sql`
      INSERT INTO exodus_current_bindings (
        binding_id, conversation_id, bot_id, binding_kind, version, updated_at
      ) VALUES (
        ${target.bindingId}, ${target.conversationId}, ${target.botId}, 'bot_main', ${version}, ${now}
      )
    `;
  } else {
    yield* sql`
      UPDATE exodus_current_bindings SET binding_id = ${target.bindingId},
        version = ${version}, updated_at = ${now}, next_matter_focus_json = NULL
      WHERE binding_id = ${previous.bindingId} AND version = ${previous.pointerVersion}
    `;
    // The departure timestamp is the lower bound for intervening exchanges on a later return.
    yield* sql`
      UPDATE exodus_execution_bindings SET updated_at = ${now}
      WHERE binding_id = ${previous.bindingId}
    `;
  }
  const pointer = {
    kind: "upsert",
    entity: {
      entity: "current_binding",
      value: {
        scope: { kind: "conversation", conversationId: target.conversationId },
        bindingId: target.bindingId,
        version,
        updatedAt: now,
      },
    },
  } satisfies DomainProjectionChange;
  const superseded = yield* cancelPendingMainSwitchRequestsInTx(
    target.conversationId,
    "Main segment switched before project grant approval",
    now,
  );
  return { version, changes: [pointer, ...superseded.changes] };
});

type AwaitedCurrentBinding = NonNullable<
  Effect.Success<ReturnType<typeof readCurrentMainBindingInTx>>
>;
