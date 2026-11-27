// @effect-diagnostics-next-line nodeBuiltinImport:off -- Temporary directories created synchronously before Layer setup.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Temporary path helpers created synchronously before Layer setup.
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import {
  MessageId as NativeMessageId,
  PositiveInt,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  BindingId,
  BotId,
  ConversationId,
  RequestId,
  Revision,
  RoomId,
  SourceId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import type { ProviderInstance } from "@exodus/provider-core/server/driver";
import { GrantBotProjectCommand, RevokeBotProjectCommand } from "@exodus/contracts/access";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";

import { RuntimePolicyV2 } from "../../../../src/execution/engine/projects/RuntimePolicy.ts";
import * as ProjectStore from "../../../../src/workspace/project/store/ProjectStore.ts";
import { ThreadManagementService } from "../../../../src/execution/engine/threads/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as EventStore from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { makeCommandDispatch } from "../../../../src/composition/runtime/CommandDispatch.ts";
import { layerWorkBotParticipant } from "../../../../src/composition/runtime/botLifecycleParticipants.ts";
import {
  layer as authTestLayer,
  operatorPrincipal,
} from "../../../access/session/Authorization.testkit.ts";
import { layer as workLayer } from "../../../../src/work/item/workService.ts";
import * as RoomCrudService from "../../../../src/conversation/room/crud/roomCrudService.ts";
import * as RoomEventObserver from "../../../../src/conversation/room/runtime/roomEventObserver.ts";
import { discloseRoomWorkerResult, startRoomWorker } from "../../../../src/conversation/room/worker/roomWorkerDisclosure.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const BOT_COORD = BotId.make("bot-room-worker-coord");
const BOT_WORKER = BotId.make("bot-room-worker-exec");
const PROJECT_A = ProjectId.make("proj-room-worker-a");
const PROJECT_B = ProjectId.make("proj-room-worker-b");
const SCRATCH = ProjectId.make("room-worker-scratch");

const PI_INSTANCE_ID = ProviderInstanceId.make("pi");
const PI_PROVIDER: ServerProvider = {
  instanceId: PI_INSTANCE_ID,
  driver: PI_DRIVER_KIND,
  enabled: true,
  installed: true,
  version: "1.6.0",
  status: "ready",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: timestamp,
  models: [{ slug: "local/model", name: "Local Model", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
};
const PI_INSTANCE = {
  driverKind: PI_DRIVER_KIND,
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed(PI_PROVIDER) },
  snapshotForCwd: () => Effect.succeed(PI_PROVIDER),
} as unknown as ProviderInstance;

const alphaRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "room-worker-alpha-"));
const betaRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "room-worker-beta-"));

const baseLayer = Layer.mergeAll(
  RoomCrudService.layer.pipe(Layer.provide(EventStore.layer)),
  workLayer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService)({}),
        Layer.mock(RuntimePolicyV2)({
          resolve: ({ thread }) =>
            Effect.succeed({
              cwd: thread.worktreePath ?? (thread.projectId === PROJECT_B ? betaRoot : alphaRoot),
              runtimeMode: thread.runtimeMode,
              interactionMode: thread.interactionMode,
              workspaceResolution: { cwdSource: "worktreePath", multiRootDegraded: false },
            }),
        }),
        ProjectStore.layer,
        Layer.mock(ProviderInstanceRegistry)({ getInstance: () => Effect.succeed(PI_INSTANCE) }),
        Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([PI_PROVIDER]) }),
        Layer.mock(ManagedProjectFolders)({
          namedProjectsRoot: "/tmp",
          isScratchProject: (projectId) => Effect.succeed(projectId === SCRATCH),
          ensureScratchProject: Effect.succeed({ projectId: SCRATCH }),
        }),
      ),
    ),
  ),
);

const testLayer = baseLayer.pipe(
  Layer.provide(layerWorkBotParticipant),
  Layer.provideMerge(authTestLayer),
  Layer.provideMerge(NodeServices.layer),
);

