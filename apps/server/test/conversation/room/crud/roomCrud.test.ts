import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import {
  ProjectId,
  ThreadId,
  BindingId,
  BotId,
  RequestId,
  Revision,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  RoomAddMemberCommand,
  RoomChangeCoordinatorCommand,
  RoomCreateCommand,
  RoomRemoveMemberCommand,
  RoomRenameCommand,
  RoomSendMessageCommand,
  RoomSetProjectCommand,
} from "@exodus/contracts/conversation";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ProjectStore from "../../../../src/workspace/project/store/ProjectStore.ts";
import { ExecutionPolicy } from "../../../../src/execution/binding/executionStart.ts";
import { BindingExecution } from "../../../../src/execution/kernel/BindingExecution.ts";
import { runMigrations } from "../../../../src/composition/startup/migrations/Migrations.ts";
import * as EventStore from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { ManagedProjectFolders } from "../../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../../src/execution/provider/registry/ProviderRegistry.ts";
import { admissionLayer } from "../../../execution/binding/Admission.testkit.ts";
import { operatorPrincipal } from "../../../access/session/Authorization.testkit.ts";
import { CommandAdmission } from "../../../../src/execution/binding/CommandAdmission.ts";
import {
  layerCommandHandlers,
  layerRoomDeliveryDispatch,
  makeCommandDispatch,
} from "../../../../src/composition/runtime/CommandDispatch.ts";
import * as PersonaFixture from "../../../bot/persona/storage/Persona.testkit.ts";
import { makeProjectionSubscription } from "../../../../src/transport/ws/streams/ProjectionStream.ts";
import {
  buildRoomCrudCommandWrite,
  type RoomCrudCommandTag,
} from "../../../../src/conversation/room/crud/roomCrudCommands.ts";
import * as RoomCrudService from "../../../../src/conversation/room/crud/roomCrudService.ts";
import * as RoomStore from "../../../../src/conversation/room/crud/roomStore.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const MAIN_BOT = BotId.make("bot-main");
const BOT_B = BotId.make("bot-b");
const BOT_C = BotId.make("bot-c");
const ARCHIVED_BOT = BotId.make("bot-archived");
const PROJ_1 = ProjectId.make("proj-1");
const PROJ_2 = ProjectId.make("proj-2");

const testLayer = Layer.mergeAll(
  RoomCrudService.layer.pipe(Layer.provide(EventStore.layer)),
  admissionLayer,
).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })));

