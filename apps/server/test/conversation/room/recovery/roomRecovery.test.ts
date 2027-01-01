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
  RoomRetryDeliveryCommand,
  RoomStopMemberRunCommand,
  type SendRoomMessagePayload,
} from "@exodus/contracts/conversation";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import { ServerConfig } from "../../../../src/platform/config/ServerConfig.ts";
import { createAttachmentId } from "../../../../src/content/attachment/attachmentStore.ts";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { startEffectWorkerWithRelay } from "../../../../src/composition/startup/serverRuntimeStartup.ts";
import { BindingSend } from "../../../../src/execution/commands/dispatch/bindingSend.ts";
import { ProjectionStoreV2 } from "../../../../src/execution/projection/ProjectionStore.ts";
import { ExecutionOutbox } from "../../../../src/execution/outbox/EffectOutbox.ts";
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
  markRoomDeliveryAcceptedByNativeRun,
  markRoomDeliveryRejectedByRun,
  readRoomDelivery,
  updateRoomDeliveryStatus,
} from "../../../../src/conversation/room/delivery/roomDeliveryControl.ts";
import * as DueHint from "../../../../src/platform/clock/DueHint.ts";
import { ObservationExecutionDueHint } from "../../../../src/platform/clock/SchedulerDueHints.ts";
import { hasRoomReservationInTx } from "../../../../src/execution/usage/roomReservations.ts";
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
        const outbox = yield* ExecutionOutbox;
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
      yield* admitRoomMessage({
        ...roomSend(roomId),
        payload: { ...roomSend(roomId).payload, mentions: [{ kind: "bot", botId: cedar }] },
      });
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
        const outbox = yield* ExecutionOutbox;
        const [delivery] = yield* sql<{ threadId: ThreadId; runId: RunId }>`
        SELECT native_thread_id AS threadId, native_run_id AS runId FROM exodus_recipient_deliveries
        WHERE recipient_bot_id = ${cedar}`;
        yield* sql`UPDATE exodus_threads SET payload_json =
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
      const outbox = yield* ExecutionOutbox;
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
        const file = {
          type: "file",
          id: createAttachmentId(delivery.threadId, "txt")!,
          name: "answer.txt",
          mimeType: "text/plain",
          sizeBytes: 4,
        };
        const config = yield* ServerConfig;
        yield* (yield* FileSystem.FileSystem).writeFileString(
          `${config.attachmentsDir}/${file.id}.txt`,
          "done",
        );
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
          INSERT INTO exodus_messages
            (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
          VALUES (${nativeMessageId}, ${delivery.threadId}, ${delivery.nativeRunId}, 'assistant', 0,
            ${timestamp}, ${timestamp}, ${JSON.stringify({ text, attachments: index === 2 ? [file] : [] })})
        `;
        }
        yield* sql`
        UPDATE exodus_runs SET status = 'completed'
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
        yield* RoomEventObserver.reconcileFinishedRoomReplies({ roomId });
        const fs = yield* FileSystem.FileSystem;
        yield* fs.remove(`${config.attachmentsDir}/${file.id}.txt`);
        const copies = yield* sql<{ attachmentId: string }>`
          SELECT json_extract(child.metadata_json, '$.location.attachmentId') AS attachmentId
          FROM exodus_source_refs child JOIN exodus_room_messages message
            ON json_extract(child.metadata_json, '$.parentSourceId') = message.source_id
          WHERE child.owner_kind = 'room' AND child.owner_id = ${roomId}
            AND message.body_text = ${blocks[2]!} AND child.author_bot_id = ${cedar}
            AND child.publication_status = 'committed'
        `;
        assert.lengthOf(copies, 1);
        assert.equal(
          yield* fs.readFileString(`${config.attachmentsDir}/${copies[0]!.attachmentId}.txt`),
          "done",
        );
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

it.live(
  "reconciles a persisted failed native run after crash before observer writes, allows retry, and ignores late old attempt updates",
  () =>
    Effect.gen(function* () {
      const directory = yield* makeRecoveryDirectory;
      let roomId!: Effect.Success<ReturnType<typeof seedRoom>>;
      let deliveryId!: NonNullable<
        Effect.Success<ReturnType<typeof readRoomDelivery>>
      >["deliveryId"];
      let oldCommandId!: CommandId;
      let oldRunId!: RunId;
      let threadId!: ThreadId;
      let dispatchEffectsBeforeRestart = 0;

      // Phase 1: Deliver message so native run is accepted and outbox effect is succeeded,
      // then persist run.failed + error timeline item WITHOUT RoomEventObserver running (simulating crash before observer write).
      yield* Effect.gen(function* () {
        roomId = yield* seedRoom();
        yield* admitRoomMessage(roomSend(roomId));
        yield* runRoomEffect();
        const sql = yield* SqlClient.SqlClient;
        const [row] = yield* sql<{ commandId: CommandId }>`
        SELECT command_id AS commandId FROM exodus_recipient_deliveries WHERE recipient_bot_id = ${cedar}
      `;
        oldCommandId = row!.commandId;
        const delivery = (yield* readRoomDelivery({ commandId: oldCommandId }))!;
        assert.equal(delivery.status, "native_accepted");
        assert.isString(delivery.nativeRunId);
        deliveryId = delivery.deliveryId;
        oldRunId = delivery.nativeRunId!;
        threadId = delivery.threadId;

        const [beforeCounts] = yield* sql<{ count: number }>`
        SELECT count(*) AS count FROM exodus_effect_outbox WHERE effect_type = 'exodus.native.dispatch'
      `;
        dispatchEffectsBeforeRestart = beforeCounts!.count;

        const projections = yield* ProjectionStoreV2;
        const beforeProjection = yield* projections.getThreadProjection(threadId);
        const storedRun = beforeProjection.runs.find((candidate) => candidate.id === oldRunId)!;
        const failedAt = storedRun.requestedAt;
        yield* projections.apply({
          id: "event:h1:run-failed" as never,
          type: "run.updated",
          threadId,
          runId: oldRunId,
          providerInstanceId: storedRun.providerInstanceId,
          occurredAt: failedAt,
          payload: {
            ...storedRun,
            status: "failed",
            completedAt: failedAt,
          },
        });
        yield* projections.apply({
          id: "event:h1:run-error-item" as never,
          type: "turn-item.updated",
          threadId,
          runId: oldRunId,
          providerInstanceId: storedRun.providerInstanceId,
          occurredAt: failedAt,
          payload: {
            id: "error-item-h1" as never,
            threadId,
            runId: oldRunId,
            nodeId: storedRun.rootNodeId,
            providerThreadId: storedRun.providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: PositiveInt.make(99),
            type: "error",
            status: "failed",
            title: "Native failure",
            startedAt: failedAt,
            completedAt: failedAt,
            updatedAt: failedAt,
            failure: {
              class: "unknown",
              message: "Native provider execution failed",
              code: null,
              retryable: false,
            },
          },
        });
      }).pipe(Effect.provide(recoveryLayer(directory)));

      // Phase 2: Simulate restart with a fresh layer, run startup reconciliation, verify rejection without re-dispatch,
      // verify retry succeeds, and verify late old-attempt updates cannot overwrite the new state.
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const reconciled = yield* (yield* RoomRecoveryService).reconcile({ processLost: true });
        assert.equal(reconciled.deliveriesChanged, 1);
        assert.equal(reconciled.effectsRequeued, 0);

        const rejected = (yield* readRoomDelivery({ roomId, deliveryId }))!;
        assert.equal(rejected.status, "rejected");
        assert.equal(rejected.errorCode, "native_rejected");
        assert.equal(rejected.errorMessage, "Native provider execution failed");

        // Must NOT re-dispatch on recovery.
        const [afterCounts] = yield* sql<{ count: number }>`
        SELECT count(*) AS count FROM exodus_effect_outbox WHERE effect_type = 'exodus.native.dispatch'
      `;
        assert.equal(afterCounts!.count, dispatchEffectsBeforeRestart);

        // Late run.created for the already-rejected old attempt must not flip it back to native_accepted.
        const lateAcceptBeforeRetry = yield* markRoomDeliveryAcceptedByNativeRun({
          commandId: oldCommandId,
          threadId,
          runId: oldRunId,
        });
        assert.isUndefined(lateAcceptBeforeRetry);
        assert.equal((yield* readRoomDelivery({ roomId, deliveryId }))?.status, "rejected");

        // Retry after restart must succeed and create a new attempt.
        const retryReceipt = yield* dispatchRoomDeliveryCommand({
          command: RoomRetryDeliveryCommand,
          requestId: RequestId.make("retry-after-h1-recovery"),
          payload: { roomId, deliveryId, expectedVersion: rejected.version },
        });
        assert.equal(retryReceipt.outcome.kind, "success");

        const retrying = (yield* readRoomDelivery({ roomId, deliveryId }))!;
        assert.equal(retrying.status, "accepted");
        assert.equal(retrying.retryCount, 1);
        assert.notEqual(retrying.commandId, oldCommandId);
        assert.isNull(retrying.nativeRunId);

        // Dispatch the retried attempt.
        const sendBinding = yield* BindingSend;
        const [retryEffect] = yield* sql<{ id: string; threadId: ThreadId; payload: string }>`
        SELECT effect_id AS id, thread_id AS threadId, payload_json AS payload
        FROM exodus_effect_outbox
        WHERE effect_type = 'exodus.native.dispatch'
          AND json_extract(payload_json, '$.message.messageId') = ${retrying.commandId}
      `;
        assert.isDefined(retryEffect);
        const retryRequest = yield* decodeRoomEffect(retryEffect!.payload);
        yield* dispatchRoomDelivery(
          { ...retryEffect!, request: retryRequest },
          sendBinding,
          "5 seconds",
        );
        const retriedAccepted = (yield* readRoomDelivery({ roomId, deliveryId }))!;
        assert.equal(retriedAccepted.status, "native_accepted");
        assert.isString(retriedAccepted.nativeRunId);
        assert.notEqual(retriedAccepted.nativeRunId, oldRunId);

        // Late failure / acceptance from old attempt 0 must NOT overwrite attempt 1's state.
        const lateReject = yield* markRoomDeliveryRejectedByRun({
          threadId,
          runId: oldRunId,
          userMessageId: MessageId.make(oldCommandId),
          errorCode: "native_rejected",
          errorMessage: "Stale failure from attempt 0",
        });
        assert.equal(lateReject, 0);

        const lateAccept = yield* markRoomDeliveryAcceptedByNativeRun({
          commandId: oldCommandId,
          threadId,
          runId: oldRunId,
        });
        assert.isUndefined(lateAccept);

        // Re-running startup recovery must also NOT let old failed run_0 reject new attempt 1.
        const secondReconcile = yield* (yield* RoomRecoveryService).reconcile({
          processLost: true,
        });
        assert.equal(secondReconcile.deliveriesChanged, 0);

        const finalDelivery = (yield* readRoomDelivery({ roomId, deliveryId }))!;
        assert.equal(finalDelivery.status, "native_accepted");
        assert.equal(finalDelivery.retryCount, 1);
        assert.equal(finalDelivery.commandId, retriedAccepted.commandId);
        assert.equal(finalDelivery.nativeRunId, retriedAccepted.nativeRunId);
      }).pipe(Effect.provide(recoveryLayer(directory)));
    }),
);

it.live(
  "reconciles a dispatching delivery directly to rejected when its native run already persisted failed",
  () =>
    Effect.gen(function* () {
      const directory = yield* makeRecoveryDirectory;
      let roomId!: Effect.Success<ReturnType<typeof seedRoom>>;
      let deliveryId!: NonNullable<
        Effect.Success<ReturnType<typeof readRoomDelivery>>
      >["deliveryId"];
      yield* Effect.gen(function* () {
        roomId = yield* seedRoom();
        yield* admitRoomMessage({
          ...roomSend(roomId),
          payload: { ...roomSend(roomId).payload, mentions: [{ kind: "bot", botId: cedar }] },
        });
        yield* runRoomEffect();
        const sql = yield* SqlClient.SqlClient;
        const [row] = yield* sql<{ commandId: CommandId }>`
        SELECT command_id AS commandId FROM exodus_recipient_deliveries WHERE recipient_bot_id = ${cedar}
      `;
        const delivery = (yield* readRoomDelivery(row!))!;
        deliveryId = delivery.deliveryId;
        // Simulate process crash while delivery row was still dispatching (before settle) and run already persisted failed.
        yield* sql`
        UPDATE exodus_recipient_deliveries
        SET status = 'dispatching', native_thread_id = NULL, native_run_id = NULL
        WHERE delivery_id = ${deliveryId}
      `;
        yield* sql`
        UPDATE exodus_runs
        SET status = 'failed', payload_json = json_set(payload_json, '$.status', 'failed')
        WHERE run_id = ${delivery.nativeRunId!} AND thread_id = ${delivery.threadId}
      `;
      }).pipe(Effect.provide(recoveryLayer(directory)));

      yield* Effect.gen(function* () {
        const reconciled = yield* (yield* RoomRecoveryService).reconcile({ processLost: true });
        assert.equal(reconciled.deliveriesChanged, 1);
        assert.equal(reconciled.effectsRequeued, 0);
        const rejected = (yield* readRoomDelivery({ roomId, deliveryId }))!;
        assert.equal(rejected.status, "rejected");
        assert.equal(rejected.errorCode, "native_rejected");
      }).pipe(Effect.provide(recoveryLayer(directory)));
    }),
);

it.live("wakes Automation budget waiters only after a committed Room reservation release", () =>
  Effect.gen(function* () {
    const directory = yield* makeRecoveryDirectory;
    const hint = DueHint.make();
    yield* Effect.gen(function* () {
      const roomId = yield* seedRoom();
      const sent = yield* admitRoomMessage(roomSend(roomId));
      assert.equal(sent.outcome.kind, "success");
      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<{ commandId: CommandId }>`
        SELECT command_id AS commandId FROM exodus_recipient_deliveries
        WHERE room_id = ${roomId} AND recipient_bot_id = ${cedar}
      `;
      const accepted = (yield* readRoomDelivery({ commandId: row!.commandId }))!;
      const scope = {
        botId: cedar,
        global: false,
        reconciledRetry: undefined,
        deliveryId: accepted.deliveryId,
      };
      assert.isTrue(yield* hasRoomReservationInTx(scope));
      const before = yield* hint.version;
      // A lost native response retains its reservation.
      const unknown = (yield* sql.withTransaction(updateRoomDeliveryStatus(accepted, "unknown")))!;
      assert.isTrue(yield* hasRoomReservationInTx(scope));
      assert.equal(yield* hint.version, before);
      // Controlled receipt settlement: a real rejection releases the claim,
      // but a rolled-back write must not send a false settlement notification.
      yield* Effect.flip(
        sql.withTransaction(
          updateRoomDeliveryStatus(unknown, "rejected", { errorCode: "native_rejected" }).pipe(
            Effect.andThen(Effect.fail("rollback fixture")),
          ),
        ),
      );
      assert.isTrue(yield* hasRoomReservationInTx(scope));
      assert.equal(yield* hint.version, before);
      yield* sql.withTransaction(
        updateRoomDeliveryStatus(unknown, "rejected", {
          errorCode: "native_rejected",
        }),
      );
      assert.isFalse(yield* hasRoomReservationInTx(scope));
      assert.equal(yield* hint.version, before + 1);
    }).pipe(
      Effect.provideService(ObservationExecutionDueHint, hint),
      Effect.provide(recoveryLayer(directory)),
    );
  }),
);
