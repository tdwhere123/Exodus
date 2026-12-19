import { assert, it } from "@effect/vitest";
import { CommandId, Revision } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { BindingExecution } from "../../../../src/execution/kernel/BindingExecution.ts";
import * as RoomCrud from "../../../../src/conversation/room/crud/roomCrudService.ts";
import { admitRoomMessage } from "../../../../src/conversation/room/admission/roomAdmission.ts";
import { readRoomDelivery } from "../../../../src/conversation/room/delivery/roomDeliveryControl.ts";
import { RoomRecoveryService } from "../../../../src/conversation/room/recovery/roomRecoveryService.ts";
import {
  birch,
  cedar,
  makeRecoveryDirectory,
  recoveryLayer,
  roomSend,
  runRoomEffect,
  seedRoom,
} from "./roomRecovery.testkit.ts";

it.live("keeps member removal committed without execution and later recovers its active run", () =>
  Effect.gen(function* () {
    const directory = yield* makeRecoveryDirectory;
    yield* Effect.gen(function* () {
      const roomId = yield* seedRoom();
      yield* admitRoomMessage(roomSend(roomId));
      yield* runRoomEffect();
      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<{ commandId: CommandId }>`
        SELECT command_id AS commandId FROM exodus_recipient_deliveries
        WHERE recipient_bot_id = ${cedar}
      `;
      const delivery = (yield* readRoomDelivery(row!))!;
      assert.isString(delivery.nativeRunId);

      const remove = RoomCrud.RoomCrudService.use((crud) =>
        crud.removeMember({
          roomId,
          botId: cedar,
          successorCoordinatorBotId: birch,
          expectedRevision: Revision.make(1),
        }),
      ).pipe(Effect.provide(RoomCrud.layer));
      const removed = yield* remove.pipe(
        Effect.updateContext<Effect.Services<typeof remove>, Effect.Services<typeof remove>>(
          Context.omit(BindingExecution),
        ),
      );
      assert.include(removed.invalidatedBindingIds, delivery.bindingId);
      const readBinding = sql`
        SELECT status, invalidation_reason AS reason FROM exodus_execution_bindings
        WHERE binding_id = ${delivery.bindingId}
      `;
      assert.deepEqual(yield* readBinding, [
        { status: "invalidated", reason: "room_member_removed" },
      ]);
      const readActive = sql`
        SELECT run_id FROM exodus_runs WHERE run_id = ${delivery.nativeRunId}
          AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
      `;
      assert.lengthOf(yield* readActive, 1);
      const readStopReceipts = sql`
        SELECT status FROM exodus_command_receipts
        WHERE command_id LIKE 'room-member-remove:%'
          AND instr(command_id, ${delivery.nativeRunId}) > 0
      `;
      assert.deepEqual(yield* readStopReceipts, []);

      const recovery = yield* RoomRecoveryService;
      yield* recovery.reconcile({ roomId });
      assert.deepEqual(yield* readActive, []);
      assert.deepEqual(yield* readStopReceipts, [{ status: "accepted" }]);
      yield* recovery.reconcile({ roomId });
      assert.deepEqual(yield* readStopReceipts, [{ status: "accepted" }]);
      assert.deepEqual(yield* readBinding, [
        { status: "invalidated", reason: "room_member_removed" },
      ]);
    }).pipe(Effect.provide(recoveryLayer(directory)));
  }),
);
