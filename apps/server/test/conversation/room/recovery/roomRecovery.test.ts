import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProviderThreadId,
  PositiveInt,
  RunId,
  RequestId,
  Revision,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  RoomStopMemberRunCommand,
  type SendRoomMessagePayload,
} from "@exodus/contracts/conversation";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { startEffectWorkerWithRelay } from "../../../../src/composition/startup/serverRuntimeStartup.ts";
import { BindingSend } from "../../../../src/execution/engine/commands/dispatch/bindingSend.ts";
import { ProjectionStoreV2 } from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import { EffectOutboxV2 } from "../../../../src/execution/engine/journal/EffectOutbox.ts";
import { OrchestrationEventStore } from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { layerSourceAuthorizationFromContext } from "../../../access/session/Authorization.testkit.ts";
import { ExodusDispatchEffect } from "../../../../src/execution/binding/DispatchEffect.ts";
import { LifecycleService } from "../../../../src/bot/lifecycle/lifecycleService.ts";
import * as ExodusRecovery from "../../../../src/composition/startup/exodusRecoveryService.ts";
import * as StartupBarriers from "../../../../src/execution/recovery/startupBarriers.ts";
import { admitRoomMessage } from "../../../../src/conversation/room/admission/roomAdmission.ts";
import { dispatchRoomDeliveryCommand } from "../../../../src/conversation/room/delivery/roomDeliveryCommands.ts";
import {
  dispatchRoomDelivery,
  readRoomDelivery,
} from "../../../../src/conversation/room/delivery/roomDeliveryControl.ts";
import { removeRoomMemberInTx } from "../../../../src/conversation/room/crud/roomStore.ts";
import * as RoomEventObserver from "../../../../src/conversation/room/runtime/roomEventObserver.ts";
import {
  listRoomTimelineMessages,
  selectOfficialRoomHistoryForContext,
} from "../../../../src/conversation/room/timeline/roomHistoryQuery.ts";
import { beginRoomReply } from "../../../../src/conversation/room/timeline/roomReplyPublisher.ts";
import {
  RoomRecoveryService,
  reconcileRoomRecoveries,
} from "../../../../src/conversation/room/recovery/roomRecoveryService.ts";
import {
  birch,
  cedar,
  makeRecoveryDirectory,
  recoveryLayer,
  roomSend,
  runRoomEffect,
  seedRoom,
} from "./roomRecovery.testkit.ts";

const decodeRoomEffect = Schema.decodeUnknownEffect(Schema.fromJsonString(ExodusDispatchEffect));

