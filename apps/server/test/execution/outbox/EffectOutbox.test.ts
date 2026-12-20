import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  MessageId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { ServerActivation } from "../../../src/platform/lifecycle/serverActivation.ts";
import { nativeCommandReferences } from "../../../src/protocol/command/DispatchEffect.ts";
import { unknownNativeEffectReason } from "../../../src/execution/recovery/nativeEffectRecovery.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import * as EffectWorker from "../../../src/execution/engine/effects/EffectWorker.ts";
import * as EffectOutbox from "../../../src/execution/outbox/EffectOutbox.ts";
import {
  ExecutionOutbox,
  EFFECT_RECOVERY_CLASS,
  layer,
} from "../../../src/execution/outbox/EffectOutbox.ts";

const scheduleTestTime = "2026-11-26T00:00:00.000Z";
// Set the date before the hourly cleanup fiber is installed; moving decades forward afterwards replays every hour.
const withScheduleTestClock = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  TestClock.setTime(Date.parse(scheduleTestTime)).pipe(Effect.andThen(effect));

const oldCompletedAt = "2020-01-01T00:00:00.000Z";

it.effect.each(["execution-failure", "settlement-failure", "timeout"] as const)(
  "reconciles live native %s using receipts and holds missing evidence unknown",
  (failure) =>
    Effect.gen(function* () {
      const outbox = yield* ExecutionOutbox;
      const sql = yield* SqlClient.SqlClient;
      for (const evidence of ["accepted", "rejected", "absent"] as const) {
        const id = `effect:online:${failure}:${evidence}`;
        const input = {
          id,
          commandId: CommandId.make(`command:${id}`),
          threadId: ThreadId.make(`thread:${id}`),
          request: {
            type: "exodus.worker.answer" as const,
            requestId: RuntimeRequestId.make(`request:${id}`),
            response: { kind: "approval" as const, decision: "accept" as const },
          },
        };
        yield* outbox.enqueue([input]);
        const wrongLeaseResult = yield* Ref.make<boolean | undefined>(undefined);
        if (evidence !== "absent") {
          yield* sql`INSERT INTO exodus_command_receipts (
            command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type, error
          ) VALUES (${nativeCommandReferences(input)[0]!.commandId}, 'thread', ${input.threadId},
            ${scheduleTestTime}, 0, ${evidence}, 'runtime-request.respond', NULL)`;
        }
        const workerLayer = EffectWorker.layerWithOptions({
          workerId: "online",
          maxAttempts: 1,
        }).pipe(
          Layer.provide(
            Layer.succeed(ExecutionOutbox, {
              ...outbox,
              ...(failure === "settlement-failure"
                ? {
                    succeed: () =>
                      Effect.fail(new EffectOutbox.EffectOutboxError({ operation: "succeed" })),
                  }
                : {}),
            }),
          ),
          Layer.provide(
            Layer.succeed(EffectWorker.OrchestrationEffectExecutorV2, {
              execute: (effect) =>
                Effect.gen(function* () {
                  yield* Ref.set(
                    wrongLeaseResult,
                    yield* outbox
                      .reconcileClaim({ effectId: id, workerId: "other" })
                      .pipe(Effect.orDie),
                  );
                  return yield* failure === "timeout"
                    ? Effect.never
                    : failure === "execution-failure"
                      ? Effect.fail(
                          new EffectWorker.OrchestrationEffectExecutionError({
                            effectId: effect.id,
                            effectType: effect.request.type,
                            failureClass: "unknown",
                          }),
                        )
                      : Effect.void;
                }),
            }),
          ),
        );
        const attempt = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
          Effect.flatMap((worker) => worker.runOnce()),
          Effect.exit,
          Effect.provide(workerLayer),
          Effect.forkChild,
        );
        if (failure === "timeout") yield* TestClock.adjust(Duration.seconds(31));
        yield* Fiber.join(attempt);
        assert.isFalse(yield* Ref.get(wrongLeaseResult));
        const settled = Option.getOrThrow(yield* outbox.get(id));
        assert.equal(
          settled.outcomeCode,
          evidence === "accepted"
            ? "succeeded"
            : evidence === "rejected"
              ? "denied"
              : "unknown_native_effect",
        );
        assert.equal(settled.attemptCount, 1);
        assert.isNull(settled.leaseOwner);
        assert.isTrue(Option.isNone(yield* outbox.claimNext({ workerId: "next" })));
      }
    }).pipe(
      Effect.provide(layer.pipe(Layer.provideMerge(Sqlite.layerMemory))),
      withScheduleTestClock,
    ),
);

it.effect.each(["000-corrupt", "zzz-corrupt"])(
  "claims an unreadable schedule (%s) and unblocks later work in the same lane",
  (availableAt) =>
    Effect.gen(function* () {
      const now = scheduleTestTime;
      const outbox = yield* ExecutionOutbox;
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
        UPDATE exodus_effect_outbox SET available_at = ${availableAt}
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
    }).pipe(
      Effect.provide(layer.pipe(Layer.provideMerge(Sqlite.layerMemory))),
      withScheduleTestClock,
    ),
);

it.effect(
  "tracks outcome codes across transitions, unblocks corrupt timestamp rows as unreadable, and retains unknown_native_effect",
  () =>
    Effect.gen(function* () {
      const outbox = yield* ExecutionOutbox;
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
        UPDATE exodus_effect_outbox
        SET available_at = '0000-not-a-timestamp'
        WHERE effect_id = 'effect:bad-available'
      `;
      yield* sql`
        UPDATE exodus_effect_outbox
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
        reason: unknownNativeEffectReason,
      });
      assert.deepEqual(cancelledIds, ["effect:prune-normal"]);
      yield* outbox.cancelUnsettled({
        threadId,
        effectTypes: ["exodus.worker.answer"],
        reason: "custom diagnostic phrasing",
        outcomeCode: "unknown_native_effect",
      });
      yield* sql`
        UPDATE exodus_effect_outbox
        SET completed_at = ${oldCompletedAt}
        WHERE effect_id IN ('effect:prune-normal', 'effect:keep-unknown')
      `;
      const pruned = yield* outbox.pruneSettled;
      assert.equal(pruned, 1);
      assert.isTrue(Option.isNone(yield* outbox.get("effect:prune-normal")));
      assert.equal(
        Option.getOrUndefined(yield* outbox.get("effect:keep-unknown"))?.outcomeCode,
        "unknown_native_effect",
      );
    }).pipe(
      Effect.provide(layer.pipe(Layer.provideMerge(Sqlite.layerMemory))),
      withScheduleTestClock,
    ),
);

