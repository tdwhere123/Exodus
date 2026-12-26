// @effect-diagnostics-next-line nodeBuiltinImport:off -- The fixture uses Node IPC to synchronize SIGKILL.
import * as NodeChildProcess from "node:child_process";
import { assert, it } from "@effect/vitest";
import {
  RequestId,
  type CommandId,
  type RunId,
  type ThreadId,
  type BotId,
  type DeliveryId,
  type EntityVersion,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import {
  RoomReconcileDeliveryCommand,
  RoomRetryDeliveryCommand,
} from "@exodus/contracts/conversation";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import { ProviderRuntimeRecoveryService } from "../../../../src/execution/reactions/ProviderRuntimeRecoveryService.ts";
import {
  admitRoomMessage,
  readRoomCommandReplay,
} from "../../../../src/conversation/room/admission/roomAdmission.ts";
import { dispatchRoomDeliveryCommand } from "../../../../src/conversation/room/delivery/roomDeliveryCommands.ts";
import {
  listRoomTimelineMessages,
  selectOfficialRoomHistoryForContext,
} from "../../../../src/conversation/room/timeline/roomHistoryQuery.ts";
import { RoomRecoveryService } from "../../../../src/conversation/room/recovery/roomRecoveryService.ts";
import {
  birch,
  cedar,
  crashWindows,
  makeRecoveryDirectory,
  officialText,
  partialReply,
  recoveryLayer,
  roomSend,
  runRoomEffect,
} from "./roomRecovery.testkit.ts";

type CrashWindow = (typeof crashWindows)[number];
const fixturePath = process.env.PATH;

const killAt = Effect.fn("RoomCrashTest.killAt")(function* (directory: string, phase: CrashWindow) {
  const reached = yield* Deferred.make<unknown>();
  const exited = yield* Deferred.make<readonly [number | null, NodeJS.Signals | null]>();
  const child = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const child = NodeChildProcess.fork(
        new URL("./room-crash.fixture.ts", import.meta.url),
        [directory, phase],
        {
          execArgv: [],
          cwd: directory,
          env: { HOME: directory, TMPDIR: "/tmp", PATH: fixturePath },
          stdio: ["ignore", "inherit", "inherit", "ipc"],
        },
      );
      child.once("message", (message) => Deferred.doneUnsafe(reached, Effect.succeed(message)));
      child.once("exit", (code, signal) => {
        Deferred.doneUnsafe(reached, Effect.succeed({ code, signal }));
        Deferred.doneUnsafe(exited, Effect.succeed([code, signal]));
      });
      child.once("error", (error) => {
        Deferred.doneUnsafe(reached, Effect.die(error));
        Deferred.doneUnsafe(exited, Effect.die(error));
      });
      return child;
    }),
    (child) =>
      Effect.sync(() => {
        if (child.exitCode === null && child.signalCode === null && !child.killed) {
          child.kill("SIGKILL");
        }
      }).pipe(Effect.andThen(Deferred.await(exited))),
  );
  assert.equal(yield* Deferred.await(reached), phase);
  assert.isTrue(child.kill("SIGKILL"));
  assert.deepEqual(yield* Deferred.await(exited), [null, "SIGKILL"]);
}, Effect.scoped);

const readDeliveryStates = Effect.fn("RoomCrashTest.readDeliveries")(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    botId: BotId;
    deliveryId: DeliveryId;
    version: EntityVersion;
    commandId: CommandId;
    status: string;
    effectStatus: string;
    attemptCount: number;
    nativeThreadId: ThreadId | null;
    nativeRunId: RunId | null;
  }>`
    SELECT delivery.recipient_bot_id AS botId, delivery.delivery_id AS deliveryId,
           delivery.command_id AS commandId, delivery.status, delivery.version,
           delivery.native_thread_id AS nativeThreadId, delivery.native_run_id AS nativeRunId,
           effect.status AS effectStatus, effect.attempt_count AS attemptCount
    FROM exodus_recipient_deliveries AS delivery
    JOIN exodus_effect_outbox AS effect
      ON json_extract(effect.payload_json, '$.message.messageId') = delivery.command_id
    WHERE effect.effect_type = 'exodus.native.dispatch'
    ORDER BY delivery.rowid
  `;
});

const readNativeCounts = Effect.fn("RoomCrashTest.readNativeCounts")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [counts] = yield* sql<{
    threads: number;
    creates: number;
    dispatches: number;
    messages: number;
  }>`
    SELECT (SELECT count(*) FROM exodus_threads) AS threads,
      (SELECT count(*) FROM exodus_command_receipts
      WHERE command_type = 'thread.create') AS creates,
      (SELECT count(*) FROM exodus_command_receipts
      WHERE command_type = 'message.dispatch' AND status = 'accepted') AS dispatches,
      (SELECT count(*) FROM exodus_domain_events WHERE aggregate_kind = 'thread'
      AND application_event_version = 2 AND event_type = 'message.updated'
      AND json_extract(payload_json, '$.id') LIKE 'room-delivery:%') AS messages
  `;
  return counts;
});

