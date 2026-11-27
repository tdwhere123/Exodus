import {
  Bot,
  BotProjectGrant,
  BotId,
  DeliveryId,
  ExecutionBindingProjection,
  RoomId,
  WorkItemId,
  type WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import {
  BotDeletionJob,
  BotDeletionStepKinds,
  BotDeletionStep,
  type BotDeletionJobId,
} from "@exodus/contracts/bot";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type { BotRow } from "../identity/botStore.ts";
import { blockedEffectReason, teardownEffects } from "../../execution/recovery/startupBarriers.ts";
import {
  markAttemptDispatchUnknownInTx,
  readWorkItemInTx,
  settleUnstartedCancellationInTx,
  workAttemptChange,
} from "../../work/item/workStore.ts";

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
        AND (status = 'valid' OR (${reason} = 'bot_deleted' AND invalidation_reason <> ${reason}))
      RETURNING ${sql.unsafe(BINDING_COLUMNS)}
    `;
    return yield* Effect.forEach(rows, (row) => decodeBinding(row).pipe(Effect.orDie));
  },
);

export const setDeletionBarrierInTx = Effect.fn("ExodusLifecycleStore.setDeletionBarrier")(
  function* (botId: BotId, now: string) {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<BotRow>`
      UPDATE exodus_bots
      SET lifecycle = 'deleting', deletion_barrier_at = ${now}, is_main = 0,
          version = version + 1, updated_at = ${now}
      WHERE bot_id = ${botId} AND deletion_barrier_at IS NULL
      RETURNING ${sql.unsafe(BOT_COLUMNS)}
    `;
    return yield* toBot(row!);
  },
);

export const revokeDeletionGrantsInTx = Effect.fn("ExodusLifecycleStore.revokeDeletionGrants")(
  function* (botId: BotId, now: string) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`
      UPDATE exodus_bot_project_grants
      SET status = 'revoked', revision = revision + 1, updated_at = ${now}
      WHERE bot_id = ${botId} AND status = 'active'
      RETURNING bot_id AS botId, project_id AS projectId, status, revision,
                created_at AS createdAt, updated_at AS updatedAt
    `;
    const decodeGrant = Schema.decodeUnknownEffect(BotProjectGrant);
    return yield* Effect.forEach(rows, (row) => decodeGrant(row).pipe(Effect.orDie));
  },
);

export const cancelDeletionWorkInTx = Effect.fn("ExodusLifecycleStore.cancelDeletionWork")(
  function* (botId: BotId, now: string) {
    const sql = yield* SqlClient.SqlClient;
    const items = yield* sql<{ workItemId: WorkItemId }>`
      UPDATE exodus_work_items
      SET status = 'cancelled', waiting_reason = NULL, updated_at = ${now}, version = version + 1
      WHERE responsible_bot_id = ${botId} AND status IN ('open', 'running', 'waiting')
      RETURNING work_item_id AS workItemId
    `;
    yield* sql`
      UPDATE orchestration_v2_effect_outbox
      SET status = 'cancelled', outcome_code = 'cancelled', updated_at = ${now},
          completed_at = ${now}, lease_owner = NULL, lease_expires_at = NULL,
          last_error = ${blockedEffectReason}
      WHERE status = 'pending' AND attempt_count = 0 AND effect_type NOT IN ${sql.in(teardownEffects)}
        AND thread_id IN (
        SELECT thread_id FROM exodus_execution_bindings WHERE bot_id = ${botId}
        UNION
        SELECT attempt.child_thread_id FROM exodus_work_attempts attempt
        JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
        WHERE work.responsible_bot_id = ${botId}
      )
    `;
    const changes: DomainProjectionChange[] = [];
    for (const { workItemId } of items) {
      const item = yield* readWorkItemInTx(workItemId);
      if (item === undefined) return yield* Effect.die("Cancelled WorkItem is missing");
      changes.push({ kind: "upsert", entity: { entity: "work_item", value: item } });
    }
    const attempts = yield* sql<{ attemptId: WorkAttemptId; possiblyStarted: 0 | 1 }>`
      SELECT attempt.attempt_id AS attemptId, (
        EXISTS (
          SELECT 1 FROM exodus_execution_snapshots snapshot
          WHERE snapshot.snapshot_id = attempt.execution_snapshot_id AND snapshot.run_id IS NOT NULL
        ) OR EXISTS (
          SELECT 1 FROM orchestration_v2_effect_outbox effect
          WHERE effect.thread_id = attempt.child_thread_id AND effect.effect_type = 'exodus.native.dispatch'
            AND json_extract(effect.payload_json, '$.message.worker.attemptId') = attempt.attempt_id
            AND (effect.attempt_count > 0 OR effect.status IN ('running', 'succeeded'))
        )
      ) AS possiblyStarted
      FROM exodus_work_attempts attempt
      JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
      WHERE work.responsible_bot_id = ${botId} AND work.status = 'cancelled'
        AND attempt.phase = 'accepted'
    `;
    for (const { attemptId, possiblyStarted } of attempts) {
      if (possiblyStarted === 1) {
        changes.push(...(yield* markAttemptDispatchUnknownInTx({ attemptId, now })).changes);
      } else {
        const attempt = yield* settleUnstartedCancellationInTx(attemptId, now);
        if (attempt !== null) changes.push(workAttemptChange(attempt));
      }
    }
    return changes;
  },
);

const DELETION_JOB_COLUMNS = `
  job_id AS jobId, bot_id AS botId, barrier_at AS barrierAt, status,
  last_error AS lastError, started_at AS startedAt, updated_at AS updatedAt,
  completed_at AS completedAt, version
`;

export const readDeletionJobInTx = Effect.fn("ExodusLifecycleStore.readDeletionJob")(function* (
  target: { readonly botId: BotId } | { readonly jobId: BotDeletionJobId },
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<DeletionJobRow>`
      SELECT ${sql.unsafe(DELETION_JOB_COLUMNS)}
      FROM exodus_bot_deletion_jobs
      WHERE ${"botId" in target ? sql`bot_id = ${target.botId}` : sql`job_id = ${target.jobId}`}
    `.pipe(NodeSqliteClient.readOnly);
  return row === undefined ? undefined : yield* decodeDeletionJob(row).pipe(Effect.orDie);
});

export const insertDeletionJobInTx = Effect.fn("ExodusLifecycleStore.insertDeletionJob")(function* (
  jobId: BotDeletionJobId,
  botId: BotId,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<DeletionJobRow>`
      INSERT INTO exodus_bot_deletion_jobs (job_id, bot_id, barrier_at, status, started_at, updated_at)
      VALUES (${jobId}, ${botId}, ${now}, 'barrier_active', ${now}, ${now})
      RETURNING ${sql.unsafe(DELETION_JOB_COLUMNS)}
    `;
  for (const kind of BotDeletionStepKinds) {
    yield* sql`
        INSERT INTO exodus_bot_deletion_steps (job_id, step_kind, status, updated_at)
        VALUES (${jobId}, ${kind}, 'pending', ${now})
      `;
  }
  return yield* decodeDeletionJob(row).pipe(Effect.orDie);
});

export const startDeletionStepInTx = Effect.fn("ExodusLifecycleStore.startDeletionStep")(function* (
  jobId: BotDeletionJobId,
  step: BotDeletionStep["stepKind"],
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
      UPDATE exodus_bot_deletion_jobs
      SET status = 'cleaning', version = version + 1, updated_at = ${now}, last_error = NULL
      WHERE job_id = ${jobId} AND status <> 'completed'
    `;
  yield* sql`
      UPDATE exodus_bot_deletion_steps
      SET status = 'pending', attempts = attempts + 1, updated_at = ${now}, last_error = NULL
      WHERE job_id = ${jobId} AND step_kind = ${step} AND status <> 'completed'
    `;
});