const grantProject = (botId: BotId, projectId: ProjectId, requestId: string) =>
  Effect.gen(function* () {
    const dispatch = yield* makeCommandDispatch(operatorPrincipal);
    const receipt = yield* dispatch({
      command: GrantBotProjectCommand,
      requestId: RequestId.make(requestId),
      expectedVersion: null,
      payload: {
        botId,
        projectId,
        reason: "Room worker fixture grant",
      },
    } satisfies CommandEnvelope);
    expect(receipt.outcome.kind, JSON.stringify(receipt.outcome)).toBe("success");
  });

const seedRoomWorkerFixture = Effect.fn("RoomWorkerTest.seed")(function* (
  projectId: ProjectId | null = PROJECT_A,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, default_model_selection_json, scripts_json,
      created_at, updated_at, deleted_at, archived_at
    ) VALUES
      (${PROJECT_A}, 'Alpha Repo', ${alphaRoot}, NULL, '[]', ${timestamp}, ${timestamp}, NULL, NULL),
      (${PROJECT_B}, 'Beta Repo', ${betaRoot}, NULL, '[]', ${timestamp}, ${timestamp}, NULL, NULL),
      (${SCRATCH}, 'Scratch', ${alphaRoot}, NULL, '[]', ${timestamp}, ${timestamp}, NULL, NULL)
  `;
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main,
      default_provider_instance_id, default_model, version, created_at, updated_at
    ) VALUES
      (${BOT_COORD}, 'Orchid', 'sage', 'active', 1, 'pi', 'local/model', 1, ${timestamp}, ${timestamp}),
      (${BOT_WORKER}, 'Cedar', 'blue', 'active', 0, 'pi', 'local/model', 1, ${timestamp}, ${timestamp})
  `;
  yield* grantProject(BOT_COORD, PROJECT_A, "req-grant-coord-a");
  yield* grantProject(BOT_WORKER, PROJECT_A, "req-grant-worker-a");
  yield* grantProject(BOT_WORKER, PROJECT_B, "req-grant-worker-b");

  const rooms = yield* RoomCrudService.RoomCrudService;
  const created = yield* rooms.createRoom({
    name: "Worker Room",
    coordinatorBotId: BOT_COORD,
    memberBotIds: [BOT_WORKER],
    projectId,
  });

  const roomBindingId = BindingId.make("binding-room-worker-origin");
  const roomThreadId = ThreadId.make("thread-room-worker-origin");
  const parentRunId = RunId.make("run-room-worker-parent");
  const parentMessageId = NativeMessageId.make("native-msg-room-parent");
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, payload_json
    ) VALUES (
      ${roomThreadId}, ${PROJECT_A}, 'Room Member Thread', 'pi', 'auto', 'default',
      NULL, ${timestamp}, ${timestamp}, NULL, NULL, '{}'
    )
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_runs (
      run_id, thread_id, ordinal, provider, provider_thread_id, status, requested_at, completed_at, payload_json
    ) VALUES (
      ${parentRunId}, ${roomThreadId}, 1, 'pi', NULL, 'running', ${timestamp}, NULL,
      ${JSON.stringify({ rootNodeId: "node-parent-1", userMessageId: parentMessageId })}
    )
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_messages (
      message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
    ) VALUES (
      ${parentMessageId}, ${roomThreadId}, ${parentRunId}, NULL, 'user', 0,
      ${timestamp}, ${timestamp}, '{"text":"Inspect Alpha repo"}'
    )
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at
    ) VALUES (
      ${roomBindingId}, ${created.room.conversationId}, ${BOT_WORKER}, 'room_member', 1,
      ${projectId}, '/workspace', ${roomThreadId}, 'valid', 1, ${timestamp}, ${timestamp}
    )
  `;

  return { room: created.room, roomBindingId, roomThreadId, parentRunId, parentMessageId };
});

const startRoomWorkerItem = Effect.fn("RoomWorkerTest.startItem")(function* (input: {
  readonly room: { readonly roomId: RoomId; readonly conversationId: ConversationId };
  readonly roomBindingId: BindingId;
  readonly roomThreadId: ThreadId;
  readonly parentRunId: RunId;
  readonly bindingGeneration?: number;
  readonly projectId?: ProjectId | null;
  readonly requestId: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  const parentThreadId = input.roomThreadId;
  const msgCheck =
    yield* sql`SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id = ${parentThreadId}`;
  if (msgCheck.length === 0) {
    const parentMsgId = NativeMessageId.make(`native-msg-${parentThreadId}`);
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, payload_json
      ) VALUES (
        ${parentThreadId}, ${PROJECT_A}, 'Room Member Thread', 'pi', 'auto', 'default',
        NULL, ${timestamp}, ${timestamp}, NULL, NULL, '{}'
      )
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs (
        run_id, thread_id, ordinal, provider, provider_thread_id, status, requested_at, completed_at, payload_json
      ) VALUES (
        ${input.parentRunId}, ${parentThreadId}, 1, 'pi', NULL, 'running', ${timestamp}, NULL,
        ${JSON.stringify({ rootNodeId: "node-parent-1", userMessageId: parentMsgId })}
      )
    `;
  }
  const projectId = input.projectId === undefined ? PROJECT_A : input.projectId;
  const caller = {
    bindingId: input.roomBindingId,
    conversationId: input.room.conversationId,
    botId: BOT_WORKER,
    kind: "room_member" as const,
    generation: PositiveInt.make(input.bindingGeneration ?? 1),
    projectId,
    threadId: input.roomThreadId,
  };
  const receipt = yield* startRoomWorker(
    {
      requestId: RequestId.make(input.requestId),
      payload: {
        goal: "Inspect repository files and summarize findings",
        completionCondition: "Return structured findings",
        prompt: "Inspect the repository and return a concise summary.",
        projectId,
        responsibleBotId: BOT_WORKER,
        parentRunId: input.parentRunId,
        origin: {
          conversationId: input.room.conversationId,
          bindingId: input.roomBindingId,
          messageId: null,
          initiator: { kind: "bot", botId: BOT_WORKER },
          audience: { kind: "room", roomId: input.room.roomId },
        },
      },
    },
    { kind: "bot", caller, runId: input.parentRunId },
  );
  expect(receipt.outcome.kind, JSON.stringify(receipt.outcome)).toBe("success");
  if (receipt.outcome.kind !== "success") {
    return yield* Effect.die("expected worker admission success");
  }
  const value = receipt.outcome.value as {
    readonly workItem: { readonly workItemId: WorkItemId };
    readonly attempt: { readonly childThreadId: ThreadId };
  };
  return value;
});

