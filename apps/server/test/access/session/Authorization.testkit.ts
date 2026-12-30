import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { ExecutionConversationMessageJson } from "@exodus/contracts/execution";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  GrantBotProjectCommand,
  RevokeBotProjectCommand,
  type ExecutionCallerContext,
} from "@exodus/contracts/access";
import {
  ProjectId,
  MessageId,
  ThreadId,
  BindingId,
  BotId,
  ConversationId,
  RequestId,
  Revision,
  RoomId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import {
  layerMcpObservationRuleAuthorizer,
  layerSourceAccessLookupPort,
} from "../../../src/composition/runtime/accessHostPorts.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { layerReaderDatabase } from "../../testkit/sqlite/SqliteRouting.ts";
import * as ManagedProjectFolders from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";

const now = "2026-11-20T00:00:00.000Z";
export const botId = BotId.make("bot:authz");
export const otherBotId = BotId.make("bot:other");
const conversationId = ConversationId.make("conversation:main");
const roomConversationId = ConversationId.make("conversation:room");
const otherConversationId = ConversationId.make("conversation:other");
const workerConversationId = ConversationId.make("conversation:worker");
const bindingId = BindingId.make("binding:main");
const roomBindingId = BindingId.make("binding:room");
const otherBindingId = BindingId.make("binding:other");
const workerBindingId = BindingId.make("binding:worker");
export const threadId = ThreadId.make("thread:main");
const roomThreadId = ThreadId.make("thread:room");
export const otherThreadId = ThreadId.make("thread:other");
const workerThreadId = ThreadId.make("thread:worker");
export const projectA = ProjectId.make("project:granted");
export const projectB = ProjectId.make("project:ungranted");
export const roomId = RoomId.make("room:authz");
export const sourceId = SourceId.make("source:project");
export const privateSourceId = SourceId.make("source:private");

export const layerNoScratchProjects = Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
  namedProjectsRoot: "/fixture",
  scratchRoot: Effect.succeedNone,
});

export const layerAccessPorts = Layer.mergeAll(
  layerSourceAccessLookupPort,
  layerMcpObservationRuleAuthorizer,
);

export const layerSourceAuthorizationFromContext = (() => {
  const accessPorts = layerAccessPorts.pipe(Layer.provide(admissionLayer));
  return Layer.mergeAll(SourceAuthorization.layer.pipe(Layer.provide(accessPorts)), accessPorts);
})();

export const layerSourceAuthorizationWithFolders = <E, R>(
  folders: Layer.Layer<ManagedProjectFolders.ManagedProjectFolders, E, R>,
) => {
  const accessPorts = layerAccessPorts.pipe(Layer.provide(Layer.merge(admissionLayer, folders)));
  return Layer.mergeAll(SourceAuthorization.layer.pipe(Layer.provide(accessPorts)), accessPorts);
};

export const layerWithManagedFolders = (
  folders: Layer.Layer<ManagedProjectFolders.ManagedProjectFolders>,
  database = layerReaderDatabase,
) =>
  Layer.mergeAll(
    SourceAuthorization.layer.pipe(Layer.provide(layerAccessPorts)),
    layerAccessPorts,
  ).pipe(
    Layer.provideMerge(admissionLayer),
    Layer.provideMerge(folders),
    Layer.provideMerge(database),
  );

export const layer = layerWithManagedFolders(layerNoScratchProjects);

export const insertBot = Effect.fn("AuthorizationFixture.insertBot")(function* (
  id: BotId,
  lifecycle: "active" | "archived" | "deleting" | "deleted" = "active",
) {
  const sql = yield* SqlClient.SqlClient;
  const barrier = lifecycle === "deleting" || lifecycle === "deleted" ? now : null;
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, deletion_barrier_at, version, created_at, updated_at
    ) VALUES (${id}, 'Auth', 'green', ${lifecycle}, ${barrier}, 1, ${now}, ${now})
  `;
});

export const insertConversation = Effect.fn("AuthorizationFixture.insertConversation")(function* (
  id: ConversationId,
  kind: "main" | "room" | "fork",
  ownerBotId: BotId | null,
  ownerRoomId: RoomId | null,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES (${id}, ${kind}, ${ownerBotId}, ${ownerRoomId}, 1, ${now}, ${now})
  `;
});

