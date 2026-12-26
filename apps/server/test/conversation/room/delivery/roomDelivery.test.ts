import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import { InternalCommandWrites } from "../../../../src/execution/kernel/writeAuthority.ts";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId as NativeMessageId,
  ProjectId,
  RunId,
  BindingId,
  BotId,
  DeliveryId,
  EntityVersion,
  RequestId,
  SourceId,
  ProviderInstanceId,
  ThreadId as NativeThreadId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ProviderRuntimeEntry } from "../../../../src/execution/sessions/ProviderAdapterRegistry.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  MessageId,
  RoomCancelDeliveryCommand,
  RoomReconcileDeliveryCommand,
  RoomRetryDeliveryCommand,
  RoomStopMemberRunCommand,
} from "@exodus/contracts/conversation";
import { SetBotSkillsConfigCommand } from "@exodus/contracts/bot";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import { BindingSend } from "../../../../src/execution/commands/dispatch/bindingSend.ts";
import * as EffectOutbox from "../../../../src/execution/outbox/EffectOutbox.ts";
import { ProjectionStoreV2 } from "../../../../src/execution/projection/ProjectionStore.ts";
import { ProjectStoreV2 } from "../../../../src/workspace/project/store/ProjectStore.ts";
import { ExecutionPolicy } from "../../../../src/execution/binding/executionStart.ts";
import { layerFromAdapters } from "../../../testkit/provider/ProviderAdapterRegistry.testkit.ts";
import { layerWithRegistry } from "../../../testkit/provider/ProviderReplayHarness.ts";
import { PiProviderCapabilitiesV2 } from "../../../testkit/execution/testProviderCapabilities.ts";
import { BindingExecution } from "../../../../src/execution/kernel/BindingExecution.ts";
import { ManagedProjectFolders } from "../../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../../src/execution/provider/registry/ProviderRegistry.ts";
import { admissionLayer } from "../../../execution/binding/Admission.testkit.ts";
import { CommandAdmission } from "../../../../src/execution/binding/CommandAdmission.ts";
import { createRoomInTx } from "../../../../src/conversation/room/crud/roomStore.ts";
import {
  roomDeliveryCommandId,
  roomNativeMessageId,
} from "../../../../src/conversation/room/admission/roomAdmission.ts";
import { dispatchRoomDeliveryCommand } from "../../../../src/conversation/room/delivery/roomDeliveryCommands.ts";
import {
  dispatchRoomDelivery,
  readRoomDelivery,
} from "../../../../src/conversation/room/delivery/roomDeliveryControl.ts";
import {
  type BindingDelivery,
  ExodusDispatchEffect,
  isRoomDeliveryMessage,
  nativeCommandReferences,
} from "../../../../src/execution/binding/DispatchEffect.ts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const a = BotId.make("delivery-a");
const b = BotId.make("delivery-b");
const pi = ProviderInstanceId.make("pi");
const when = "2026-11-26T00:00:00.000Z";
const requestId = RequestId.make("delivery-fixture");
const sourceId = SourceId.make("room-source");
const messageId = MessageId.make("room-message");
const layer = Layer.mergeAll(
  admissionLayer,
  Layer.mock(BindingExecution)({}),
  Layer.mock(ProjectStoreV2)({}),
  Layer.mock(ExecutionPolicy)({}),
  Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "/tmp" }),
  Layer.mock(ProviderInstanceRegistry)({}),
  Layer.mock(ProviderRegistry)({}),
).pipe(
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "delivery-" })),
  Layer.provideMerge(NodeServices.layer),
);
const nativeLayer = Layer.merge(
  layer,
  layerWithRegistry(
    { name: "room-member-controls" },
    layerFromAdapters([
      {
        instanceId: pi,
        driver: PI_DRIVER_KIND,
        continuationKey: `test:instance:${pi}`,
        enabled: true,
        getCapabilities: () => Effect.succeed(PiProviderCapabilitiesV2),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: () => Effect.die("Room queue control must not open a provider session"),
      } as ProviderRuntimeEntry,
    ]),
    { databaseLayer: Sqlite.layerMemory, runEffectWorker: false },
  ),
);