const simulateWorkerCompleted = Effect.fn("RoomWorkerTest.completeWorker")(function* (input: {
  readonly workItemId: WorkItemId;
  readonly childThreadId: ThreadId;
  readonly resultText: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  const msgId = NativeMessageId.make(`worker-msg-${input.workItemId}`);
  const runId = RunId.make(`worker-run-${input.workItemId}`);
  const sourceId = SourceId.make(`worker-result:${msgId}`);
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, payload_json
    ) VALUES (
      ${input.childThreadId}, ${PROJECT_A}, 'Worker Child', 'pi', 'auto', 'default',
      NULL, ${timestamp}, ${timestamp}, NULL, NULL, '{}'
    )
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_messages (
      message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
    ) VALUES (
      ${msgId}, ${input.childThreadId}, ${runId}, NULL, 'assistant', 0,
      ${timestamp}, ${timestamp}, ${JSON.stringify({ text: input.resultText })}
    )
  `;
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
    ) VALUES (
      ${sourceId}, 'restricted_work', ${input.workItemId}, 'thread_message', ${input.childThreadId},
      ${msgId}, 'bot', ${BOT_WORKER}, 1, 'digest-worker', 'committed', ${timestamp}, NULL
    )
  `;
  yield* sql`
    UPDATE exodus_work_items
    SET status = 'completed', result_source_id = ${sourceId}, result_source_revision = 1,
        version = version + 1, updated_at = ${timestamp}
    WHERE work_item_id = ${input.workItemId}
  `;
  return sourceId;
});