export const insertBinding = Effect.fn("AuthorizationFixture.insertBinding")(function* (input: {
  readonly bindingId: BindingId;
  readonly conversationId: ConversationId;
  readonly botId: BotId;
  readonly kind: ExecutionCallerContext["kind"];
  readonly generation?: number;
  readonly projectId: ProjectId | null;
  readonly threadId: ThreadId;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
      thread_id, status, version, created_at, updated_at
    ) VALUES (
      ${input.bindingId}, ${input.conversationId}, ${input.botId}, ${input.kind}, ${input.generation ?? 1},
      ${input.projectId}, '/workspace', ${input.threadId}, 'valid', 1, ${now}, ${now}
    )
  `;
});

export const insertSource = Effect.fn("AuthorizationFixture.insertSource")(function* (input: {
  readonly sourceId: SourceId;
  readonly ownerKind: "bot_private" | "room" | "project" | "restricted_work";
  readonly ownerId: string;
  readonly nativeKind: "thread_message" | "room_message" | "project_file" | "work_artifact";
  readonly scopeId: string;
  readonly nativeId: string;
  readonly authorKind?: "user" | "bot" | "system";
  readonly authorBotId?: BotId;
  readonly deletedAt?: string | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  const authorKind = input.authorKind ?? "user";
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
    ) VALUES (
      ${input.sourceId}, ${input.ownerKind}, ${input.ownerId}, ${input.nativeKind},
      ${input.scopeId}, ${input.nativeId}, ${authorKind}, ${input.authorBotId ?? null},
      1, 'digest', 'committed', ${now}, ${input.deletedAt ?? null}
    )
  `;
});

export const seedMainBot = Effect.fn("AuthorizationFixture.seedMainBot")(function* () {
  yield* insertBot(botId);
  yield* insertConversation(conversationId, "main", botId, null);
  yield* insertBinding({
    bindingId,
    conversationId,
    botId,
    kind: "bot_main",
    projectId: projectA,
    threadId,
  });
});

export const seedRoomMember = Effect.fn("AuthorizationFixture.seedRoomMember")(function* () {
  yield* insertConversation(roomConversationId, "room", null, roomId);
  yield* insertBinding({
    bindingId: roomBindingId,
    conversationId: roomConversationId,
    botId,
    kind: "room_member",
    projectId: projectA,
    threadId: roomThreadId,
  });
});

