import type { RunId, ThreadId } from "@exodus/contracts";
import type { DomainProjectionChange, MessageId, RoomId } from "@exodus/contracts/exodus";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { EffectOutboxV2 } from "../../../orchestration-v2/journal/EffectOutbox.ts";
import { OrchestrationEventStore } from "../../../persistence/OrchestrationEventStore.ts";
import { interruptFailedRoomReplyInTx } from "../timeline/roomMemberInterrupt.ts";
import { commitRoomTimelineChanges } from "../timeline/roomReplyPublisher.ts";
import { reconcileRoomDeliveries } from "./roomDeliveryReconciler.ts";

const reconcileRoomReplies = Effect.fn("RoomRecoveryService.reconcileReplies")(function* (
  roomId: RoomId | undefined,
) {
  const sql = yield* SqlClient.SqlClient;
  const { changes } = yield* commitRoomTimelineChanges(
    Effect.gen(function* () {
      const orphaned = yield* sql<{
        roomId: RoomId;
        messageId: MessageId;
        nativeThreadId: ThreadId;
        nativeRunId: RunId;
      }>`
        SELECT room_id AS roomId, message_id AS messageId,
               native_thread_id AS nativeThreadId, native_run_id AS nativeRunId
        FROM exodus_room_messages AS message
        WHERE publication_status = 'publishing' AND native_run_id IS NOT NULL
          ${roomId === undefined ? sql`` : sql`AND room_id = ${roomId}`}
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runs AS run
            WHERE run.run_id = message.native_run_id AND run.thread_id = message.native_thread_id
              AND run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
          )
        ORDER BY room_id, seq
      `;
      const changes: DomainProjectionChange[] = [];
      for (const reply of orphaned) {
        const interrupted = yield* interruptFailedRoomReplyInTx(reply);
        changes.push(...interrupted.changes);
      }
      return { changes };
    }),
  );
  return changes.length;
});

type RoomRecoveryInput = {
  readonly roomId?: RoomId;
  /** Use after native run recovery and before starting any outbox workers. */
  readonly processLost?: boolean;
};

export const reconcileRoomRecoveries = Effect.fn("RoomRecovery.reconcile")(function* (
  input: RoomRecoveryInput = {},
) {
  const deliveries = yield* reconcileRoomDeliveries(input);
  const repliesInterrupted = yield* reconcileRoomReplies(input.roomId);
  return { ...deliveries, repliesInterrupted };
});

type Recovery = ReturnType<typeof reconcileRoomRecoveries>;

export class RoomRecoveryService extends Context.Service<
  RoomRecoveryService,
  {
    readonly reconcile: (
      input?: RoomRecoveryInput,
    ) => Effect.Effect<Effect.Success<Recovery>, Effect.Error<Recovery>>;
  }
>()("@exodus/server/exodus/rooms/recovery/roomRecoveryService") {}

export const layer = Layer.effect(
  RoomRecoveryService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const outbox = yield* EffectOutboxV2;
    const events = yield* OrchestrationEventStore;
    return RoomRecoveryService.of({
      reconcile: Effect.fn("RoomRecoveryService.reconcile")(function (input) {
        return reconcileRoomRecoveries(input).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(EffectOutboxV2, outbox),
          Effect.provideService(OrchestrationEventStore, events),
        );
      }),
    });
  }),
);