it.effect(
  "settles receipt-backed native effects and keeps ambiguous sends outside the claim queue",
  () =>
    Effect.gen(function* () {
      const outbox = yield* ExecutionOutbox;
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
      const refused = effect("effect:rejected");
      const retried = effect("effect:retry");
      yield* outbox.enqueue([acknowledged, ambiguous, refused, retried]);
      for (const next of [acknowledged, refused, retried, ambiguous]) {
        assert.equal(
          Option.getOrUndefined(yield* outbox.claimNext({ workerId: "lost" }))?.id,
          next.id,
        );
      }
      assert.isFalse(
        yield* outbox.retry({
          effectId: retried.id,
          workerId: "lost",
          error: "lost response",
          delayMs: 0,
        }),
      );
      // A pre-upgrade retry row must also be reconciled after restart.
      yield* sql`UPDATE exodus_effect_outbox SET status = 'pending', lease_owner = NULL
        WHERE effect_id = ${retried.id}`;
      const at = "2026-11-26T00:00:00.000Z";
      const recordReceipt = Effect.fnUntraced(function* (
        effect: typeof acknowledged,
        status: "accepted" | "rejected",
        error: string | null,
      ) {
        yield* sql`
        INSERT INTO exodus_command_receipts (
          command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type, error
        ) VALUES (${nativeCommandReferences(effect)[0]!.commandId}, 'thread', ${effect.threadId},
          ${at}, 0, ${status}, 'runtime-request.respond', ${error})
        `;
      });
      yield* recordReceipt(acknowledged, "accepted", null);
      yield* recordReceipt(refused, "rejected", "Request was not pending.");
      assert.deepEqual(yield* outbox.reconcileAfterProcessLoss, { requeued: 0, cancelled: 2 });
      assert.equal(Option.getOrUndefined(yield* outbox.get(acknowledged.id))?.status, "succeeded");
      assert.include(Option.getOrUndefined(yield* outbox.get(refused.id)), {
        status: "failed",
        outcomeCode: "denied",
        lastError: "Native command was rejected. Request was not pending.",
        leaseOwner: null,
      });
      for (const held of [ambiguous, retried]) {
        assert.include(Option.getOrUndefined(yield* outbox.get(held.id)), {
          status: "cancelled",
          lastError: unknownNativeEffectReason,
          leaseOwner: null,
        });
      }
      assert.isTrue(Option.isNone(yield* outbox.claimNext({ workerId: "restarted" })));
      assert.deepEqual(yield* outbox.reconcileAfterProcessLoss, { requeued: 0, cancelled: 0 });
      yield* recordReceipt(ambiguous, "accepted", null);
      assert.deepEqual(yield* outbox.reconcileAfterProcessLoss, { requeued: 0, cancelled: 0 });
      assert.include(Option.getOrUndefined(yield* outbox.get(ambiguous.id)), {
        status: "succeeded",
        lastError: null,
      });
      assert.equal(
        Option.getOrUndefined(yield* outbox.get(retried.id))?.outcomeCode,
        "unknown_native_effect",
      );
    }).pipe(
      Effect.provide(layer.pipe(Layer.provideMerge(Sqlite.layerMemory))),
      withScheduleTestClock,
    ),
);

const layerDatabase = Sqlite.layerMemory;
const layerEffectOutboxProvided = EffectOutbox.layer.pipe(Layer.provideMerge(layerDatabase));
const layerIsolatedOutbox = Layer.fresh(EffectOutbox.layer.pipe(Layer.provideMerge(layerDatabase)));

