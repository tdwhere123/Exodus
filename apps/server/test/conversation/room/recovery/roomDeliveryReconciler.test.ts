import { assert, it } from "@effect/vitest";
import { RequestId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { admitRoomMessage } from "../../../../src/conversation/room/admission/roomAdmission.ts";
import { reconcileRoomDeliveries } from "../../../../src/conversation/room/recovery/roomDeliveryReconciler.ts";
import {
  makeRecoveryDirectory,
  recoveryLayer,
  roomSend,
  seedRoom,
} from "./roomRecovery.testkit.ts";

it.live("pages the frozen Room cohort and leaves a newly eligible delivery for the next pass", () =>
  Effect.gen(function* () {
    const directory = yield* makeRecoveryDirectory;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const roomId = yield* seedRoom();
      for (let i = 0; i < 33; i++) {
        const receipt = yield* admitRoomMessage({
          ...roomSend(roomId),
          requestId: RequestId.make(`startup-${i}`),
        });
        assert.equal(receipt.outcome.kind, "success");
      }
      yield* sql`
        UPDATE exodus_recipient_deliveries
        SET status = CASE WHEN command_id = (SELECT max(command_id) FROM exodus_recipient_deliveries)
          THEN 'cancelled' ELSE 'dispatching' END
      `;
      yield* sql`
        CREATE TEMP TRIGGER activate_late AFTER UPDATE OF status ON exodus_recipient_deliveries
        WHEN NEW.status = 'unknown' BEGIN
          UPDATE exodus_recipient_deliveries SET status = 'dispatching' WHERE status = 'cancelled';
        END
      `;
      const input = { roomId, processLost: true };
      assert.equal((yield* reconcileRoomDeliveries(input)).deliveriesChanged, 65);
      assert.deepStrictEqual(
        yield* sql`
        SELECT status, count(*) AS count FROM exodus_recipient_deliveries GROUP BY status ORDER BY status
      `,
        [
          { status: "dispatching", count: 1 },
          { status: "unknown", count: 65 },
        ],
      );
      assert.equal((yield* reconcileRoomDeliveries(input)).deliveriesChanged, 1);
      assert.deepStrictEqual(
        yield* sql`
        SELECT name FROM sqlite_temp_master WHERE type = 'table' AND name LIKE 'room_delivery_recovery_%'
      `,
        [],
      );
    }).pipe(Effect.provide(recoveryLayer(directory)));
  }),
);