export const finishDeletionStepInTx = Effect.fn("ExodusLifecycleStore.finishDeletionStep")(
  function* (
    jobId: BotDeletionJobId,
    step: BotDeletionStep["stepKind"],
    now: string,
    error: string | null,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const completedAt = error === null ? now : null;
    yield* sql`
      UPDATE exodus_bot_deletion_steps
      SET status = ${error === null ? "completed" : "failed"}, updated_at = ${now},
          last_error = ${error}, completed_at = ${completedAt}
      WHERE job_id = ${jobId} AND step_kind = ${step} AND status <> 'completed'
    `;
    const status =
      error !== null
        ? "failed_retryable"
        : step === "finalize_tombstone"
          ? "completed"
          : "cleaning";
    yield* sql`
      UPDATE exodus_bot_deletion_jobs
      SET status = ${status}, updated_at = ${now}, last_error = ${error},
          completed_at = ${status === "completed" ? now : null}, version = version + 1
      WHERE job_id = ${jobId} AND status <> 'completed'
    `;
  },
);

export const finalizeDeletionBotInTx = Effect.fn("ExodusLifecycleStore.finalizeDeletionBot")(
  function* (botId: BotId, now: string) {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<BotRow>`
      UPDATE exodus_bots
      SET lifecycle = 'deleted', avatar = NULL, version = version + 1, updated_at = ${now}
      WHERE bot_id = ${botId} AND lifecycle = 'deleting'
      RETURNING ${sql.unsafe(BOT_COLUMNS)}
    `;
    return row === undefined ? undefined : yield* toBot(row);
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
    SELECT ${sql.unsafe(DELETION_JOB_COLUMNS)}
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
    ORDER BY CASE step_kind
      ${sql.unsafe(BotDeletionStepKinds.map((kind, index) => `WHEN '${kind}' THEN ${index}`).join(" "))}
    END
  `.pipe(NodeSqliteClient.readOnly);
  return yield* Effect.forEach(rows, ({ detailJson, ...row }) =>
    Effect.gen(function* () {
      const detail = detailJson === null ? null : yield* decodeDetailJson(detailJson);
      return yield* decodeDeletionStep({ ...row, detail });
    }).pipe(Effect.orDie),
  );
});
