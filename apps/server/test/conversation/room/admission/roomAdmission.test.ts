import { assert, it } from "@effect/vitest";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import {
  ProjectId,
  ProviderInstanceId,
  BotId,
  RequestId,
  type DeliveryId,
} from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import { CommandError, type CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  MessageId,
  RoomRetryDeliveryCommand,
  RoomSendMessageCommand,
} from "@exodus/contracts/conversation";
import type { ProviderInstance } from "@exodus/provider-core/server/driver";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProjectStore from "../../../../src/workspace/project/store/ProjectStore.ts";
import { ExecutionPolicy } from "../../../../src/execution/binding/executionStart.ts";
import { ManagedProjectFolders } from "../../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import { admissionLayer } from "../../../execution/binding/Admission.testkit.ts";
import {
  layerRoomDeliveryDispatch,
  makeCommandDispatch,
} from "../../../../src/composition/runtime/CommandDispatch.ts";
import * as PersonaFixture from "../../../bot/persona/storage/Persona.testkit.ts";
import {
  createRoomInTx,
  removeRoomMemberInTx,
} from "../../../../src/conversation/room/crud/roomStore.ts";
import { dispatchRoomDeliveryCommand } from "../../../../src/conversation/room/delivery/roomDeliveryCommands.ts";
import { readRoomDelivery } from "../../../../src/conversation/room/delivery/roomDeliveryControl.ts";
import { BindingExecution } from "../../../../src/execution/kernel/BindingExecution.ts";
import { admitRoomMessage } from "../../../../src/conversation/room/admission/roomAdmission.ts";

const first = BotId.make("room-first");
const second = BotId.make("room-second");
const pi = ProviderInstanceId.make("pi-room-test");
const scratchId = ProjectId.make("room-scratch-project");
const time = "2026-11-26T00:00:00.000Z";
const model = "fixture/model";
const encodeCommandError = Schema.encodeEffect(CommandError);

const provider: ServerProvider = {
  instanceId: pi,
  driver: PI_DRIVER_KIND,
  enabled: true,
  installed: true,
  version: "1.6.0",
  status: "ready",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: time,
  models: [{ slug: model, name: "Fixture", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
};
const instance = {
  driverKind: PI_DRIVER_KIND,
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed(provider) },
} as ProviderInstance;
const layer = Layer.mergeAll(
  admissionLayer,
  ServerSettings.layerTest(),
  ProjectStore.layer,
  Layer.mock(BindingExecution)({}),
  Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([provider]) }),
  Layer.mock(ProviderInstanceRegistry)({ getInstance: () => Effect.succeed(instance) }),
  Layer.mock(ManagedProjectFolders)({
    namedProjectsRoot: "/tmp",
    ensureScratchProject: Effect.succeed({ projectId: scratchId }),
    isScratchProject: (id) => Effect.succeed(id === scratchId),
    folderForThread: () => Effect.die("Fixture folder was not set"),
  }),
  Layer.mock(ExecutionPolicy)({
    resolve: ({ thread }) =>
      Effect.succeed({
        cwd: thread.worktreePath,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        workspaceResolution: { cwdSource: "worktreePath", multiRootDegraded: false },
      }),
  }),
).pipe(Layer.provideMerge(PersonaFixture.layer));

