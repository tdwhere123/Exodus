import type {
  ProjectId,
  ThreadId,
  BindingId,
  BotId,
  DeliveryId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import type { Fragment } from "effect/sql/Statement";
import { transitionEffectInTx } from "../engine/journal/effectOutboxWrites.ts";
import { REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS } from "../engine/journal/effectRequests.ts";

type BarrierTarget = {
  readonly botId?: BotId;
  readonly projectId?: ProjectId;
  readonly workItemId?: WorkItemId;
  readonly deliveryId?: DeliveryId;
  readonly bindingId?: BindingId;
};

export interface StartupBarrierSnapshot {
  readonly barrierEpoch: number;
  readonly loadedAt: string;
  readonly deletedOrBarrierBotIds: ReadonlySet<BotId>;
  readonly archivedBotIds: ReadonlySet<BotId>;
  readonly revokedProjectGrantKeys: ReadonlySet<string>;
  readonly cancelledWorkItemIds: ReadonlySet<WorkItemId>;
  readonly cancelledDeliveryIds: ReadonlySet<DeliveryId>;
  readonly invalidatedBindingIds: ReadonlySet<BindingId>;
  readonly cancelledEffects: number;
}

const projectGrantKey = (botId: BotId, projectId: ProjectId) => JSON.stringify([botId, projectId]);
export const blockedEffectReason = "Startup barrier blocked dispatch.";
export const blockedUnknownEffectReason =
  "Startup barrier blocked dispatch. Previous execution outcome may be unknown.";
const teardownEffects = REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS.filter(
  (type) =>
    type === "provider-session.detach" ||
    type === "scheduled-tasks.cleanup" ||
    type === "terminal.cleanup" ||
    type === "preview.cleanup" ||
    type === "attachment.cleanup" ||
    type === "delegated-tasks.stop",
);

// Live Bot deletion may settle only unclaimed work; any prior claimant is reconciled at startup.
export const cancelUnstartedBotEffectsInTx = Effect.fn(
  "StartupBarrierRegistry.cancelUnstartedBotEffects",
)(function* (sql: SqlClient.SqlClient, botId: BotId, now: string) {
  yield* transitionEffectInTx(
    sql,
    sql`status = 'pending' AND attempt_count = 0 AND effect_type NOT IN ${sql.in(teardownEffects)}
          AND thread_id IN (
            SELECT thread_id FROM exodus_execution_bindings WHERE bot_id = ${botId}
            UNION
            SELECT attempt.child_thread_id FROM exodus_work_attempts attempt
            JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
            WHERE work.responsible_bot_id = ${botId}
          )`,
    {
      status: "cancelled",
      outcomeCode: "cancelled",
      lastError: blockedEffectReason,
      clearLeaseExpiry: true,
    },
    { at: now, discardIds: true },
  );
});

export class StartupBarrierRegistry extends Context.Service<
  StartupBarrierRegistry,
  {
    readonly loadBarriers: () => Effect.Effect<StartupBarrierSnapshot, SqlError>;
    readonly awaitBarriersLoaded: Effect.Effect<StartupBarrierSnapshot>;
    readonly awaitReady: Effect.Effect<void>;
    readonly markReady: Effect.Effect<void>;
    readonly assertBarriersLoaded: () => StartupBarrierSnapshot;
    readonly isBlocked: (target: BarrierTarget) => boolean;
  }
>()("@exodus/server/execution/recovery/startupBarriers/StartupBarrierRegistry") {}

export const awaitStartupRecovery = Effect.serviceOption(StartupBarrierRegistry).pipe(
  Effect.flatMap(
    Option.match({ onNone: () => Effect.void, onSome: (registry) => registry.awaitReady }),
  ),
);

// Both startup cancellation and provider restart admission resolve ownership through
// the durable binding or WorkAttempt. Neither uses a thread title or effect text.
const blockedThread = (sql: SqlClient.SqlClient, thread: Fragment) => sql`
  EXISTS (
    SELECT 1 FROM exodus_execution_bindings binding
    JOIN exodus_bots bot ON bot.bot_id = binding.bot_id
    LEFT JOIN exodus_bot_project_grants grant_row
      ON grant_row.bot_id = binding.bot_id AND grant_row.project_id = binding.project_id
    WHERE binding.thread_id = ${thread}
      AND (bot.lifecycle <> 'active' OR bot.deletion_barrier_at IS NOT NULL
        OR binding.status <> 'valid' OR grant_row.status = 'revoked')
  )
  OR EXISTS (
    SELECT 1 FROM exodus_work_attempts attempt
    JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
    LEFT JOIN exodus_bot_project_grants grant_row
      ON grant_row.bot_id = work.responsible_bot_id AND grant_row.project_id = work.project_id
    WHERE attempt.child_thread_id = ${thread}
      AND (work.status = 'cancelled' OR grant_row.status = 'revoked')
  )
`;

export const blockedRestartThread = (sql: SqlClient.SqlClient, thread: Fragment) => sql`
    (${blockedThread(sql, thread)}
      OR EXISTS (
        SELECT 1 FROM exodus_execution_bindings binding
        JOIN orchestration_v2_projection_threads native ON native.thread_id = binding.thread_id
        WHERE binding.thread_id = ${thread}
          AND json_extract(native.payload_json, '$.queuePause.hold') IS NOT NULL
          AND json_type(native.payload_json, '$.queuePause.hold') <> 'null'
      ))
  `;

export const isRestartBlocked = Effect.fn("StartupBarrierRegistry.isRestartBlocked")(function* (
  threadId: ThreadId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [blocked] = yield* sql`SELECT 1 WHERE ${blockedRestartThread(sql, sql`${threadId}`)}`;
  return blocked !== undefined;
});

const readBarriers = Effect.fn("StartupBarrierRegistry.read")(function* (
  sql: SqlClient.SqlClient,
  barrierEpoch: number,
) {
  const loadedAt = DateTime.formatIso(yield* DateTime.now);
  const bots = yield* sql<{ id: BotId; lifecycle: string }>`
    SELECT bot_id AS id, lifecycle FROM exodus_bots
    WHERE lifecycle IN ('deleted', 'archived') OR deletion_barrier_at IS NOT NULL
  `;
  const grants = yield* sql<{ botId: BotId; projectId: ProjectId }>`
    SELECT bot_id AS botId, project_id AS projectId FROM exodus_bot_project_grants
    WHERE status = 'revoked'
  `;
  const workItems = yield* sql<{ id: WorkItemId }>`
    SELECT work_item_id AS id FROM exodus_work_items WHERE status = 'cancelled'
  `;
  const deliveries = yield* sql<{ id: DeliveryId }>`
    SELECT delivery_id AS id FROM exodus_recipient_deliveries WHERE status = 'cancelled'
  `;
  const bindings = yield* sql<{ id: BindingId }>`
    SELECT binding_id AS id FROM exodus_execution_bindings WHERE status = 'invalidated'
  `;
  const cancelled = yield* transitionEffectInTx(
    sql,
    sql`status IN ('pending', 'running') AND effect_type NOT IN ${sql.in(teardownEffects)} AND (
      ${blockedThread(sql, sql`effect.thread_id`)}
      OR (effect.effect_type = 'exodus.native.dispatch' AND EXISTS (
        SELECT 1 FROM exodus_recipient_deliveries delivery
        WHERE delivery.command_id = CASE
            WHEN json_valid(effect.payload_json)
            THEN json_extract(effect.payload_json, '$.message.messageId')
          END
          AND delivery.status = 'cancelled'
      ))
    )
    `,
    {
      status: "cancelled",
      outcomeCode: "startup-barrier",
      lastError: blockedEffectReason,
      unknownError: blockedUnknownEffectReason,
    },
    { at: loadedAt },
  );
  return {
    barrierEpoch,
    loadedAt,
    deletedOrBarrierBotIds: new Set(
      bots.filter(({ lifecycle }) => lifecycle !== "archived").map(({ id }) => id),
    ),
    archivedBotIds: new Set(
      bots.filter(({ lifecycle }) => lifecycle === "archived").map(({ id }) => id),
    ),
    revokedProjectGrantKeys: new Set(
      grants.map(({ botId, projectId }) => projectGrantKey(botId, projectId)),
    ),
    cancelledWorkItemIds: new Set(workItems.map(({ id }) => id)),
    cancelledDeliveryIds: new Set(deliveries.map(({ id }) => id)),
    invalidatedBindingIds: new Set(bindings.map(({ id }) => id)),
    cancelledEffects: cancelled.length,
  } satisfies StartupBarrierSnapshot;
});

export const layer = Layer.effect(
  StartupBarrierRegistry,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const loaded = yield* Deferred.make<StartupBarrierSnapshot>();
    const ready = yield* Deferred.make<void>();
    const lock = yield* Semaphore.make(1);
    let snapshot: StartupBarrierSnapshot | undefined;
    const assertBarriersLoaded = () => {
      if (snapshot === undefined) throw new Error("Startup barriers have not been loaded");
      return snapshot;
    };
    return StartupBarrierRegistry.of({
      loadBarriers: Effect.fn("StartupBarrierRegistry.load")(
        function* () {
          if (snapshot !== undefined) return snapshot;
          const committed = yield* sql.withTransaction(readBarriers(sql, 1));
          snapshot = committed;
          yield* Deferred.succeed(loaded, committed);
          return committed;
        },
        (effect) => lock.withPermit(effect).pipe(Effect.uninterruptible),
      ),
      awaitBarriersLoaded: Deferred.await(loaded),
      awaitReady: Deferred.await(ready),
      markReady: Deferred.await(loaded).pipe(
        Effect.andThen(Deferred.succeed(ready, undefined)),
        Effect.asVoid,
      ),
      assertBarriersLoaded,
      isBlocked: ({ botId, projectId, workItemId, deliveryId, bindingId }) => {
        const current = assertBarriersLoaded();
        return (
          (botId !== undefined &&
            (current.deletedOrBarrierBotIds.has(botId) ||
              current.archivedBotIds.has(botId) ||
              (projectId !== undefined &&
                current.revokedProjectGrantKeys.has(projectGrantKey(botId, projectId))))) ||
          (workItemId !== undefined && current.cancelledWorkItemIds.has(workItemId)) ||
          (deliveryId !== undefined && current.cancelledDeliveryIds.has(deliveryId)) ||
          (bindingId !== undefined && current.invalidatedBindingIds.has(bindingId))
        );
      },
    });
  }),
);
