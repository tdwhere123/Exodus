import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { EventId, type DeliveryId, type RoomId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { EventSinkV2 } from "../../../../src/execution/engine/commit/EventSink.ts";
import { admitRoomMessage } from "../../../../src/conversation/room/admission/roomAdmission.ts";
import { readRoomDelivery } from "../../../../src/conversation/room/delivery/roomDeliveryControl.ts";
import {
  beginRoomReply,
  updatePublishingRoomReply,
} from "../../../../src/conversation/room/timeline/roomReplyPublisher.ts";
import {
  cedar,
  crashWindows,
  partialReply,
  recoveryLayer,
  requestId,
  roomSend,
  runRoomEffect,
  seedRoom,
} from "./roomRecovery.testkit.ts";
import { ProjectionStoreV2 } from "../../../../src/execution/engine/projection/ProjectionStore.ts";

const [directory, phase] = process.argv.slice(2);
if (!directory || !crashWindows.some((window) => window === phase) || !process.send) {
  throw new Error("Expected a fixture directory, crash window, and IPC.");
}

const pauseForKill = Effect.sync(() => process.send?.(phase)).pipe(Effect.andThen(Effect.never));

const pauseBeforeCommit = Effect.fn("RoomCrashFixture.pauseBeforeCommit")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const withTransaction = sql.withTransaction;
  const instrumented: typeof withTransaction = (effect) =>
    withTransaction(
      Effect.gen(function* () {
        const result = yield* effect;
        // Stop with the receipt and its dependent writes visible inside the transaction,
        // never between two separately committed commands for opening and first send.
        const [staged] =
          phase === "before-admission-commit"
            ? yield* sql`
              SELECT 1 FROM exodus_command_receipts
              WHERE request_id = ${requestId} AND json_extract(outcome_json, '$.kind') = 'success'
            `
            : yield* sql`
              SELECT 1 FROM orchestration_command_receipts receipt
              JOIN orchestration_events opened ON opened.command_id = receipt.command_id
              JOIN orchestration_events started ON started.command_id = receipt.command_id
              WHERE receipt.command_type = 'message.dispatch' AND receipt.status = 'accepted'
                AND opened.event_type = 'thread.created' AND started.event_type = 'run.created'
                AND opened.stream_id = started.stream_id
            `;
        if (staged !== undefined) return yield* pauseForKill;
        return result;
      }),
    );
  Object.assign(sql, { withTransaction: instrumented });
});

const publishPartialReply = Effect.fn("RoomCrashFixture.publishPartialReply")(function* (
  roomId: RoomId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ deliveryId: DeliveryId }>`
    SELECT delivery_id AS deliveryId FROM exodus_recipient_deliveries WHERE recipient_bot_id = ${cedar}
  `;
  if (row === undefined) return yield* Effect.die("Cedar did not receive the message");
  const delivery = yield* readRoomDelivery({ roomId, deliveryId: row.deliveryId });
  if (!delivery?.nativeThreadId || !delivery.nativeRunId) {
    return yield* Effect.die("Cedar's delivery did not reach native acceptance");
  }
  const projectionReads = yield* ProjectionStoreV2;
  const { runs } = yield* projectionReads.getThreadProjection(delivery.nativeThreadId);
  const run = runs.find(({ id }) => id === delivery.nativeRunId);
  if (run === undefined) return yield* Effect.die("Expected a persisted native run");
  const eventSink = yield* EventSinkV2;
  const now = yield* DateTime.now;
  // Model a provider that has started producing output and is still live at the crash.
  yield* eventSink.write({
    events: [
      {
        id: EventId.make("room-crash-reply-run-waiting"),
        type: "run.updated",
        threadId: delivery.nativeThreadId,
        runId: run.id,
        occurredAt: now,
        payload: { ...run, status: "waiting", startedAt: now },
      },
    ],
  });
  const author = {
    roomId,
    botId: cedar,
    bindingId: delivery.bindingId,
    bindingGeneration: delivery.frozenInput.bindingGeneration,
  };
  const begun = yield* beginRoomReply({
    ...author,
    nativeThreadId: delivery.nativeThreadId,
    nativeRunId: delivery.nativeRunId,
    nativeMessageId: null,
    replyToMessageId: delivery.messageId,
  });
  if (begun.kind !== "published") return yield* Effect.die(begun);
  const updated = yield* updatePublishingRoomReply({
    ...author,
    messageId: begun.message.messageId,
    bodyText: partialReply,
  });
  if (updated.kind !== "updated") return yield* Effect.die(updated);
});

NodeRuntime.runMain(
  Effect.gen(function* () {
    const roomId = yield* seedRoom();
    if (phase === "before-admission-commit") yield* pauseBeforeCommit();
    const receipt = yield* admitRoomMessage(roomSend(roomId));
    if (receipt.outcome.kind !== "success") return yield* Effect.die(receipt.outcome);
    if (phase === "after-admission-commit") return yield* pauseForKill;
    if (phase === "before-binding-commit") yield* pauseBeforeCommit();
    const worked = yield* runRoomEffect({
      afterSend: () => (phase === "after-native-dispatch" ? pauseForKill : Effect.void),
    });
    if (!worked) return yield* Effect.die("No Room outbox effect was claimed");
    if (phase === "between-recipients") return yield* pauseForKill;
    if (phase === "during-reply-publication") {
      yield* publishPartialReply(roomId);
      return yield* pauseForKill;
    }
    return yield* Effect.die("The fixture missed the requested crash checkpoint");
  }).pipe(Effect.provide(recoveryLayer(directory))),
);