const seed = Effect.fn("RoomAdmissionTest.seed")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "room-managed-scratch-" });
  const managed = yield* ManagedProjectFolders;
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, default_provider_instance_id, default_model,
      default_effort, version, created_at, updated_at
    ) VALUES
      (${first}, 'Cedar', 'green', 'active', ${pi}, ${model}, 'medium', 1, ${time}, ${time}),
      (${second}, 'Birch', 'blue', 'active', ${pi}, ${model}, 'medium', 1, ${time}, ${time})
  `;
  const {
    result: { room },
  } = yield* sql.withTransaction(
    createRoomInTx({
      name: "Planning Room",
      coordinatorBotId: first,
      memberBotIds: [second],
    }),
  );
  const envelope: CommandEnvelope<typeof RoomSendMessageCommand> = {
    requestId: RequestId.make("send-room-message"),
    command: RoomSendMessageCommand,
    payload: {
      roomId: room.roomId,
      text: "Official message",
      mentions: [
        { kind: "bot" as const, botId: first },
        { kind: "bot" as const, botId: second },
      ],
    },
  };
  const folders: ManagedProjectFolders["Service"] = {
    ...managed,
    folderForThread: ({ threadId }) => {
      const folder = `${root}/${threadId}`;
      return fs.makeDirectory(folder).pipe(Effect.as(Option.some(folder)), Effect.orDie);
    },
  };
  const send = (request = envelope) =>
    admitRoomMessage(request).pipe(Effect.provideService(ManagedProjectFolders, folders));
  return { sql, room, root, envelope, send, folders };
});

it.effect("records history without an active coordinator or any execution resources", () =>
  Effect.gen(function* () {
    const { sql, room, envelope, send, root } = yield* seed();
    const fs = yield* FileSystem.FileSystem;
    yield* sql`UPDATE exodus_bots SET lifecycle = 'archived' WHERE bot_id = ${first}`;
    const payload = { roomId: room.roomId, text: "Read this later", recordOnly: true };
    for (const extra of [
      { mentions: [{ kind: "bot" as const, botId: second }] },
      { replyToMessageId: MessageId.make("missing-message") },
      { text: "   " },
    ]) {
      const error = yield* Effect.flip(send({ ...envelope, payload: { ...payload, ...extra } }));
      assert.equal(error._tag, "target_invalidated");
    }
    const record = { ...envelope, payload };
    const receipt = yield* send(record);
    assert.equal(receipt.outcome.kind, "success");
    assert.deepEqual(yield* send(record), receipt);
    const conflict = yield* Effect.flip(
      send({ ...envelope, payload: { ...payload, recordOnly: false } }),
    );
    assert.equal(conflict._tag, "request_conflict");
    assert.deepEqual(
      yield* sql`
      SELECT m.seq, m.body_text AS text FROM exodus_room_messages m
      JOIN exodus_source_refs s ON s.source_id = m.source_id AND s.owner_id = m.room_id
    `,
      [{ seq: 1, text: payload.text }],
    );
    assert.deepEqual(
      yield* sql`
      SELECT (SELECT COUNT(*) FROM exodus_recipient_deliveries) AS deliveries,
             (SELECT COUNT(*) FROM exodus_effect_outbox) AS effects,
             (SELECT COUNT(*) FROM exodus_execution_bindings) AS bindings,
             (SELECT COUNT(*) FROM exodus_execution_snapshots) AS snapshots
    `,
      [{ deliveries: 0, effects: 0, bindings: 0, snapshots: 0 }],
    );
    assert.deepEqual(yield* fs.readDirectory(root), []);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "commits one official source, both delivery snapshots and outbox effects in the receipt transaction",
  () =>
    Effect.gen(function* () {
      const { sql, envelope, send, root } = yield* seed();
      const receipt = yield* send();
      assert.equal(receipt.outcome.kind, "success");
      const [message] = yield* sql<{ sourceId: string; seq: number }>`
      SELECT source_id AS sourceId, seq FROM exodus_room_messages
    `;
      assert.isDefined(message);
      assert.equal(message!.seq, 1);
      assert.deepEqual(
        yield* sql`
      SELECT source_id AS sourceId, author_kind AS author, owner_kind AS owner FROM exodus_source_refs
    `,
        [{ sourceId: message!.sourceId, author: "user", owner: "room" }],
      );
      assert.deepEqual(
        yield* sql`
      SELECT json_extract(frozen_input_json, '$.sources[0].sourceId') AS sourceId, status
      FROM exodus_recipient_deliveries ORDER BY recipient_bot_id
    `,
        [first, second].map(() => ({ sourceId: message!.sourceId, status: "accepted" })),
      );
      assert.deepEqual(
        yield* sql`
      SELECT json_extract(snapshot_json, '$.explicitSources[0].sourceId') AS sourceId,
             json_array_length(json_extract(snapshot_json, '$.allowedSkillIds')) AS skills
      FROM exodus_execution_snapshots
    `,
        [first, second].map(() => ({ sourceId: message!.sourceId, skills: 0 })),
      );
      const bindings = yield* sql<{ project_id: string | null; cwd: string }>`
      SELECT project_id, cwd FROM exodus_execution_bindings
    `;
      assert.lengthOf(bindings, 2);
      for (const row of bindings) {
        assert.isNull(row.project_id);
        assert.isTrue(row.cwd.startsWith(root + "/"));
      }
      assert.notEqual(bindings[0]!.cwd, bindings[1]!.cwd);
      assert.deepEqual(
        yield* sql`
      SELECT COUNT(*) AS count FROM exodus_effect_outbox
      WHERE effect_type = 'exodus.native.dispatch' AND json_extract(payload_json, '$.snapshotId') IS NOT NULL
    `,
        [{ count: 2 }],
      );
      assert.deepEqual(yield* send(), receipt);
      const conflict = yield* Effect.flip(
        send({ ...envelope, payload: { ...envelope.payload, text: "different" } }),
      );
      assert.equal(conflict._tag, "request_conflict");
      assert.deepEqual(yield* sql`SELECT next_seq AS seq FROM exodus_rooms`, [{ seq: 2 }]);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "revalidates a human roster snapshot before commit and never substitutes the coordinator",
  () =>
    Effect.gen(function* () {
      const { sql, room, envelope, folders } = yield* seed();
      let prepared = 0;
      const changingFolders: ManagedProjectFolders["Service"] = {
        ...folders,
        folderForThread: (input) =>
          folders.folderForThread(input).pipe(
            Effect.tap(() => {
              prepared++;
              return prepared === 2
                ? sql
                    .withTransaction(
                      removeRoomMemberInTx({
                        roomId: room.roomId,
                        botId: second,
                        expectedRevision: room.revision,
                      }),
                    )
                    .pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie)
                : Effect.void;
            }),
          ),
      };
      const result = yield* admitRoomMessage(envelope).pipe(
        Effect.provideService(ManagedProjectFolders, changingFolders),
      );
      assert.equal(prepared, 2);
      assert.deepEqual(result.outcome, { kind: "error", error: { _tag: "target_invalidated" } });
      assert.deepEqual(
        yield* sql`
      SELECT (SELECT COUNT(*) FROM exodus_room_messages) AS messages,
          (SELECT COUNT(*) FROM exodus_recipient_deliveries) AS deliveries,
          (SELECT COUNT(*) FROM exodus_effect_outbox) AS effects,
          (SELECT next_seq FROM exodus_rooms) AS seq
    `,
        [{ messages: 0, deliveries: 0, effects: 0, seq: 1 }],
      );
    }).pipe(Effect.provide(layer)),
);

it.effect("uses the Room project only for the recipient with a live grant", () =>
  Effect.gen(function* () {
    const { sql, room, send, root } = yield* seed();
    const projectId = ProjectId.make("room-project");
    yield* sql`
      INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${projectId}, 'Project', ${root}, '[]', ${time}, ${time})
    `;
    yield* sql`UPDATE exodus_rooms SET project_id = ${projectId} WHERE room_id = ${room.roomId}`;
    yield* sql`
      INSERT INTO exodus_bot_project_grants (bot_id, project_id, status, revision, created_at, updated_at)
      VALUES (${first}, ${projectId}, 'active', 1, ${time}, ${time})
    `;
    assert.equal((yield* send()).outcome.kind, "success");
    assert.deepEqual(
      yield* sql`
      SELECT bot_id AS botId, project_id AS projectId FROM exodus_execution_bindings ORDER BY bot_id
    `,
      [
        { botId: first, projectId },
        { botId: second, projectId: null },
      ],
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("retries only the rejected recipient and allocates a clean binding generation", () =>
  Effect.gen(function* () {
    const { sql, room, send, folders } = yield* seed();
    assert.equal((yield* send()).outcome.kind, "success");
    const [a, b] = yield* sql<{ deliveryId: DeliveryId }>`
      SELECT delivery_id AS deliveryId FROM exodus_recipient_deliveries ORDER BY recipient_bot_id
    `;
    yield* sql`
      UPDATE exodus_recipient_deliveries SET status = 'native_accepted', native_thread_id =
        (SELECT thread_id FROM exodus_execution_bindings WHERE bot_id = ${first})
      WHERE delivery_id = ${a!.deliveryId}
    `;
    yield* sql`UPDATE exodus_recipient_deliveries SET status = 'rejected' WHERE delivery_id = ${b!.deliveryId}`;
    const original = yield* readRoomDelivery({ roomId: room.roomId, deliveryId: b!.deliveryId });
    yield* sql`
      INSERT INTO exodus_command_receipts
        (command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, error, command_type)
      SELECT json_extract(native.value, '$.commandId'), 'thread', ${original!.threadId}, ${time},
        0, 'rejected', 'Native dispatch refused the target', 'message.dispatch'
      FROM exodus_command_receipts AS receipt, json_each(receipt.native_commands_json) AS native
      WHERE receipt.request_id = ${original!.frozenInput.dispatchRequestId}
        AND json_extract(native.value, '$.messageId') = ${original!.commandId}
    `;
    yield* sql`
      UPDATE exodus_execution_bindings SET status = 'invalidated', invalidation_reason = 'Fixture retained history'
      WHERE binding_id = ${original!.bindingId}
    `;
    const retry = yield* dispatchRoomDeliveryCommand({
      command: RoomRetryDeliveryCommand,
      requestId: RequestId.make("retry-rejected-recipient"),
      payload: { roomId: room.roomId, deliveryId: b!.deliveryId },
    }).pipe(Effect.provideService(ManagedProjectFolders, folders));
    assert.equal(retry.outcome.kind, "success");
    const successful = yield* readRoomDelivery({ roomId: room.roomId, deliveryId: a!.deliveryId });
    const retried = yield* readRoomDelivery({ roomId: room.roomId, deliveryId: b!.deliveryId });
    assert.equal(successful?.status, "native_accepted");
    assert.equal(successful?.retryCount, 0);
    assert.equal(retried?.status, "accepted");
    assert.equal(retried?.retryCount, 1);
    assert.equal(retried?.frozenInput.bindingGeneration, 2);
    assert.notEqual(retried?.commandId, original?.commandId);
    assert.deepEqual(retried?.frozenInput.sources, original?.frozenInput.sources);
    assert.deepEqual(
      yield* sql`
      SELECT thread_id AS threadId FROM exodus_effect_outbox ORDER BY rowid
    `,
      [successful, original, retried].map((delivery) => ({ threadId: delivery?.threadId })),
    );
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "rolls back the source, sequence, bindings, snapshots, deliveries and receipt when the second outbox insert fails",
  () =>
    Effect.gen(function* () {
      const { sql, send } = yield* seed();
      yield* sql`
      CREATE TRIGGER fail_second_room_effect BEFORE INSERT ON exodus_effect_outbox
      WHEN EXISTS (SELECT 1 FROM exodus_effect_outbox WHERE effect_type = 'exodus.native.dispatch')
      BEGIN SELECT RAISE(ABORT, 'fixture failed second dispatch'); END
    `;
      const failed = yield* Effect.flip(send());
      assert.equal(failed._tag, "internal_fault");
      assert.deepEqual(
        yield* sql`
      SELECT (SELECT COUNT(*) FROM exodus_room_messages) AS messages,
        (SELECT COUNT(*) FROM exodus_source_refs) AS sources,
        (SELECT COUNT(*) FROM exodus_execution_bindings) AS bindings,
        (SELECT COUNT(*) FROM exodus_execution_snapshots) AS snapshots,
        (SELECT COUNT(*) FROM exodus_recipient_deliveries) AS deliveries,
        (SELECT COUNT(*) FROM exodus_effect_outbox) AS effects,
        (SELECT COUNT(*) FROM exodus_command_receipts WHERE request_id IS NOT NULL) AS receipts,
        (SELECT next_seq FROM exodus_rooms) AS seq
    `,
        [
          {
            messages: 0,
            sources: 0,
            bindings: 0,
            snapshots: 0,
            deliveries: 0,
            effects: 0,
            receipts: 0,
            seq: 1,
          },
        ],
      );
    }).pipe(Effect.provide(layer)),
);

it.effect.each([
  { reason: "unconfigured", instanceId: null, slug: null, effort: null },
  { reason: "provider_unavailable", instanceId: "missing-pi", slug: model, effort: "medium" },
  { reason: "model_unavailable", instanceId: pi, slug: "fixture/missing", effort: "medium" },
  { reason: "effort_unavailable", instanceId: pi, slug: model, effort: "unsupported" },
] as const)("reports $reason for a Room member without sending to any recipient", (modelState) =>
  Effect.gen(function* () {
    const { sql, envelope, folders, root } = yield* seed();
    const fs = yield* FileSystem.FileSystem;
    yield* sql`
      UPDATE exodus_bots
      SET default_provider_instance_id = ${modelState.instanceId},
          default_model = ${modelState.slug},
          default_effort = ${modelState.effort}
      WHERE bot_id = ${second}
    `;
    const roomDispatchLayer = layerRoomDeliveryDispatch.pipe(
      Layer.provide(Layer.succeed(ManagedProjectFolders, folders)),
    );
    const dispatch = yield* makeCommandDispatch().pipe(Effect.provide(roomDispatchLayer));
    const failure = yield* Effect.flip(dispatch(envelope));
    assert.deepEqual(yield* encodeCommandError(failure), {
      _tag: "configuration_unavailable",
      detail: { _tag: "model_readiness", reason: modelState.reason },
    });
    assert.deepEqual(
      yield* sql`
      SELECT (SELECT COUNT(*) FROM exodus_room_messages) AS messages,
             (SELECT COUNT(*) FROM exodus_recipient_deliveries) AS deliveries,
             (SELECT COUNT(*) FROM exodus_command_receipts WHERE request_id IS NOT NULL) AS receipts,
             (SELECT next_seq FROM exodus_rooms) AS seq
      `,
      [{ messages: 0, deliveries: 0, receipts: 0, seq: 1 }],
    );
    assert.deepEqual(yield* fs.readDirectory(root), []);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps a ready Room model distinct from unavailable scratch storage", () =>
  Effect.gen(function* () {
    const { envelope, folders } = yield* seed();
    const roomDispatchLayer = layerRoomDeliveryDispatch.pipe(
      Layer.provide(
        Layer.succeed(ManagedProjectFolders, {
          ...folders,
          folderForThread: () => Effect.succeedNone,
        }),
      ),
    );
    const dispatch = yield* makeCommandDispatch().pipe(Effect.provide(roomDispatchLayer));
    const failure = yield* Effect.flip(dispatch(envelope));
    assert.deepEqual(yield* encodeCommandError(failure), { _tag: "configuration_unavailable" });
  }).pipe(Effect.provide(layer)),
);

it.effect("rejects an inactive coordinator before writing a receipt or allocating a sequence", () =>
  Effect.gen(function* () {
    const { sql, envelope, folders } = yield* seed();
    yield* sql`UPDATE exodus_bots SET lifecycle = 'archived' WHERE bot_id = ${first}`;
    const roomDispatchLayer = layerRoomDeliveryDispatch.pipe(
      Layer.provide(Layer.succeed(ManagedProjectFolders, folders)),
    );
    const dispatch = yield* makeCommandDispatch().pipe(Effect.provide(roomDispatchLayer));
    const failure = yield* Effect.flip(
      dispatch({ ...envelope, payload: { ...envelope.payload, mentions: [] } }),
    );
    assert.deepEqual(yield* encodeCommandError(failure), {
      _tag: "target_invalidated",
      detail: {
        _tag: "room_coordinator_unavailable",
        botId: first,
        reason: "coordinator_not_active",
      },
    });
    const partialDispatch = yield* makeCommandDispatch();
    const unconfiguredFailure = yield* Effect.flip(
      partialDispatch({
        ...envelope,
        requestId: RequestId.make("partial-room-dispatch"),
        payload: { ...envelope.payload, mentions: [] },
      }),
    );
    assert.deepEqual(yield* encodeCommandError(unconfiguredFailure), {
      _tag: "configuration_unavailable",
    });
    assert.deepEqual(yield* sql`SELECT next_seq AS seq FROM exodus_rooms`, [{ seq: 1 }]);
    assert.deepEqual(
      yield* sql`SELECT COUNT(*) AS count FROM exodus_command_receipts WHERE request_id IS NOT NULL`,
      [{ count: 0 }],
    );
  }).pipe(Effect.provide(layer)),
);