export const seedMountedRoomMember = Effect.fn("AuthorizationFixture.seedMountedRoomMember")(
  function* () {
    yield* seedRoomMember();
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO exodus_rooms
    (room_id, conversation_id, name, coordinator_bot_id, project_id, revision, created_at, updated_at)
    VALUES (${roomId}, ${roomConversationId}, 'Room', ${botId}, ${projectA}, 1, ${now}, ${now})`;
    yield* sql`INSERT INTO exodus_room_members
    (room_id, bot_id, status, revision, joined_at, updated_at)
    VALUES (${roomId}, ${botId}, 'active', 1, ${now}, ${now})`;
  },
);

export const seedOtherBot = Effect.fn("AuthorizationFixture.seedOtherBot")(function* () {
  yield* insertBot(otherBotId);
  yield* insertConversation(otherConversationId, "main", otherBotId, null);
  yield* insertBinding({
    bindingId: otherBindingId,
    conversationId: otherConversationId,
    botId: otherBotId,
    kind: "bot_main",
    projectId: projectA,
    threadId: otherThreadId,
  });
});

export const seedWorker = Effect.fn("AuthorizationFixture.seedWorker")(function* () {
  yield* insertConversation(workerConversationId, "fork", botId, null);
  yield* insertBinding({
    bindingId: workerBindingId,
    conversationId: workerConversationId,
    botId,
    kind: "ephemeral_worker",
    projectId: projectA,
    threadId: workerThreadId,
  });
});

export const caller = (input: {
  readonly bindingId: BindingId;
  readonly conversationId: ConversationId;
  readonly botId: BotId;
  readonly kind: ExecutionCallerContext["kind"];
  readonly projectId: ProjectId | null;
  readonly threadId: ThreadId;
}): ExecutionCallerContext => ({ ...input, generation: 1 });

export const mainCaller = caller({
  bindingId,
  conversationId,
  botId,
  kind: "bot_main",
  projectId: projectA,
  threadId,
});

export const roomCaller = caller({
  bindingId: roomBindingId,
  conversationId: roomConversationId,
  botId,
  kind: "room_member",
  projectId: projectA,
  threadId: roomThreadId,
});

export const otherCaller = caller({
  bindingId: otherBindingId,
  conversationId: otherConversationId,
  botId: otherBotId,
  kind: "bot_main",
  projectId: projectA,
  threadId: otherThreadId,
});

export const workerCaller = caller({
  bindingId: workerBindingId,
  conversationId: workerConversationId,
  botId,
  kind: "ephemeral_worker",
  projectId: projectA,
  threadId: workerThreadId,
});

export const operatorPrincipal = verifyHumanOperatePrincipal({
  sessionId: "authorization-fixture",
  subject: "owner",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
})!;

const dispatch = Effect.fn("AuthorizationFixture.dispatch")(function* (envelope: CommandEnvelope) {
  const run = yield* makeCommandDispatch(operatorPrincipal);
  return yield* run(envelope);
});

export const grantProject = Effect.fn("AuthorizationFixture.grantProject")(function* (
  requestId: string,
  input: {
    readonly access?: "read" | "work";
    readonly botId?: BotId;
    readonly projectId?: ProjectId;
    readonly expectedVersion?: number | null;
  } = {},
) {
  return yield* dispatch({
    requestId: RequestId.make(requestId),
    expectedVersion: input.expectedVersion == null ? null : Revision.make(input.expectedVersion),
    command: GrantBotProjectCommand,
    payload: {
      botId: input.botId ?? botId,
      projectId: input.projectId ?? projectA,
      ...(input.access ? { access: input.access } : {}),
      reason: "User granted project access",
    },
  });
});

export const revokeProject = Effect.fn("AuthorizationFixture.revokeProject")(function* (
  requestId: string,
  input: {
    readonly botId?: BotId;
    readonly projectId?: ProjectId;
    readonly expectedVersion?: number | null;
  } = {},
) {
  return yield* dispatch({
    requestId: RequestId.make(requestId),
    expectedVersion:
      input.expectedVersion === null ? null : Revision.make(input.expectedVersion ?? 1),
    command: RevokeBotProjectCommand,
    payload: {
      botId: input.botId ?? botId,
      projectId: input.projectId ?? projectA,
      reason: "User revoked project access",
    },
  });
});

export const persistUserMessageSource = Effect.fn("BotTest.persistUserMessageSource")(
  function* (input: {
    readonly sourceId: string;
    readonly botId: BotId;
    readonly threadId: ThreadId;
    readonly messageId: string;
    readonly createdBy?: "user" | "agent";
    readonly role?: "user" | "assistant";
    readonly ownerKind?: "bot_private" | "project" | "room";
    readonly ownerId?: string;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    const timestamp = DateTime.formatIso(now);
    const projectId = input.ownerKind === "project" ? input.ownerId! : projectA;
    yield* sql`
    INSERT OR IGNORE INTO exodus_threads (thread_id, payload_json) VALUES (
      ${input.threadId}, json_object(
        'id', ${input.threadId},
        'projectId', ${projectId},
        'title', 'Test Thread',
        'runtimeMode', 'full-access',
        'interactionMode', 'default',
        'activeProviderThreadId', NULL,
        'createdAt', ${timestamp},
        'updatedAt', ${timestamp},
        'archivedAt', NULL,
        'deletedAt', NULL,
        'providerInstanceId', 'pi'
      )
    )
  `;
    const encodeMsg = Schema.encodeEffect(Schema.fromJsonString(ExecutionConversationMessageJson));
    const msgJson = yield* encodeMsg({
      id: MessageId.make(input.messageId),
      threadId: input.threadId,
      createdBy: input.createdBy ?? "user",
      creationSource: "web",
      role: input.role ?? "user",
      text: "Please create helper bots.",
      streaming: false,
      createdAt: now,
      updatedAt: now,
      attachments: [],
      runId: null,
      nodeId: null,
    });
    yield* sql`
    INSERT INTO exodus_messages (
      message_id, thread_id, role, streaming, created_at, updated_at, payload_json
    ) VALUES (
      ${input.messageId}, ${input.threadId}, ${input.role ?? "user"}, 0,
      ${timestamp}, ${timestamp}, ${msgJson}
    )
  `;
    const sourceId = SourceId.make(input.sourceId);
    yield* insertSource({
      sourceId,
      ownerKind: input.ownerKind ?? "bot_private",
      ownerId: input.ownerId ?? input.botId,
      nativeKind: "thread_message",
      scopeId: input.threadId,
      nativeId: input.messageId,
      authorKind: input.createdBy === "agent" ? "bot" : "user",
      ...(input.createdBy === "agent" ? { authorBotId: input.botId } : {}),
    });
    return sourceId;
  },
);