it.live("clears a held Room queue only with the matching explicit pause version", () =>
  Effect.gen(function* () {
    const directory = yield* makeRecoveryDirectory;
    yield* Effect.gen(function* () {
      const roomId = yield* seedRoom();
      const sql = yield* SqlClient.SqlClient;
      const projections = yield* ProjectionStoreV2;
      const sendBinding = yield* BindingSend;
      const send = Effect.fn("RoomRecoveryTest.sendToCedar")(function* (
        text: string,
        choices?: SendRoomMessagePayload["heldQueueDispositions"],
      ) {
        const requestId = RequestId.make(text);
        const receipt = yield* admitRoomMessage({
          ...roomSend(roomId),
          requestId,
          payload: {
            roomId,
            text,
            mentions: [{ kind: "bot", botId: cedar }],
            ...(choices === undefined ? {} : { heldQueueDispositions: choices }),
          },
        });
        assert.equal(receipt.outcome.kind, "success");
        const [effect] = yield* sql<{ id: string; threadId: ThreadId; payload: string }>`
          SELECT effect_id AS id, thread_id AS threadId, payload_json AS payload
          FROM exodus_effect_outbox WHERE effect_id = ${receipt.receiptId + ":0"}
        `;
        const request = yield* decodeRoomEffect(effect!.payload);
        yield* dispatchRoomDelivery({ ...effect!, request }, sendBinding, "5 seconds");
        return (yield* readRoomDelivery({ commandId: CommandId.make(request.message.messageId) }))!;
      });
      const active = yield* send("Active Room turn");
      const queued = yield* send("Old queued Room turn");
      const stop = dispatchRoomDeliveryCommand;
      assert.equal(
        (yield* stop({
          command: RoomStopMemberRunCommand,
          requestId: RequestId.make("stop-cedar"),
          payload: { roomId, botId: cedar, runId: active.nativeRunId! },
        })).outcome.kind,
        "success",
      );
      const paused = yield* projections.getThreadProjection(active.threadId);
      const version = paused.thread.queuePause!.version;
      assert.equal(paused.runs.find((run) => run.id === queued.nativeRunId)?.status, "queued");
      const choice = {
        botId: cedar,
        bindingId: active.bindingId,
        action: "clear_and_send",
        expectedPauseVersion: version,
      } as const;
      const stale = yield* send("Stale Room queue choice", [
        {
          ...choice,
          expectedPauseVersion: PositiveInt.make(version + 1),
        },
      ]);
      assert.equal(stale.status, "rejected");
      assert.deepEqual(
        (yield* projections.getThreadProjection(active.threadId)).thread.queuePause,
        paused.thread.queuePause,
      );
      const cleared = yield* send("Clear and send to Room", [choice]);
      assert.equal(cleared.status, "native_accepted");
      assert.deepEqual(cleared.frozenInput.queueControl, {
        observedPauseVersion: version,
        disposition: choice,
      });
      const after = yield* projections.getThreadProjection(active.threadId);
      assert.isNull(after.thread.queuePause?.hold);
      assert.equal(after.runs.find((run) => run.id === queued.nativeRunId)?.status, "cancelled");
    }).pipe(Effect.provide(recoveryLayer(directory)));
  }),
);

