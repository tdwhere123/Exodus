import { assert } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { GrantBotProjectCommand } from "@exodus/contracts/access";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import {
  BindingId,
  BotId,
  CommandId,
  ConversationId,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RequestId,
  Revision,
  RoomId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { buildProjectGrantCommandWrite } from "../../../src/access/project-grants/ProjectGrants.ts";
import { layerSqliteMigrator } from "../../../src/composition/startup/migrations/Migrations.ts";
import {
  freezeExecutionSnapshot,
  SnapshotPersonaVersions,
} from "../../../src/execution/binding/executionSnapshots.ts";
import { WorkOriginNoticeWrites } from "../../../src/execution/kernel/BindingExecution.ts";
import { InternalCommandWrites } from "../../../src/execution/kernel/writeAuthority.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";
import type { ProviderRuntimeEntry } from "../../../src/execution/sessions/ProviderAdapterRegistry.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { flushOwedOriginConfirmations } from "../../../src/work/attempt/originConfirmation.ts";
import { remoteDiffRef } from "../../../src/work/remote/artifacts/remoteWorkerDiff.ts";
import {
  admitRemoteStartWorker,
  driveRemoteAttempt,
  RemoteDispatchCapability,
  RemoteWorkerPeer,
} from "../../../src/work/remote/remoteWorkerDriver.ts";
import type { RemoteLeaseView } from "../../../src/work/remote/remoteLease.ts";
import {
  insertBinding,
  insertBot,
  insertConversation,
  layerNoScratchProjects,
  layerSourceAuthorizationWithFolders,
} from "../../access/session/Authorization.testkit.ts";
import { PiProviderCapabilitiesV2 } from "../../testkit/execution/testProviderCapabilities.ts";
import * as Replay from "../../testkit/provider/ProviderReplayHarness.ts";
import * as Registry from "../../testkit/provider/ProviderAdapterRegistry.testkit.ts";

export const now = "2026-12-26T00:00:00.000Z";
export const botId = BotId.make("remote-wake-bot");
export const conversationId = ConversationId.make("remote-wake-main");
export const bindingId = BindingId.make("remote-wake-binding");
export const threadId = ThreadId.make("remote-wake-thread");
export const environmentId = EnvironmentId.make("remote-wake-host");
export const projectId = ProjectId.make("remote-wake-project");
export const sourceProjectId = ProjectId.make("room-source-project");
const instanceId = ProviderInstanceId.make("pi");
export const modelSelection = { instanceId, model: "fixture/model", effort: "off" as const };
export const caller = {
  bindingId,
  conversationId,
  botId,
  kind: "bot_main" as const,
  generation: 1,
  projectId: null,
  threadId,
};
export const origin = {
  bindingId,
  conversationId,
  messageId: null,
  initiator: { kind: "bot" as const, botId },
  audience: { kind: "bot_private" as const, botId },
};
const noVersions = {
  publicBaselineVersion: null,
  aboutMeVersion: null,
  selfAgreementVersion: null,
  selfHabitsVersion: null,
};
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("pi"),
  continuationKey: "remote-wake-test",
  enabled: true,
  getCapabilities: () => Effect.succeed(PiProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("This writer test must not start a provider process"),
} as ProviderRuntimeEntry;

export const runtime = (filename: string) => {
  const database = (
    filename === ":memory:" ? Sqlite.layerMemory : Sqlite.layerFromPath(filename)
  ).pipe(Layer.provide(layerSqliteMigrator), Layer.provide(NodeServices.layer));
  const authorization = layerSourceAuthorizationWithFolders(layerNoScratchProjects).pipe(
    Layer.provide(database),
  );
  return Layer.mergeAll(
    database,
    authorization,
    Layer.succeed(SnapshotPersonaVersions, {
      resolveVersionRefs: () => Effect.succeed(noVersions),
    }),
    Replay.layerWithRegistry(
      { name: "remote-origin-wake" },
      Registry.layerFromAdapters([adapter]),
      {
        databaseLayer: database,
        runEffectWorker: false,
      },
    ).pipe(Layer.provide(authorization)),
  ).pipe(Layer.provideMerge(NodeServices.layer));
};

export const grantRoomProject = (projectId: ProjectId) =>
  buildProjectGrantCommandWrite({
    command: GrantBotProjectCommand,
    requestId: RequestId.make("grant-source"),
    expectedVersion: null,
    payload: { botId, projectId, reason: "Mount source project" },
  });

export const seedOrigin = Effect.fn("RemoteWakeTest.seedOrigin")(function* (
  roomId?: RoomId,
  mountedProject: ProjectId | null = null,
) {
  const writes = yield* InternalCommandWrites;
  yield* writes({
    type: "thread.create",
    commandId: CommandId.make("create-remote-wake-main"),
    threadId,
    projectId: null,
    title: "Remote work Main",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* insertBot(botId);
  if (roomId) {
    const sql = yield* SqlClient.SqlClient;
    const coordinator = BotId.make("remote-coordinator");
    yield* insertBot(coordinator);
    yield* insertConversation(conversationId, "room", null, roomId);
    if (mountedProject) yield* grantRoomProject(mountedProject);
    yield* sql`INSERT INTO exodus_rooms
      (room_id, conversation_id, name, coordinator_bot_id, project_id, revision, created_at, updated_at)
      VALUES (${roomId}, ${conversationId}, 'Room', ${coordinator}, ${mountedProject}, 1, ${now}, ${now})`;
    yield* sql`INSERT INTO exodus_room_members
      (room_id, bot_id, status, revision, joined_at, updated_at)
      VALUES (${roomId}, ${coordinator}, 'active', 1, ${now}, ${now}),
             (${roomId}, ${botId}, 'active', 1, ${now}, ${now})`;
  } else {
    yield* insertConversation(conversationId, "main", botId, null);
  }
  yield* insertBinding({
    bindingId,
    conversationId,
    botId,
    kind: roomId ? "room_member" : "bot_main",
    projectId: mountedProject,
    threadId,
  });
  assert.isTrue(
    yield* freezeExecutionSnapshot({
      snapshotId: ExecutionSnapshotId.make("remote-wake-main-baseline"),
      bindingId,
      bindingGeneration: 1,
      conversationId,
      projectId: mountedProject,
      t3ThreadId: threadId,
      workspaceIdentity: {
        cwdSource: "override",
        cwd: "/fixture",
        trackedRoots: [],
        extraRoots: [],
      },
      modelSelection,
      allowedToolIds: [],
      toolPolicyRevision: Revision.make(1),
      allowedSkillIds: [],
      createdAt: now,
    }),
  );
});

export const seedRemote = Effect.fn("RemoteWakeTest.seedRemote")(
  function* (roomId: RoomId | undefined, mountedProject: ProjectId | null = null) {
    yield* seedOrigin(roomId, mountedProject);
    const source = roomId ? { ...origin, audience: { kind: "room" as const, roomId } } : origin;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO exodus_ssh_managed_peers
    (connection_key, alias, hostname, environment_id, enabled, created_at, updated_at)
    VALUES ('wake-peer', 'Wake', 'localhost', ${environmentId}, 1, ${now}, ${now})`;
    yield* sql`INSERT INTO exodus_bot_host_grants
    (bot_id, environment_id, project_id, project_key, capability_ceiling_json, status,
      revision, revoked_at, created_at, updated_at)
    VALUES (${botId}, ${environmentId}, ${projectId}, ${projectId}, '["read","dispatch"]',
      'active', 1, NULL, ${now}, ${now})`;
    const admitted = yield* admitRemoteStartWorker({
      actor: {
        kind: "bot",
        caller: roomId ? { ...caller, kind: "room_member", projectId: mountedProject } : caller,
        runId: RunId.make("origin-run"),
      },
      responsibleBotId: botId,
      origin: source,
      payload: {
        responsibleBotId: botId,
        parentRunId: null,
        projectId: null,
        goal: "Check the remote tree",
        completionCondition: "A conclusion",
        prompt: "Check files",
        origin: source,
        targetEnvironmentId: environmentId,
        remoteProjectId: projectId,
        workspaceStrategy: "project_root",
      },
    });
    if (!("attempt" in admitted.value)) return yield* Effect.die("Remote attempt was not admitted");
    return admitted.value.attempt;
  },
  Effect.provideService(RemoteDispatchCapability, { allows: (id) => id === environmentId }),
);

export const seed = seedRemote(undefined);

export const lease = (receiptKey: string, kind: "question" | "confirmed"): RemoteLeaseView => ({
  receiptKey,
  phase: kind === "confirmed" ? "completed" : "running",
  reused: false,
  threadId: "receiver-thread",
  bindingId: "receiver-binding",
  runId: "receiver-run",
  workspacePath: "/remote/project",
  remoteProjectId: projectId,
  workspaceStrategy: "project_root",
  resultText: kind === "confirmed" ? "Remote checks passed" : null,
  diffRef: kind === "confirmed" ? remoteDiffRef("receiver-run", "remote patch") : null,
  commitRef: null,
  usage: null,
  returns:
    kind === "question"
      ? [{ returnId: "which-file", kind: "question", audience: "bot", prompt: "Which file?" }]
      : [],
});

export const drive = (attempt: Effect.Success<typeof seed>, kind: "question" | "confirmed") =>
  driveRemoteAttempt(attempt.attemptId).pipe(
    Effect.provideService(RemoteDispatchCapability, { allows: (id) => id === environmentId }),
    Effect.provideService(RemoteWorkerPeer, {
      accept: () => Effect.succeed(lease(attempt.dispatchReceiptKey!, kind)),
      status: () => Effect.succeed(lease(attempt.dispatchReceiptKey!, kind)),
      stop: () => Effect.fail("unreachable"),
      inspect: () => Effect.die("Unexpected inspection"),
    }),
  );

export const flush = Effect.gen(function* () {
  return yield* flushOwedOriginConfirmations((yield* WorkOriginNoticeWrites).deliver);
});
export const read = Effect.gen(function* () {
  return yield* (yield* ProjectionStoreV2).getThreadRecords(threadId, ["messages", "runs"]);
});
