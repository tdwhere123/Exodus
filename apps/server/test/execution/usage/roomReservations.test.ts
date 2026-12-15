import { assert, it } from "@effect/vitest";
import {
  RoomRetryDeliveryCommand,
  RoomCancelDeliveryCommand,
} from "@exodus/contracts/conversation";
import {
  RequestId,
  type BotId,
  type DeliveryId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { admitRoomMessage } from "../../../src/conversation/room/admission/roomAdmission.ts";
import { dispatchRoomDeliveryCommand } from "../../../src/conversation/room/delivery/roomDeliveryCommands.ts";
import { enforceRoomUsageBudgetInTx } from "../../../src/execution/usage/usageBudget.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import {
  birch,
  cedar,
  makeRecoveryDirectory,
  recoveryLayer,
  roomSend,
  seedRoom,
} from "../../conversation/room/recovery/roomRecovery.testkit.ts";

const hard = {
  day: { enforcement: "hard", maxTokens: 100, maxCostUnits: null },
  week: null,
  month: null,
} as const;
const globalBudget = ServerSettings.layerTest({ usagePeriodBudgets: { global: hard, byBot: {} } });
const send = (roomId: RoomId, botId: BotId, id: string) =>
  admitRoomMessage({
    ...roomSend(roomId),
    requestId: RequestId.make(id),
    payload: { roomId, text: id, mentions: [{ kind: "bot", botId }] },
  });

it.live(
  "reserves one global hard window across concurrent Room sends and releases a pending cancellation",
  () =>
    Effect.gen(function* () {
      const directory = yield* makeRecoveryDirectory;
      yield* Effect.gen(function* () {
        const roomId = yield* seedRoom();
        const sql = yield* SqlClient.SqlClient;
        const receipts = yield* Effect.all(
          [send(roomId, cedar, "cedar"), send(roomId, birch, "birch")],
          { concurrency: 2 },
        );
        assert.deepEqual(receipts.map((r) => r.outcome.kind).sort(), ["error", "success"]);
        const deliveries = yield* sql<{ deliveryId: DeliveryId; botId: BotId }>`
        SELECT delivery_id AS deliveryId, recipient_bot_id AS botId FROM exodus_recipient_deliveries
      `;
        assert.lengthOf(deliveries, 1);
        const { deliveryId, botId } = deliveries[0]!;
        const winner = botId === cedar ? "cedar" : "birch";
        const replay = yield* send(roomId, botId, winner);
        assert.equal(
          replay.receiptId,
          receipts.find((r) => r.outcome.kind === "success")?.receiptId,
        );
        const cancelled = yield* dispatchRoomDeliveryCommand({
          command: RoomCancelDeliveryCommand,
          requestId: RequestId.make("cancel-pending"),
          payload: { roomId, deliveryId },
        });
        assert.equal(cancelled.outcome.kind, "success");
        const both = yield* admitRoomMessage(roomSend(roomId));
        assert.equal(both.outcome.kind, "success");
        assert.deepEqual(
          yield* sql`SELECT COUNT(*) AS n FROM exodus_recipient_deliveries WHERE status='accepted'`,
          [{ n: 2 }],
        );
        assert.deepEqual(yield* sql`SELECT COUNT(*) AS n FROM orchestration_v2_projection_runs`, [
          { n: 0 },
        ]);
      }).pipe(Effect.provide(globalBudget.pipe(Layer.provideMerge(recoveryLayer(directory)))));
    }),
);

it.live(
  "keeps unknown dispatches reserved and settles only proven unstarted queue cancellations for the responsible Bot",
  () =>
    Effect.gen(function* () {
      const directory = yield* makeRecoveryDirectory;
      yield* Effect.gen(function* () {
        const roomId = yield* seedRoom();
        const sql = yield* SqlClient.SqlClient;
        assert.equal((yield* send(roomId, cedar, "for-cedar")).outcome.kind, "success");
        const check = (botId: BotId) => sql.withTransaction(enforceRoomUsageBudgetInTx({ botId }));
        yield* sql`UPDATE exodus_recipient_deliveries SET status='unknown'`;
        assert.equal((yield* check(cedar))?.kind, "unknown");
        assert.isUndefined(yield* check(birch));
        yield* sql`UPDATE exodus_recipient_deliveries SET status='rejected'`;
        assert.isUndefined(yield* check(cedar));
        yield* sql`UPDATE exodus_recipient_deliveries SET status='cancelled'`;
        yield* sql`UPDATE orchestration_v2_effect_outbox SET status='cancelled', outcome_code='unknown_native_effect'
        WHERE effect_type='exodus.native.dispatch'`;
        assert.equal((yield* check(cedar))?.kind, "unknown");
        yield* sql`INSERT INTO orchestration_v2_projection_runs
        (run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,payload_json)
        SELECT 'queued',binding.thread_id,1,'pi','pi','cancelled',d.created_at,
          json_object('userMessageId',d.command_id,'startedAt',NULL,'queueRevision',1)
        FROM exodus_recipient_deliveries d JOIN exodus_execution_bindings binding ON binding.binding_id=d.binding_id`;
        assert.isUndefined(yield* check(cedar));
        assert.deepEqual(
          yield* sql`SELECT token_state, input_tokens, output_tokens FROM exodus_usage_cost_ledger`,
          [{ token_state: "known", input_tokens: 0, output_tokens: 0 }],
        );
        yield* sql`UPDATE orchestration_v2_projection_runs SET status='failed'`;
        assert.equal((yield* check(cedar))?.kind, "unknown");
        assert.deepEqual(
          yield* sql`SELECT token_state, input_tokens, output_tokens FROM exodus_usage_cost_ledger`,
          [{ token_state: "unknown", input_tokens: null, output_tokens: null }],
        );
      }).pipe(
        Effect.provide(
          ServerSettings.layerTest({
            usagePeriodBudgets: { byBot: { [cedar]: hard, [birch]: hard } },
          }).pipe(Layer.provideMerge(recoveryLayer(directory))),
        ),
      );
    }),
);

it.live("transfers only the reconciled delivery reservation to a manual retry", () =>
  Effect.gen(function* () {
    const directory = yield* makeRecoveryDirectory;
    yield* Effect.gen(function* () {
      const roomId = yield* seedRoom();
      const sql = yield* SqlClient.SqlClient;
      assert.equal((yield* send(roomId, cedar, "original")).outcome.kind, "success");
      const [pending] = yield* sql<{
        deliveryId: DeliveryId;
      }>`UPDATE exodus_recipient_deliveries SET status='unknown' RETURNING delivery_id AS deliveryId`;
      yield* sql`UPDATE orchestration_v2_effect_outbox SET status='failed',outcome_code='failed',lease_owner=NULL WHERE effect_type='exodus.native.dispatch'`;
      const retry = yield* dispatchRoomDeliveryCommand({
        command: RoomRetryDeliveryCommand,
        requestId: RequestId.make("retry"),
        payload: { roomId, deliveryId: pending!.deliveryId },
      });
      assert.equal(retry.outcome.kind, "success");
      assert.equal((yield* send(roomId, birch, "contender")).outcome.kind, "error");
      assert.deepEqual(yield* sql`SELECT status,retry_count FROM exodus_recipient_deliveries`, [
        { status: "accepted", retry_count: 1 },
      ]);
    }).pipe(Effect.provide(globalBudget.pipe(Layer.provideMerge(recoveryLayer(directory)))));
  }),
);