it.effect(
  "posts completed Room worker result with zero LLM wakes when live mount and permissions hold",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fixture = yield* seedRoomWorkerFixture();
      const { workItem, attempt } = yield* startRoomWorkerItem({
        ...fixture,
        requestId: "req-start-worker-ok",
      });

      // Clear initial worker dispatch outbox entry so we verify zero new effects on Room posting.
      yield* sql`DELETE FROM orchestration_v2_effect_outbox`;
      const workerSourceId = yield* simulateWorkerCompleted({
        workItemId: workItem.workItemId,
        childThreadId: attempt.childThreadId,
        resultText: "Found clean module boundaries in Alpha repo.",
      });

      const events = yield* EventStore.OrchestrationEventStore;
      const subscription = yield* events.subscribeExodusCommits;
      yield* Layer.build(RoomEventObserver.layer);
      yield* Effect.gen(function* () {
        while ((yield* sql`SELECT 1 FROM exodus_room_messages`).length === 0) {
          yield* PubSub.take(subscription.commits);
        }
      });
      const first = yield* discloseRoomWorkerResult({ workItemId: workItem.workItemId });
      expect(first.kind).toBe("disclosed");
      expect(first.disclosedToRoom).toBe(true);
      if (first.kind === "disclosed") {
        expect(first.created).toBe(false);
        expect(first.message.publicationStatus).toBe("committed");
        expect(first.message.bodyText).toBe("Found clean module boundaries in Alpha repo.");
        expect(first.message.mentions).toEqual([
          {
            kind: "resource",
            resourceKind: "source",
            sourceRef: { sourceId: workerSourceId, revision: Revision.make(1) },
          },
        ]);
      }

      // Re-running is idempotent and emits zero outbox effects / zero Bot LLM wakes.
      const second = yield* discloseRoomWorkerResult({ workItemId: workItem.workItemId });
      expect(second.kind).toBe("disclosed");
      if (second.kind === "disclosed") {
        expect(second.created).toBe(false);
      }
      expect(yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_effect_outbox`).toEqual([
        { count: 0 },
      ]);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "keeps Room-origin Worker result in restricted_work when Room mount changes before completion",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rooms = yield* RoomCrudService.RoomCrudService;
      const fixture = yield* seedRoomWorkerFixture();
      const { workItem, attempt } = yield* startRoomWorkerItem({
        ...fixture,
        requestId: "req-start-worker-mount-changed",
      });

      // Change Room project mount from PROJECT_A to PROJECT_B before Worker settles.
      yield* rooms.setProject({
        roomId: fixture.room.roomId,
        projectId: PROJECT_B,
        expectedRevision: fixture.room.revision,
      });

      yield* sql`DELETE FROM orchestration_v2_effect_outbox`;
      const workerSourceId = yield* simulateWorkerCompleted({
        workItemId: workItem.workItemId,
        childThreadId: attempt.childThreadId,
        resultText: "Alpha repo secret summary",
      });

      const disclosure = yield* discloseRoomWorkerResult({ workItemId: workItem.workItemId });
      expect(disclosure).toEqual({
        kind: "restricted",
        disclosedToRoom: false,
        reason: "room_project_mount_changed",
        roomId: fixture.room.roomId,
        workItemId: workItem.workItemId,
      });

      // Nothing posted in Room messages; result remains in restricted_work only.
      expect(
        yield* sql`SELECT COUNT(*) AS count FROM exodus_room_messages WHERE room_id = ${fixture.room.roomId}`,
      ).toEqual([{ count: 0 }]);
      expect(
        yield* sql`
        SELECT owner_kind AS ownerKind, owner_id AS ownerId
        FROM exodus_source_refs WHERE source_id = ${workerSourceId}
      `,
      ).toEqual([{ ownerKind: "restricted_work", ownerId: workItem.workItemId }]);
      expect(yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_effect_outbox`).toEqual([
        { count: 0 },
      ]);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("blocks Room posting when responsible member is removed or grant is revoked", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rooms = yield* RoomCrudService.RoomCrudService;
    const dispatch = yield* makeCommandDispatch(operatorPrincipal);
    const fixture = yield* seedRoomWorkerFixture();

    // Grant-revoked case
    const firstWorker = yield* startRoomWorkerItem({
      ...fixture,
      requestId: "req-start-worker-grant-revoked",
    });
    yield* simulateWorkerCompleted({
      workItemId: firstWorker.workItem.workItemId,
      childThreadId: firstWorker.attempt.childThreadId,
      resultText: "Worker output after grant revocation",
    });
    const revokeReceipt = yield* dispatch({
      command: RevokeBotProjectCommand,
      requestId: RequestId.make("req-revoke-worker-grant"),
      expectedVersion: Revision.make(1),
      payload: {
        botId: BOT_WORKER,
        projectId: PROJECT_A,
        reason: "Revoke grant before Room posting",
      },
    } satisfies CommandEnvelope);
    expect(revokeReceipt.outcome.kind, JSON.stringify(revokeReceipt.outcome)).toBe("success");

    expect(
      yield* discloseRoomWorkerResult({ workItemId: firstWorker.workItem.workItemId }),
    ).toEqual({
      kind: "restricted",
      disclosedToRoom: false,
      reason: "project_grant_revoked",
      roomId: fixture.room.roomId,
      workItemId: firstWorker.workItem.workItemId,
    });

    // Re-grant and establish a fresh valid binding for second check, then remove responsible Bot from Room.
    yield* grantProject(BOT_WORKER, PROJECT_A, "req-regrant-worker-a");
    const refreshedBindingId = BindingId.make("binding-room-worker-origin-2");
    const refreshedThreadId = ThreadId.make("thread-room-worker-origin-2");
    yield* sql`
      INSERT INTO exodus_execution_bindings (
        binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
        status, version, created_at, updated_at
      ) VALUES (
        ${refreshedBindingId}, ${fixture.room.conversationId}, ${BOT_WORKER}, 'room_member', 2,
        ${PROJECT_A}, '/workspace', ${refreshedThreadId}, 'valid', 1, ${timestamp}, ${timestamp}
      )
    `;
    const secondWorker = yield* startRoomWorkerItem({
      room: fixture.room,
      roomBindingId: refreshedBindingId,
      roomThreadId: refreshedThreadId,
      parentRunId: RunId.make("run-room-worker-parent-2"),
      bindingGeneration: 2,
      requestId: "req-start-worker-member-removed",
    });
    yield* simulateWorkerCompleted({
      workItemId: secondWorker.workItem.workItemId,
      childThreadId: secondWorker.attempt.childThreadId,
      resultText: "Worker output after member removal",
    });
    yield* rooms.removeMember({
      roomId: fixture.room.roomId,
      botId: BOT_WORKER,
      expectedRevision: fixture.room.revision,
    });
    expect(
      yield* discloseRoomWorkerResult({ workItemId: secondWorker.workItem.workItemId }),
    ).toEqual({
      kind: "restricted",
      disclosedToRoom: false,
      reason: "room_member_removed",
      roomId: fixture.room.roomId,
      workItemId: secondWorker.workItem.workItemId,
    });
    expect(
      yield* sql`SELECT COUNT(*) AS count FROM exodus_room_messages WHERE room_id = ${fixture.room.roomId}`,
    ).toEqual([{ count: 0 }]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps a projectless Worker result restricted after the Room is mounted", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rooms = yield* RoomCrudService.RoomCrudService;
    const fixture = yield* seedRoomWorkerFixture(null);
    const { workItem, attempt } = yield* startRoomWorkerItem({
      ...fixture,
      projectId: null,
      requestId: "start-projectless-room-worker",
    });
    const mounted = yield* rooms.setProject({
      roomId: fixture.room.roomId,
      projectId: PROJECT_A,
      expectedRevision: fixture.room.revision,
    });
    const sourceId = yield* simulateWorkerCompleted({
      workItemId: workItem.workItemId,
      childThreadId: attempt.childThreadId,
      resultText: "Projectless result remains restricted",
    });
    const disclosure = { workItemId: workItem.workItemId };
    expect(yield* discloseRoomWorkerResult(disclosure)).toMatchObject({
      kind: "restricted",
      reason: "room_project_mount_changed",
    });

    yield* rooms.setProject({
      roomId: fixture.room.roomId,
      projectId: null,
      expectedRevision: mounted.revision,
    });
    expect(yield* discloseRoomWorkerResult(disclosure)).toMatchObject({
      kind: "restricted",
      reason: "room_project_mount_changed",
    });
    expect(
      yield* sql`SELECT owner_kind AS owner FROM exodus_source_refs WHERE source_id = ${sourceId}`,
    ).toEqual([{ owner: "restricted_work" }]);
    expect(yield* sql`SELECT message_id FROM exodus_room_messages`).toEqual([]);
  }).pipe(Effect.provide(testLayer)),
);
