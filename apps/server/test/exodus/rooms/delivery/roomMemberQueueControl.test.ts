import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  MessageId,
  PI_DRIVER_KIND,
  ProviderInstanceId,
  ThreadId,
} from "@exodus/contracts";
import {
  BindingId,
  BotId,
  RequestId,
  RoomClearMemberQueueCommand,
  type RoomId,
  RoomResumeMemberQueueCommand,
} from "@exodus/contracts/exodus";
import type { ProviderAdapterV2 } from "@exodus/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { createRoomInTx, removeRoomMemberInTx } from "../../../../src/exodus/rooms/crud/roomStore.ts";
import { dispatchRoomDeliveryCommand } from "../../../../src/exodus/rooms/delivery/roomDeliveryCommands.ts";
import { OrchestratorV2 } from "../../../../src/orchestration-v2/commands/Orchestrator.ts";
import * as NativeReceipts from "../../../../src/orchestration-v2/journal/CommandReceiptStore.ts";
import { ProjectStoreV2 } from "../../../../src/orchestration-v2/projects/ProjectStore.ts";
import { RuntimePolicyV2 } from "../../../../src/orchestration-v2/projects/RuntimePolicy.ts";
import { layerFromAdapters } from "../../../../src/orchestration-v2/sessions/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../../../../src/orchestration-v2/threads/ThreadManagementService.ts";
import * as Sqlite from "../../../../src/persistence/Sqlite.ts";
import { ManagedProjectFolders } from "../../../../src/project/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../../../src/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../../src/provider/registry/ProviderRegistry.ts";
import * as ServerSettings from "../../../../src/settings/serverSettings.ts";
import { layerWithRegistry } from "../../../orchestration-v2/testkit/ProviderReplayHarness.ts";
import { PiProviderCapabilitiesV2 } from "../../../orchestration-v2/testkit/testProviderCapabilities.ts";
import { admissionLayer } from "../../admission/Admission.testkit.ts";
import * as Fixture from "../../authorization/Authorization.testkit.ts";

const instanceId = ProviderInstanceId.make("pi");
const modelSelection = { instanceId, model: "fixture/model" };
const database = Sqlite.layerMemory;
const native = layerWithRegistry(
  { name: "room-member-queue-controls" },
  layerFromAdapters([
    {
      instanceId,
      driver: PI_DRIVER_KIND,
      getCapabilities: () => Effect.succeed(PiProviderCapabilitiesV2),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: () => Effect.die("Room queue control attempted to open a provider session"),
    } as ProviderAdapterV2["Service"],
  ]),
  { databaseLayer: database, runEffectWorker: false },
);
const layer = Layer.mergeAll(
  admissionLayer,
  native,
  ThreadManagement.layer.pipe(
    Layer.provide(Layer.mergeAll(native, NativeReceipts.layer, ServerSettings.layerTest())),
  ),
  Layer.mock(ProjectStoreV2)({}),
  Layer.mock(RuntimePolicyV2)({}),
  Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "/tmp" }),
  Layer.mock(ProviderInstanceRegistry)({}),
  Layer.mock(ProviderRegistry)({}),
).pipe(Layer.provideMerge(database), Layer.provideMerge(NodeServices.layer));

const seedRoom = Effect.fn("RoomQueueControlTest.seedRoom")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const now = "2026-11-26T00:00:00.000Z";
  yield* Fixture.insertBot(Fixture.botId);
  yield* Fixture.insertBot(Fixture.otherBotId);
  yield* sql`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, scripts_json, created_at, updated_at
    ) VALUES (
      ${Fixture.projectA}, 'Room test project', '/tmp', '[]', ${now}, ${now}
    )
  `;
  const { result: { room } } = yield* sql.withTransaction(createRoomInTx({
    name: "Queue control Room",
    coordinatorBotId: Fixture.otherBotId,
    memberBotIds: [Fixture.botId],
    projectId: Fixture.projectA,
  }));
  return room;
});