it.live.each(["lost process", "live settlement failure"] as const)(
  "resumes a %s before the dispatch fence and cancels the archived recipient",
  (failure) =>
    Effect.gen(function* () {
      const directory = yield* makeRecoveryDirectory;
      yield* Effect.gen(function* () {
        const roomId = yield* seedRoom();
        const receipt = yield* admitRoomMessage(roomSend(roomId));
        assert.equal(receipt.outcome.kind, "success");
        const outbox = yield* EffectOutboxV2;
        const claim = yield* outbox.claimNext({ workerId: "previous-process" });
        assert.isTrue(Option.isSome(claim));
        if (failure === "live settlement failure") {
          const effectId = Option.getOrThrow(claim).id;
          assert.isTrue(yield* outbox.reconcileClaim({ effectId, workerId: "previous-process" }));
          assert.equal(
            Option.getOrThrow(yield* outbox.get(effectId)).outcomeCode,
            "unknown_native_effect",
          );
          const other = Option.getOrThrow(yield* outbox.claimNext({ workerId: "second" }));
          assert.isTrue(yield* outbox.reconcileClaim({ effectId: other.id, workerId: "second" }));
        }
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE exodus_bots SET lifecycle = 'archived' WHERE bot_id = ${birch}`;
        assert.deepEqual(
          yield* reconcileRoomRecoveries({ processLost: failure === "lost process" }),
          {
            deliveriesChanged: 1,
            effectsSettled: 1,
            effectsRequeued: 1,
            repliesInterrupted: 0,
          },
        );
        assert.isTrue(yield* runRoomEffect());
        assert.deepEqual(
          yield* sql`
          SELECT delivery.recipient_bot_id AS botId, delivery.status, effect.status AS effectStatus,
            effect.outcome_code AS outcomeCode
          FROM exodus_recipient_deliveries AS delivery
          JOIN exodus_effect_outbox AS effect
            ON json_extract(effect.payload_json, '$.message.messageId') = delivery.command_id
          WHERE effect.effect_type = 'exodus.native.dispatch'
          ORDER BY delivery.rowid
        `,
          [
            {
              botId: cedar,
              status: "native_accepted",
              effectStatus: "succeeded",
              outcomeCode: "succeeded",
            },
            {
              botId: birch,
              status: "cancelled",
              effectStatus: "cancelled",
              outcomeCode: "cancelled",
            },
          ],
        );
        assert.deepEqual(
          yield* sql`
        SELECT count(*) AS count FROM exodus_command_receipts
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
          afterSend: () =>
            Deferred.succeed(accepted, undefined).pipe(Effect.andThen(Deferred.await(release))),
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

it.effect("settles a timed-out native Room effect as unknown without resubmitting it", () =>
  Effect.gen(function* () {
    const directory = yield* makeRecoveryDirectory;
    yield* Effect.gen(function* () {
      const roomId = yield* seedRoom();
      yield* admitRoomMessage(roomSend(roomId));
      const entered = yield* Deferred.make<void>();
      const worker = yield* runRoomEffect({
        beforeSend: () => Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
      }).pipe(Effect.forkScoped);
      yield* Deferred.await(entered);
      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<{ commandId: CommandId }>`
        SELECT command_id AS commandId FROM exodus_recipient_deliveries WHERE recipient_bot_id = ${cedar}
      `;
      assert.equal((yield* readRoomDelivery(row!))?.status, "dispatching");
      yield* TestClock.adjust("31 seconds");
      assert.isTrue(yield* Fiber.join(worker));
      assert.include(yield* readRoomDelivery(row!), {
        status: "unknown",
        errorCode: "native_outcome_unknown",
      });
      assert.deepEqual(
        yield* sql`
          SELECT status, outcome_code AS outcomeCode, attempt_count AS attempts
          FROM exodus_effect_outbox
          WHERE json_extract(payload_json, '$.message.messageId') = ${row!.commandId}
        `,
        [{ status: "succeeded", outcomeCode: "succeeded", attempts: 1 }],
      );
    }).pipe(Effect.provide(recoveryLayer(directory)));
  }),
);

it.live("skips native dispatch when the claimed Room delivery belongs to a removed member", () =>
  Effect.gen(function* () {
    const directory = yield* makeRecoveryDirectory;
    yield* Effect.gen(function* () {
      const roomId = yield* seedRoom();
      yield* admitRoomMessage(roomSend(roomId));
      const sql = yield* SqlClient.SqlClient;
      yield* sql.withTransaction(
        removeRoomMemberInTx({
          roomId,
          botId: cedar,
          successorCoordinatorBotId: birch,
          expectedRevision: Revision.make(1),
        }),
      );
      yield* (yield* RoomRecoveryService).reconcile({ roomId });
      assert.isTrue(
        yield* runRoomEffect({
          beforeSend: () => Effect.die("A cancelled Room delivery reached the native dispatcher"),
        }),
      );
      assert.deepEqual(
        yield* sql`
          SELECT delivery.status, effect.status AS effectStatus, effect.outcome_code AS outcomeCode
          FROM exodus_recipient_deliveries AS delivery
          JOIN exodus_effect_outbox AS effect
            ON json_extract(effect.payload_json, '$.message.messageId') = delivery.command_id
          WHERE delivery.recipient_bot_id = ${cedar}
        `,
        [{ status: "cancelled", effectStatus: "succeeded", outcomeCode: "succeeded" }],
      );
    }).pipe(Effect.provide(recoveryLayer(directory)));
  }),
);

it.live(
  "restart barriers leave delegated completion and unreadable continuation for their owners",
  () =>
    Effect.gen(function* () {
      const directory = yield* makeRecoveryDirectory;
      yield* Effect.gen(function* () {
        const roomId = yield* seedRoom();
        yield* admitRoomMessage(roomSend(roomId));
        assert.isTrue(yield* runRoomEffect());
        const sql = yield* SqlClient.SqlClient;
        const outbox = yield* EffectOutboxV2;
        const [delivery] = yield* sql<{ threadId: ThreadId; runId: RunId }>`
        SELECT native_thread_id AS threadId, native_run_id AS runId FROM exodus_recipient_deliveries
        WHERE recipient_bot_id = ${cedar}`;
        yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json =
        json_set(payload_json, '$.queuePause', json_object('version', 1, 'hold', json_object(
          'reason', 'user_stop', 'runId', ${delivery!.runId}, 'interruptCommandId', 'stop-room-run',
          'steerClear', json_object('status', 'reconciled', 'messageIds', json_array()))))
        WHERE thread_id = ${delivery!.threadId}`;
        for (const kind of ["restart", "delegated", "corrupt"] as const) {
          const id = `effect:barrier-continuation:${kind}`;
          yield* outbox.enqueue([
            {
              id,
              commandId: CommandId.make(`command:${id}`),
              threadId: delivery!.threadId,
              request: {
                type: "provider-runtime.continue",
                sourceRunId: delivery!.runId,
                ...(kind === "delegated"
                  ? {
                      delegatedCompletion: {
                        generation: 1,
                        messageId: MessageId.make("message:completion"),
                        providerThreadId: ProviderThreadId.make("provider-thread:completion"),
                      },
                    }
                  : {}),
              },
            },
          ]);
          if (kind === "corrupt") {
            yield* sql`UPDATE exodus_effect_outbox SET payload_json = '{' WHERE effect_id = ${id}`;
          }
        }
        yield* outbox.reconcileAfterProcessLoss;
        const rows = yield* sql<{ id: string; status: string }>`SELECT effect_id AS id, status
        FROM exodus_effect_outbox WHERE effect_id LIKE 'effect:barrier-continuation:%'
        ORDER BY effect_id`;
        assert.deepEqual(rows, [
          { id: "effect:barrier-continuation:corrupt", status: "pending" },
          { id: "effect:barrier-continuation:delegated", status: "pending" },
          { id: "effect:barrier-continuation:restart", status: "cancelled" },
        ]);
      }).pipe(Effect.provide(recoveryLayer(directory)));
    }),
);

it.live("online settlement loss releases only its Room lease for domain reconciliation", () =>
  Effect.gen(function* () {
    const directory = yield* makeRecoveryDirectory;
    yield* Effect.gen(function* () {
      const roomId = yield* seedRoom();
      yield* admitRoomMessage(roomSend(roomId));
      assert.isTrue(yield* runRoomEffect());
      const sql = yield* SqlClient.SqlClient;
      const outbox = yield* EffectOutboxV2;
      const [row] = yield* sql<{ commandId: CommandId; id: string }>`
        SELECT delivery.command_id AS commandId, effect.effect_id AS id
        FROM exodus_recipient_deliveries delivery
        JOIN exodus_effect_outbox effect
          ON json_extract(effect.payload_json, '$.message.messageId') = delivery.command_id
        WHERE delivery.recipient_bot_id = ${cedar}
      `;
      const before = yield* readRoomDelivery(row!);
      assert.equal(before?.status, "native_accepted");
      yield* sql`UPDATE exodus_effect_outbox
        SET status = 'running', outcome_code = NULL, lease_owner = 'online', completed_at = NULL
        WHERE effect_id = ${row!.id}`;
      assert.isFalse(yield* outbox.reconcileClaim({ effectId: row!.id, workerId: "other" }));
      assert.equal(Option.getOrThrow(yield* outbox.get(row!.id)).status, "running");
      assert.isTrue(yield* outbox.reconcileClaim({ effectId: row!.id, workerId: "online" }));
      assert.equal(
        Option.getOrThrow(yield* outbox.get(row!.id)).outcomeCode,
        "unknown_native_effect",
      );
      yield* reconcileRoomRecoveries({});
      assert.equal(Option.getOrThrow(yield* outbox.get(row!.id)).outcomeCode, "succeeded");
      assert.equal((yield* readRoomDelivery(row!))?.nativeRunId, before?.nativeRunId);
    }).pipe(Effect.provide(recoveryLayer(directory)));
  }),
);

it.live("runtime startup reconciles a durable native acceptance before the worker runs", () =>
  Effect.gen(function* () {
    const directory = yield* makeRecoveryDirectory;
    yield* Effect.gen(function* () {
      const roomId = yield* seedRoom();
      yield* admitRoomMessage(roomSend(roomId));
      assert.isTrue(yield* runRoomEffect());
      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<{ commandId: CommandId }>`
        SELECT command_id AS commandId FROM exodus_recipient_deliveries WHERE recipient_bot_id = ${cedar}
      `;
      const beforeRestart = yield* readRoomDelivery(row!);
      assert.isNotNull(beforeRestart?.nativeRunId);
      yield* sql`
        UPDATE exodus_recipient_deliveries SET status = 'accepted', native_run_id = NULL, native_thread_id = NULL
        WHERE command_id = ${row!.commandId}
      `;
      yield* sql`
        UPDATE exodus_effect_outbox
        SET status = 'running', outcome_code = NULL, lease_owner = 'lost-worker', completed_at = NULL
        WHERE json_extract(payload_json, '$.message.messageId') = ${row!.commandId}
      `;
      const startupRecovery = ExodusRecovery.layer.pipe(
        Layer.provideMerge(StartupBarriers.layer),
        Layer.provide(
          Layer.merge(
            layerSourceAuthorizationFromContext,
            Layer.mock(LifecycleService)({
              resumeIncompleteDeletionJobs: () => Effect.succeed([]),
            }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const recovery = yield* ExodusRecovery.ExodusRecoveryService;
        const report = yield* recovery.recoverOnStartup();
        assert.equal(report.roomRecovery.effectsSettled, 1);
        yield* (yield* StartupBarriers.StartupBarrierRegistry).markReady;
      }).pipe(Effect.provide(startupRecovery));
      const started = yield* Deferred.make<void>();
      const workerFiberRef = yield* Ref.make<Fiber.Fiber<void, never> | null>(null);
      yield* startEffectWorkerWithRelay({
        workerFiberRef,
        startRelay: Effect.void,
        runWorker: Effect.gen(function* () {
          assert.include(yield* readRoomDelivery(row!), {
            status: "native_accepted",
            nativeRunId: beforeRestart!.nativeRunId,
          });
          const [effect] = yield* sql<{ status: string }>`
            SELECT status FROM exodus_effect_outbox
            WHERE json_extract(payload_json, '$.message.messageId') = ${row!.commandId}
          `;
          assert.equal(effect?.status, "succeeded");
          yield* Deferred.succeed(started, undefined);
        }).pipe(Effect.orDie),
      });
      yield* Deferred.await(started).pipe(Effect.timeout("5 seconds"));
    }).pipe(Effect.provide(recoveryLayer(directory)));
  }),
);

it.live(
  "publishes native assistant blocks in projection order after the clock moves backward",
  () =>
    Effect.gen(function* () {
      const directory = yield* makeRecoveryDirectory;
      yield* Effect.gen(function* () {
        const roomId = yield* seedRoom();
        yield* admitRoomMessage(roomSend(roomId));
        assert.isTrue(yield* runRoomEffect());
        const sql = yield* SqlClient.SqlClient;
        const [row] = yield* sql<{ commandId: CommandId }>`
        SELECT command_id AS commandId FROM exodus_recipient_deliveries WHERE recipient_bot_id = ${cedar}
      `;
        const delivery = (yield* readRoomDelivery(row!))!;
        const blocks = [
          "First complete block",
          "Second complete block",
          "First block committed while offline",
          "Second block committed while offline",
        ];
        const timestamps = [
          delivery.updatedAt,
          delivery.updatedAt,
          "2026-11-26T00:00:20Z",
          "2026-11-26T00:00:00Z",
        ];
        for (const [index, text] of blocks.entries()) {
          const nativeMessageId = MessageId.make(`assistant-block-${index}`);
          const timestamp = timestamps[index]!;
          if (index < 2) {
            const begun = yield* beginRoomReply({
              roomId,
              botId: cedar,
              bindingId: delivery.bindingId,
              bindingGeneration: delivery.frozenInput.bindingGeneration,
              nativeThreadId: delivery.threadId,
              nativeRunId: delivery.nativeRunId!,
              nativeMessageId,
              bodyText: `Partial block ${index}`,
            });
            assert.equal(begun.kind, "published");
          }
          yield* sql`
          INSERT INTO orchestration_v2_projection_messages
            (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
          VALUES (${nativeMessageId}, ${delivery.threadId}, ${delivery.nativeRunId}, 'assistant', 0,
            ${timestamp}, ${timestamp}, json_object('text', ${text}))
        `;
        }
        yield* sql`
        UPDATE orchestration_v2_projection_runs SET status = 'completed'
        WHERE run_id = ${delivery.nativeRunId}
      `;
        const events = yield* OrchestrationEventStore;
        const subscription = yield* events.subscribeExodusCommits;
        yield* Layer.build(RoomEventObserver.layer);
        yield* Effect.gen(function* () {
          while (
            (yield* listRoomTimelineMessages({ roomId })).filter(
              (message) =>
                message.author.kind === "bot" && message.publicationStatus === "committed",
            ).length < blocks.length
          ) {
            yield* PubSub.take(subscription.commits);
          }
        }).pipe(Effect.timeout("5 seconds"));
        const history = yield* selectOfficialRoomHistoryForContext({ roomId });
        assert.deepEqual(
          history.references.slice(1).map(({ text }) => text),
          blocks,
        );
        assert.deepEqual(
          history.items.slice(1).map(({ message }) => message.seq),
          [2, 3, 4, 5],
        );
      }).pipe(Effect.provide(recoveryLayer(directory)));
    }),
);

it.live("recovers reply and run interruption after removal commits before cleanup", () =>
  Effect.gen(function* () {
    const directory = yield* makeRecoveryDirectory;
    yield* Effect.gen(function* () {
      const roomId = yield* seedRoom();
      yield* admitRoomMessage(roomSend(roomId));
      yield* runRoomEffect();
      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<{ commandId: CommandId }>`
        SELECT command_id AS commandId FROM exodus_recipient_deliveries WHERE recipient_bot_id = ${cedar}
      `;
      const delivery = (yield* readRoomDelivery(row!))!;
      assert.isString(delivery.nativeRunId);
      const partial = yield* beginRoomReply({
        roomId,
        botId: cedar,
        bindingId: delivery.bindingId,
        bindingGeneration: delivery.frozenInput.bindingGeneration,
        nativeThreadId: delivery.threadId,
        nativeRunId: delivery.nativeRunId!,
        nativeMessageId: MessageId.make("interrupted-after-removal"),
        bodyText: "Durable partial from the old binding",
      });
      assert.equal(partial.kind, "published");
      yield* sql.withTransaction(
        removeRoomMemberInTx({
          roomId,
          botId: cedar,
          successorCoordinatorBotId: birch,
          expectedRevision: Revision.make(1),
        }),
      );

      const result = yield* (yield* RoomRecoveryService).reconcile({ processLost: true });
      assert.equal(result.repliesInterrupted, 1);
      assert.equal((yield* readRoomDelivery(row!))?.status, "cancelled");
      assert.include((yield* listRoomTimelineMessages({ roomId }))[1], {
        publicationStatus: "interrupted",
        bodyText: "Durable partial from the old binding",
      });
      assert.deepEqual(
        yield* sql`
          SELECT status FROM exodus_command_receipts
          WHERE command_id LIKE 'room-member-remove:%' AND instr(command_id, ${delivery.nativeRunId}) > 0
        `,
        [{ status: "accepted" }],
      );
    }).pipe(Effect.provide(recoveryLayer(directory)));
  }),
);
