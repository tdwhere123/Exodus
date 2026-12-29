import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import { InternalCommandWrites } from "../../../../src/execution/kernel/writeAuthority.ts";
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  MessageId,
  ProviderInstanceId,
  ThreadId,
  BindingId,
  BotId,
  RequestId,
  type ProjectId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import {
  RoomClearMemberQueueCommand,
  RoomResumeMemberQueueCommand,
} from "@exodus/contracts/conversation";
import type { ProviderRuntimeEntry } from "../../../../src/execution/sessions/ProviderAdapterRegistry.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import {
  createRoomInTx,
  removeRoomMemberInTx,
} from "../../../../src/conversation/room/crud/roomStore.ts";
import { dispatchRoomDeliveryCommand } from "../../../../src/conversation/room/delivery/roomDeliveryCommands.ts";
import { BindingExecution } from "../../../../src/execution/kernel/BindingExecution.ts";
import { ProjectStoreV2 } from "../../../../src/workspace/project/store/ProjectStore.ts";
import { ExecutionPolicy } from "../../../../src/execution/binding/executionStart.ts";
import { layerFromAdapters } from "../../../testkit/provider/ProviderAdapterRegistry.testkit.ts";
import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import { ManagedProjectFolders } from "../../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../../src/execution/provider/registry/ProviderRegistry.ts";
import { layerWithRegistry } from "../../../testkit/provider/ProviderReplayHarness.ts";
import { PiProviderCapabilitiesV2 } from "../../../testkit/execution/testProviderCapabilities.ts";
import { admissionLayer } from "../../../execution/binding/Admission.testkit.ts";
import * as Fixture from "../../../access/session/Authorization.testkit.ts";
import { ProjectionStoreV2 } from "../../../../src/execution/projection/ProjectionStore.ts";

const instanceId = ProviderInstanceId.make("pi");
const modelSelection = { instanceId, model: "fixture/model" };
const database = Sqlite.layerMemory;
const native = layerWithRegistry(
  { name: "room-member-queue-controls" },
  layerFromAdapters([
    {
      instanceId,
      driver: PI_DRIVER_KIND,
      continuationKey: `test:instance:${instanceId}`,
      enabled: true,
      getCapabilities: () => Effect.succeed(PiProviderCapabilitiesV2),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: () => Effect.die("Room queue control attempted to open a provider session"),
    } as ProviderRuntimeEntry,
  ]),
  { databaseLayer: database, runEffectWorker: false },
);
const layer = Layer.mergeAll(
  admissionLayer,
  native,
  Layer.mock(ProjectStoreV2)({}),
  Layer.mock(ExecutionPolicy)({}),
  Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "/tmp" }),
  Layer.mock(ProviderInstanceRegistry)({}),
  Layer.mock(ProviderRegistry)({}),
).pipe(
  Layer.provideMerge(database),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "delivery-" })),
  Layer.provideMerge(NodeServices.layer),
);

it.effect("rejects Room queue controls when binding execution is unavailable", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const command of [RoomResumeMemberQueueCommand, RoomClearMemberQueueCommand] as const) {
      const control = dispatchRoomDeliveryCommand(
        envelope(command, `unconfigured:${command}`, Fixture.roomId, Fixture.botId, 1),
      );
      const rejected = yield* control.pipe(
        Effect.updateContext<Effect.Services<typeof control>, Effect.Services<typeof control>>(
          Context.omit(BindingExecution),
        ),
        Effect.flip,
      );
      expect(rejected).toEqual({ _tag: "configuration_unavailable" });
    }
    expect(yield* sql`SELECT command_id FROM exodus_command_receipts`).toEqual([]);
  }).pipe(Effect.provide(layer)),
);

const seedRoom = Effect.fn("RoomQueueControlTest.seedRoom")(function* (
  options: { readonly projectId?: ProjectId | null } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const now = "2026-11-26T00:00:00.000Z";
  yield* Fixture.insertBot(Fixture.botId);
  yield* Fixture.insertBot(Fixture.otherBotId);
  yield* sql`
    INSERT INTO exodus_projects (
      project_id, title, workspace_root, scripts_json, created_at, updated_at
    ) VALUES
      (${Fixture.projectA}, 'Room test project A', '/tmp', '[]', ${now}, ${now}),
      (${Fixture.projectB}, 'Room test project B', '/tmp', '[]', ${now}, ${now})
  `;
  const {
    result: { room },
  } = yield* sql.withTransaction(
    createRoomInTx({
      name: "Queue control Room",
      coordinatorBotId: Fixture.otherBotId,
      memberBotIds: [Fixture.botId],
      projectId: options.projectId === undefined ? Fixture.projectA : options.projectId,
    }),
  );
  return room;
});

