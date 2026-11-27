import { assert, it } from "@effect/vitest";
import { CommandId, RuntimeRequestId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { nativeCommandReferences } from "../../../../src/protocol/command/DispatchEffect.ts";
import { unknownNativeEffectReason } from "../../../../src/execution/recovery/nativeEffectRecovery.ts";
import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import { EffectOutboxV2, EFFECT_RECOVERY_CLASS, layer } from "../../../../src/execution/engine/journal/EffectOutbox.ts";

const oldCompletedAt = "2020-01-01T00:00:00.000Z";

it.effect.each(["000-corrupt", "zzz-corrupt"])(
  "claims an unreadable schedule (%s) and unblocks later work in the same lane",
  (availableAt) =>
    Effect.gen(function* () {
      const now = "2026-11-26T00:00:00.000Z";
      yield* TestClock.setTime(Date.parse(now));
      const outbox = yield* EffectOutboxV2;
      const sql = yield* SqlClient.SqlClient;
      const pending = {
        commandId: CommandId.make("command:unreadable-schedule"),
        threadId: ThreadId.make("thread:unreadable-schedule"),
        request: { type: "terminal.cleanup" as const },
      };
      yield* outbox.enqueue([
        { ...pending, id: "effect:unreadable-schedule" },
        { ...pending, id: "effect:scheduled-next" },
      ]);
      yield* sql`
        UPDATE orchestration_v2_effect_outbox SET available_at = ${availableAt}
        WHERE effect_id = 'effect:unreadable-schedule'
      `;

      const nextAt = yield* outbox.nextClaimableAt();
      assert.equal(Option.getOrUndefined(Option.map(nextAt, DateTime.formatIso)), now);
      const workerId = "worker";
      const claimed = Option.getOrUndefined(yield* outbox.claimNext({ workerId }));
      assert.equal(claimed?.id, "effect:scheduled-next");
      const unreadable = Option.getOrUndefined(yield* outbox.get("effect:unreadable-schedule"));
      assert.equal(unreadable?.status, "failed");
      assert.equal(unreadable?.outcomeCode, "unreadable");
      assert.isTrue(yield* outbox.succeed({ effectId: "effect:scheduled-next", workerId }));
      assert.isTrue(Option.isNone(yield* outbox.nextClaimableAt()));
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(Sqlite.layerMemory)))),
);

it.effect(
  "tracks outcome codes across transitions, unblocks corrupt timestamp rows as unreadable, and retains unknown_native_effect",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-26T00:00:00.000Z"));
      const outbox = yield* EffectOutboxV2;
      const sql = yield* SqlClient.SqlClient;
      assert.equal(EFFECT_RECOVERY_CLASS["exodus.native.dispatch"], "reconcile_before_retry");
      assert.equal(EFFECT_RECOVERY_CLASS["provider-runtime.continue"], "replay_safe");
      assert.equal(EFFECT_RECOVERY_CLASS["provider-turn.start"], "process_bound");

      const threadId = ThreadId.make("thread:outcomes");
      const commandId = CommandId.make("cmd:outcomes");
      const corruptAvailable = {
        id: "effect:bad-available",
        commandId,
        threadId,
        request: { type: "terminal.cleanup" as const },
      };
      const corruptCreated = {
        id: "effect:bad-created",
        commandId,
        threadId,
        request: { type: "preview.cleanup" as const },
      };
      const validNext = {
        id: "effect:valid-next",
        commandId,
        threadId,
        request: { type: "scheduled-tasks.cleanup" as const },
      };
      yield* outbox.enqueue([corruptAvailable, corruptCreated, validNext]);

      // Corrupt timestamps sort ahead of valid ISO timestamps and must not stall valid same-lane work.
      yield* sql`
        UPDATE orchestration_v2_effect_outbox
        SET available_at = '0000-not-a-timestamp'
        WHERE effect_id = 'effect:bad-available'
      `;
      yield* sql`
        UPDATE orchestration_v2_effect_outbox
        SET available_at = '0000-01-01T00:00:00.000Z', created_at = 'not-created-time'
        WHERE effect_id = 'effect:bad-created'
      `;

      const claimed = Option.getOrUndefined(yield* outbox.claimNext({ workerId: "worker-1" }));
      assert.equal(claimed?.id, "effect:valid-next");
      assert.equal(claimed?.outcomeCode, null);

      const badAvailable = Option.getOrUndefined(yield* outbox.get("effect:bad-available"));
      const badCreated = Option.getOrUndefined(yield* outbox.get("effect:bad-created"));
      assert.equal(badAvailable?.status, "failed");
      assert.equal(badAvailable?.outcomeCode, "unreadable");
      assert.equal(badCreated?.status, "failed");
      assert.equal(badCreated?.outcomeCode, "unreadable");

      assert.isTrue(yield* outbox.succeed({ effectId: "effect:valid-next", workerId: "worker-1" }));
      const succeeded = Option.getOrUndefined(yield* outbox.get("effect:valid-next"));
      assert.equal(succeeded?.outcomeCode, "succeeded");

      // Retain cancelled effects marked unknown_native_effect even when last_error uses different wording.
      yield* outbox.enqueue([
        {
          id: "effect:prune-normal",
          commandId,
          threadId,
          request: { type: "terminal.cleanup" as const },
        },
        {
          id: "effect:keep-unknown",
          commandId,
          threadId,
          request: {
            type: "exodus.worker.answer" as const,
            requestId: RuntimeRequestId.make("req-u"),
            response: { kind: "approval" as const, decision: "accept" as const },
          },
        },
      ]);
      const cancelledIds = yield* outbox.cancelUnsettled({
        threadId,
        effectTypes: ["terminal.cleanup"],
        reason: "obsolete",
      });
      assert.deepEqual(cancelledIds, ["effect:prune-normal"]);
      yield* outbox.cancelUnsettled({
        threadId,
        effectTypes: ["exodus.worker.answer"],
        reason: "custom diagnostic phrasing",
        outcomeCode: "unknown_native_effect",
      });
      yield* sql`
        UPDATE orchestration_v2_effect_outbox
        SET completed_at = ${oldCompletedAt}
        WHERE effect_id IN ('effect:prune-normal', 'effect:keep-unknown')
      `;
      const pruned = yield* outbox.pruneSettled;
      assert.equal(pruned, 1);
      assert.isTrue(Option.isNone(yield* outbox.get("effect:prune-normal")));
      assert.equal(Option.getOrUndefined(yield* outbox.get("effect:keep-unknown"))?.outcomeCode, "unknown_native_effect");
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(Sqlite.layerMemory)))),
);

it.effect(
  "settles receipt-backed native effects and keeps ambiguous sends outside the claim queue",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-26T00:00:00.000Z"));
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
