import {
  EventId,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TurnItemId,
  BindingId,
  Conversation,
  EntityVersion,
  ExecutionBindingProjection,
  type ProjectId,
  type RunId,
  type BotId,
  type ConversationId,
  type PiModelSelection,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import {
  ForkAnchorL1,
  ForkProjection,
  WorkerDispatchAnchorL1,
  type ForkMode,
  type ForkStatus,
  type HandoffId,
} from "@exodus/contracts/conversation";
import {
  LOCAL_TARGET_ENVIRONMENT,
  type SetForkRemoteFocusPayload,
  type WorkItemStatus,
  type WorkWaitingReason,
} from "@exodus/contracts/work";
import { environmentIsRegistered } from "../../work/remote/remoteWorkerAuthorization.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import type { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import {
  type ConversationBindingMeta,
  type ConversationTimelineEntry,
  readConversationTimelineEntriesInTx,
} from "../chapter/chapterStore.ts";

const decodeForkProjection = Schema.decodeUnknownEffect(ForkProjection);
const decodeBindingProjection = Schema.decodeUnknownEffect(ExecutionBindingProjection);
const decodeConversation = Schema.decodeUnknownEffect(Conversation);
const decodeForkAnchor = Schema.decodeUnknownEffect(ForkAnchorL1);
const decodeWorkerAnchor = Schema.decodeUnknownEffect(WorkerDispatchAnchorL1);

