import {
  Bot,
  BotDeletionJob,
  type BotDeletionJobId,
  BotDeletionStep,
  BotId,
  DeliveryId,
  ExecutionBindingProjection,
  RoomId,
  WorkItemId,
} from "@exodus/contracts/exodus";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type { BotRow } from "../bots/botStore.ts";

const decodeBot = Schema.decodeUnknownEffect(Bot);
const decodeBinding = Schema.decodeUnknownEffect(ExecutionBindingProjection);
const decodeDeletionJob = Schema.decodeUnknownEffect(BotDeletionJob);
const decodeDeletionStep = Schema.decodeUnknownEffect(BotDeletionStep);
const decodeDetailJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));

const BOT_COLUMNS = `
  bot_id AS botId, name, avatar, identity_color AS identityColor, lifecycle,
  deletion_barrier_at AS deletionBarrierAt, is_main AS isMain,
  default_provider_instance_id AS instanceId, default_model AS model, default_effort AS effort,
  version, created_at AS createdAt, updated_at AS updatedAt
`;

const BINDING_COLUMNS = `
  binding_id AS bindingId, conversation_id AS conversationId, bot_id AS botId, kind,
  generation, project_id AS projectId, thread_id AS threadId, status, version,
  invalidation_reason AS invalidationReason, created_at AS createdAt, updated_at AS updatedAt
`;

const toBot = ({ isMain, instanceId, model, effort, ...row }: BotRow) =>
  decodeBot({
    ...row,
    isMain: isMain === 1,
    defaultModel: instanceId === null ? null : { instanceId, model, effort },
  }).pipe(Effect.orDie);

interface DeletionJobRow {
  readonly jobId: string;
  readonly botId: string;
  readonly barrierAt: string;
  readonly status: string;
  readonly lastError: string | null;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
  readonly version: number;
}

interface DeletionStepRow {
  readonly jobId: string;
  readonly stepKind: string;
  readonly status: string;
  readonly attempts: number;
  readonly detailJson: string | null;
  readonly lastError: string | null;
  readonly updatedAt: string;
  readonly completedAt: string | null;
}

export const listOtherActiveBotIdsInTx = Effect.fn("ExodusLifecycleStore.listOtherActiveBots")(
  function* (botId: BotId) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly botId: string }>`
      SELECT bot_id AS botId
      FROM exodus_bots
      WHERE bot_id <> ${botId}
        AND lifecycle = 'active'
        AND deletion_barrier_at IS NULL
      ORDER BY created_at ASC, bot_id ASC
    `.pipe(NodeSqliteClient.readOnly);
    return rows.map((row) => BotId.make(row.botId));
  },
);

export const listCoordinatorRoomIdsInTx = Effect.fn("ExodusLifecycleStore.listCoordinatorRooms")(
  function* (botId: BotId) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly roomId: string }>`
      SELECT room_id AS roomId
      FROM exodus_rooms
      WHERE coordinator_bot_id = ${botId}
      ORDER BY room_id ASC
    `.pipe(NodeSqliteClient.readOnly);
    return rows.map((row) => RoomId.make(row.roomId));
  },
);

export const listActiveWorkItemIdsInTx = Effect.fn("ExodusLifecycleStore.listActiveWorkItems")(
  function* (botId: BotId) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly workItemId: string }>`
      SELECT work_item_id AS workItemId
      FROM exodus_work_items
      WHERE responsible_bot_id = ${botId}
        AND status NOT IN ('completed', 'failed', 'cancelled')
      ORDER BY created_at ASC, work_item_id ASC
    `.pipe(NodeSqliteClient.readOnly);
    return rows.map((row) => WorkItemId.make(row.workItemId));
  },
);

export const listPendingRoomDeliveryTargetsInTx = Effect.fn(
  "ExodusLifecycleStore.listPendingRoomDeliveries",
)(function* (botId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly deliveryId: string; readonly roomId: string }>`
    SELECT delivery_id AS deliveryId, room_id AS roomId
    FROM exodus_recipient_deliveries
    WHERE recipient_bot_id = ${botId}
      AND status IN ('accepted', 'dispatching', 'unknown')
    ORDER BY created_at ASC, delivery_id ASC
  `.pipe(NodeSqliteClient.readOnly);
  return rows.map((row) => ({
    deliveryId: DeliveryId.make(row.deliveryId),
    roomId: RoomId.make(row.roomId),
  }));
});