it.layer(layerEffectOutboxProvided)("EffectOutbox process and claim behavior", (it) => {
  it.effect("interrupts a running process-bound effect when it is cancelled", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.ExecutionOutbox;
      const commandId = CommandId.make("command:foundation-cancel-running-effect");
      const threadId = ThreadId.make("thread:foundation-cancel-running-effect");
      const effectId = "effect:foundation-cancel-running-effect";
      const started = yield* Deferred.make<void>();
      const interrupted = yield* Deferred.make<void>();
      yield* outbox.enqueue([
        {
          id: effectId,
          commandId,
          threadId,
          request: {
            type: "provider-turn.start",
            runId: RunId.make("run:foundation-cancel-running-effect"),
          },
        },
      ]);

      const layerExecutor = Layer.succeed(
        EffectWorker.OrchestrationEffectExecutorV2,
        EffectWorker.OrchestrationEffectExecutorV2.of({
          execute: () =>
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Deferred.succeed(interrupted, undefined).pipe(Effect.ignore),
              ),
            ),
        }),
      );
      const layerWorker = EffectWorker.layerWithOptions({
        workerId: "cancellation-worker",
      }).pipe(
        Layer.provide(
          Layer.merge(Layer.succeed(EffectOutbox.ExecutionOutbox, outbox), layerExecutor),
        ),
      );

      yield* Effect.gen(function* () {
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const workerFiber = yield* worker.runOnce().pipe(Effect.forkChild);
        yield* Deferred.await(started);
        const cancelledEffectIds = yield* outbox.cancelUnsettled({
          threadId,
          effectTypes: ["provider-turn.start"],
          reason: "The owning run was interrupted.",
        });
        assert.deepEqual(cancelledEffectIds, [effectId]);
        yield* outbox.signalCancellations(cancelledEffectIds);
        assert.isTrue(yield* Fiber.join(workerFiber));
        yield* Deferred.await(interrupted);
      }).pipe(Effect.provide(layerWorker));

      const cancelled = yield* outbox.get(effectId);
      assert.isTrue(Option.isSome(cancelled));
      if (Option.isSome(cancelled)) assert.equal(cancelled.value.status, "cancelled");
    }),
  );

  it.effect("does not resolve awaitSettled waiters until the cancel is signalled", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.ExecutionOutbox;
      const commandId = CommandId.make("command:foundation-settle-on-cancel");
      const threadId = ThreadId.make("thread:foundation-settle-on-cancel");
      const effectId = "effect:foundation-settle-on-cancel";
      yield* outbox.enqueue([
        {
          id: effectId,
          commandId,
          threadId,
          request: {
            type: "provider-turn.start",
            runId: RunId.make("run:foundation-settle-on-cancel"),
          },
        },
      ]);

      const waiterRegistered = yield* Deferred.make<void>();
      const waiterFiber = yield* Deferred.succeed(waiterRegistered, undefined).pipe(
        Effect.andThen(outbox.awaitSettled(effectId)),
        Effect.forkChild,
      );
      yield* Deferred.await(waiterRegistered);

      // Padding enqueues keep the waiter running so its row read lands before
      // the cancel: registration is synchronous and the read dispatches first.
      // A stronger milestone would need a test-only seam in the service, which
      // the codebase avoids.
      const paddingCommandId = CommandId.make("command:foundation-settle-on-cancel:padding");
      yield* Effect.forEach(
        Array.from({ length: 100 }, (_, index) => index),
        (index) =>
          outbox.enqueue([
            {
              id: `effect:foundation-settle-on-cancel:padding-${index}`,
              commandId: paddingCommandId,
              threadId: ThreadId.make("thread:foundation-settle-on-cancel:padding"),
              request: { type: "terminal.cleanup" as const },
            },
          ]),
        { discard: true },
      );

      const cancelledEffectIds = yield* outbox.cancelUnsettled({
        threadId,
        effectTypes: ["provider-turn.start"],
        reason: "Test settle on cancel.",
      });
      assert.deepEqual(cancelledEffectIds, [effectId]);
      // The cancel runs inside the commit transaction; waiters resolve only via
      // the post-commit signalCancellations, never from the cancel itself.
      yield* Effect.yieldNow;
      assert.isUndefined(waiterFiber.pollUnsafe());
      yield* outbox.signalCancellations(cancelledEffectIds);
      yield* Fiber.join(waiterFiber);
    }).pipe(Effect.provide(Layer.fresh(layerEffectOutboxProvided))),
  );

  it.effect("does not start an effect that was cancelled during claim registration", () =>
    Effect.gen(function* () {
      const effectId = "effect:foundation-cancelled-during-claim";
      const threadId = ThreadId.make("thread:foundation-cancelled-during-claim");
      const commandId = CommandId.make("command:foundation-cancelled-during-claim");
      const now = DateTime.formatIso(yield* DateTime.now);
      const claimedEffect = {
        id: effectId,
        commandId,
        threadId,
        request: { type: "terminal.cleanup" as const },
        status: "running" as const,
        attemptCount: 1,
        availableAt: now,
        leaseOwner: "claim-cancellation-worker",
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        lastError: null,
        outcomeCode: null,
      };
      const executionCount = yield* Ref.make(0);
      const layerOutbox = Layer.mock(EffectOutbox.ExecutionOutbox)({
        claimNext: () => Effect.succeedSome(claimedEffect),
        get: () =>
          Effect.succeedSome({
            ...claimedEffect,
            status: "cancelled" as const,
            leaseOwner: null,
            completedAt: now,
          }),
        clearCancellation: () => Effect.void,
        awaitCancellation: () => Effect.never,
      });
      const layerExecutor = Layer.succeed(
        EffectWorker.OrchestrationEffectExecutorV2,
        EffectWorker.OrchestrationEffectExecutorV2.of({
          execute: () => Ref.update(executionCount, (count) => count + 1),
        }),
      );
      const layerWorker = EffectWorker.layerWithOptions({
        workerId: "claim-cancellation-worker",
      }).pipe(Layer.provide(Layer.merge(layerOutbox, layerExecutor)));

      assert.isTrue(
        yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
          Effect.flatMap((worker) => worker.runOnce()),
          Effect.provide(layerWorker),
        ),
      );
      assert.equal(yield* Ref.get(executionCount), 0);
    }),
  );

  it.effect("allows only one worker to claim an available effect", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.ExecutionOutbox;
      const commandId = CommandId.make("command:foundation-exclusive-claim");
      yield* outbox.enqueue([
        {
          id: "effect:foundation-exclusive-claim",
          commandId,
          threadId: ThreadId.make("thread:foundation-exclusive-claim"),
          request: {
            type: "provider-turn.start",
            runId: RunId.make("run:foundation-exclusive-claim"),
          },
        },
      ]);

      const claims = yield* Effect.all(
        [outbox.claimNext({ workerId: "worker-a" }), outbox.claimNext({ workerId: "worker-b" })],
        { concurrency: "unbounded" },
      );
      assert.equal(claims.filter(Option.isSome).length, 1);
      assert.equal(claims.filter(Option.isNone).length, 1);
      const claimedByA = claims[0];
      const claimedByB = claims[1];
      if (Option.isSome(claimedByA)) {
        yield* outbox.succeed({ effectId: claimedByA.value.id, workerId: "worker-a" });
      }
      if (Option.isSome(claimedByB)) {
        yield* outbox.succeed({ effectId: claimedByB.value.id, workerId: "worker-b" });
      }
    }),
  );

  it.effect("wakes a settle waiter when its effect finishes", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.ExecutionOutbox;
      const effectId = "effect:foundation-await-settled";
      yield* outbox.enqueue([
        {
          id: effectId,
          commandId: CommandId.make("command:foundation-await-settled"),
          threadId: ThreadId.make("thread:foundation-await-settled"),
          request: {
            type: "provider-runtime.continue",
            sourceRunId: RunId.make("run:foundation-await-settled"),
          },
        },
      ]);
      const waiter = yield* outbox.awaitSettled(effectId).pipe(Effect.forkChild);
      const claimed = yield* outbox.claimNext({
        workerId: "settle-worker",
      });
      assert.isTrue(Option.isSome(claimed));
      yield* Effect.yieldNow;
      assert.isUndefined(waiter.pollUnsafe());

      yield* outbox.succeed({ effectId, workerId: "settle-worker" });
      yield* Fiber.join(waiter);
      yield* outbox.awaitSettled(effectId);
    }),
  );

  it.effect("runs title generation beside critical work while serializing each lane", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.ExecutionOutbox;
      const commandId = CommandId.make("command:foundation-title-effect-lane");
      const threadId = ThreadId.make("thread:foundation-title-effect-lane");
      const titleEffectId = "effect:foundation-title-effect-lane:a-title";
      const providerEffectId = "effect:foundation-title-effect-lane:b-provider";
      const nextTitleEffectId = "effect:foundation-title-effect-lane:c-title";
      const nextCriticalEffectId = "effect:foundation-title-effect-lane:d-critical";
      yield* outbox.enqueue([
        {
          id: titleEffectId,
          commandId,
          threadId,
          request: {
            type: "thread-title.generate",
            kind: {
              type: "initial",
              messageId: MessageId.make("message:foundation-title-effect-lane"),
            },
          },
        },
        {
          id: providerEffectId,
          commandId,
          threadId,
          request: {
            type: "provider-turn.start",
            runId: RunId.make("run:foundation-title-effect-lane"),
          },
        },
        {
          id: nextTitleEffectId,
          commandId,
          threadId,
          request: { type: "thread-title.generate", kind: { type: "regenerate" } },
        },
        {
          id: nextCriticalEffectId,
          commandId,
          threadId,
          request: { type: "terminal.cleanup" },
        },
      ]);

      const title = yield* outbox.claimNext({
        workerId: "title-lane-worker",
      });
      assert.isTrue(Option.isSome(title));
      if (Option.isNone(title)) return;
      assert.equal(title.value.id, titleEffectId);

      const provider = yield* outbox.claimNext({
        workerId: "critical-lane-worker",
      });
      assert.isTrue(Option.isSome(provider));
      if (Option.isNone(provider)) return;
      assert.equal(provider.value.id, providerEffectId);

      assert.isTrue(
        Option.isNone(
          yield* outbox.claimNext({
            workerId: "blocked-lanes-worker",
          }),
        ),
      );

      yield* outbox.succeed({
        effectId: provider.value.id,
        workerId: "critical-lane-worker",
      });
      const nextCritical = yield* outbox.claimNext({
        workerId: "critical-lane-worker",
      });
      assert.isTrue(Option.isSome(nextCritical));
      if (Option.isNone(nextCritical)) return;
      assert.equal(nextCritical.value.id, nextCriticalEffectId);
      yield* outbox.succeed({
        effectId: nextCritical.value.id,
        workerId: "critical-lane-worker",
      });

      yield* outbox.succeed({
        effectId: title.value.id,
        workerId: "title-lane-worker",
      });
      const nextTitle = yield* outbox.claimNext({
        workerId: "title-lane-worker",
      });
      assert.isTrue(Option.isSome(nextTitle));
      if (Option.isSome(nextTitle)) {
        assert.equal(nextTitle.value.id, nextTitleEffectId);
        yield* outbox.succeed({
          effectId: nextTitle.value.id,
          workerId: "title-lane-worker",
        });
      }
    }),
  );

  it.effect("ignores deadlines blocked by a running effect on the same thread", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.ExecutionOutbox;
      const now = yield* DateTime.now;
      const future = DateTime.add(now, { seconds: 10 });
      const commandId = CommandId.make("command:foundation-next-claimable");
      const blockedThreadId = ThreadId.make("thread:foundation-next-claimable:blocked");
      yield* outbox.enqueue([
        {
          id: "effect:foundation-next-claimable:a1",
          commandId,
          threadId: blockedThreadId,
          request: { type: "terminal.cleanup" },
        },
        {
          id: "effect:foundation-next-claimable:a2",
          commandId,
          threadId: blockedThreadId,
          request: { type: "terminal.cleanup" },
        },
        {
          id: "effect:foundation-next-claimable:b1",
          commandId,
          threadId: ThreadId.make("thread:foundation-next-claimable:future"),
          request: { type: "terminal.cleanup" },
          availableAt: future,
        },
      ]);

      const claimed = yield* outbox.claimNext({
        workerId: "next-claimable-worker",
      });
      assert.isTrue(Option.isSome(claimed));
      if (Option.isNone(claimed)) return;
      assert.equal(claimed.value.id, "effect:foundation-next-claimable:a1");

      const whileBlocked = yield* outbox.nextClaimableAt();
      assert.isTrue(Option.isSome(whileBlocked));
      if (Option.isSome(whileBlocked)) {
        assert.equal(DateTime.toEpochMillis(whileBlocked.value), DateTime.toEpochMillis(future));
      }

      yield* outbox.succeed({
        effectId: claimed.value.id,
        workerId: "next-claimable-worker",
      });
      const afterCompletion = yield* outbox.nextClaimableAt();
      assert.isTrue(Option.isSome(afterCompletion));
      if (Option.isSome(afterCompletion)) {
        assert.isAtMost(DateTime.toEpochMillis(afterCompletion.value), DateTime.toEpochMillis(now));
      }

      const unblocked = yield* outbox.claimNext({
        workerId: "next-claimable-worker",
      });
      assert.isTrue(Option.isSome(unblocked));
      if (Option.isSome(unblocked)) {
        assert.equal(unblocked.value.id, "effect:foundation-next-claimable:a2");
        yield* outbox.succeed({
          effectId: unblocked.value.id,
          workerId: "next-claimable-worker",
        });
      }
      yield* outbox.cancelUnsettled({
        threadId: ThreadId.make("thread:foundation-next-claimable:future"),
        effectTypes: ["terminal.cleanup"],
        reason: "Test cleanup.",
      });
    }),
  );

  it.effect("prunes settled effects past retention in batches and keeps the rest", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.ExecutionOutbox;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const insert = (
        prefix: string,
        count: number,
        status: EffectOutbox.ExecutionEffectStatus,
        completedAgo: Duration.Duration | null,
      ) => {
        const completedAt =
          completedAgo === null
            ? null
            : DateTime.formatIso(DateTime.subtractDuration(now, completedAgo));
        const createdAt = DateTime.formatIso(now);
        return sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count})
          INSERT INTO exodus_effect_outbox (
            effect_id, command_id, thread_id, effect_type, payload_json, status,
            available_at, created_at, updated_at, completed_at, outcome_code
          )
          SELECT ${prefix} || i, 'command:prune', 'thread:prune', 'terminal.cleanup',
            '{"type":"terminal.cleanup"}', ${status}, ${createdAt}, ${createdAt}, ${createdAt},
            ${completedAt}, ${status === "pending" || status === "running" ? null : status}
          FROM n
        `;
      };
      const old = Duration.sum(EffectOutbox.SETTLED_EFFECT_RETENTION, Duration.minutes(1));
      const recent = Duration.subtract(EffectOutbox.SETTLED_EFFECT_RETENTION, Duration.minutes(1));
      yield* insert("succeeded-old:", 1_201, "succeeded", old);
      yield* insert("cancelled-old:", 2, "cancelled", old);
      yield* insert("succeeded-recent:", 1, "succeeded", recent);
      yield* insert("failed-old:", 1, "failed", old);
      yield* insert("pending:", 1, "pending", null);
      yield* insert("running:", 1, "running", null);

      assert.equal(yield* outbox.pruneSettled, 1_203);

      const remaining = yield* sql<{ readonly effect_id: string }>`
        SELECT effect_id FROM exodus_effect_outbox ORDER BY effect_id
      `;
      assert.deepEqual(
        remaining.map((row) => row.effect_id),
        ["failed-old:1", "pending:1", "running:1", "succeeded-recent:1"],
      );
      assert.equal(yield* outbox.pruneSettled, 0);
    }).pipe(
      Effect.provide(layerIsolatedOutbox),
      // This test is the sole sweeper; the startup sweep would share the row count.
      Effect.provideService(ServerActivation, Effect.never),
    ),
  );

  it.effect.each([
    { type: "future-effect.kind" },
    {
      type: "provider-turn.interrupt",
      providerSessionId: "session",
      providerThreadId: "provider-thread",
      providerTurnId: "turn",
      subagent: { id: "child", nativeTaskId: "target" },
    },
  ])(
    "fails an unsupported $type payload without executing a broader action and claims the next effect",
    (request) =>
      Effect.gen(function* () {
        const outbox = yield* EffectOutbox.ExecutionOutbox;
        const sql = yield* SqlClient.SqlClient;
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const workerId = "undecodable-worker";
        const commandId = CommandId.make("command:foundation-undecodable");
        const threadId = ThreadId.make("thread:foundation-undecodable");
        yield* sql`
        INSERT INTO exodus_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status,
          available_at, created_at, updated_at
        )
        VALUES (
          'effect:foundation-undecodable:a', ${commandId}, ${threadId}, ${request.type},
          ${JSON.stringify(request)}, 'pending', ${nowIso}, ${nowIso}, ${nowIso}
        )
      `;
        yield* outbox.enqueue([
          {
            id: "effect:foundation-undecodable:b",
            commandId,
            threadId,
            request: {
              type: "provider-turn.start",
              runId: RunId.make("run:foundation-undecodable"),
            },
          },
        ]);

        const claimed = yield* Effect.exit(outbox.claimNext({ workerId }));

        const rows = yield* sql<{
          readonly effect_id: string;
          readonly status: string;
          readonly outcome_code: string | null;
          readonly lease_owner: string | null;
          readonly last_error: string | null;
        }>`
        SELECT effect_id, status, outcome_code, lease_owner, last_error
        FROM exodus_effect_outbox
        ORDER BY effect_id
      `;
        assert.deepEqual(rows, [
          {
            effect_id: "effect:foundation-undecodable:a",
            status: "failed",
            outcome_code: "unreadable",
            lease_owner: null,
            last_error: `This server build cannot decode the ${request.type} effect.`,
          },
          {
            effect_id: "effect:foundation-undecodable:b",
            status: "running",
            outcome_code: null,
            lease_owner: workerId,
            last_error: null,
          },
        ]);
        assert.equal(
          Exit.isSuccess(claimed) ? Option.getOrUndefined(claimed.value)?.id : undefined,
          "effect:foundation-undecodable:b",
        );
      }).pipe(Effect.provide(layerIsolatedOutbox)),
  );

  it.effect.each(["queued", "waiting"])(
    "keeps a %s continuation's crash budget past outbox retention",
    (status) =>
      Effect.gen(function* () {
        const outbox = yield* EffectOutbox.ExecutionOutbox;
        const sql = yield* SqlClient.SqlClient;
        const now = yield* DateTime.now;
        const old = DateTime.formatIso(DateTime.subtractDuration(now, Duration.days(8)));
        const timestamp = DateTime.formatIso(now);
        yield* sql`
        INSERT INTO exodus_effect_outbox
          (effect_id, command_id, thread_id, effect_type, payload_json, status, available_at, created_at, updated_at, completed_at, outcome_code)
        VALUES ('effect:retained-recovery', 'command:retained-recovery', 'thread:retained-recovery',
          'provider-runtime.continue', '{"type":"provider-runtime.continue","sourceRunId":"run:retained-source","processLossCount":3}',
          'succeeded', ${old}, ${old}, ${old}, ${old}, 'succeeded')
      `;
        yield* sql`
        INSERT INTO exodus_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES ('run:retained-recovery', 'thread:retained-recovery', 1, 'codex', ${status}, ${timestamp},
          '{"restartContinuationOfRunId":"run:retained-source"}')
      `;
        assert.equal(yield* outbox.pruneSettled, 0);
        yield* sql`UPDATE exodus_runs SET status = 'completed' WHERE run_id = 'run:retained-recovery'`;
        assert.equal(yield* outbox.pruneSettled, 1);
      }).pipe(
        Effect.provide(layerIsolatedOutbox),
        // The test asserts its own delete count; do not race the startup sweep.
        Effect.provideService(ServerActivation, Effect.never),
      ),
  );

  it.effect("wakes claimers when cancellation unblocks same-thread work", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.ExecutionOutbox;
      const commandId = CommandId.make("command:foundation-cancellation-wakeup");
      const threadId = ThreadId.make("thread:foundation-cancellation-wakeup");
      yield* outbox.enqueue([
        {
          id: "effect:foundation-cancellation-wakeup:a-running",
          commandId,
          threadId,
          request: {
            type: "provider-turn.start",
            runId: RunId.make("run:foundation-cancellation-wakeup"),
          },
        },
        {
          id: "effect:foundation-cancellation-wakeup:b-pending",
          commandId,
          threadId,
          request: { type: "terminal.cleanup" },
        },
      ]);

      const running = yield* outbox.claimNext({
        workerId: "cancellation-wakeup-worker",
      });
      assert.isTrue(Option.isSome(running));
      if (Option.isNone(running)) return;
      assert.equal(running.value.request.type, "provider-turn.start");

      const cancelledEffectIds = yield* outbox.cancelUnsettled({
        threadId,
        effectTypes: ["provider-turn.start"],
        reason: "Test cancellation wakeup.",
      });
      yield* outbox.signalCancellations(cancelledEffectIds);

      const wake = yield* outbox.awaitAvailable.pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      assert.isDefined(wake.pollUnsafe());

      const unblocked = yield* outbox.claimNext({
        workerId: "cancellation-wakeup-worker",
      });
      assert.isTrue(Option.isSome(unblocked));
      if (Option.isSome(unblocked)) {
        assert.equal(unblocked.value.request.type, "terminal.cleanup");
        yield* outbox.succeed({
          effectId: unblocked.value.id,
          workerId: "cancellation-wakeup-worker",
        });
      }
    }).pipe(Effect.provide(Layer.fresh(layerEffectOutboxProvided))),
  );

  it.effect("keeps later thread effects behind an earlier effect waiting to retry", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.ExecutionOutbox;
      const workerId = "retry-order-worker";
      const commandId = CommandId.make("command:foundation-retry-order");
      const threadId = ThreadId.make("thread:foundation-retry-order");
      yield* outbox.enqueue([
        {
          id: "effect:foundation-retry-order:z-rollback",
          commandId,
          threadId,
          request: {
            type: "provider-thread.rollback",
            providerThreadId: ProviderThreadId.make("provider-thread:foundation-retry-order"),
            checkpointId: CheckpointId.make("checkpoint:foundation-retry-order"),
            scopeId: CheckpointScopeId.make("scope:foundation-retry-order"),
          },
        },
      ]);
      const rollback = yield* outbox.claimNext({ workerId });
      assert.isTrue(Option.isSome(rollback));
      if (Option.isNone(rollback)) return;
      yield* outbox.retry({
        effectId: rollback.value.id,
        workerId,
        error: "rollback failed once",
        delayMs: 60_000,
      });

      yield* outbox.enqueue([
        {
          id: "effect:foundation-retry-order:a-start",
          commandId: CommandId.make("command:foundation-retry-order:start"),
          threadId,
          request: { type: "provider-turn.start", runId: RunId.make("run:foundation-retry-order") },
        },
        {
          id: "effect:foundation-retry-order:b-title",
          commandId: CommandId.make("command:foundation-retry-order:title"),
          threadId,
          request: { type: "thread-title.generate", kind: { type: "regenerate" } },
        },
      ]);
      const title = yield* outbox.claimNext({ workerId });
      assert.equal(Option.getOrUndefined(title)?.id, "effect:foundation-retry-order:b-title");
      const blocked = yield* outbox.claimNext({ workerId });
      assert.isTrue(Option.isNone(blocked));
      const nextClaimable = yield* outbox.nextClaimableAt();
      assert.isTrue(Option.isSome(nextClaimable));
      if (Option.isSome(nextClaimable)) {
        assert.equal(
          DateTime.formatIso(nextClaimable.value),
          (yield* outbox.get(rollback.value.id)).pipe(Option.getOrThrow).availableAt,
        );
      }

      yield* outbox.cancelUnsettled({
        threadId,
        effectTypes: ["provider-thread.rollback"],
        reason: "Test cleanup.",
      });
      const unblocked = yield* outbox.claimNext({ workerId });
      assert.equal(Option.getOrUndefined(unblocked)?.id, "effect:foundation-retry-order:a-start");
      yield* outbox.succeed({ effectId: "effect:foundation-retry-order:a-start", workerId });
      yield* outbox.succeed({ effectId: "effect:foundation-retry-order:b-title", workerId });
    }).pipe(Effect.provide(Layer.fresh(layerEffectOutboxProvided))),
  );

  it.effect("runs distinct threads concurrently while serializing effects within a thread", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.ExecutionOutbox;
      const commandId = CommandId.make("command:foundation-concurrent-effects");
      const threadA = ThreadId.make("thread:foundation-concurrent-effects:a");
      const threadB = ThreadId.make("thread:foundation-concurrent-effects:b");
      const effectA1 = "effect:foundation-concurrent-effects:a1";
      const effectA2 = "effect:foundation-concurrent-effects:a2";
      const effectB1 = "effect:foundation-concurrent-effects:b1";
      const startedA1 = yield* Deferred.make<void>();
      const startedA2 = yield* Deferred.make<void>();
      const startedB1 = yield* Deferred.make<void>();
      const releaseA1 = yield* Deferred.make<void>();
      const releaseA2 = yield* Deferred.make<void>();
      const releaseB1 = yield* Deferred.make<void>();
      const settled = yield* Deferred.make<void>();
      const completed = yield* Ref.make(0);
      const gates = new Map([
        [effectA1, { started: startedA1, release: releaseA1 }],
        [effectA2, { started: startedA2, release: releaseA2 }],
        [effectB1, { started: startedB1, release: releaseB1 }],
      ]);
      const layerExecutor = Layer.succeed(
        EffectWorker.OrchestrationEffectExecutorV2,
        EffectWorker.OrchestrationEffectExecutorV2.of({
          execute: (effect) => {
            const gate = gates.get(effect.id);
            if (gate === undefined) return Effect.die(`Missing gate for ${effect.id}`);
            return Deferred.succeed(gate.started, undefined).pipe(
              Effect.andThen(Deferred.await(gate.release)),
            );
          },
        }),
      );
      const layerWorker = EffectWorker.layerWithOptions({
        workerId: "concurrency-worker",
      }).pipe(
        Layer.provide(
          Layer.merge(
            Layer.succeed(EffectOutbox.ExecutionOutbox, {
              ...outbox,
              succeed: (input) =>
                outbox
                  .succeed(input)
                  .pipe(
                    Effect.tap(() =>
                      Ref.updateAndGet(completed, (count) => count + 1).pipe(
                        Effect.flatMap((count) =>
                          count === 3 ? Deferred.succeed(settled, undefined) : Effect.void,
                        ),
                      ),
                    ),
                  ),
            }),
            layerExecutor,
          ),
        ),
      );

      yield* Effect.gen(function* () {
        yield* EffectWorker.runDaemonWithOptions({ concurrency: 2 }).pipe(Effect.forkScoped);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* outbox.enqueue([
          {
            id: effectA1,
            commandId,
            threadId: threadA,
            request: {
              type: "provider-turn.start",
              runId: RunId.make("run:foundation-concurrent-effects:a1"),
            },
          },
          {
            id: effectA2,
            commandId,
            threadId: threadA,
            request: {
              type: "provider-turn.start",
              runId: RunId.make("run:foundation-concurrent-effects:a2"),
            },
          },
          {
            id: effectB1,
            commandId,
            threadId: threadB,
            request: {
              type: "provider-turn.start",
              runId: RunId.make("run:foundation-concurrent-effects:b1"),
            },
          },
        ]);
        yield* outbox.notifyAvailable(3);

        yield* Effect.all([Deferred.await(startedA1), Deferred.await(startedB1)]);
        assert.isFalse(yield* Deferred.isDone(startedA2));

        yield* Deferred.succeed(releaseA1, undefined);
        yield* Deferred.succeed(releaseB1, undefined);
        yield* Deferred.await(startedA2);
        yield* Deferred.succeed(releaseA2, undefined);
        yield* Deferred.await(settled);
        assert.isTrue(
          (yield* outbox.listByCommandId(commandId)).every(
            (effect) => effect.status === "succeeded",
          ),
        );
      }).pipe(Effect.provide(layerWorker), Effect.scoped);
    }),
  );

  it.effect("starts a provider turn while slow title generations are running", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.ExecutionOutbox;
      const commandId = CommandId.make("command:foundation-title-starvation");
      const titleThreads = ["a", "b", "c"].map((suffix) =>
        ThreadId.make(`thread:foundation-title-starvation:${suffix}`),
      );
      const turnStarted = yield* Deferred.make<void>();
      const releaseTitles = yield* Deferred.make<void>();
      const layerWorker = EffectWorker.layerWithOptions({
        workerId: "title-starvation-worker",
      }).pipe(
        Layer.provide(
          Layer.merge(
            Layer.succeed(EffectOutbox.ExecutionOutbox, outbox),
            Layer.succeed(
              EffectWorker.OrchestrationEffectExecutorV2,
              EffectWorker.OrchestrationEffectExecutorV2.of({
                execute: (effect) =>
                  effect.request.type === "thread-title.generate"
                    ? Deferred.await(releaseTitles)
                    : Deferred.succeed(turnStarted, undefined).pipe(Effect.asVoid),
              }),
            ),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        yield* EffectWorker.runDaemonWithOptions({ concurrency: 2 }).pipe(Effect.forkScoped);
        yield* Effect.yieldNow;
        yield* outbox.enqueue([
          ...titleThreads.map((threadId, index) => ({
            id: `effect:foundation-title-starvation:${index}-title`,
            commandId,
            threadId,
            request: {
              type: "thread-title.generate" as const,
              kind: { type: "regenerate" as const },
            },
          })),
          {
            id: "effect:foundation-title-starvation:turn-start",
            commandId,
            threadId: titleThreads[0]!,
            request: {
              type: "provider-turn.start",
              runId: RunId.make("run:foundation-title-starvation"),
            },
          },
        ]);
        yield* outbox.notifyAvailable(titleThreads.length + 1);

        const started = yield* Deferred.await(turnStarted).pipe(
          Effect.timeoutOption(Duration.seconds(1)),
          Effect.forkScoped,
        );
        yield* TestClock.adjust(Duration.seconds(1));
        assert.isTrue(
          Option.isSome(yield* Fiber.join(started)),
          "provider-turn.start was never claimed: thread title generations occupied every effect worker",
        );
        assert.isFalse(yield* Deferred.isDone(releaseTitles));

        yield* Deferred.succeed(releaseTitles, undefined);
        yield* Effect.forEach(titleThreads, (_, index) =>
          outbox.awaitSettled(`effect:foundation-title-starvation:${index}-title`),
        );
      }).pipe(Effect.provide(layerWorker), Effect.scoped);
    }),
  );

  it.effect("holds pending titles at the running-title cap without waking idle workers", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.ExecutionOutbox;
      const cap = { maxRunningTitleGenerations: 1 };
      const title = (name: string) => ({
        id: `effect:foundation-title-cap:${name}`,
        commandId: CommandId.make(`command:foundation-title-cap:${name}`),
        threadId: ThreadId.make(`thread:foundation-title-cap:${name}`),
        request: { type: "thread-title.generate" as const, kind: { type: "regenerate" as const } },
      });
      yield* outbox.enqueue([title("first"), title("second")]);
      const first = yield* outbox.claimNext({ workerId: "title-cap-worker", ...cap });
      assert.strictEqual(Option.getOrUndefined(first)?.id, title("first").id);

      assert.isTrue(
        Option.isNone(yield* outbox.claimNext({ workerId: "title-cap-worker", ...cap })),
      );
      assert.isTrue(
        Option.isNone(yield* outbox.nextClaimableAt(cap)),
        "a capped title must not report a past deadline, or idle workers re-poll every 25 ms",
      );
      assert.isTrue(Option.isSome(yield* outbox.nextClaimableAt()));

      yield* outbox.succeed({ effectId: title("first").id, workerId: "title-cap-worker" });
      const second = yield* outbox.claimNext({ workerId: "title-cap-worker", ...cap });
      assert.strictEqual(Option.getOrUndefined(second)?.id, title("second").id);
      yield* outbox.succeed({ effectId: title("second").id, workerId: "title-cap-worker" });
    }),
  );

  it.effect("does not reclaim a running effect after its process-local lease expires", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.ExecutionOutbox;
      const sql = yield* SqlClient.SqlClient;
      const commandId = CommandId.make("command:foundation-no-live-reclaim");
      const threadId = ThreadId.make("thread:foundation-no-live-reclaim");
      const firstEffectId = "effect:foundation-no-live-reclaim:first";
      const secondEffectId = "effect:foundation-no-live-reclaim:second";
      const firstStarted = yield* Deferred.make<void>();
      const releaseFirst = yield* Deferred.make<void>();
      const executions = yield* Ref.make<ReadonlyArray<string>>([]);
      yield* outbox.enqueue([
        {
          id: firstEffectId,
          commandId,
          threadId,
          request: { type: "terminal.cleanup" },
        },
        {
          id: secondEffectId,
          commandId,
          threadId,
          request: { type: "terminal.cleanup" },
        },
      ]);

      const layerExecutor = Layer.succeed(
        EffectWorker.OrchestrationEffectExecutorV2,
        EffectWorker.OrchestrationEffectExecutorV2.of({
          execute: (effect) =>
            Ref.update(executions, (current) => [...current, effect.id]).pipe(
              Effect.andThen(
                effect.id === firstEffectId
                  ? Deferred.succeed(firstStarted, undefined).pipe(
                      Effect.andThen(Deferred.await(releaseFirst)),
                    )
                  : Effect.void,
              ),
            ),
        }),
      );
      const layerWorker = EffectWorker.layerWithOptions({
        workerId: "no-live-reclaim-worker",
      }).pipe(
        Layer.provide(
          Layer.merge(Layer.succeed(EffectOutbox.ExecutionOutbox, outbox), layerExecutor),
        ),
      );

      yield* Effect.gen(function* () {
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const firstFiber = yield* worker.runOnce().pipe(Effect.forkChild);
        yield* Deferred.await(firstStarted);
        yield* sql`
          UPDATE exodus_effect_outbox
          SET lease_expires_at = '1970-01-01T00:00:00.000Z'
          WHERE effect_id = ${firstEffectId}
        `;

        assert.isFalse(yield* worker.runOnce());
        assert.deepEqual(yield* Ref.get(executions), [firstEffectId]);

        yield* Deferred.succeed(releaseFirst, undefined);
        assert.isTrue(yield* Fiber.join(firstFiber));
        assert.isTrue(yield* worker.runOnce());
        assert.deepEqual(yield* Ref.get(executions), [firstEffectId, secondEffectId]);
      }).pipe(Effect.provide(layerWorker));
    }),
  );

  it.effect.each([{ replayed: false }, { replayed: true }] as const)(
    "starts later thread work behind a delegated-task stop that never returns (replayed: $replayed)",
    ({ replayed }) =>
      Effect.gen(function* () {
        const outbox = yield* EffectOutbox.ExecutionOutbox;
        const key = `foundation-hung-delegated-stop:${replayed}`;
        const threadId = ThreadId.make(`thread:${key}`);
        const stopEffectId = `effect:${key}:stop`;
        const stopStarted = yield* Deferred.make<void>();
        const turnStarted = yield* Deferred.make<void>();
        yield* outbox.enqueue([
          {
            id: stopEffectId,
            commandId: CommandId.make(`command:${key}:stop`),
            threadId,
            request: { type: "delegated-tasks.stop" },
          },
        ]);
        if (replayed) {
          assert.isTrue(Option.isSome(yield* outbox.claimNext({ workerId: "crashed-worker" })));
          assert.equal((yield* outbox.reconcileAfterProcessLoss).requeued, 1);
        }

        const layerExecutor = Layer.succeed(
          EffectWorker.OrchestrationEffectExecutorV2,
          EffectWorker.OrchestrationEffectExecutorV2.of({
            execute: (effect) =>
              effect.request.type === "delegated-tasks.stop"
                ? Deferred.succeed(stopStarted, undefined).pipe(Effect.andThen(Effect.never))
                : Deferred.succeed(turnStarted, undefined),
          }),
        );
        const layerWorker = EffectWorker.layerWithOptions({
          workerId: "hung-delegated-stop-worker",
        }).pipe(
          Layer.provide(
            Layer.merge(Layer.succeed(EffectOutbox.ExecutionOutbox, outbox), layerExecutor),
          ),
        );

        yield* Effect.gen(function* () {
          yield* EffectWorker.runDaemonWithOptions({ concurrency: 2 }).pipe(Effect.forkScoped);
          yield* Deferred.await(stopStarted);
          yield* outbox.enqueue([
            {
              id: `effect:${key}:turn`,
              commandId: CommandId.make(`command:${key}:turn`),
              threadId,
              request: { type: "provider-turn.start", runId: RunId.make(`run:${key}`) },
            },
          ]);
          yield* outbox.notifyAvailable();

          const turn = yield* Deferred.await(turnStarted).pipe(
            Effect.timeoutOption("1 hour"),
            Effect.forkChild,
          );
          yield* TestClock.adjust("1 hour");
          assert.isTrue(
            Option.isSome(yield* Fiber.join(turn)),
            "provider-turn.start never ran behind the hung delegated-tasks.stop",
          );
          const stop = yield* outbox.get(stopEffectId);
          assert.isTrue(Option.isSome(stop));
          if (Option.isSome(stop)) {
            assert.equal(stop.value.status, "failed");
            assert.include(stop.value.lastError ?? "", "Timed out");
          }
        }).pipe(
          Effect.provide(layerWorker),
          Effect.scoped,
          Effect.ensuring(
            outbox
              .cancelUnsettled({
                threadId,
                effectTypes: ["delegated-tasks.stop", "provider-turn.start"],
                reason: "fixture complete",
              })
              .pipe(Effect.orDie),
          ),
        );
      }),
  );

  it.effect(
    "starts another thread's turn while every worker holds a start that never returns",
    () =>
      Effect.gen(function* () {
        const outbox = yield* EffectOutbox.ExecutionOutbox;
        const key = "foundation-hung-provider-starts";
        const wedgedThreadIds = [0, 1].map((index) =>
          ThreadId.make(`thread:${key}:wedged:${index}`),
        );
        const otherThreadId = ThreadId.make(`thread:${key}:other`);
        const wedgedStarted = yield* Deferred.make<void>();
        const otherStarted = yield* Deferred.make<void>();
        const wedgedCount = yield* Ref.make(0);
        yield* outbox.enqueue(
          wedgedThreadIds.map((threadId, index) => ({
            id: `effect:${key}:wedged:${index}`,
            commandId: CommandId.make(`command:${key}:wedged:${index}`),
            threadId,
            request: {
              type: "provider-turn.start",
              runId: RunId.make(`run:${key}:wedged:${index}`),
            },
          })),
        );

        const layerExecutor = Layer.succeed(
          EffectWorker.OrchestrationEffectExecutorV2,
          EffectWorker.OrchestrationEffectExecutorV2.of({
            execute: (effect) =>
              effect.threadId === otherThreadId
                ? Deferred.succeed(otherStarted, undefined)
                : Ref.updateAndGet(wedgedCount, (count) => count + 1).pipe(
                    Effect.flatMap((count) =>
                      count === wedgedThreadIds.length
                        ? Deferred.succeed(wedgedStarted, undefined)
                        : Effect.void,
                    ),
                    Effect.andThen(Effect.never),
                  ),
          }),
        );
        const layerWorker = EffectWorker.layerWithOptions({
          workerId: "hung-provider-starts-worker",
        }).pipe(
          Layer.provide(
            Layer.merge(Layer.succeed(EffectOutbox.ExecutionOutbox, outbox), layerExecutor),
          ),
        );

        yield* Effect.gen(function* () {
          yield* EffectWorker.runDaemonWithOptions({ concurrency: wedgedThreadIds.length }).pipe(
            Effect.forkScoped,
          );
          yield* Deferred.await(wedgedStarted);
          yield* outbox.enqueue([
            {
              id: `effect:${key}:other`,
              commandId: CommandId.make(`command:${key}:other`),
              threadId: otherThreadId,
              request: { type: "provider-turn.start", runId: RunId.make(`run:${key}:other`) },
            },
          ]);
          yield* outbox.notifyAvailable();

          const other = yield* Deferred.await(otherStarted).pipe(
            Effect.timeoutOption("1 hour"),
            Effect.forkChild,
          );
          yield* TestClock.adjust("1 hour");
          assert.isTrue(
            Option.isSome(yield* Fiber.join(other)),
            "another thread's provider-turn.start never ran behind starts that never return",
          );
        }).pipe(
          Effect.provide(layerWorker),
          Effect.scoped,
          Effect.ensuring(
            Effect.forEach(
              [...wedgedThreadIds, otherThreadId],
              (threadId) =>
                outbox.cancelUnsettled({
                  threadId,
                  effectTypes: ["provider-turn.start"],
                  reason: "fixture complete",
                }),
              { discard: true },
            ).pipe(Effect.orDie),
          ),
        );
      }),
  );

  it.effect("leaves restart continuation pending until normal worker claims are enabled", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.ExecutionOutbox;
      const threadId = ThreadId.make("thread:activation-restart");
      const commandId = CommandId.make("command:activation-restart");
      yield* outbox.enqueue([
        {
          id: "effect:activation-a-restart",
          commandId,
          threadId,
          request: { type: "provider-runtime.continue", sourceRunId: RunId.make("run:activation") },
        },
        {
          id: "effect:activation-b-cleanup",
          commandId,
          threadId,
          request: { type: "terminal.cleanup" },
        },
      ]);
      const cleanup = yield* outbox.claimNext({
        workerId: "recovery",
        excludeRestartContinuations: true,
      });
      assert.isTrue(Option.isSome(cleanup));
      if (Option.isSome(cleanup)) {
        assert.equal(cleanup.value.request.type, "terminal.cleanup");
        yield* outbox.succeed({ effectId: cleanup.value.id, workerId: "recovery" });
      }
      assert.isTrue(
        Option.isNone(
          yield* outbox.claimNext({
            workerId: "recovery",
            excludeRestartContinuations: true,
          }),
        ),
      );
      const pending = yield* outbox.get("effect:activation-a-restart");
      assert.isTrue(Option.isSome(pending));
      if (Option.isSome(pending)) assert.equal(pending.value.status, "pending");
      const resumed = yield* outbox.claimNext({ workerId: "activated" });
      assert.isTrue(Option.isSome(resumed));
      if (Option.isSome(resumed)) {
        assert.equal(resumed.value.request.type, "provider-runtime.continue");
        yield* outbox.succeed({ effectId: resumed.value.id, workerId: "activated" });
      }
    }),
  );

  it.effect.each(["delegated", "corrupt"] as const)(
    "keeps %s continuation in the recovery claim lane",
    (kind) =>
      Effect.gen(function* () {
        const outbox = yield* ExecutionOutbox;
        const sql = yield* SqlClient.SqlClient;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make(`thread:completion-lane:${kind}`);
        const commandId = CommandId.make(`command:completion-lane:${kind}`);
        const id = `effect:completion-lane:${kind}`;
        const runId = RunId.make(`run:completion-lane:${kind}`);
        yield* outbox.enqueue([
          {
            id,
            commandId,
            threadId,
            availableAt: DateTime.add(now, { minutes: 1 }),
            request: { type: "provider-runtime.continue", sourceRunId: runId },
          },
          { id: `${id}:cleanup`, commandId, threadId, request: { type: "terminal.cleanup" } },
        ]);
        if (kind === "delegated") {
          yield* sql`UPDATE exodus_effect_outbox SET payload_json =
          json_set(payload_json, '$.delegatedCompletion', json_object(
            'parentRunId', ${runId}, 'generation', 1,
            'messageId', 'message:completion', 'providerThreadId', 'provider-thread:completion'))
          WHERE effect_id = ${id}`;
        } else {
          yield* sql`UPDATE exodus_effect_outbox SET payload_json = '{' WHERE effect_id = ${id}`;
        }
        // A pending completion still owns ordering even during the restart-free drain.
        assert.isTrue(
          Option.isNone(
            yield* outbox.claimNext({ workerId: "recovery", excludeRestartContinuations: true }),
          ),
        );
        yield* sql`UPDATE exodus_effect_outbox SET available_at = ${DateTime.formatIso(now)}
        WHERE effect_id = ${id}`;
        const next = Option.getOrThrow(
          yield* outbox.claimNext({ workerId: "recovery", excludeRestartContinuations: true }),
        );
        assert.equal(next.id, kind === "delegated" ? id : `${id}:cleanup`);
        if (kind === "corrupt") {
          const [bad] = yield* sql<{ outcome: string }>`SELECT outcome_code AS outcome
          FROM exodus_effect_outbox WHERE effect_id = ${id}`;
          assert.equal(bad?.outcome, "unreadable");
        }
        yield* outbox.succeed({ effectId: next.id, workerId: "recovery" });
        if (kind === "delegated") {
          const cleanup = Option.getOrThrow(
            yield* outbox.claimNext({ workerId: "recovery", excludeRestartContinuations: true }),
          );
          assert.equal(cleanup.id, `${id}:cleanup`);
          yield* outbox.succeed({ effectId: cleanup.id, workerId: "recovery" });
        }
      }),
  );

  it.effect.each([
    { type: "terminal.cleanup" },
    { type: "provider-runtime.continue", sourceRunId: RunId.make("run:restart-replay") },
  ] as const)(
    "retires live provider effects and requeues $type after process loss",
    (replayRequest) =>
      Effect.gen(function* () {
        const outbox = yield* EffectOutbox.ExecutionOutbox;
        const sql = yield* SqlClient.SqlClient;
        const commandId = CommandId.make(
          `command:foundation-reclaim-running:${replayRequest.type}`,
        );
        yield* outbox.enqueue([
          {
            id: `effect:a-foundation-cancel-provider-turn:${replayRequest.type}`,
            commandId,
            threadId: ThreadId.make(`thread:foundation-reclaim-running:${replayRequest.type}`),
            request: {
              type: "provider-turn.start",
              runId: RunId.make(`run:foundation-reclaim-running:${replayRequest.type}`),
            },
          },
          {
            id: `effect:b-foundation-requeue-cleanup:${replayRequest.type}`,
            commandId,
            threadId: ThreadId.make(`thread:foundation-reclaim-cleanup:${replayRequest.type}`),
            request: replayRequest,
          },
        ]);
        assert.isTrue(Option.isSome(yield* outbox.claimNext({ workerId: "crashed-worker" })));
        assert.isTrue(Option.isSome(yield* outbox.claimNext({ workerId: "crashed-worker" })));
        yield* sql`
          CREATE TEMP TRIGGER fail_requeue BEFORE UPDATE ON exodus_effect_outbox
          WHEN OLD.status = 'running' AND NEW.status = 'pending'
          BEGIN SELECT RAISE(ABORT, 'requeue rolled back'); END
        `;
        assert.equal((yield* Effect.result(outbox.reconcileAfterProcessLoss))._tag, "Failure");
        assert.deepEqual(
          (yield* outbox.listByCommandId(commandId)).map(({ status, leaseOwner }) => [
            status,
            leaseOwner,
          ]),
          [
            ["running", "crashed-worker"],
            ["running", "crashed-worker"],
          ],
        );
        yield* sql`DROP TRIGGER fail_requeue`;
        assert.deepEqual(yield* outbox.reconcileAfterProcessLoss, {
          cancelled: 1,
          requeued: 1,
        });
        const cancelled = yield* outbox.get(
          `effect:a-foundation-cancel-provider-turn:${replayRequest.type}`,
        );
        assert.isTrue(Option.isSome(cancelled));
        if (Option.isSome(cancelled)) assert.equal(cancelled.value.status, "cancelled");

        const replayId = `effect:b-foundation-requeue-cleanup:${replayRequest.type}`;
        assert.include(Option.getOrUndefined(yield* outbox.get(replayId)), {
          status: "pending",
          outcomeCode: null,
          leaseOwner: null,
          attemptCount: 1,
          lastError: "Requeued after the previous server process ended.",
        });
        assert.isFalse(yield* outbox.succeed({ effectId: replayId, workerId: "crashed-worker" }));

        const reclaimed = yield* outbox.claimNext({
          workerId: "recovery-worker",
        });
        assert.isTrue(Option.isSome(reclaimed));
        if (Option.isSome(reclaimed)) {
          assert.equal(reclaimed.value.request.type, replayRequest.type);
          assert.equal(reclaimed.value.attemptCount, 2);
          yield* outbox.succeed({ effectId: reclaimed.value.id, workerId: "recovery-worker" });
        }
      }),
  );
});