export interface ForkRow {
  readonly focusEnvironment: string | null;
  readonly focusProject: string | null;
  readonly focusUpdatedAt: string | null;
  readonly forkConversationId: string;
  readonly botId: string;
  readonly originConversationId: string;
  readonly originBindingId: string;
  readonly originThreadId: string;
  readonly originCutRunId: string | null;
  readonly originTurnItemId: string | null;
  readonly originDisplayOrder: number | null;
  readonly mode: string;
  readonly projectId: string | null;
  readonly bindingId: string;
  readonly threadId: string;
  readonly modelOverrideInstanceId: string | null;
  readonly modelOverrideModel: string | null;
  readonly modelOverrideEffort: string | null;
  readonly handoffId: string | null;
  readonly title: string;
  readonly status: string;
  readonly failureReason: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ForkBindingRow {
  readonly bindingId: BindingId;
  readonly conversationId: ConversationId;
  readonly botId: BotId;
  readonly kind: "bot_main" | "bot_fork";
  readonly generation: typeof PositiveInt.Type;
  readonly projectId: ProjectId | null;
  readonly cwd: string;
  readonly threadId: ThreadId;
  readonly status: "valid" | "invalidated";
  readonly invalidationReason: string | null;
  readonly version: EntityVersion;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface WorkerItemAnchorRow {
  readonly workItemId: string;
  readonly originConversationId: string;
  readonly originBindingId: string;
  readonly originMessageId: string | null;
  readonly responsibleBotId: string;
  readonly projectId: string | null;
  readonly status: WorkItemStatus;
  readonly waitingReason: WorkWaitingReason | null;
  readonly title: string | null;
  readonly goal: string;
  readonly createdAt: string;
}

const FORK_SELECT_COLUMNS = `
  focus.default_target_environment_id AS focusEnvironment,
  focus.default_remote_project_id AS focusProject, focus.updated_at AS focusUpdatedAt,
  f.fork_conversation_id AS forkConversationId, f.bot_id AS botId,
  f.origin_conversation_id AS originConversationId, f.origin_binding_id AS originBindingId,
  f.origin_thread_id AS originThreadId, f.origin_cut_run_id AS originCutRunId,
  f.origin_turn_item_id AS originTurnItemId, f.origin_display_order AS originDisplayOrder,
  f.mode, f.project_id AS projectId, f.binding_id AS bindingId, b.thread_id AS threadId,
  f.model_override_provider_instance_id AS modelOverrideInstanceId,
  f.model_override_model AS modelOverrideModel, f.model_override_effort AS modelOverrideEffort,
  f.handoff_id AS handoffId, f.title, f.status, f.failure_reason AS failureReason,
  f.version, f.created_at AS createdAt, f.updated_at AS updatedAt
`;

function toForkModelOverride(row: ForkRow): PiModelSelection | null {
  if (row.modelOverrideInstanceId === null || row.modelOverrideModel === null) return null;
  return {
    instanceId: row.modelOverrideInstanceId as PiModelSelection["instanceId"],
    model: row.modelOverrideModel,
    effort: row.modelOverrideEffort,
  };
}

const toForkProjection = Effect.fn("ExodusForkStore.toProjection")(function* (row: ForkRow) {
  return yield* decodeForkProjection({
    ...(row.focusEnvironment === null
      ? {}
      : {
          remoteFocus: {
            bindingId: row.bindingId,
            defaultTargetEnvironmentId: row.focusEnvironment,
            defaultRemoteProjectId: row.focusProject,
            updatedAt: row.focusUpdatedAt,
          },
        }),
    forkConversationId: row.forkConversationId,
    botId: row.botId,
    originConversationId: row.originConversationId,
    originBindingId: row.originBindingId,
    originThreadId: row.originThreadId,
    originCutRunId: row.originCutRunId,
    originTurnItemId: row.originTurnItemId,
    originDisplayOrder: row.originDisplayOrder,
    mode: row.mode as ForkMode,
    projectId: row.projectId,
    bindingId: row.bindingId,
    threadId: row.threadId,
    modelOverride: toForkModelOverride(row),
    handoffId: row.handoffId,
    title: row.title,
    status: row.status as ForkStatus,
    failureReason: row.failureReason,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
});

function forkProjectionChange(value: ForkProjection): DomainProjectionChange {
  return { kind: "upsert", entity: { entity: "fork", value } };
}

export const readOriginConversationMetaInTx = Effect.fn("ExodusForkStore.readOriginMeta")(
  function* (sql: SqlClient.SqlClient, conversationId: ConversationId) {
    const [row] = yield* sql<{
      readonly conversationId: ConversationId;
      readonly kind: "main" | "fork" | "room";
      readonly botId: BotId | null;
    }>`
      SELECT conversation_id AS conversationId, kind, bot_id AS botId
      FROM exodus_conversations
      WHERE conversation_id = ${conversationId}
      LIMIT 1
    `;
    return row;
  },
);

const BINDING_SELECT_COLUMNS = `
  binding_id AS bindingId, conversation_id AS conversationId, bot_id AS botId,
  kind, generation, project_id AS projectId, cwd, thread_id AS threadId,
  status, invalidation_reason AS invalidationReason, version,
  created_at AS createdAt, updated_at AS updatedAt
`;

export const readOriginBindingInTx = Effect.fn("ExodusForkStore.readOriginBinding")(function* (
  sql: SqlClient.SqlClient,
  conversationId: ConversationId,
  bindingId: BindingId,
) {
  const [row] = yield* sql<ForkBindingRow>`
    SELECT ${sql.unsafe(BINDING_SELECT_COLUMNS)} FROM exodus_execution_bindings
    WHERE binding_id = ${bindingId} AND conversation_id = ${conversationId}
      AND kind IN ('bot_main', 'bot_fork')
    LIMIT 1
  `;
  return row;
});

const readForkBindingByIdInTx = Effect.fn("ExodusForkStore.readForkBinding")(function* (
  sql: SqlClient.SqlClient,
  bindingId: BindingId,
) {
  const [row] = yield* sql<ForkBindingRow>`
    SELECT ${sql.unsafe(BINDING_SELECT_COLUMNS)} FROM exodus_execution_bindings
    WHERE binding_id = ${bindingId} AND kind = 'bot_fork'
    LIMIT 1
  `;
  return row;
});

export const readForkAndBindingInTx = Effect.fn("ExodusForkStore.readForkAndBinding")(function* (
  sql: SqlClient.SqlClient,
  forkConversationId: ConversationId,
) {
  const [row] = yield* sql<ForkRow>`
    SELECT ${sql.unsafe(FORK_SELECT_COLUMNS)}
    FROM exodus_forks AS f
    JOIN exodus_execution_bindings AS b ON b.binding_id = f.binding_id
    LEFT JOIN exodus_fork_remote_focus AS focus ON focus.binding_id = f.binding_id
    WHERE f.fork_conversation_id = ${forkConversationId}
    LIMIT 1
  `;
  if (row === undefined) return undefined;
  const fork = yield* toForkProjection(row);
  const binding = yield* readForkBindingByIdInTx(sql, fork.bindingId);
  return binding === undefined ? undefined : { fork, binding };
});

export const resolveOriginAnchorCoordinateInTx = Effect.fn(
  "ExodusForkStore.resolveOriginAnchorCoordinate",
)(function* (
  sql: SqlClient.SqlClient,
  originConversationId: ConversationId,
  originBindingId: BindingId,
  originCutRunId: RunId | null,
) {
  const timeline = yield* readConversationTimelineEntriesInTx(sql, originConversationId);
  if (timeline === undefined || timeline.entries.length === 0) {
    return { turnItemId: null as TurnItemId | null, displayOrder: null as number | null };
  }
  const byRun =
    originCutRunId === null
      ? []
      : timeline.entries.filter(
          (entry) => entry.bindingId === originBindingId && entry.runId === originCutRunId,
        );
  const chosen =
    byRun.at(-1) ??
    timeline.entries.filter((entry) => entry.bindingId === originBindingId).at(-1) ??
    timeline.entries.at(-1);
  return chosen === undefined
    ? { turnItemId: null as TurnItemId | null, displayOrder: null as number | null }
    : { turnItemId: chosen.turnItemId, displayOrder: chosen.displayOrder };
});

export interface InsertForkInput {
  readonly forkConversationId: ConversationId;
  readonly botId: BotId;
  readonly originConversationId: ConversationId;
  readonly originBindingId: BindingId;
  readonly originThreadId: ThreadId;
  readonly originCutRunId: RunId | null;
  readonly originTurnItemId: TurnItemId | null;
  readonly originDisplayOrder: number | null;
  readonly mode: ForkMode;
  readonly projectId: ProjectId | null;
  readonly bindingId: BindingId;
  readonly cwd: string;
  readonly threadId: ThreadId;
  readonly modelOverride: PiModelSelection | null;
  readonly handoffId: HandoffId | null;
  readonly title: string;
  readonly status: ForkStatus;
  readonly failureReason: string | null;
  readonly now: string;
}

export const insertForkConversationAndBindingInTx = Effect.fn(
  "ExodusForkStore.insertConversationAndBinding",
)(function* (
  sql: SqlClient.SqlClient,
  input: Pick<
    InsertForkInput,
    "forkConversationId" | "botId" | "bindingId" | "projectId" | "cwd" | "threadId" | "now"
  >,
) {
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES (
      ${input.forkConversationId}, 'fork', ${input.botId}, NULL, 1, ${input.now}, ${input.now}
    )
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      provider_thread_id, provider_session_id, status, invalidation_reason, version,
      created_at, updated_at
    ) VALUES (
      ${input.bindingId}, ${input.forkConversationId}, ${input.botId}, 'bot_fork', 1,
      ${input.projectId}, ${input.cwd}, ${input.threadId}, NULL, NULL, 'valid', NULL, 1,
      ${input.now}, ${input.now}
    )
  `;
  yield* sql`
    INSERT INTO exodus_current_bindings (
      scope_project_id, binding_kind, binding_id, conversation_id, bot_id, version, updated_at
    ) VALUES (
      NULL, 'bot_fork', ${input.bindingId}, ${input.forkConversationId}, ${input.botId}, 1, ${input.now}
    )
  `;
});

export const insertForkRowAndBuildChangesInTx = Effect.fn("ExodusForkStore.insertForkRow")(
  function* (sql: SqlClient.SqlClient, input: InsertForkInput) {
    yield* sql`
      INSERT INTO exodus_forks (
        fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
        origin_cut_run_id, origin_turn_item_id, origin_display_order, mode, project_id, binding_id,
        model_override_provider_instance_id, model_override_model, model_override_effort,
        handoff_id, title, status, failure_reason, version, created_at, updated_at
      ) VALUES (
        ${input.forkConversationId}, ${input.botId}, ${input.originConversationId},
        ${input.originBindingId}, ${input.originThreadId}, ${input.originCutRunId},
        ${input.originTurnItemId}, ${input.originDisplayOrder}, ${input.mode},
        ${input.projectId}, ${input.bindingId},
        ${input.modelOverride?.instanceId ?? null}, ${input.modelOverride?.model ?? null},
        ${input.modelOverride?.effort ?? null}, ${input.handoffId}, ${input.title},
        ${input.status}, ${input.failureReason}, 1, ${input.now}, ${input.now}
      )
    `;
    const conversation = yield* decodeConversation({
      conversationId: input.forkConversationId,
      kind: "fork",
      botId: input.botId,
      version: 1,
      createdAt: input.now,
      updatedAt: input.now,
    });
    const binding = yield* decodeBindingProjection({
      workLocationCwd: input.projectId === null ? null : input.cwd,
      bindingId: input.bindingId,
      conversationId: input.forkConversationId,
      botId: input.botId,
      kind: "bot_fork",
      generation: 1,
      projectId: input.projectId,
      threadId: input.threadId,
      status: "valid",
      invalidationReason: null,
      version: 1,
      createdAt: input.now,
      updatedAt: input.now,
    });
    const loaded = yield* readForkAndBindingInTx(sql, input.forkConversationId);
    if (loaded === undefined) {
      return yield* Effect.die("Inserted fork row missing within transaction");
    }
    const changes: ReadonlyArray<DomainProjectionChange> = [
      { kind: "upsert", entity: { entity: "conversation", value: conversation } },
      { kind: "upsert", entity: { entity: "binding", value: binding } },
      {
        kind: "upsert",
        entity: {
          entity: "current_binding",
          value: {
            scope: { kind: "conversation", conversationId: input.forkConversationId },
            bindingId: input.bindingId,
            version: EntityVersion.make(1),
            updatedAt: input.now,
          },
        },
      },
      forkProjectionChange(loaded.fork),
    ];
    return { fork: loaded.fork, binding, changes };
  },
);

const updateForkStatusInTx = Effect.fn("ExodusForkStore.updateStatus")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly forkConversationId: ConversationId;
    readonly expectedVersion: EntityVersion;
    readonly status: "active" | "failed";
    readonly failureReason: string | null;
    readonly now: string;
  },
) {
  const nextVersion = EntityVersion.make(input.expectedVersion + 1);
  const rows = yield* sql<{ readonly bindingId: BindingId }>`
    UPDATE exodus_forks
    SET status = ${input.status}, failure_reason = ${input.failureReason},
        version = ${nextVersion}, updated_at = ${input.now}
    WHERE fork_conversation_id = ${input.forkConversationId}
      AND version = ${input.expectedVersion}
    RETURNING binding_id AS bindingId
  `;
  const updated = rows[0];
  if (updated === undefined) return undefined;
  const changes: DomainProjectionChange[] = [];
  if (input.status === "failed") {
    const invalidated = yield* sql`
      UPDATE exodus_execution_bindings
      SET status = 'invalidated',
          invalidation_reason = 'native_fork_failed',
          version = version + 1,
          updated_at = ${input.now}
      WHERE binding_id = ${updated.bindingId}
        AND status = 'valid'
      RETURNING binding_id
    `;
    if (invalidated.length > 0) {
      const binding = yield* readForkBindingByIdInTx(sql, updated.bindingId);
      changes.push({
        kind: "upsert",
        entity: { entity: "binding", value: yield* decodeBindingProjection(binding) },
      });
    }
  }
  const loaded = yield* readForkAndBindingInTx(sql, input.forkConversationId);
  if (loaded === undefined) return yield* Effect.die("Updated fork missing within transaction");
  changes.push(forkProjectionChange(loaded.fork));
  return changes;
});

const readNativeForkTransferInTx = Effect.fn("ExodusForkStore.readNativeForkTransfer")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const [transfer] = yield* sql<{
    readonly status: string;
    readonly error: string | null;
    readonly strategy: string | null;
  }>`
    SELECT status, json_extract(payload_json, '$.error') AS error,
           json_extract(payload_json, '$.resolution.strategy') AS strategy
    FROM exodus_handoff_evidence
    WHERE target_thread_id = ${threadId} AND type = 'fork'
    ORDER BY updated_at DESC, context_transfer_id DESC
    LIMIT 1
  `;
  return transfer;
});

export const hasPendingNativeForkPlanInTx = Effect.fn("ExodusForkStore.hasPendingNativeForkPlan")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly originThreadId: ThreadId;
      readonly originCutRunId: RunId | null;
      readonly forkThreadId: ThreadId;
    },
  ) {
    const [row] = yield* sql`
      SELECT 1
      FROM exodus_handoff_evidence AS transfer
      JOIN exodus_threads AS target ON target.thread_id = transfer.target_thread_id
      JOIN exodus_threads AS origin ON origin.thread_id = transfer.source_thread_id
      WHERE transfer.type = 'fork' AND transfer.status = 'pending'
        AND transfer.target_thread_id = ${input.forkThreadId}
        AND transfer.source_thread_id = ${input.originThreadId}
        AND json_extract(transfer.payload_json, '$.sourcePoint.runId') = ${input.originCutRunId}
        AND json_type(transfer.payload_json, '$.basePoint') = 'object'
        AND target.deleted_at IS NULL AND origin.deleted_at IS NULL
        AND target.project_id IS origin.project_id
      LIMIT 1
    `;
    return row !== undefined;
  },
);

export const readFailedNativeForkTransferInTx = Effect.fn(
  "ExodusForkStore.readFailedNativeForkTransfer",
)(function* (sql: SqlClient.SqlClient, threadId: ThreadId) {
  const transfer = yield* readNativeForkTransferInTx(sql, threadId);
  return transfer?.status === "failed" ? (transfer.error ?? "native_fork_failed") : undefined;
});

export const reconcileNativeForkStatusInTx = Effect.fn("ExodusForkStore.reconcileNativeForkStatus")(
  function* (
    sql: SqlClient.SqlClient,
    events: OrchestrationEventStore["Service"],
    threadId: ThreadId,
    now: string,
  ) {
    const [fork] = yield* sql<{
      readonly forkConversationId: ConversationId;
      readonly version: EntityVersion;
      readonly status: ForkStatus;
    }>`
      SELECT f.fork_conversation_id AS forkConversationId, f.version, f.status
      FROM exodus_forks AS f
      JOIN exodus_execution_bindings AS b ON b.binding_id = f.binding_id
      WHERE b.thread_id = ${threadId} AND f.mode = 'native_fork'
        AND f.status IN ('pending_native_fork', 'active')
    `;
    if (fork === undefined) return false;
    const transfer = yield* readNativeForkTransferInTx(sql, threadId);
    const failed = transfer?.status === "failed";
    const activated =
      fork.status === "pending_native_fork" &&
      transfer?.status === "consumed" &&
      transfer.strategy === "native_fork";
    if (!failed && !activated) return false;
    const changes = yield* updateForkStatusInTx(sql, {
      forkConversationId: fork.forkConversationId,
      expectedVersion: fork.version,
      status: failed ? "failed" : "active",
      failureReason: failed ? (transfer.error ?? "native_fork_failed") : null,
      now,
    });
    if (changes === undefined) return false;
    yield* events.appendExodusEvents(
      changes.map((change) => ({
        eventId: EventId.make(uuidV4Unsafe()),
        requestId: null,
        occurredAt: now,
        change,
      })),
    );
    return true;
  },
);

export const updateForkModelOverrideInTx = Effect.fn("ExodusForkStore.updateModelOverride")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly forkConversationId: ConversationId;
      readonly modelOverride: PiModelSelection | null;
      readonly expectedVersion: EntityVersion;
      readonly now: string;
    },
  ) {
    const nextVersion = EntityVersion.make(input.expectedVersion + 1);
    const rows = yield* sql<{ readonly forkConversationId: string }>`
      UPDATE exodus_forks
      SET model_override_provider_instance_id = ${input.modelOverride?.instanceId ?? null},
          model_override_model = ${input.modelOverride?.model ?? null},
          model_override_effort = ${input.modelOverride?.effort ?? null},
          version = ${nextVersion}, updated_at = ${input.now}
      WHERE fork_conversation_id = ${input.forkConversationId}
        AND version = ${input.expectedVersion}
      RETURNING fork_conversation_id AS forkConversationId
    `;
    if (rows.length !== 1) return undefined;
    const loaded = yield* readForkAndBindingInTx(sql, input.forkConversationId);
    return loaded === undefined
      ? undefined
      : { fork: loaded.fork, changes: [forkProjectionChange(loaded.fork)] };
  },
);

export const setForkRemoteFocusInTx = Effect.fn("ExodusForkStore.setRemoteFocus")(function* (
  input: SetForkRemoteFocusPayload,
) {
  const sql = yield* SqlClient.SqlClient;
  const invalidated = { _tag: "target_invalidated" } as const;
  const local = input.defaultTargetEnvironmentId === LOCAL_TARGET_ENVIRONMENT;
  if (
    local
      ? input.defaultRemoteProjectId !== null
      : !(yield* environmentIsRegistered(input.defaultTargetEnvironmentId))
  )
    return yield* Effect.fail(invalidated);
  const now = DateTime.formatIso(yield* DateTime.now);
  const [target] = yield* sql<{ conversationId: ConversationId }>`
    UPDATE exodus_forks SET version = version + 1, updated_at = ${now}
    WHERE binding_id = ${input.bindingId} AND status IN ('active', 'pending_native_fork')
      AND EXISTS (
        SELECT 1 FROM exodus_execution_bindings b JOIN exodus_bots bot ON bot.bot_id = b.bot_id
        WHERE b.binding_id = exodus_forks.binding_id AND b.kind = 'bot_fork' AND b.status = 'valid'
          AND b.bot_id = exodus_forks.bot_id AND b.conversation_id = exodus_forks.fork_conversation_id
          AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
      )
    RETURNING fork_conversation_id AS conversationId
  `;
  if (!target) return yield* Effect.fail(invalidated);
  if (local) {
    yield* sql`DELETE FROM exodus_fork_remote_focus WHERE binding_id = ${input.bindingId}`;
  } else {
    yield* sql`
      INSERT INTO exodus_fork_remote_focus (
        binding_id, default_target_environment_id, default_remote_project_id, updated_at
      ) VALUES (
        ${input.bindingId}, ${input.defaultTargetEnvironmentId}, ${input.defaultRemoteProjectId}, ${now}
      )
      ON CONFLICT(binding_id) DO UPDATE SET
        default_target_environment_id = excluded.default_target_environment_id,
        default_remote_project_id = excluded.default_remote_project_id,
        updated_at = excluded.updated_at
    `;
  }
  const loaded = yield* readForkAndBindingInTx(sql, target.conversationId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail({ _tag: "internal_fault" } as const) }),
  );
  if (!loaded) return yield* Effect.fail(invalidated);
  return {
    value: { focus: loaded.fork.remoteFocus ?? null },
    changes: [forkProjectionChange(loaded.fork)],
    effects: [] as const,
  };
});

export const readForkSnapshotBatchInTx = Effect.fn("ExodusForkStore.readSnapshotBatch")(function* (
  sql: SqlClient.SqlClient,
  afterForkConversationId: string | undefined,
  pageSize: number,
) {
  const rows = yield* sql<ForkRow>`
    SELECT ${sql.unsafe(FORK_SELECT_COLUMNS)}
    FROM exodus_forks AS f
    JOIN exodus_execution_bindings AS b ON b.binding_id = f.binding_id
    LEFT JOIN exodus_fork_remote_focus AS focus ON focus.binding_id = f.binding_id
    ${afterForkConversationId === undefined ? sql`` : sql`WHERE f.fork_conversation_id > ${afterForkConversationId}`}
    ORDER BY f.fork_conversation_id
    LIMIT ${pageSize}
  `;
  return yield* Effect.forEach(rows, toForkProjection);
});

function buildEntryIndex(entries: ReadonlyArray<ConversationTimelineEntry>) {
  const indexByBindingAndItem = new Map<string, number>();
  const firstIndexByBinding = new Map<string, number>();
  const lastIndexByBindingAndRun = new Map<string, number>();
  const lastIndexByBindingAndMessage = new Map<string, number>();
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    if (!firstIndexByBinding.has(entry.bindingId)) firstIndexByBinding.set(entry.bindingId, index);
    indexByBindingAndItem.set(`${entry.bindingId}:${entry.turnItemId}`, index);
    if (entry.runId !== null)
      lastIndexByBindingAndRun.set(`${entry.bindingId}:${entry.runId}`, index);
    if (entry.messageId !== null) {
      lastIndexByBindingAndMessage.set(`${entry.bindingId}:${entry.messageId}`, index);
    }
  }
  return {
    indexByBindingAndItem,
    firstIndexByBinding,
    lastIndexByBindingAndRun,
    lastIndexByBindingAndMessage,
  };
}

function findEntryIndexAtOrBeforeTimestamp(
  entries: ReadonlyArray<ConversationTimelineEntry>,
  bindingId: BindingId,
  createdAt: string,
): number | undefined {
  const createdMs = Date.parse(createdAt);
  let candidate: number | undefined;
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    if (entry.bindingId !== bindingId) continue;
    if (!Number.isNaN(createdMs) && entry.effectiveTimeMs > createdMs) break;
    candidate = index;
  }
  return candidate;
}

export const readForkAnchorsForConversationInTx = Effect.fn(
  "ExodusForkStore.readForkAnchorsForConversation",
)(function* (
  sql: SqlClient.SqlClient,
  conversationId: ConversationId,
  entries: ReadonlyArray<ConversationTimelineEntry>,
) {
  const rows = yield* sql<ForkRow>`
    SELECT ${sql.unsafe(FORK_SELECT_COLUMNS)}
    FROM exodus_forks AS f
    JOIN exodus_execution_bindings AS b ON b.binding_id = f.binding_id
    LEFT JOIN exodus_fork_remote_focus AS focus ON focus.binding_id = f.binding_id
    WHERE f.origin_conversation_id = ${conversationId}
    ORDER BY f.created_at, f.fork_conversation_id
  `;
  if (rows.length === 0) return [] as ReadonlyArray<ForkAnchorL1>;
  const indexes = buildEntryIndex(entries);
  const clampedMax = Math.max(0, entries.length - 1);
  return yield* Effect.forEach(rows, (row) => {
    const byItem =
      row.originTurnItemId === null
        ? undefined
        : indexes.indexByBindingAndItem.get(`${row.originBindingId}:${row.originTurnItemId}`);
    const byRun =
      byItem ??
      (row.originCutRunId === null
        ? undefined
        : indexes.lastIndexByBindingAndRun.get(`${row.originBindingId}:${row.originCutRunId}`));
    const byOrder =
      byRun ??
      (row.originDisplayOrder !== null && entries.length > 0
        ? Math.min(row.originDisplayOrder, clampedMax)
        : undefined);
    const displayOrder =
      byOrder ??
      indexes.firstIndexByBinding.get(row.originBindingId) ??
      row.originDisplayOrder ??
      0;
    const entry = entries[displayOrder];
    return decodeForkAnchor({
      anchorId: `fork-cut:${row.forkConversationId}`,
      conversationId,
      bindingId: entry?.bindingId ?? row.originBindingId,
      threadId: entry?.threadId ?? row.originThreadId,
      turnItemId: entry?.turnItemId ?? row.originTurnItemId,
      kind: "fork_cut_point",
      title: row.title,
      projectId: entry?.projectId ?? null,
      displayOrder: NonNegativeInt.make(displayOrder),
      anchoredAt: row.createdAt,
      forkConversationId: row.forkConversationId,
      forkBindingId: row.bindingId,
      forkThreadId: row.threadId,
      botId: row.botId,
      forkProjectId: row.projectId,
      originCutRunId: row.originCutRunId,
      mode: row.mode as ForkMode,
      status: row.status as ForkStatus,
    });
  });
});

export const readWorkerDispatchAnchorsForConversationInTx = Effect.fn(
  "ExodusForkStore.readWorkerAnchorsForConversation",
)(function* (
  sql: SqlClient.SqlClient,
  conversationId: ConversationId,
  entries: ReadonlyArray<ConversationTimelineEntry>,
  bindings: ReadonlyArray<ConversationBindingMeta>,
) {
  const rows = yield* sql<WorkerItemAnchorRow>`
    SELECT work_item_id AS workItemId, origin_conversation_id AS originConversationId,
           origin_binding_id AS originBindingId, origin_message_id AS originMessageId,
           responsible_bot_id AS responsibleBotId, project_id AS projectId, status,
           waiting_reason AS waitingReason, title, goal, created_at AS createdAt
    FROM exodus_work_items
    WHERE origin_conversation_id = ${conversationId}
    ORDER BY created_at, work_item_id
  `;
  if (rows.length === 0) return [] as ReadonlyArray<WorkerDispatchAnchorL1>;
  const indexes = buildEntryIndex(entries);
  const bindingById = new Map(bindings.map((binding) => [binding.bindingId, binding]));
  return yield* Effect.forEach(rows, (row) => {
    const byMessage =
      row.originMessageId === null
        ? undefined
        : indexes.lastIndexByBindingAndMessage.get(`${row.originBindingId}:${row.originMessageId}`);
    const byTime =
      byMessage ??
      findEntryIndexAtOrBeforeTimestamp(
        entries,
        BindingId.make(row.originBindingId),
        row.createdAt,
      );
    const displayOrder = byTime ?? indexes.firstIndexByBinding.get(row.originBindingId) ?? 0;
    const entry = entries[displayOrder];
    const bindingMeta = bindingById.get(BindingId.make(row.originBindingId));
    const title = row.title?.trim() || row.goal.trim();
    return decodeWorkerAnchor({
      anchorId: `worker-dispatch:${row.workItemId}`,
      conversationId,
      bindingId: entry?.bindingId ?? row.originBindingId,
      threadId: entry?.threadId ?? bindingMeta?.threadId ?? ThreadId.make(row.originBindingId),
      turnItemId: entry?.turnItemId ?? null,
      kind: "worker_dispatch",
      title,
      projectId: entry?.projectId ?? row.projectId,
      displayOrder: NonNegativeInt.make(displayOrder),
      anchoredAt: row.createdAt,
      workItemId: row.workItemId,
      responsibleBotId: row.responsibleBotId,
      workStatus: row.status,
      waitingReason: row.status === "waiting" ? row.waitingReason : null,
    });
  });
});