const seedHeldQueue = Effect.fn("RoomQueueControlTest.seedHeldQueue")(function* (
  room: Effect.Success<ReturnType<typeof seedRoom>>,
  botId: BotId,
  options: { readonly projectId?: ProjectId | null; readonly grant?: boolean } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const orchestrator = yield* InternalCommandWrites;
  const execution = yield* BindingExecution;
  const projectionReads = yield* ProjectionStoreV2;
  const scopeProjectId = options.projectId === undefined ? room.projectId : options.projectId;
  const shouldGrant = options.grant ?? scopeProjectId !== null;
  const scopeKey = scopeProjectId ?? "projectless";
  const threadId = ThreadId.make(`room-thread:${room.roomId}:${botId}:${scopeKey}`);
  const bindingId = BindingId.make(`room-binding:${room.roomId}:${botId}:${scopeKey}`);
  if (shouldGrant && scopeProjectId !== null) {
    yield* Fixture.grantProject(`room-project-grant:${room.roomId}:${botId}:${scopeProjectId}`, {
      botId,
      projectId: scopeProjectId,
    });
  }
  yield* Fixture.insertBinding({
    bindingId,
    threadId,
    botId,
    conversationId: room.conversationId,
    kind: "room_member",
    projectId: scopeProjectId,
  });
  yield* sql`
    INSERT INTO exodus_current_bindings
      (binding_id, conversation_id, bot_id, binding_kind, scope_project_id, version, updated_at)
    VALUES (${bindingId}, ${room.conversationId}, ${botId}, 'room_member', ${scopeProjectId},
      1, ${room.updatedAt})
  `;
  yield* orchestrator({
    type: "thread.create",
    commandId: CommandId.make(`create:${threadId}`),
    threadId,
    title: "Room member",
    projectId: scopeProjectId ?? Fixture.projectA,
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
    yield* orchestrator({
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
  const { runs } = yield* projectionReads.getThreadProjection(threadId);
  const active = runs.find((run) => run.userMessageId === activeId)!;
  const queued = runs.find((run) => run.userMessageId === queuedId)!;
  if (active.activeAttemptId === null) return yield* Effect.die("Expected active attempt");
  yield* execution.dispatchBindingControl({
    type: "run.interrupt",
    commandId: CommandId.make(`stop:${threadId}`),
    threadId,
    runId: active.id,
    expectedVersion: active.activeAttemptId,
  });
  return { botId, bindingId, threadId, queuedRunId: queued.id };
});

const envelope = <
  K extends typeof RoomResumeMemberQueueCommand | typeof RoomClearMemberQueueCommand,
>(
  command: K,
  request: string,
  roomId: RoomId,
  botId: BotId,
  expectedPauseVersion: number,
) =>
  ({
    requestId: RequestId.make(request),
    command,
    payload: { roomId, botId, expectedPauseVersion },
  }) as const;

it.effect.each([
  { command: RoomResumeMemberQueueCommand, resultKey: "resumedRunIds" },
  { command: RoomClearMemberQueueCommand, resultKey: "cancelledRunIds" },
] as const)("applies $command only to the specified Room member", ({ command, resultKey }) =>
  Effect.gen(function* () {
    const projectionReads = yield* ProjectionStoreV2;
    const room = yield* seedRoom();
    const { queuedRunId, ...target } = yield* seedHeldQueue(room, Fixture.botId);
    const other = yield* seedHeldQueue(room, Fixture.otherBotId);
    const untouched = yield* projectionReads.getThreadProjection(other.threadId);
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
    expect(yield* projectionReads.getThreadProjection(other.threadId)).toEqual(untouched);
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
    yield* sql.withTransaction(
      removeRoomMemberInTx({
        roomId: room.roomId,
        botId: target.botId,
        expectedRevision: room.revision,
      }),
    );
    const removed = yield* dispatchRoomDeliveryCommand(request("removed")).pipe(Effect.flip);
    expect(removed).toEqual({ _tag: "target_invalidated" });
  }).pipe(Effect.provide(layer)),
);

it.effect.each([
  { command: RoomResumeMemberQueueCommand, resultKey: "resumedRunIds" },
  { command: RoomClearMemberQueueCommand, resultKey: "cancelledRunIds" },
] as const)(
  "controls a valid projectless member queue ($command) when access to the Room’s mounted project was explicitly revoked",
  ({ command, resultKey }) =>
    Effect.gen(function* () {
      const room = yield* seedRoom({ projectId: Fixture.projectA });
      expect(
        (yield* Fixture.revokeProject("deny-mounted-project", { expectedVersion: null })).outcome
          .kind,
      ).toBe("success");
      const { queuedRunId, ...target } = yield* seedHeldQueue(room, Fixture.botId, {
        projectId: null,
      });
      const accepted = yield* dispatchRoomDeliveryCommand(
        envelope(command, `projectless-mounted:${command}`, room.roomId, target.botId, 1),
      );
      expect(accepted.outcome).toEqual({
        kind: "success",
        value: { ...target, roomId: room.roomId, pauseVersion: 2, [resultKey]: [queuedRunId] },
      });
    }).pipe(Effect.provide(layer)),
);

it.effect("never selects a binding from a different project scope via fallback", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const projectionReads = yield* ProjectionStoreV2;
    const mountedRoom = yield* seedRoom({ projectId: Fixture.projectA });

    // Ungranted mounted project resolves effective scope to null and must ignore a different project's binding.
    const otherProjectTarget = yield* seedHeldQueue(mountedRoom, Fixture.botId, {
      projectId: Fixture.projectB,
      grant: true,
    });
    const untouchedOtherProject = yield* projectionReads.getThreadProjection(
      otherProjectTarget.threadId,
    );
    const ungrantedWrongScope = yield* dispatchRoomDeliveryCommand(
      envelope(
        RoomResumeMemberQueueCommand,
        "wrong-scope-project-b",
        mountedRoom.roomId,
        Fixture.botId,
        1,
      ),
    ).pipe(Effect.flip);
    expect(ungrantedWrongScope).toEqual({ _tag: "target_invalidated" });
    expect(yield* projectionReads.getThreadProjection(otherProjectTarget.threadId)).toEqual(
      untouchedOtherProject,
    );

    // Granted mounted project resolves effective scope to projectA and must ignore a projectless binding.
    yield* seedHeldQueue(mountedRoom, Fixture.otherBotId, { projectId: null });
    yield* Fixture.grantProject("grant-other-project-a", {
      botId: Fixture.otherBotId,
      projectId: Fixture.projectA,
    });
    const grantedMissingProjectBinding = yield* dispatchRoomDeliveryCommand(
      envelope(
        RoomClearMemberQueueCommand,
        "wrong-scope-projectless",
        mountedRoom.roomId,
        Fixture.otherBotId,
        1,
      ),
    ).pipe(Effect.flip);
    expect(grantedMissingProjectBinding).toEqual({ _tag: "target_invalidated" });

    // Projectless room must ignore a project-scoped binding.
    const {
      result: { room: projectlessRoom },
    } = yield* sql.withTransaction(
      createRoomInTx({
        name: "Projectless Room",
        coordinatorBotId: Fixture.otherBotId,
        memberBotIds: [Fixture.botId],
        projectId: null,
      }),
    );
    yield* seedHeldQueue(projectlessRoom, Fixture.botId, {
      projectId: Fixture.projectA,
      grant: true,
    });
    const projectlessWrongScope = yield* dispatchRoomDeliveryCommand(
      envelope(
        RoomResumeMemberQueueCommand,
        "projectless-room-wrong-scope",
        projectlessRoom.roomId,
        Fixture.botId,
        1,
      ),
    ).pipe(Effect.flip);
    expect(projectlessWrongScope).toEqual({ _tag: "target_invalidated" });
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "explicitly rejects when no matching Room member binding exists or it is invalidated",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const room = yield* seedRoom({ projectId: Fixture.projectA });

      const missingBinding = yield* dispatchRoomDeliveryCommand(
        envelope(RoomResumeMemberQueueCommand, "missing-binding", room.roomId, Fixture.botId, 1),
      ).pipe(Effect.flip);
      expect(missingBinding).toEqual({ _tag: "target_invalidated" });

      const invalidBindingId = BindingId.make("room-binding:invalidated");
      const invalidThreadId = ThreadId.make("room-thread:invalidated");
      yield* sql`
      INSERT INTO exodus_execution_bindings (
        binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
        thread_id, status, invalidation_reason, version, created_at, updated_at
      ) VALUES (
        ${invalidBindingId}, ${room.conversationId}, ${Fixture.botId}, 'room_member', 1, NULL,
        '/workspace', ${invalidThreadId}, 'invalidated', 'binding_reset', 1, ${room.updatedAt}, ${room.updatedAt}
      )
    `;
      yield* sql`
      INSERT INTO exodus_current_bindings
        (binding_id, conversation_id, bot_id, binding_kind, scope_project_id, version, updated_at)
      VALUES (${invalidBindingId}, ${room.conversationId}, ${Fixture.botId}, 'room_member', NULL,
        1, ${room.updatedAt})
    `;

      const invalidated = yield* dispatchRoomDeliveryCommand(
        envelope(RoomClearMemberQueueCommand, "invalidated-binding", room.roomId, Fixture.botId, 1),
      ).pipe(Effect.flip);
      expect(invalidated).toEqual({ _tag: "target_invalidated" });
    }).pipe(Effect.provide(layer)),
);