const assertReservations = Effect.fn("RoomCrashTest.assertReservations")(function* (
  phase: CrashWindow,
) {
  const sql = yield* SqlClient.SqlClient;
  const [counts] = yield* sql`
    SELECT (SELECT count(*) FROM exodus_room_messages) AS messages,
      (SELECT count(*) FROM exodus_source_refs) AS sources,
      (SELECT count(*) FROM exodus_recipient_deliveries) AS deliveries,
      (SELECT count(*) FROM exodus_command_receipts, json_each(native_commands_json)) AS nativeRefs,
      (SELECT count(*) FROM exodus_effect_outbox WHERE effect_type = 'exodus.native.dispatch') AS effects
  `;
  const messageCount =
    phase === "before-admission-commit" ? 0 : phase === "during-reply-publication" ? 2 : 1;
  const recipientCount = phase === "before-admission-commit" ? 0 : 2;
  assert.deepEqual(counts, {
    messages: messageCount,
    sources: messageCount,
    deliveries: recipientCount,
    nativeRefs: recipientCount,
    effects: recipientCount,
  });
  const states = (yield* readDeliveryStates()).map(({ botId, status, effectStatus }) => ({
    botId,
    status,
    effectStatus,
  }));
  if (phase === "before-admission-commit") {
    assert.deepEqual(states, []);
    return;
  }
  const [status, effectStatus] =
    phase === "after-native-dispatch" || phase === "before-binding-commit"
      ? ["dispatching", "running"]
      : phase === "between-recipients" || phase === "during-reply-publication"
        ? ["native_accepted", "succeeded"]
        : ["accepted", "pending"];
  assert.deepEqual(states, [
    { botId: cedar, status, effectStatus },
    { botId: birch, status: "accepted", effectStatus: "pending" },
  ]);
});

const assertNativeDeliveries = Effect.fn("RoomCrashTest.assertNativeDeliveries")(function* (
  roomId: RoomId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [message] = yield* listRoomTimelineMessages({ roomId });
  assert.equal(message?.bodyText, officialText);
  assert.equal(message?.publicationStatus, "committed");
  assert.equal(message?.seq, 1);
  assert.deepEqual(yield* readNativeCounts(), {
    threads: 2,
    creates: 0,
    dispatches: 2,
    messages: 2,
  });
  const deliveries = yield* readDeliveryStates();
  assert.deepEqual(
    deliveries.map(({ botId, status, effectStatus, attemptCount }) => ({
      botId,
      status,
      effectStatus,
      attemptCount,
    })),
    [cedar, birch].map((botId) => ({
      botId,
      status: "native_accepted",
      effectStatus: "succeeded",
      attemptCount: 1,
    })),
  );
  for (const delivery of deliveries) {
    const rows = yield* sql`
      SELECT run.run_id AS runId, run.thread_id AS threadId,
        json_extract(snapshot.snapshot_json, '$.explicitSources[0].sourceId') AS sourceId
      FROM exodus_runs AS run
      JOIN exodus_execution_snapshots AS snapshot ON snapshot.run_id = run.run_id
      WHERE json_extract(run.payload_json, '$.userMessageId') = ${delivery.commandId}
    `;
    assert.isNotNull(delivery.nativeRunId);
    assert.isNotNull(delivery.nativeThreadId);
    assert.deepEqual(rows, [
      {
        runId: delivery.nativeRunId,
        threadId: delivery.nativeThreadId,
        sourceId: message?.sourceId,
      },
    ]);
  }
});