const seed = Effect.fn("RoomDeliveryTest.seed")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
    VALUES (${a}, 'A', 'green', 'active', 1, ${when}, ${when}),
      (${b}, 'B', 'blue', 'active', 1, ${when}, ${when})
  `;
  const {
    result: { room },
  } = yield* sql.withTransaction(
    createRoomInTx({
      name: "Delivery Room",
      coordinatorBotId: a,
      memberBotIds: [b],
    }),
  );
  const command = <
    K extends
      | typeof RoomCancelDeliveryCommand
      | typeof RoomReconcileDeliveryCommand
      | typeof RoomRetryDeliveryCommand
      | typeof RoomStopMemberRunCommand,
  >(
    type: K,
    extra: Omit<CommandEnvelope<K>["payload"], "roomId">,
  ): CommandEnvelope<K> =>
    ({
      command: type,
      requestId: RequestId.make(type),
      payload: { roomId: room.roomId, ...extra },
    }) as CommandEnvelope<K>;
  const fixture = [a, b].map((botId) => {
    const deliveryId = DeliveryId.make(`delivery:${botId}`);
    const commandId = roomDeliveryCommandId(deliveryId, 0);
    return {
      botId,
      deliveryId,
      commandId,
      roomId: room.roomId,
      threadId: NativeThreadId.make(`thread:${botId}`),
      bindingId: BindingId.make(`binding:${botId}`),
      request: {
        type: "exodus.native.dispatch",
        create: null,
        message: {
          type: "message.dispatch",
          messageId: roomNativeMessageId(commandId),
          text: "Shared message",
          dispatchMode: { type: "queue_after_active" },
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
      } satisfies ExodusDispatchEffect,
    };
  });
  const admission = yield* CommandAdmission;
  yield* admission.admit(
    {
      requestId,
      command: SetBotSkillsConfigCommand,
      expectedVersion: null,
      payload: { botId: a, skills: [] },
    },
    Effect.gen(function* () {
      yield* sql`
      INSERT INTO exodus_source_refs (source_id, owner_kind, owner_id, native_kind, native_scope_id,
        native_id, author_kind, revision, digest, publication_status, created_at)
      VALUES (${sourceId}, 'room', ${room.roomId}, 'room_message', ${room.roomId},
        ${messageId}, 'user', 1, 'digest', 'committed', ${when})
    `;
      yield* sql`
      INSERT INTO exodus_room_messages (message_id, room_id, seq, source_id, author_kind,
        revision, publication_status, body_text, created_at, updated_at)
      VALUES (${messageId}, ${room.roomId}, 1, ${sourceId}, 'user', 1, 'committed', 'Shared message',
        ${when}, ${when})
    `;
      for (const recipient of fixture) {
        const { botId, deliveryId, commandId, threadId, bindingId } = recipient;
        yield* sql`
        INSERT INTO exodus_execution_bindings (binding_id, conversation_id, bot_id, kind, generation,
          cwd, thread_id, status, version, created_at, updated_at)
        VALUES (${bindingId}, ${room.conversationId}, ${botId}, 'room_member', 1,
          '/tmp/room-fixture', ${threadId}, 'valid', 1, ${when}, ${when})
      `;
        yield* sql`
        INSERT INTO exodus_recipient_deliveries (delivery_id, room_id, message_id, message_revision,
          recipient_bot_id, binding_id, binding_generation, command_id, frozen_input_json,
          status, version, created_at, updated_at)
        VALUES (${deliveryId}, ${room.roomId}, ${messageId}, 1, ${botId}, ${bindingId}, 1, ${commandId},
          json_object('bindingGeneration', 1, 'dispatchRequestId', ${requestId},
            'roomRevision', 1, 'memberRevision', 1, 'coordinatorBotId', ${a},
            'modelSelection', json_object('instanceId', ${pi}, 'model', 'fixture/model', 'effort', 'medium'),
            'sources', json_array(json_object('sourceId', ${sourceId}, 'revision', 1)),
            'inputs', json_object(),
            'queueControl', json_object('observedPauseVersion', NULL, 'disposition', NULL)),
          'accepted', 1, ${when}, ${when})
      `;
      }
      return { value: [], changes: [], effects: fixture };
    }),
  );
  return { sql, command, first: fixture[0]!, second: fixture[1]! };
});

const runFor = (threadId: ThreadId) => RunId.make(`run:${threadId}`);
const nativeReceipt = Effect.fn("RoomDeliveryTest.nativeReceipt")(function* (input: {
  commandId: CommandId;
  threadId: ThreadId;
  messageId: string;
  accepted: boolean;
}) {
  const sql = yield* SqlClient.SqlClient;
  const { commandId, threadId, messageId, accepted } = input;
  yield* sql`
    INSERT INTO exodus_command_receipts
      (command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, error, command_type)
    VALUES (${commandId}, 'thread', ${threadId}, ${when}, 0, ${accepted ? "accepted" : "rejected"},
      ${accepted ? null : "Fixture rejection"}, 'message.dispatch')
  `;
  if (accepted) {
    yield* sql`
      INSERT INTO exodus_domain_events
        (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, command_id,
          actor_kind, payload_json, metadata_json, application_event_version)
      VALUES (${commandId}, 'thread', ${threadId}, 1, 'run.created', ${when}, ${commandId}, 'user',
        json_object('id', ${runFor(threadId)}, 'userMessageId', ${messageId}), '{}', 2)
    `;
  }
});

const effects = Effect.fn("RoomDeliveryTest.effects")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    id: string;
    threadId: ThreadId;
    payload: string;
    status: string;
    outcomeCode: string | null;
  }>`
    SELECT effect_id AS id, thread_id AS threadId, payload_json AS payload, status,
           outcome_code AS outcomeCode
    FROM exodus_effect_outbox WHERE effect_type = 'exodus.native.dispatch' ORDER BY rowid
  `;
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(ExodusDispatchEffect));
  return yield* Effect.forEach(rows, (row) =>
    decode(row.payload).pipe(Effect.map((request) => ({ ...row, request }))),
  );
});

it.effect("cancels only the pending effect for the target recipient", () =>
  Effect.gen(function* () {
    const { first, second, command } = yield* seed();
    const result = yield* dispatchRoomDeliveryCommand(
      command(RoomCancelDeliveryCommand, { deliveryId: first.deliveryId }),
    );
    assert.equal(result.outcome.kind, "success");
    assert.equal((yield* readRoomDelivery(first))?.status, "cancelled");
    assert.equal((yield* readRoomDelivery(second))?.status, "accepted");
    assert.deepEqual(
      (yield* effects()).map(({ status, outcomeCode }) => ({ status, outcomeCode })),
      [
        { status: "cancelled", outcomeCode: "cancelled" },
        { status: "pending", outcomeCode: null },
      ],
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("cannot cancel a recipient once its dispatch lease is claimed", () =>
  Effect.gen(function* () {
    const { first, second, command } = yield* seed();
    const sql = yield* SqlClient.SqlClient;
    const outbox = yield* EffectOutbox.ExecutionOutbox;
    const item = Option.getOrThrow(yield* outbox.claimNext({ workerId: "active-worker" }));
    const recipient = item.threadId === first.threadId ? first : second;
    const request = command(RoomCancelDeliveryCommand, { deliveryId: recipient.deliveryId });
    assert.deepEqual((yield* dispatchRoomDeliveryCommand(request)).outcome, {
      kind: "error",
      error: { _tag: "target_invalidated" },
    });
    assert.equal((yield* readRoomDelivery(first))?.status, "accepted");
    assert.equal((yield* readRoomDelivery(second))?.status, "accepted");
    assert.deepEqual(
      yield* sql`
      SELECT status, lease_owner, attempt_count FROM exodus_effect_outbox
      WHERE effect_id = ${item.id}
    `,
      [{ status: "running", lease_owner: "active-worker", attempt_count: 1 }],
    );
  }).pipe(Effect.provide(Layer.provideMerge(EffectOutbox.layer, layer))),
);

it.effect("surfaces native acceptance and rejection independently", () =>
  Effect.gen(function* () {
    const { first, second } = yield* seed();
    const send = Effect.fn("RoomDeliveryTest.send")(function* (delivery: BindingDelivery) {
      const {
        threadId,
        request: {
          message: { messageId },
        },
      } = delivery;
      assert.isTrue(isRoomDeliveryMessage(messageId));
      const [reference] = nativeCommandReferences(delivery);
      const accepted = threadId === first.threadId;
      yield* nativeReceipt({ commandId: reference!.commandId, threadId, messageId, accepted });
      if (!accepted) return yield* Effect.fail("Fixture rejection");
    });
    for (const effect of yield* effects()) {
      yield* dispatchRoomDelivery(effect, send, "30 seconds");
      yield* dispatchRoomDelivery(
        effect,
        () => Effect.die("Duplicate Room dispatch"),
        "30 seconds",
      );
    }
    assert.equal((yield* readRoomDelivery(first))?.status, "native_accepted");
    assert.equal((yield* readRoomDelivery(second))?.status, "rejected");
  }).pipe(Effect.provide(layer)),
);

it.effect("repairs an unknown delivery from the native receipt without a duplicate dispatch", () =>
  Effect.gen(function* () {
    const { sql, first, command } = yield* seed();
    const [effect] = yield* effects();
    const [reference] = nativeCommandReferences(effect!);
    yield* sql`UPDATE exodus_recipient_deliveries SET status = 'unknown' WHERE delivery_id = ${first.deliveryId}`;
    const request = command(RoomReconcileDeliveryCommand, {
      deliveryId: first.deliveryId,
      expectedVersion: EntityVersion.make(1),
    });
    yield* sql`UPDATE exodus_effect_outbox SET status = 'succeeded', outcome_code = 'succeeded'`;
    const unknown = yield* dispatchRoomDeliveryCommand(request);
    assert(unknown.outcome.kind === "success");
    assert.equal(unknown.outcome.value.status, "unknown");
    assert.equal(
      (yield* Effect.flip(
        dispatchRoomDeliveryCommand(
          command(RoomRetryDeliveryCommand, { deliveryId: first.deliveryId }),
        ),
      ))._tag,
      "target_invalidated",
    );
    yield* nativeReceipt({
      commandId: reference!.commandId,
      threadId: first.threadId,
      messageId: reference!.messageId!,
      accepted: true,
    });
    assert.deepEqual(yield* dispatchRoomDeliveryCommand(request), unknown);
    const check = { ...request, requestId: RequestId.make("check-late-receipt") };
    const receipt = yield* dispatchRoomDeliveryCommand(check);
    assert.equal(receipt.outcome.kind, "success");
    assert.deepEqual(yield* dispatchRoomDeliveryCommand(check), receipt);
    const stale = yield* dispatchRoomDeliveryCommand({
      ...request,
      requestId: RequestId.make("stale"),
    });
    assert(stale.outcome.kind === "error");
    assert.equal(stale.outcome.error._tag, "version_conflict");
    const repaired = yield* readRoomDelivery(first);
    assert.equal(repaired?.status, "native_accepted");
    assert.equal(repaired?.nativeRunId, runFor(first.threadId));
    assert.equal(repaired?.retryCount, 0);
    assert.lengthOf(yield* effects(), 2);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "rejects cancellation during dispatch and only records a late native refusal on check",
  () =>
    Effect.gen(function* () {
      const { sql, first, second, command } = yield* seed();
      const [effect] = yield* effects();
      const [reference] = nativeCommandReferences(effect!);
      const payload = { deliveryId: first.deliveryId, expectedVersion: EntityVersion.make(1) };
      yield* sql`UPDATE exodus_recipient_deliveries SET status = 'dispatching' WHERE delivery_id = ${first.deliveryId}`;
      const cancel = yield* dispatchRoomDeliveryCommand(
        command(RoomCancelDeliveryCommand, payload),
      );
      assert.deepEqual(cancel.outcome, { kind: "error", error: { _tag: "target_invalidated" } });
      assert.equal((yield* readRoomDelivery(first))?.status, "dispatching");
      yield* sql`UPDATE exodus_recipient_deliveries SET status = 'unknown' WHERE delivery_id = ${first.deliveryId}`;
      yield* nativeReceipt({
        commandId: reference!.commandId,
        threadId: first.threadId,
        messageId: reference!.messageId!,
        accepted: false,
      });
      const checked = yield* dispatchRoomDeliveryCommand(
        command(RoomReconcileDeliveryCommand, payload),
      );
      assert(checked.outcome.kind === "success");
      assert.include(checked.outcome.value, {
        status: "rejected",
        version: EntityVersion.make(2),
        retryCount: 0,
      });
      assert.equal((yield* readRoomDelivery(second))?.status, "accepted");
      assert.lengthOf(yield* effects(), 2);
    }).pipe(Effect.provide(layer)),
);

it.effect("reconciles a rejected delivery to its durably accepted native run", () =>
  Effect.gen(function* () {
    const { sql, first, command } = yield* seed();
    const [effect] = yield* effects();
    const [reference] = nativeCommandReferences(effect!);
    yield* nativeReceipt({
      commandId: reference!.commandId,
      threadId: first.threadId,
      messageId: reference!.messageId!,
      accepted: true,
    });
    yield* sql`UPDATE exodus_recipient_deliveries SET status = 'rejected' WHERE delivery_id = ${first.deliveryId}`;
    const receipt = yield* dispatchRoomDeliveryCommand(
      command(RoomRetryDeliveryCommand, { deliveryId: first.deliveryId }),
    );
    assert.equal(receipt.outcome.kind, "success");
    assert.include(yield* readRoomDelivery(first), {
      status: "native_accepted",
      commandId: first.commandId,
      nativeRunId: runFor(first.threadId),
      retryCount: 0,
    });
    assert.lengthOf(yield* effects(), 2);
  }).pipe(Effect.provide(layer)),
);

it.effect("rejects a stop request naming another member's active run", () =>
  Effect.gen(function* () {
    const { sql, first, second, command } = yield* seed();
    const runId = runFor(second.threadId);
    yield* sql`
      INSERT INTO exodus_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES (${runId}, ${second.threadId}, 1, 'pi', 'running', ${when},
        json_object('activeAttemptId', 'active-attempt'))
    `;
    const stop = dispatchRoomDeliveryCommand;
    const wrong = yield* Effect.flip(stop(command(RoomStopMemberRunCommand, { botId: a, runId })));
    assert.equal(wrong._tag, "target_invalidated");
    assert.equal((yield* readRoomDelivery(first))?.status, "accepted");
    assert.equal((yield* readRoomDelivery(second))?.status, "accepted");
  }).pipe(Effect.provide(layer)),
);

const startRecipient = Effect.fn("RoomDeliveryTest.startRecipient")(function* ({
  threadId,
  request,
}: Effect.Success<ReturnType<typeof seed>>["first"]) {
  const native = yield* InternalCommandWrites;
  const projections = yield* ProjectionStoreV2;
  const modelSelection = { instanceId: pi, model: "fixture/model" };
  yield* native({
    type: "thread.create",
    commandId: CommandId.make(`create:${threadId}`),
    threadId,
    title: threadId,
    projectId: ProjectId.make("room-fixture"),
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const messageId = NativeMessageId.make(`active:${threadId}`);
  yield* native({
    ...request.message,
    commandId: CommandId.make(`start:${threadId}`),
    threadId,
    messageId,
    modelSelection,
    dispatchMode: { type: "start_immediately" },
  });
  const projection = yield* projections.getThreadProjection(threadId);
  return projection.runs.find((run) => run.userMessageId === messageId)!;
});

it.effect("reserves Room control requests before native effects and reconciles replay", () =>
  Effect.gen(function* () {
    const { sql, first, second, command } = yield* seed();
    const admission = yield* CommandAdmission;
    const execution = yield* BindingExecution;
    const projections = yield* ProjectionStoreV2;
    const running = yield* startRecipient(first);
    yield* startRecipient(second);
    const send = yield* BindingSend;
    for (const effect of yield* effects()) yield* dispatchRoomDelivery(effect, send, "30 seconds");
    const firstBefore = yield* projections.getThreadProjection(first.threadId);
    const secondBefore = yield* projections.getThreadProjection(second.threadId);
    const queued = firstBefore.runs.find(
      (run) => run.userMessageId === first.request.message.messageId,
    )!;
    assert.equal(queued.status, "queued");
    const stopRequest = command(RoomStopMemberRunCommand, { botId: a, runId: running.id });
    const cancelRequest = command(RoomCancelDeliveryCommand, { deliveryId: first.deliveryId });
    const dispatched: string[] = [];
    const dependencies = Layer.mock(BindingExecution)({
      dispatchBindingControl: Effect.fn("RoomDeliveryTest.dispatchControl")(function* (
        nativeCommand: Parameters<typeof execution.dispatchBindingControl>[0],
      ) {
        const request = nativeCommand.type === "run.interrupt" ? stopRequest : cancelRequest;
        // Race another command at the last boundary before the native mutation.
        const conflict =
          nativeCommand.type === "run.interrupt"
            ? yield* admission
                .admit(
                  { ...cancelRequest, requestId: request.requestId },
                  Effect.die("A different fingerprint may not enter its write"),
                )
                .pipe(Effect.flip, Effect.orDie)
            : yield* admission
                .admit(
                  { ...stopRequest, requestId: request.requestId },
                  Effect.die("A different fingerprint may not enter its write"),
                )
                .pipe(Effect.flip, Effect.orDie);
        assert.deepEqual(conflict, { _tag: "request_conflict", requestId: request.requestId });
        const [nativeReceipt] = yield* sql`
          SELECT 1 FROM exodus_command_receipts WHERE command_id = ${nativeCommand.commandId}
        `.pipe(Effect.orDie);
        assert.isUndefined(nativeReceipt);
        dispatched.push(nativeCommand.type);
        yield* execution.dispatchBindingControl(nativeCommand);
      }),
    });
    const stop = dispatchRoomDeliveryCommand;
    const receipt = yield* stop(stopRequest).pipe(Effect.provide(dependencies));
    assert.equal(receipt.outcome.kind, "success");
    assert.equal(
      (yield* projections.getThreadProjection(first.threadId)).thread.queuePause?.hold?.reason,
      "user_stop",
    );
    assert.deepEqual(yield* stop(stopRequest).pipe(Effect.provide(dependencies)), receipt);
    const cancel = dispatchRoomDeliveryCommand;
    yield* sql`
      CREATE TRIGGER fail_room_control_finalization
      BEFORE UPDATE OF outcome_json ON exodus_command_receipts
      WHEN json_type(OLD.outcome_json, '$.nativeControlIntent') = 'object'
      BEGIN SELECT RAISE(ABORT, 'simulated receipt finalization failure'); END;
    `;
    const failed = yield* cancel(cancelRequest).pipe(Effect.provide(dependencies), Effect.flip);
    assert.equal(failed._tag, "internal_fault");
    assert.equal((yield* readRoomDelivery(first))?.status, "native_accepted");
    const [pending] = yield* sql<{ receiptId: string }>`
      SELECT receipt_id AS receiptId FROM exodus_command_receipts
      WHERE request_id = ${cancelRequest.requestId}
        AND json_extract(outcome_json, '$.error._tag') = 'unknown_outcome'
    `;
    assert.isDefined(pending);
    yield* sql`DROP TRIGGER fail_room_control_finalization`;
    const cancelled = yield* cancel(cancelRequest).pipe(Effect.provide(dependencies));
    assert.equal(cancelled.outcome.kind, "success");
    assert.equal(cancelled.receiptId, pending!.receiptId);
    assert.deepEqual(yield* cancel(cancelRequest).pipe(Effect.provide(dependencies)), cancelled);
    assert.deepEqual(dispatched, ["run.interrupt", "queued-run.cancel"]);
    const firstAfter = yield* projections.getThreadProjection(first.threadId);
    assert.equal(firstAfter.runs.find((run) => run.id === queued.id)?.status, "cancelled");
    assert.deepEqual(yield* projections.getThreadProjection(second.threadId), secondBefore);
    assert.equal((yield* readRoomDelivery(first))?.status, "cancelled");
    assert.equal((yield* readRoomDelivery(second))?.status, "native_accepted");
  }).pipe(Effect.provide(nativeLayer)),
);

it.effect("keeps a hold established after a Room delivery was admitted", () =>
  Effect.gen(function* () {
    const { first, second, command } = yield* seed();
    const native = yield* InternalCommandWrites;
    const execution = yield* BindingExecution;
    const projections = yield* ProjectionStoreV2;
    const active = yield* startRecipient(first);
    yield* startRecipient(second);
    yield* native({
      ...first.request.message,
      commandId: CommandId.make("prior-queued-message"),
      messageId: NativeMessageId.make("prior-queued-message"),
      threadId: first.threadId,
      modelSelection: { instanceId: pi, model: "fixture/model" },
    });
    const stop = dispatchRoomDeliveryCommand;
    const receipt = yield* stop(
      command(RoomStopMemberRunCommand, { botId: a, runId: active.id }),
    ).pipe(
      Effect.provide(
        Layer.mock(BindingExecution)({
          dispatchBindingControl: execution.dispatchBindingControl,
        }),
      ),
    );
    assert.equal(receipt.outcome.kind, "success");
    const paused = yield* projections.getThreadProjection(first.threadId);
    assert.isNotNull(paused.thread.queuePause?.hold);
    assert.deepEqual((yield* readRoomDelivery(first))?.frozenInput.queueControl, {
      observedPauseVersion: null,
      disposition: null,
    });

    const send = yield* BindingSend;
    for (const effect of yield* effects()) yield* dispatchRoomDelivery(effect, send, "30 seconds");

    const after = yield* projections.getThreadProjection(first.threadId);
    assert.deepEqual(after.thread.queuePause, paused.thread.queuePause);
    assert.equal(
      after.runs.find((run) => run.userMessageId === "prior-queued-message")?.status,
      "queued",
    );
    assert.isUndefined(
      after.runs.find((run) => run.userMessageId === first.request.message.messageId),
    );
    assert.equal((yield* readRoomDelivery(first))?.status, "rejected");
    assert.equal((yield* readRoomDelivery(second))?.status, "native_accepted");
  }).pipe(Effect.provide(nativeLayer)),
);