const seedHeldQueue = Effect.fn("RoomQueueControlTest.seedHeldQueue")(function* (
  room: Effect.Success<ReturnType<typeof seedRoom>>,
  botId: BotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const orchestrator = yield* OrchestratorV2;
  const threadId = ThreadId.make(`room-thread:${botId}`);
  const bindingId = BindingId.make(`room-binding:${botId}`);
  yield* Fixture.grantProject(`room-project-grant:${botId}`, { botId });
  yield* Fixture.insertBinding({
    bindingId, threadId, botId, conversationId: room.conversationId,
    kind: "room_member", projectId: room.projectId,
  });
  yield* sql`
    INSERT INTO exodus_current_bindings
      (binding_id, conversation_id, bot_id, binding_kind, scope_project_id, version, updated_at)
    VALUES (${bindingId}, ${room.conversationId}, ${botId}, 'room_member', ${room.projectId},
      1, ${room.updatedAt})
  `;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${threadId}`),
    threadId,
    title: "Room member",
    projectId: Fixture.projectA,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const activeId = MessageId.make(`active:${threadId}`);
  const queuedId = MessageId.make(`queued:${threadId}`);
  for (const messageId of [activeId, queuedId]) {
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(messageId),
      threadId,
      messageId,
      text: messageId,
      dispatchMode: { type: messageId === activeId ? "start_immediately" : "queue_after_active" },
      attachments: [],
      modelSelection,
      createdBy: "user",
      creationSource: "web",
    });
  }
  const { runs } = yield* orchestrator.getThreadProjection(threadId);
  const active = runs.find((run) => run.userMessageId === activeId)!;
  const queued = runs.find((run) => run.userMessageId === queuedId)!;
  yield* orchestrator.dispatch({
    type: "run.interrupt",
    commandId: CommandId.make(`stop:${threadId}`),
    threadId,
    runId: active.id,
  });
  return { botId, bindingId, threadId, queuedRunId: queued.id };
});

const envelope = <K extends typeof RoomResumeMemberQueueCommand | typeof RoomClearMemberQueueCommand>(
  command: K,
  request: string,
  roomId: RoomId,
  botId: BotId,
  expectedPauseVersion: number,
) => ({
  requestId: RequestId.make(request),
  command,
  payload: { roomId, botId, expectedPauseVersion },
} as const);

it.effect.each([
  { command: RoomResumeMemberQueueCommand, resultKey: "resumedRunIds" },
  { command: RoomClearMemberQueueCommand, resultKey: "cancelledRunIds" },
] as const)("applies $command only to the specified Room member", ({ command, resultKey }) =>
  Effect.gen(function* () {
    const orchestrator = yield* OrchestratorV2;
    const room = yield* seedRoom();
    const { queuedRunId, ...target } = yield* seedHeldQueue(room, Fixture.botId);
    const other = yield* seedHeldQueue(room, Fixture.otherBotId);
    const untouched = yield* orchestrator.getThreadProjection(other.threadId);
    const nonMember = yield* dispatchRoomDeliveryCommand(
      envelope(command, "non-member", room.roomId, BotId.make("bot:non-member"), 1),
    ).pipe(Effect.flip);
    expect(nonMember).toEqual({ _tag: "target_invalidated" });
    const commandForMember = (request: string, version: number) =>
      envelope(command, request, room.roomId, target.botId, version);
    const stale = yield* dispatchRoomDeliveryCommand(commandForMember("stale-pause", 2));
    expect(stale.outcome).toEqual({
      kind: "error",
      error: { _tag: "version_conflict", expectedVersion: 2, actualVersion: 1 },
    });
    const request = commandForMember("control-queue", 1);
    const accepted = yield* dispatchRoomDeliveryCommand(request);
    expect(accepted.outcome).toEqual({
      kind: "success",
      value: { ...target, roomId: room.roomId, pauseVersion: 2, [resultKey]: [queuedRunId] },
    });
    expect(yield* dispatchRoomDeliveryCommand(request)).toEqual(accepted);
    expect(yield* orchestrator.getThreadProjection(other.threadId)).toEqual(untouched);
    const noHold = yield* dispatchRoomDeliveryCommand(commandForMember("no-hold", 2));
    expect(noHold.outcome).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
  }).pipe(Effect.provide(layer)),
);

it.effect("rejects Room queue controls after project revocation or member removal", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const room = yield* seedRoom();
    const target = yield* seedHeldQueue(room, Fixture.botId);
    const revoke = yield* Fixture.revokeProject("room-project-revoke");
    expect(revoke.outcome.kind).toBe("success");
    const request = (id: string) =>
      envelope(RoomResumeMemberQueueCommand, id, room.roomId, target.botId, 1);
    const revoked = yield* dispatchRoomDeliveryCommand(request("revoked")).pipe(Effect.flip);
    expect(revoked).toEqual({ _tag: "permission_denied" });
    yield* sql.withTransaction(removeRoomMemberInTx({
      roomId: room.roomId, botId: target.botId, expectedRevision: room.revision,
    }));
    const removed = yield* dispatchRoomDeliveryCommand(request("removed")).pipe(Effect.flip);
    expect(removed).toEqual({ _tag: "target_invalidated" });
  }).pipe(Effect.provide(layer)),
);