it.live.each(crashWindows)("recovers a real SIGKILL %s", (phase) =>
  Effect.gen(function* () {
    const directory = yield* makeRecoveryDirectory;
    yield* killAt(directory, phase);
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const [room] = yield* sql<{ roomId: RoomId }>`SELECT room_id AS roomId FROM exodus_rooms`;
      assert.isDefined(room);
      const { roomId } = room!;
      const envelope = roomSend(roomId);
      const timelineBefore = yield* listRoomTimelineMessages({ roomId });
      const nativeBefore = yield* readNativeCounts();
      yield* assertReservations(phase);
      const previousDispatches = [
        "between-recipients",
        "after-native-dispatch",
        "during-reply-publication",
      ].includes(phase)
        ? 1
        : 0;
      assert.deepEqual(nativeBefore, {
        threads: previousDispatches,
        creates: 0,
        dispatches: previousDispatches,
        messages: previousDispatches,
      });
      const previousReceipt = yield* readRoomCommandReplay(envelope);
      if (phase === "before-admission-commit") assert.isUndefined(previousReceipt);
      else assert.equal(previousReceipt?.outcome.kind, "success");
      const receipt = yield* admitRoomMessage(envelope);
      assert.equal(receipt.outcome.kind, "success");
      assert.deepEqual(yield* admitRoomMessage(envelope), previousReceipt ?? receipt);

      const recovery = yield* RoomRecoveryService;
      const nativeRecovery = yield* ProviderRuntimeRecoveryService.use((native) => native.recover);
      if (phase === "during-reply-publication") assert.equal(nativeRecovery.terminalizedRuns, 1);
      if (phase === "after-native-dispatch") {
        yield* sql`
          CREATE TRIGGER reject_room_effect_settlement
          BEFORE UPDATE OF status ON exodus_effect_outbox
          WHEN OLD.effect_type = 'exodus.native.dispatch' AND NEW.status = 'succeeded'
          BEGIN SELECT RAISE(ABORT, 'Outbox settlement fixture'); END
        `;
        const blocked = yield* Effect.result(recovery.reconcile({ processLost: true }));
        assert.isTrue(Result.isFailure(blocked));
        const [unsettled] = yield* readDeliveryStates();
        assert.include(unsettled!, {
          botId: cedar,
          status: "dispatching",
          effectStatus: "running",
          nativeRunId: null,
          nativeThreadId: null,
          attemptCount: 1,
        });
        yield* sql`DROP TRIGGER reject_room_effect_settlement`;
      }
      assert.deepEqual(yield* recovery.reconcile({ processLost: true }), {
        deliveriesChanged:
          phase === "after-native-dispatch" || phase === "before-binding-commit" ? 1 : 0,
        effectsSettled:
          phase === "after-native-dispatch" || phase === "before-binding-commit" ? 1 : 0,
        effectsRequeued: 0,
        repliesInterrupted: phase === "during-reply-publication" ? 1 : 0,
      });
      assert.deepEqual(yield* readNativeCounts(), nativeBefore);
      const commands: string[] = [];
      const run = runRoomEffect({
        beforeSend: ({ id }) =>
          Effect.sync(() => {
            commands.push(id);
          }),
      });
      if (phase === "before-binding-commit" || phase === "after-native-dispatch") {
        const [cedarDelivery] = yield* readDeliveryStates();
        const retry = dispatchRoomDeliveryCommand({
          command: RoomRetryDeliveryCommand,
          requestId: RequestId.make("recover-room-delivery"),
          payload: { roomId, deliveryId: cedarDelivery!.deliveryId },
        });
        if (phase === "before-binding-commit") {
          assert.equal(cedarDelivery?.status, "unknown");
          assert.equal(cedarDelivery?.effectStatus, "cancelled");
          assert.equal(cedarDelivery?.attemptCount, 1);
          const checked = yield* dispatchRoomDeliveryCommand({
            command: RoomReconcileDeliveryCommand,
            requestId: RequestId.make("check-room-delivery"),
            payload: {
              roomId,
              deliveryId: cedarDelivery!.deliveryId,
              expectedVersion: cedarDelivery!.version,
            },
          });
          assert(checked.outcome.kind === "success");
          assert.equal(checked.outcome.value.status, "unknown");
          assert.equal((yield* Effect.flip(retry))._tag, "target_invalidated");
          assert.isTrue(yield* run);
          assert.lengthOf(commands, 1);
          const [unresolved, delivered] = yield* readDeliveryStates();
          assert.deepEqual(unresolved, cedarDelivery);
          assert.include(delivered!, { botId: birch, status: "native_accepted" });
          assert.deepEqual(yield* readNativeCounts(), {
            threads: 1,
            creates: 0,
            dispatches: 1,
            messages: 1,
          });
          assert.equal((yield* recovery.reconcile({ processLost: true })).effectsRequeued, 0);
          return;
        } else {
          assert.equal(cedarDelivery?.status, "native_accepted");
          assert.equal((yield* Effect.flip(retry))._tag, "target_invalidated");
        }
      }
      for (let i = 0; i < 2 - previousDispatches; i++) assert.isTrue(yield* run);
      assert.lengthOf(commands, 2 - previousDispatches);

      yield* assertNativeDeliveries(roomId);
      if (phase === "during-reply-publication") {
        const [official, partial] = timelineBefore;
        assert.equal(partial?.publicationStatus, "publishing");
        assert.equal(partial?.bodyText, partialReply);
        assert.equal(partial?.seq, 2);
        const timeline = yield* listRoomTimelineMessages({ roomId });
        assert.deepEqual(timeline[0], official);
        assert.include(timeline[1]!, {
          messageId: partial!.messageId,
          sourceId: partial!.sourceId,
          seq: partial!.seq,
          bodyText: partialReply,
          publicationStatus: "interrupted",
        });
        const forNextRecipient = yield* selectOfficialRoomHistoryForContext({
          roomId,
          citedSources: [partial!],
          replyToMessageId: partial!.messageId,
        });
        assert.deepEqual(
          forNextRecipient.items.map(({ message }) => message),
          [official],
        );
        yield* admitRoomMessage({
          ...envelope,
          requestId: RequestId.make("after-interrupted-reply"),
        });
        assert.deepEqual(
          (yield* listRoomTimelineMessages({ roomId })).map(({ seq }) => seq),
          [1, 2, 3],
        );
      }
      assert.deepEqual(yield* recovery.reconcile({ processLost: true }), {
        deliveriesChanged: 0,
        effectsSettled: 0,
        effectsRequeued: 0,
        repliesInterrupted: 0,
      });
    }).pipe(Effect.provide(recoveryLayer(directory)));
  }),
);
