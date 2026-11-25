import { assert, it } from "@effect/vitest";
import { RunId } from "@exodus/contracts";
import type { CommandId } from "@exodus/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { EffectOutboxV2 } from "../../../orchestration-v2/journal/EffectOutbox.ts";
import { admitRoomMessage } from "../admission/roomAdmission.ts";
import { readRoomDelivery } from "../delivery/roomDeliveryControl.ts";
import { listRoomTimelineMessages } from "../timeline/roomHistoryQuery.ts";
import { beginRoomReply } from "../timeline/roomReplyPublisher.ts";
import { RoomRecoveryService, reconcileRoomRecoveries } from "./roomRecoveryService.ts";
import {
  birch,
  cedar,
  makeRecoveryDirectory,
  recoveryLayer,
  roomSend,
  runRoomEffect,
  seedRoom,
} from "./roomRecovery.testkit.ts";

it.live("resumes a lost lease before the dispatch fence and cancels the archived recipient", () =>
  Effect.gen(function* () {
    const directory = yield* makeRecoveryDirectory;
    yield* Effect.gen(function* () {
      const roomId = yield* seedRoom();
      const receipt = yield* admitRoomMessage(roomSend(roomId));
      assert.equal(receipt.outcome.kind, "success");
      const outbox = yield* EffectOutboxV2;
      const claim = yield* outbox.claimNext({ workerId: "previous-process" });
      assert.isTrue(Option.isSome(claim));
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_bots SET lifecycle = 'archived' WHERE bot_id = ${birch}`;
      assert.deepEqual(yield* reconcileRoomRecoveries({ processLost: true }), {
        deliveriesChanged: 1,
        effectsSettled: 1,
        effectsRequeued: 1,
        repliesInterrupted: 0,
      });
      assert.isTrue(yield* runRoomEffect());
      assert.deepEqual(
        yield* sql`
          SELECT delivery.recipient_bot_id AS botId, delivery.status, effect.status AS effectStatus
          FROM exodus_recipient_deliveries AS delivery
          JOIN orchestration_v2_effect_outbox AS effect
            ON json_extract(effect.payload_json, '$.message.messageId') = delivery.command_id
          WHERE effect.effect_type = 'exodus.native.dispatch'
          ORDER BY delivery.rowid
        `,
        [
          { botId: cedar, status: "native_accepted", effectStatus: "succeeded" },
          { botId: birch, status: "cancelled", effectStatus: "cancelled" },
        ],
      );
      assert.deepEqual(
        yield* sql`
        SELECT count(*) AS count FROM orchestration_command_receipts
        WHERE command_type = 'message.dispatch' AND status = 'accepted'
      `,
        [{ count: 1 }],
      );
    }).pipe(Effect.provide(recoveryLayer(directory)));
  }),
);

it.live(
  "on-demand recovery preserves a live dispatch lease and live reply while closing a vanished run",
  () =>
    Effect.gen(function* () {
      const directory = yield* makeRecoveryDirectory;
      yield* Effect.gen(function* () {
        const roomId = yield* seedRoom();
        const receipt = yield* admitRoomMessage(roomSend(roomId));
        assert.equal(receipt.outcome.kind, "success");
        const accepted = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const worker = yield* runRoomEffect({
          afterNative: (command) =>
            command.type === "message.dispatch"
              ? Deferred.succeed(accepted, undefined).pipe(Effect.andThen(Deferred.await(release)))
              : Effect.void,
        }).pipe(Effect.forkScoped);
        yield* Deferred.await(accepted);
        const recovery = yield* RoomRecoveryService;
        const noChanges = {
          deliveriesChanged: 0,
          effectsSettled: 0,
          effectsRequeued: 0,
          repliesInterrupted: 0,
        };
        assert.deepEqual(yield* recovery.reconcile({ roomId }), noChanges);
        yield* Deferred.succeed(release, undefined);
        assert.isTrue(yield* Fiber.join(worker));

        const sql = yield* SqlClient.SqlClient;
        const [row] = yield* sql<{ commandId: CommandId }>`
        SELECT command_id AS commandId FROM exodus_recipient_deliveries WHERE recipient_bot_id = ${cedar}
      `;
        const delivered = yield* readRoomDelivery(row!);
        assert.isDefined(delivered?.nativeRunId);
        const author = {
          roomId,
          botId: cedar,
          bindingId: delivered!.bindingId,
          bindingGeneration: delivered!.frozenInput.bindingGeneration,
          nativeThreadId: delivered!.nativeThreadId!,
          nativeMessageId: null,
        };
        const live = yield* beginRoomReply({
          ...author,
          nativeRunId: delivered!.nativeRunId!,
          bodyText: "Still streaming",
        });
        assert.equal(live.kind, "published");
        const missing = yield* beginRoomReply({
          ...author,
          nativeRunId: RunId.make("lost-room-run"),
          bodyText: "Last durable chunk",
        });
        assert.equal(missing.kind, "published");
        assert.deepEqual(yield* recovery.reconcile({ roomId }), {
          ...noChanges,
          repliesInterrupted: 1,
        });
        assert.deepEqual(
          (yield* listRoomTimelineMessages({ roomId })).map(
            ({ seq, publicationStatus, bodyText }) => ({
              seq,
              publicationStatus,
              bodyText,
            }),
          ),
          [
            { seq: 1, publicationStatus: "committed", bodyText: roomSend(roomId).payload.text },
            { seq: 2, publicationStatus: "publishing", bodyText: "Still streaming" },
            { seq: 3, publicationStatus: "interrupted", bodyText: "Last durable chunk" },
          ],
        );
      }).pipe(Effect.provide(recoveryLayer(directory)));
    }),
);
