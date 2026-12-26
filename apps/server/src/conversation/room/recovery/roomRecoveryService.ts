import type {
  RunId,
  ThreadId,
  BindingId,
  BotId,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import type { MessageId } from "@exodus/contracts/conversation";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { isRoomReplyRunLiveInTx } from "../../../access/disclosure/roomInvitationAuthority.ts";
import { ExecutionOutbox } from "../../../execution/outbox/EffectOutbox.ts";
import { BindingExecution } from "../../../execution/kernel/BindingExecution.ts";
import { ServerConfig } from "../../../platform/config/ServerConfig.ts";
import { OrchestrationEventStore } from "../../../platform/sqlite/OrchestrationEventStore.ts";
import { dispatchStopForRemovedMember } from "../crud/roomCrudService.ts";
import { reconcileFinishedRoomReplies } from "../runtime/roomEventObserver.ts";
import { interruptRemovedMemberReplies } from "../timeline/roomMemberInterrupt.ts";
import {
  commitRoomTimelineChanges,
  interruptFailedRoomReplyInTx,
} from "../timeline/roomReplyPublisher.ts";
import { reconcileRoomDeliveries } from "./roomDeliveryReconciler.ts";

const reconcileRoomReplies = Effect.fn("RoomRecoveryService.reconcileReplies")(function* (
  roomId: RoomId | undefined,
) {
  const sql = yield* SqlClient.SqlClient;
  const { changes } = yield* commitRoomTimelineChanges(
    Effect.gen(function* () {
      const publishing = yield* sql<{
        roomId: RoomId;
        messageId: MessageId;
        nativeThreadId: ThreadId;
        nativeRunId: RunId;
        activeRun: number;
      }>`
        SELECT room_id AS roomId, message_id AS messageId,
               native_thread_id AS nativeThreadId, native_run_id AS nativeRunId,
          EXISTS (
            SELECT 1 FROM exodus_runs AS run
            WHERE run.run_id = message.native_run_id AND run.thread_id = message.native_thread_id
              AND run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
          ) AS activeRun
        FROM exodus_room_messages AS message
        WHERE publication_status = 'publishing' AND native_run_id IS NOT NULL
          ${roomId === undefined ? sql`` : sql`AND room_id = ${roomId}`}
        ORDER BY room_id, seq
      `;
      const changes: DomainProjectionChange[] = [];
      for (const reply of publishing) {
        if (
          reply.activeRun === 1 &&
          (yield* isRoomReplyRunLiveInTx(reply.nativeThreadId, reply.nativeRunId))
        )
          continue;
        const interrupted = yield* interruptFailedRoomReplyInTx(reply);
        changes.push(...interrupted.changes);
      }
      return { changes };
    }),
  );
  return changes.length;
});

const reconcileRemovedRoomMembers = Effect.fn("RoomRecoveryService.reconcileRemovedMembers")(
  function* (roomId?: RoomId) {
    const sql = yield* SqlClient.SqlClient;
    const threads = Option.getOrUndefined(yield* Effect.serviceOption(BindingExecution));
    const bindings = yield* sql<{ roomId: RoomId; botId: BotId; bindingId: BindingId }>`
      SELECT room.room_id AS roomId, binding.bot_id AS botId, binding.binding_id AS bindingId
      FROM exodus_execution_bindings AS binding
      JOIN exodus_rooms AS room ON room.conversation_id = binding.conversation_id
      WHERE binding.kind = 'room_member' AND binding.status = 'invalidated'
        AND binding.invalidation_reason = 'room_member_removed'
        ${roomId === undefined ? sql`` : sql`AND room.room_id = ${roomId}`}
    `;
    let count = 0;
    for (const binding of bindings) {
      const result = yield* interruptRemovedMemberReplies({
        ...binding,
        bindingIds: [binding.bindingId],
        ...(threads === undefined
          ? {}
          : { stopRun: (target) => dispatchStopForRemovedMember(threads, sql, target) }),
      });
      count += result.interruptedMessages.length;
    }
    return count;
  },
);

type RoomRecoveryInput = {
  readonly roomId?: RoomId;
  /** Use after native run recovery and before starting any outbox workers. */
  readonly processLost?: boolean;
};

export const reconcileRoomRecoveries = Effect.fn("RoomRecovery.reconcile")(function* (
  input: RoomRecoveryInput = {},
) {
  const removedRepliesInterrupted = yield* reconcileRemovedRoomMembers(input.roomId);
  const deliveries = yield* reconcileRoomDeliveries(input);
  yield* reconcileFinishedRoomReplies(input);
  const repliesInterrupted = yield* reconcileRoomReplies(input.roomId);
  return { ...deliveries, repliesInterrupted: removedRepliesInterrupted + repliesInterrupted };
});

type Recovery = ReturnType<typeof reconcileRoomRecoveries>;

export class RoomRecoveryService extends Context.Service<
  RoomRecoveryService,
  {
    readonly reconcile: (
      input?: RoomRecoveryInput,
    ) => Effect.Effect<Effect.Success<Recovery>, Effect.Error<Recovery>>;
  }
>()("@exodus/server/conversation/room/recovery/roomRecoveryService") {}

export const layer = Layer.effect(
  RoomRecoveryService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const outbox = yield* ExecutionOutbox;
    const events = yield* OrchestrationEventStore;
    const config = yield* Effect.serviceOption(ServerConfig);
    const threads = Option.getOrUndefined(yield* Effect.serviceOption(BindingExecution));
    return RoomRecoveryService.of({
      reconcile: Effect.fn("RoomRecoveryService.reconcile")(function* (input) {
        const recovery = reconcileRoomRecoveries(input).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(ExecutionOutbox, outbox),
          Effect.provideService(OrchestrationEventStore, events),
          (effect) =>
            Option.isSome(config)
              ? Effect.provideService(effect, ServerConfig, config.value)
              : effect,
        );
        const liveThreads =
          threads ?? Option.getOrUndefined(yield* Effect.serviceOption(BindingExecution));
        return yield* liveThreads === undefined
          ? recovery
          : recovery.pipe(Effect.provideService(BindingExecution, liveThreads));
      }),
    });
  }),
);