export const archiveBotRecordInTx = Effect.fn("ExodusLifecycleStore.archiveBot")(function* (
  botId: BotId,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<BotRow>`
    UPDATE exodus_bots
    SET lifecycle = 'archived',
        is_main = 0,
        version = version + 1,
        updated_at = ${now}
    WHERE bot_id = ${botId}
      AND lifecycle = 'active'
      AND deletion_barrier_at IS NULL
    RETURNING ${sql.unsafe(BOT_COLUMNS)}
  `;
  return row === undefined ? undefined : yield* toBot(row);
});

export const promoteSuccessorMainBotInTx = Effect.fn(
  "ExodusLifecycleStore.promoteSuccessorMainBot",
)(function* (botId: BotId, now: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<BotRow>`
    UPDATE exodus_bots
    SET is_main = 1,
        version = version + 1,
        updated_at = ${now}
    WHERE bot_id = ${botId}
      AND lifecycle = 'active'
      AND deletion_barrier_at IS NULL
    RETURNING ${sql.unsafe(BOT_COLUMNS)}
  `;
  return row === undefined ? undefined : yield* toBot(row);
});

export const restoreBotRecordInTx = Effect.fn("ExodusLifecycleStore.restoreBot")(function* (
  botId: BotId,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  // Restoring a Bot never reclaims Main Bot status automatically.
  const [row] = yield* sql<BotRow>`
    UPDATE exodus_bots
    SET lifecycle = 'active',
        is_main = 0,
        version = version + 1,
        updated_at = ${now}
    WHERE bot_id = ${botId}
      AND lifecycle = 'archived'
      AND deletion_barrier_at IS NULL
    RETURNING ${sql.unsafe(BOT_COLUMNS)}
  `;
  return row === undefined ? undefined : yield* toBot(row);
});

export const invalidateBotBindingsInTx = Effect.fn("ExodusLifecycleStore.invalidateBindings")(
  function* (botId: BotId, reason: string, now: string) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`
      UPDATE exodus_execution_bindings
      SET status = 'invalidated',
          invalidation_reason = ${reason},
          version = version + 1,
          updated_at = ${now}
      WHERE bot_id = ${botId}
        AND status = 'valid'
      RETURNING ${sql.unsafe(BINDING_COLUMNS)}
    `;
    return yield* Effect.forEach(rows, (row) => decodeBinding(row).pipe(Effect.orDie));
  },
);

export const listDeletionBarrierBotIdsInTx = Effect.fn(
  "ExodusLifecycleStore.listDeletionBarrierBotIds",
)(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly botId: string }>`
    SELECT bot_id AS botId
    FROM exodus_bots
    WHERE deletion_barrier_at IS NOT NULL OR lifecycle IN ('deleting', 'deleted')
    ORDER BY bot_id ASC
  `.pipe(NodeSqliteClient.readOnly);
  return rows.map((row) => BotId.make(row.botId));
});

export const listIncompleteDeletionJobsInTx = Effect.fn(
  "ExodusLifecycleStore.listIncompleteDeletionJobs",
)(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<DeletionJobRow>`
    SELECT job_id AS jobId, bot_id AS botId, barrier_at AS barrierAt, status,
           last_error AS lastError, started_at AS startedAt, updated_at AS updatedAt,
           completed_at AS completedAt, version
    FROM exodus_bot_deletion_jobs
    WHERE status IN ('barrier_active', 'cleaning', 'failed_retryable')
    ORDER BY started_at ASC, job_id ASC
  `.pipe(NodeSqliteClient.readOnly);
  return yield* Effect.forEach(rows, (row) => decodeDeletionJob(row).pipe(Effect.orDie));
});

export const listDeletionStepsForJobInTx = Effect.fn(
  "ExodusLifecycleStore.listDeletionStepsForJob",
)(function* (jobId: BotDeletionJobId) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<DeletionStepRow>`
    SELECT job_id AS jobId, step_kind AS stepKind, status, attempts,
           detail_json AS detailJson, last_error AS lastError,
           updated_at AS updatedAt, completed_at AS completedAt
    FROM exodus_bot_deletion_steps
    WHERE job_id = ${jobId}
    ORDER BY step_kind ASC
  `.pipe(NodeSqliteClient.readOnly);
  return yield* Effect.forEach(rows, ({ detailJson, ...row }) =>
    Effect.gen(function* () {
      const detail = detailJson === null ? null : yield* decodeDetailJson(detailJson);
      return yield* decodeDeletionStep({ ...row, detail });
    }).pipe(Effect.orDie),
  );
});
