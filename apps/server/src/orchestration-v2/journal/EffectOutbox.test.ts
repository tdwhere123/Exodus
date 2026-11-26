import { assert, it } from "@effect/vitest";
import { CommandId, RuntimeRequestId, ThreadId } from "@exodus/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { nativeCommandReferences } from "../../exodus/effects/DispatchEffect.ts";
import { unknownNativeEffectReason } from "../../exodus/recovery/nativeEffectRecovery.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import { EffectOutboxV2, layer } from "./EffectOutbox.ts";

it.effect(
  "settles receipt-backed native effects and keeps ambiguous sends outside the claim queue",
  () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutboxV2;
      const sql = yield* SqlClient.SqlClient;
      const effect = (id: string) => ({
        id,
        commandId: CommandId.make(`command:${id}`),
        threadId: ThreadId.make(`thread:${id}`),
        request: {
          type: "exodus.worker.answer" as const,
          requestId: RuntimeRequestId.make(`request:${id}`),
          response: { kind: "approval" as const, decision: "accept" as const },
        },
      });
      const acknowledged = effect("effect:acknowledged");
      const ambiguous = effect("effect:unknown");
      const retried = effect("effect:retry");
      yield* outbox.enqueue([acknowledged, ambiguous, retried]);
      for (const next of [acknowledged, retried, ambiguous]) {
        assert.equal(
          Option.getOrUndefined(yield* outbox.claimNext({ workerId: "lost" }))?.id,
          next.id,
        );
      }
      yield* outbox.retry({
        effectId: retried.id,
        workerId: "lost",
        error: "lost response",
        delayMs: 0,
      });
      const at = "2026-11-26T00:00:00.000Z";
      yield* sql`
      INSERT INTO orchestration_command_receipts (
        command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type
      ) VALUES (${nativeCommandReferences(acknowledged)[0]!.commandId}, 'thread', ${acknowledged.threadId},
        ${at}, 0, 'accepted', 'runtime-request.respond')
    `;
      assert.deepEqual(yield* outbox.reconcileAfterProcessLoss, { requeued: 0, cancelled: 2 });
      assert.equal(Option.getOrUndefined(yield* outbox.get(acknowledged.id))?.status, "succeeded");
      for (const held of [ambiguous, retried]) {
        assert.include(Option.getOrUndefined(yield* outbox.get(held.id)), {
          status: "cancelled",
          lastError: unknownNativeEffectReason,
          leaseOwner: null,
        });
      }
      assert.isTrue(Option.isNone(yield* outbox.claimNext({ workerId: "restarted" })));
      assert.deepEqual(yield* outbox.reconcileAfterProcessLoss, { requeued: 0, cancelled: 0 });
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(Sqlite.layerMemory)))),
);