const seedBotsAndProjects = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES
      (${MAIN_BOT}, 'Orchid', 'sage', 'active', 1, 1, ${timestamp}, ${timestamp}),
      (${BOT_B}, 'Cedar', 'blue', 'active', 0, 1, ${timestamp}, ${timestamp}),
      (${BOT_C}, 'Birch', 'amber', 'active', 0, 1, ${timestamp}, ${timestamp}),
      (${ARCHIVED_BOT}, 'Ash', 'gray', 'archived', 0, 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_projects (
      project_id, title, workspace_root, scripts_json, created_at, updated_at
    ) VALUES
      (${PROJ_1}, 'Project One', '/tmp/proj-1', '[]', ${timestamp}, ${timestamp}),
      (${PROJ_2}, 'Project Two', '/tmp/proj-2', '[]', ${timestamp}, ${timestamp})
  `;
  return sql;
});

function commandEnvelope<K extends RoomCrudCommandTag | typeof RoomSendMessageCommand>(
  requestId: string,
  command: K,
  payload: CommandEnvelope<K>["payload"],
): CommandEnvelope<K> {
  return {
    requestId: RequestId.make(requestId),
    command,
    payload,
  } as CommandEnvelope<K>;
}

function dispatchCrud<E extends CommandEnvelope<RoomCrudCommandTag>>(envelope: E) {
  return Effect.gen(function* () {
    const admission = yield* CommandAdmission;
    return yield* admission.admit(envelope, buildRoomCrudCommandWrite(envelope));
  });
}

it.effect(
  "creates Rooms with default Main Bot or explicit coordinator, fails when no active coordinator exists, and makes zero LLM/outbox calls",
  () =>
    Effect.gen(function* () {
      const sql = yield* seedBotsAndProjects;
      const rooms = yield* RoomCrudService.RoomCrudService;

      const createdDefault = yield* rooms.createRoom({
        name: "  Design Sync  ",
        memberBotIds: [BOT_B, BOT_B],
        projectId: null,
      });
      assert.equal(createdDefault.room.name, "Design Sync");
      assert.equal(createdDefault.room.coordinatorBotId, MAIN_BOT);
      assert.isNull(createdDefault.room.projectId);
      assert.equal(createdDefault.room.nextSeq, 1);
      assert.equal(createdDefault.room.revision, 1);
      assert.equal(createdDefault.conversation.kind, "room");
      assert.deepEqual(
        createdDefault.members.map((m) => m.botId),
        [MAIN_BOT, BOT_B],
      );
      const byConversation = yield* rooms.getRoomByConversationId(
        createdDefault.conversation.conversationId,
      );
      assert.equal(byConversation?.roomId, createdDefault.room.roomId);
      assert.deepEqual(
        (yield* rooms.listMembers(createdDefault.room.roomId)).map((m) => m.botId),
        [BOT_B, MAIN_BOT],
      );

      // Zero execution bindings or outbox effects are created on Room setup.
      assert.deepEqual(yield* sql`SELECT COUNT(*) AS count FROM exodus_execution_bindings`, [
        { count: 0 },
      ]);
      assert.deepEqual(yield* sql`SELECT COUNT(*) AS count FROM exodus_effect_outbox`, [
        { count: 0 },
      ]);

      // Explicit coordinator is automatically included as active member even if omitted from memberBotIds.
      const createdExplicit = yield* rooms.createRoom({
        name: "Ops Lounge",
        coordinatorBotId: BOT_B,
        projectId: PROJ_1,
      });
      assert.equal(createdExplicit.room.coordinatorBotId, BOT_B);
      assert.equal(createdExplicit.room.projectId, PROJ_1);
      assert.deepEqual(
        createdExplicit.members.map((m) => m.botId),
        [BOT_B],
      );

      // Archived explicit coordinator or member is rejected atomically.
      const badCoord = yield* Effect.flip(
        rooms.createRoom({ name: "Bad Coord", coordinatorBotId: ARCHIVED_BOT }),
      );
      expect(badCoord._tag).toBe("coordinator_unavailable");

      const badMember = yield* Effect.flip(
        rooms.createRoom({ name: "Bad Member", memberBotIds: [ARCHIVED_BOT] }),
      );
      expect(badMember._tag).toBe("bot_not_active");

      // Missing project is rejected cleanly.
      const badProject = yield* Effect.flip(
        rooms.createRoom({ name: "Bad Project", projectId: ProjectId.make("proj-missing") }),
      );
      expect(badProject._tag).toBe("project_unavailable");

      // Removing Main Bot status leaves no default active Main coordinator -> fails cleanly.
      yield* sql`UPDATE exodus_bots SET is_main = 0 WHERE bot_id = ${MAIN_BOT}`;
      const noMainErr = yield* Effect.flip(rooms.createRoom({ name: "No Main" }));
      expect(noMainErr._tag).toBe("coordinator_unavailable");
      if (noMainErr._tag === "coordinator_unavailable") {
        expect(noMainErr.reason).toBe("no_active_main_bot");
      }
      assert.lengthOf(yield* rooms.listRooms(), 2);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "manages add/re-add member without reusing invalidated bindings, optimistic revisions, and atomic coordinator handoff on removal",
  () =>
    Effect.gen(function* () {
      const sql = yield* seedBotsAndProjects;
      const rooms = yield* RoomCrudService.RoomCrudService;

      const created = yield* rooms.createRoom({
        name: "Core Room",
        coordinatorBotId: MAIN_BOT,
        memberBotIds: [BOT_B],
      });
      const roomId = created.room.roomId;
      const convId = created.conversation.conversationId;

      // Rename with optimistic revision check.
      const renamed = yield* rooms.renameRoom({
        roomId,
        name: "Core Engineering",
        expectedRevision: Revision.make(1),
      });
      assert.equal(renamed.name, "Core Engineering");
      assert.equal(renamed.revision, 2);

      const staleRename = yield* Effect.flip(
        rooms.renameRoom({
          roomId,
          name: "Stale Rename",
          expectedRevision: Revision.make(1),
        }),
      );
      expect(staleRename).toMatchObject({
        _tag: "version_conflict",
        expectedVersion: 1,
        actualVersion: 2,
      });

      // Seed a valid room_member binding for BOT_B to verify invalidation on removal.
      const bindingIdB = BindingId.make("bind-room-bot-b");
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id,
          cwd, thread_id, status, version, created_at, updated_at
        ) VALUES (
          ${bindingIdB}, ${convId}, ${BOT_B}, 'room_member', 1, NULL,
          '/scratch', ${ThreadId.make("thread-room-bot-b")}, 'valid', 1, ${timestamp}, ${timestamp}
        )
      `;

      // Remove non-coordinator member BOT_B: invalidates its room_member binding in same transaction.
      const removedB = yield* rooms.removeMember({
        roomId,
        botId: BOT_B,
        expectedRevision: Revision.make(2),
      });
      assert.isFalse(removedB.coordinatorChanged);
      assert.equal(removedB.member.status, "removed");
      assert.equal(removedB.member.revision, 2);
      assert.isNotNull(removedB.member.removedAt);
      assert.equal(removedB.room.revision, 3);
      assert.deepEqual(removedB.invalidatedBindingIds, [bindingIdB]);

      const [bindingRowAfterRemove] = yield* sql<{
        readonly status: string;
        readonly invalidationReason: string | null;
        readonly version: number;
      }>`
        SELECT status, invalidation_reason AS invalidationReason, version
        FROM exodus_execution_bindings WHERE binding_id = ${bindingIdB}
      `;
      expect(bindingRowAfterRemove).toEqual({
        status: "invalidated",
        invalidationReason: "room_member_removed",
        version: 2,
      });

      // Re-add removed BOT_B: transitions status back to active, bumps revisions, and does NOT reuse invalidated binding.
      const readdedB = yield* rooms.addMember({
        roomId,
        botId: BOT_B,
        expectedRevision: Revision.make(3),
      });
      assert.isTrue(readdedB.added);
      assert.equal(readdedB.member.status, "active");
      assert.equal(readdedB.member.revision, 3);
      assert.isNull(readdedB.member.removedAt);
      assert.equal(readdedB.room.revision, 4);

      const [bindingRowAfterReadd] = yield* sql<{ readonly status: string }>`
        SELECT status FROM exodus_execution_bindings WHERE binding_id = ${bindingIdB}
      `;
      expect(bindingRowAfterReadd?.status).toBe("invalidated");

      // Add new member BOT_C, then test atomic coordinator removal guard.
      const addedC = yield* rooms.addMember({
        roomId,
        botId: BOT_C,
        expectedRevision: Revision.make(4),
      });
      assert.equal(addedC.room.revision, 5);

      // Seed valid binding for MAIN_BOT to verify invalidation upon coordinator handoff + removal.
      const bindingIdMain = BindingId.make("bind-room-main");
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id,
          cwd, thread_id, status, version, created_at, updated_at
        ) VALUES (
          ${bindingIdMain}, ${convId}, ${MAIN_BOT}, 'room_member', 1, NULL,
          '/scratch', ${ThreadId.make("thread-room-main")}, 'valid', 1, ${timestamp}, ${timestamp}
        )
      `;

      // Removing coordinator without successor fails atomically with coordinator_successor_required.
      const missingSuccessor = yield* Effect.flip(
        rooms.removeMember({
          roomId,
          botId: MAIN_BOT,
          expectedRevision: Revision.make(5),
        }),
      );
      expect(missingSuccessor._tag).toBe("coordinator_successor_required");

      // Removing coordinator with self as successor fails atomically.
      const selfSuccessor = yield* Effect.flip(
        rooms.removeMember({
          roomId,
          botId: MAIN_BOT,
          expectedRevision: Revision.make(5),
          successorCoordinatorBotId: MAIN_BOT,
        }),
      );
      expect(selfSuccessor._tag).toBe("coordinator_successor_required");

      // Removing coordinator with non-member successor fails atomically.
      const nonMemberSuccessor = yield* Effect.flip(
        rooms.removeMember({
          roomId,
          botId: MAIN_BOT,
          expectedRevision: Revision.make(5),
          successorCoordinatorBotId: ARCHIVED_BOT,
        }),
      );
      expect(nonMemberSuccessor._tag).toBe("coordinator_successor_required");

      // Verify Room & MAIN_BOT & binding are completely unchanged after failed removals.
      const unchangedRoom = yield* rooms.getRoom(roomId);
      assert.equal(unchangedRoom?.coordinatorBotId, MAIN_BOT);
      assert.equal(unchangedRoom?.revision, 5);
      const [mainBindingIntact] = yield* sql<{ readonly status: string }>`
        SELECT status FROM exodus_execution_bindings WHERE binding_id = ${bindingIdMain}
      `;
      expect(mainBindingIntact?.status).toBe("valid");

      // Removing coordinator WITH valid active successor BOT_B switches coordinator + removes MAIN_BOT + invalidates binding in one transaction.
      const handoffRemove = yield* rooms.removeMember({
        roomId,
        botId: MAIN_BOT,
        expectedRevision: Revision.make(5),
        successorCoordinatorBotId: BOT_B,
      });
      assert.isTrue(handoffRemove.coordinatorChanged);
      assert.equal(handoffRemove.room.coordinatorBotId, BOT_B);
      assert.equal(handoffRemove.room.revision, 6);
      assert.equal(handoffRemove.member.status, "removed");
      assert.deepEqual(handoffRemove.invalidatedBindingIds, [bindingIdMain]);

      const [mainBindingInvalidated] = yield* sql<{
        readonly status: string;
        readonly invalidationReason: string | null;
      }>`
        SELECT status, invalidation_reason AS invalidationReason
        FROM exodus_execution_bindings WHERE binding_id = ${bindingIdMain}
      `;
      expect(mainBindingInvalidated).toEqual({
        status: "invalidated",
        invalidationReason: "room_member_removed",
      });

      // Explicit changeCoordinator to active member BOT_C succeeds; non-member fails.
      const changedCoord = yield* rooms.changeCoordinator({
        roomId,
        coordinatorBotId: BOT_C,
        expectedRevision: Revision.make(6),
      });
      assert.equal(changedCoord.coordinatorBotId, BOT_C);
      assert.equal(changedCoord.revision, 7);

      const nonActiveCoord = yield* Effect.flip(
        rooms.changeCoordinator({
          roomId,
          coordinatorBotId: MAIN_BOT,
          expectedRevision: Revision.make(7),
        }),
      );
      expect(nonActiveCoord._tag).toBe("member_not_active");
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "mounts and unmounts discussion project without BotProjectGrants or LLM calls and dispatches Room CRUD commands with projection stream",
  () =>
    Effect.gen(function* () {
      const sql = yield* seedBotsAndProjects;
      const subscribe = yield* makeProjectionSubscription();

      // Zero BotProjectGrants exist; mounting PROJ_1 on a Room still succeeds (access is checked at execution/disclosure time).
      const createReceipt = yield* dispatchCrud(
        commandEnvelope("req-room-create", RoomCreateCommand, {
          name: "Shared Analysis",
          memberBotIds: [BOT_B],
          projectId: null,
        }),
      );
      assert.equal(createReceipt.outcome.kind, "success");
      if (createReceipt.outcome.kind !== "success") return yield* Effect.die("Expected success");
      const roomId = createReceipt.outcome.value.room.roomId;

      // Mount project PROJ_1 via command dispatch.
      const mountReceipt = yield* dispatchCrud(
        commandEnvelope("req-room-mount", RoomSetProjectCommand, {
          roomId,
          projectId: PROJ_1,
          expectedRevision: Revision.make(1),
        }),
      );
      assert.equal(mountReceipt.outcome.kind, "success");
      if (mountReceipt.outcome.kind !== "success") return yield* Effect.die("Expected success");
      expect(mountReceipt.outcome.value.projectId).toBe(PROJ_1);

      // Unmount project back to null (projectless mode).
      const unmountReceipt = yield* dispatchCrud(
        commandEnvelope("req-room-unmount", RoomSetProjectCommand, {
          roomId,
          projectId: null,
          expectedRevision: Revision.make(2),
        }),
      );
      assert.equal(unmountReceipt.outcome.kind, "success");
      if (unmountReceipt.outcome.kind !== "success") return yield* Effect.die("Expected success");
      expect(unmountReceipt.outcome.value.projectId).toBeNull();

      // Rename, add member, change coordinator, and atomic coordinator removal via CommandAdmission.
      const renameReceipt = yield* dispatchCrud(
        commandEnvelope("req-room-rename", RoomRenameCommand, {
          roomId,
          name: "Renamed via Dispatch",
          expectedRevision: Revision.make(3),
        }),
      );
      assert.equal(renameReceipt.outcome.kind, "success");

      const addReceipt = yield* dispatchCrud(
        commandEnvelope("req-room-add", RoomAddMemberCommand, {
          roomId,
          botId: BOT_C,
          expectedRevision: Revision.make(4),
        }),
      );
      assert.equal(addReceipt.outcome.kind, "success");

      // Removing coordinator without successor via CommandAdmission returns an error receipt and keeps Room untouched.
      const blockedRemoveReceipt = yield* dispatchCrud(
        commandEnvelope("req-room-remove-blocked", RoomRemoveMemberCommand, {
          roomId,
          botId: MAIN_BOT,
          expectedRevision: Revision.make(5),
        }),
      );
      assert.equal(blockedRemoveReceipt.outcome.kind, "error");
      if (blockedRemoveReceipt.outcome.kind === "error") {
        assert.equal(blockedRemoveReceipt.outcome.error._tag, "permission_denied");
      }

      const coordReceipt = yield* dispatchCrud(
        commandEnvelope("req-room-coord", RoomChangeCoordinatorCommand, {
          roomId,
          coordinatorBotId: BOT_B,
          expectedRevision: Revision.make(5),
        }),
      );
      assert.equal(coordReceipt.outcome.kind, "success");

      const removeMainReceipt = yield* dispatchCrud(
        commandEnvelope("req-room-remove-ok", RoomRemoveMemberCommand, {
          roomId,
          botId: MAIN_BOT,
          expectedRevision: Revision.make(6),
        }),
      );
      assert.equal(removeMainReceipt.outcome.kind, "success");

      // Idempotent replay with same requestId returns exact stored receipt without duplicating writes.
      assert.deepEqual(
        yield* dispatchCrud(
          commandEnvelope("req-room-remove-ok", RoomRemoveMemberCommand, {
            roomId,
            botId: MAIN_BOT,
            expectedRevision: Revision.make(6),
          }),
        ),
        removeMainReceipt,
      );

      // Zero outbox effects emitted by any Room CRUD command.
      assert.deepEqual(yield* sql`SELECT COUNT(*) AS count FROM exodus_effect_outbox`, [
        { count: 0 },
      ]);

      // Projection snapshot reflects final Room & member state across snapshot pages.
      const streamItems = yield* subscribe({ after: null }).pipe(
        Stream.takeUntil((item) => item.kind === "synchronized"),
        Stream.runCollect,
      );
      const snapshotPages = streamItems.filter((item) => item.kind === "snapshot");
      const hydratedRooms = snapshotPages.flatMap(({ snapshot }) => snapshot.rooms ?? []);
      const hydratedMembers = snapshotPages.flatMap(({ snapshot }) => snapshot.roomMembers ?? []);
      expect(hydratedRooms).toHaveLength(1);
      expect(hydratedRooms[0]?.name).toBe("Renamed via Dispatch");
      expect(hydratedRooms[0]?.coordinatorBotId).toBe(BOT_B);
      expect(hydratedRooms[0]?.projectId).toBeNull();
      expect(hydratedRooms[0]?.revision).toBe(7);
      expect(hydratedMembers.map((m) => [m.botId, m.status])).toEqual([
        [BOT_B, "active"],
        [BOT_C, "active"],
        [MAIN_BOT, "removed"],
      ]);

      const storedMembers = yield* sql.withTransaction(
        RoomStore.listRoomMembersInTx(roomId, { includeRemoved: true }),
      );
      expect(
        storedMembers
          .map((m) => [m.botId, m.status] as const)
          .toSorted(([left], [right]) => left.localeCompare(right)),
      ).toEqual([
        [BOT_B, "active"],
        [BOT_C, "active"],
        [MAIN_BOT, "removed"],
      ]);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "routes Room CRUD commands and requires injected RoomDeliveryDispatch in makeCommandDispatch",
  () =>
    Effect.gen(function* () {
      yield* seedBotsAndProjects;
      const roomDispatchLayer = layerRoomDeliveryDispatch.pipe(
        Layer.provide(
          Layer.mergeAll(
            ProjectStore.layer,
            ServerConfig.layerTest(process.cwd(), { prefix: "room-command-" }),
            ServerSettings.layerTest(),
            Layer.mock(BindingExecution)({}),
            Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "/tmp/projects" }),
            Layer.mock(ExecutionPolicy)({}),
            Layer.mock(ProviderInstanceRegistry)({}),
            Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([]) }),
          ),
        ),
      );
      const handlersLayer = Layer.mergeAll(
        layerCommandHandlers.pipe(
          Layer.provide(PersonaFixture.layer.pipe(Layer.provide(NodeServices.layer))),
        ),
        roomDispatchLayer,
      );
      const dispatch = yield* makeCommandDispatch(operatorPrincipal).pipe(
        Effect.provide(handlersLayer),
      );
      const created = yield* dispatch(
        commandEnvelope("req-dispatch-room-create", RoomCreateCommand, {
          name: "Dispatched Room",
          coordinatorBotId: MAIN_BOT,
          memberBotIds: [BOT_B],
        }),
      );
      assert.equal(created.outcome.kind, "success");

      const partialDispatch = yield* makeCommandDispatch();
      const missingDelivery = yield* Effect.flip(
        partialDispatch(
          commandEnvelope("req-dispatch-room-send-unwired", RoomSendMessageCommand, {
            roomId: RoomId.make("room-missing"),
            text: "hi",
          }),
        ),
      );
      assert.equal(missingDelivery._tag, "configuration_unavailable");
    }).pipe(Effect.provide(Layer.merge(testLayer, NodeServices.layer))),
);

it.effect("reports invalid persisted member status as a typed row failure", () =>
  Effect.gen(function* () {
    yield* seedBotsAndProjects;
    const rooms = yield* RoomCrudService.RoomCrudService;
    const sql = yield* SqlClient.SqlClient;
    const { room } = yield* rooms.createRoom({ name: "Integrity" });
    yield* sql`PRAGMA ignore_check_constraints = ON`;
    yield* sql`UPDATE exodus_room_members SET status = 'broken' WHERE room_id = ${room.roomId}`;
    const error = yield* Effect.flip(
      RoomStore.listRoomMembersInTx(room.roomId, { includeRemoved: true }),
    );
    expect(error.reason.cause).toMatchObject({ _tag: "RoomRowIntegrityError", rowKind: "member" });
  }).pipe(Effect.provide(testLayer)),
);
