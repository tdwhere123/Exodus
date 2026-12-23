import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import {
  AuthSessionId,
  MessageId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  BindingId,
  BotId,
  ConversationId,
  RequestId,
  Revision,
  SourceId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import { MessageId as RoomMessageId } from "@exodus/contracts/conversation";
import type { SourceOwner } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ManagedProjectFolders from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as PersonaDocuments from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { lookupFormalSource, openSourceReader } from "../../../src/source/reader/SourceReader.ts";
import { createFormalSource } from "../../../src/source/reader/sourceStore.ts";
import { traceSqlRouting } from "../../testkit/sqlite/SqliteRouting.ts";
import { seedExecutionRun } from "../../testkit/access/executionHttpTestkit.ts";
import {
  appendRetryAttemptInTx,
  createWorkItemWithInitialAttemptInTx,
  recordAttemptTerminalInTx,
} from "../../../src/work/item/workStore.ts";
import {
  botId,
  caller,
  grantProject,
  insertBinding,
  insertConversation,
  insertSource,
  layer,
  layerWithManagedFolders,
  mainCaller,
  otherCaller,
  privateSourceId,
  projectA,
  projectB,
  revokeProject,
  roomCaller,
  roomId,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
  seedWorker,
  sourceId,
  threadId,
  workerCaller,
} from "../session/Authorization.testkit.ts";
import {
  createSourceDisclosureInTx,
  revokeSourceDisclosureInTx,
} from "../../../src/access/disclosure/sourceDisclosureStore.ts";
import { freezeExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import * as HumanPrincipal from "../../../src/access/session/HumanPrincipal.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";

const observedAt = "2026-11-20T00:00:00.000Z";

const environmentSource = (owner: SourceOwner, eventId: string) =>
  ({
    sourceId: SourceId.make(`source:${eventId}`),
    revision: Revision.make(1),
    owner,
    locator: { kind: "environment_event", subscriptionId: "subscription", eventId },
    digest: "event-digest",
    author: { kind: "system" },
    publicationStatus: "committed",
    createdAt: observedAt,
  }) as const;

it.effect("denies user-private sources to every execution binding before reading the body", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedRoomMember();
    yield* seedWorker();
    const fork = caller({
      ...mainCaller,
      kind: "bot_fork",
      bindingId: BindingId.make("binding:fork"),
      conversationId: ConversationId.make("conversation:fork"),
      threadId: ThreadId.make("thread:fork"),
    });
    yield* insertConversation(fork.conversationId, "fork", botId, null);
    yield* insertBinding(fork);
    const event = environmentSource({ kind: "user_private" }, "private-event");
    const note = {
      ...event,
      sourceId: SourceId.make("source:private-note"),
      locator: { kind: "thread_message", threadId, messageId: MessageId.make("private-note") },
      author: { kind: "user" },
    } as const;
    const auth = yield* SourceAuthorization.SourceAuthorization;
    for (const source of [event, note]) {
      yield* createFormalSource(source);
      const stored = yield* lookupFormalSource(source.sourceId);
      if (stored === undefined) return yield* Effect.die("Expected a stored private SourceRef");
      assert.deepEqual(stored, { ...source, deletedAt: null });
      for (const binding of [mainCaller, roomCaller, fork, workerCaller]) {
        assert.deepEqual(yield* auth.authorizeSourceRead(binding, stored), {
          decision: "deny",
          reason: "source_scope_denied",
        });
        const reader = yield* openSourceReader({
          caller: binding,
          readBodyPage: () => Effect.die("A Bot received user-private content"),
        });
        assert.deepEqual(
          yield* reader.read({
            sourceRef: stored.sourceId,
            revision: stored.revision,
            cursor: null,
            limit: 16,
          }),
          { kind: "unauthorized" },
        );
      }
    }
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "records a project dependency for environment events and denies immediately after revoke",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainBot();
      const source = environmentSource({ kind: "project", projectId: projectB }, "project-event");
      yield* createFormalSource(source);
      const reader = yield* openSourceReader({
        caller: mainCaller,
        readBodyPage: (ref) =>
          Effect.succeed({
            kind: "page",
            text: ref.locator.kind === "environment_event" ? ref.locator.eventId : "",
            hasMore: false,
          }),
      });
      const request = {
        sourceRef: source.sourceId,
        revision: source.revision,
        cursor: null,
        limit: 32,
      };
      assert.deepEqual(yield* reader.read(request), { kind: "unauthorized" });
      yield* grantProject("grant-event-project", { projectId: projectB });
      assert.deepEqual(yield* reader.read(request), {
        kind: "page",
        source: { sourceId: source.sourceId, revision: source.revision },
        text: "project-event",
        nextCursor: null,
      });
      assert.deepEqual(
        yield* sql`SELECT project_id FROM exodus_binding_source_dependencies WHERE binding_id = ${mainCaller.bindingId}`,
        [{ project_id: projectB }],
      );
      yield* revokeProject("revoke-event-project", { projectId: projectB });
      assert.deepEqual(yield* reader.read(request), { kind: "unauthorized" });
    }).pipe(Effect.provide(layer)),
);

it.effect("requires both active Room membership and a live binding to read a Room event", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedMainBot();
    yield* seedOtherBot();
    yield* seedRoomMember();
    yield* sql`
      INSERT INTO exodus_rooms (
        room_id, conversation_id, name, coordinator_bot_id, revision, created_at, updated_at
      ) VALUES (${roomId}, ${roomCaller.conversationId}, 'Room', ${otherCaller.botId}, 1, ${observedAt}, ${observedAt})
    `;
    const source = environmentSource({ kind: "room", roomId }, "room-event");
    yield* createFormalSource(source);
    const stored = yield* lookupFormalSource(source.sourceId);
    if (stored === undefined) return yield* Effect.die("Expected a stored Room SourceRef");
    const auth = yield* SourceAuthorization.SourceAuthorization;
    const denied = { decision: "deny", reason: "room_membership_denied" } as const;
    assert.deepEqual(yield* auth.authorizeSourceRead(roomCaller, stored), denied);
    yield* sql`
      INSERT INTO exodus_room_members (room_id, bot_id, status, revision, joined_at, updated_at)
      VALUES (${roomId}, ${botId}, 'active', 1, ${observedAt}, ${observedAt}),
             (${roomId}, ${otherCaller.botId}, 'active', 1, ${observedAt}, ${observedAt})
    `;
    assert.deepEqual(yield* auth.authorizeSourceRead(roomCaller, stored), {
      decision: "allow",
      subject: "exodus",
    });
    assert.deepEqual(yield* auth.authorizeSourceRead(mainCaller, stored), denied);
    yield* sql`
      UPDATE exodus_room_members SET status = 'removed', revision = 2, removed_at = ${observedAt}
      WHERE room_id = ${roomId} AND bot_id = ${botId}
    `;
    assert.deepEqual(yield* auth.authorizeSourceRead(roomCaller, stored), denied);
    yield* sql`
      UPDATE exodus_room_members SET status = 'active', revision = 3, removed_at = NULL
      WHERE room_id = ${roomId} AND bot_id = ${botId}
    `;
    yield* sql`
      UPDATE exodus_execution_bindings SET status = 'invalidated', invalidation_reason = 'test'
      WHERE binding_id = ${roomCaller.bindingId}
    `;
    assert.deepEqual(yield* auth.authorizeSourceRead(roomCaller, stored), {
      decision: "deny",
      reason: "binding_invalidated",
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("requires a live grant for the project behind an otherwise readable resource", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOtherBot();
    yield* seedRoomMember();
    const event = environmentSource({ kind: "bot_private", botId }, "bot-event");
    const source = {
      ...event,
      deletedAt: null,
      metadata: {
        resourceKind: "document",
        mimeType: "text/plain",
        byteSize: 10,
        location: { kind: "project_relative", projectId: projectB, relativePath: "report.txt" },
      },
    } as const;
    const auth = yield* SourceAuthorization.SourceAuthorization;
    const denied = { decision: "deny", reason: "source_scope_denied" } as const;
    assert.deepEqual(yield* auth.authorizeSourceRead(mainCaller, source), {
      decision: "deny",
      reason: "project_grant_missing",
    });
    yield* grantProject("grant-resource-project", { projectId: projectB });
    assert.deepEqual(yield* auth.authorizeSourceRead(mainCaller, source), {
      decision: "allow",
      subject: "exodus",
    });
    assert.deepEqual(yield* auth.authorizeSourceRead(otherCaller, source), denied);
    assert.deepEqual(yield* auth.authorizeSourceRead(roomCaller, source), denied);
  }).pipe(Effect.provide(layer)),
);

it.effect("denies a scratch binding after its backing thread moves even before invalidation", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_execution_bindings SET project_id = NULL WHERE thread_id = ${threadId}`;
    const runId = RunId.make("scratch-bound-run");
    const providerInstanceId = ProviderInstanceId.make("scratch-pi");
    yield* seedExecutionRun({
      runId,
      ordinal: 1,
      cwd: "/workspace/scratch",
      caller: { ...mainCaller, projectId: null },
      modelSelection: { instanceId: providerInstanceId, model: "local/fixture", effort: "off" },
    });
    const auth = yield* SourceAuthorization.SourceAuthorization;
    const credential = {
      threadId,
      providerInstanceId,
      execution: {
        runId,
        bindingId: mainCaller.bindingId,
        bindingGeneration: mainCaller.generation,
      },
    };
    yield* sql`
      UPDATE exodus_threads
      SET payload_json = json_set(payload_json, '$.projectId', NULL, '$.workspace', json('{"kind":"scratch"}'))
      WHERE thread_id = ${threadId}
    `;
    const allowed = { decision: "allow", subject: "exodus" } as const;
    const denied = { decision: "deny", reason: "binding_invalidated" } as const;
    const scopeDenied = { decision: "deny", reason: "source_scope_denied" } as const;
    assert.deepEqual(yield* auth.authorizeExecution(credential), allowed);
    assert.deepEqual(
      yield* auth.authorizeThreadOrProjectTool(threadId, { threadId, projectId: null }),
      allowed,
    );
    assert.deepEqual(yield* auth.authorizeThreadOrProjectTool(threadId, { threadId }), allowed);
    assert.deepEqual(
      yield* auth.authorizeThreadOrProjectTool(threadId, { threadId, projectId: projectB }),
      scopeDenied,
    );
    yield* sql`
      UPDATE exodus_threads
      SET payload_json = json_set(payload_json, '$.projectId', ${projectB}, '$.workspace', json_object('kind', 'project', 'projectId', ${projectB}))
      WHERE thread_id = ${threadId}
    `;
    assert.deepEqual(yield* auth.authorizeExecution(credential), denied);
    assert.deepEqual(
      yield* auth.authorizeThreadOrProjectTool(threadId, { threadId, projectId: projectB }),
      scopeDenied,
    );
    assert.deepEqual(yield* auth.authorizeThreadOrProjectTool(threadId, { threadId }), denied);
  }).pipe(
    Effect.provide(
      Layer.merge(
        PersonaDocuments.layer.pipe(
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "source-auth-persona-" })),
          Layer.provide(NodeServices.layer),
        ),
        layerWithManagedFolders(
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
          }),
        ),
      ),
    ),
  ),
);

it.effect("refuses mismatched binding identity and rechecks the grant on a self-thread tool", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("grant-identity-check");
    const auth = yield* SourceAuthorization.SourceAuthorization;
    for (const mismatch of [
      { generation: mainCaller.generation + 1 },
      { botId: BotId.make("other-bot") },
      { conversationId: ConversationId.make("other-conversation") },
      { kind: "bot_fork" as const },
      { projectId: null },
      { threadId: ThreadId.make("other-thread") },
    ]) {
      assert.deepEqual(
        yield* auth.authorizeProjectAccess({ ...mainCaller, ...mismatch }, projectA),
        {
          decision: "deny",
          reason: "binding_invalidated",
        },
      );
    }
    assert.deepEqual(
      yield* auth.authorizeThreadOrProjectTool(threadId, { threadId, projectId: projectB }),
      {
        decision: "deny",
        reason: "source_scope_denied",
      },
    );
    const target = { threadId, projectId: projectA };
    assert.deepEqual(yield* auth.authorizeThreadOrProjectTool(threadId, target), {
      decision: "allow",
      subject: "exodus",
    });
    const sql = yield* SqlClient.SqlClient;
    // Keep the binding valid to exercise the grant check independently of invalidation.
    yield* sql`UPDATE exodus_bot_project_grants SET status = 'revoked' WHERE bot_id = ${botId}`;
    assert.deepEqual(yield* auth.authorizeThreadOrProjectTool(threadId, { threadId }), {
      decision: "deny",
      reason: "project_grant_revoked",
    });
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "allows a granted project source and denies an ungranted project and a revoked grant",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* insertSource({
        sourceId,
        ownerKind: "project",
        ownerId: projectA,
        nativeKind: "project_file",
        scopeId: projectA,
        nativeId: "notes.md",
      });
      const authorization = yield* SourceAuthorization.SourceAuthorization;
      assert.deepEqual(yield* authorization.authorizeProjectAccess(mainCaller, projectA), {
        decision: "deny",
        reason: "project_grant_missing",
      });
      yield* grantProject("request:grant");
      assert.deepEqual(yield* authorization.authorizeProjectAccess(mainCaller, projectA), {
        decision: "allow",
        subject: "exodus",
      });
      assert.deepEqual(yield* authorization.authorizeProjectAccess(mainCaller, projectB), {
        decision: "deny",
        reason: "project_grant_missing",
      });
      const source = yield* authorization.authorizeSourceRead(mainCaller, {
        sourceId,
        revision: Revision.make(1),
        owner: { kind: "project", projectId: projectA },
        locator: { kind: "project_file", projectId: projectA, path: "notes.md" },
        digest: "digest",
        author: { kind: "user" },
        publicationStatus: "committed",
        createdAt: "2026-11-20T00:00:00.000Z",
        deletedAt: null,
      });
      assert.deepEqual(source, { decision: "allow", subject: "exodus" });
      yield* revokeProject("request:revoke");
      assert.deepEqual(yield* authorization.authorizeProjectAccess(mainCaller, projectA), {
        decision: "deny",
        reason: "binding_invalidated",
      });
    }).pipe(Effect.provide(layer)),
);

it.effect("keeps Room bindings out of a bot-private source", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedRoomMember();
    yield* insertSource({
      sourceId: privateSourceId,
      ownerKind: "bot_private",
      ownerId: botId,
      nativeKind: "thread_message",
      scopeId: threadId,
      nativeId: "message:private",
    });
    const authorization = yield* SourceAuthorization.SourceAuthorization;
    const privateSource = {
      sourceId: privateSourceId,
      revision: Revision.make(1),
      owner: { kind: "bot_private" as const, botId },
      locator: {
        kind: "thread_message" as const,
        threadId,
        messageId: MessageId.make("message:private"),
      },
      digest: "digest",
      author: { kind: "user" as const },
      publicationStatus: "committed" as const,
      createdAt: "2026-11-20T00:00:00.000Z",
      deletedAt: null,
    };
    assert.deepEqual(yield* authorization.authorizeSourceRead(mainCaller, privateSource), {
      decision: "allow",
      subject: "exodus",
    });
    assert.deepEqual(yield* authorization.authorizeSourceRead(roomCaller, privateSource), {
      decision: "deny",
      reason: "source_scope_denied",
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("does not let a worker or fork expand past its binding project", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("request:grant");
    const forkId = BindingId.make("binding:fork");
    const forkConversationId = ConversationId.make("conversation:fork");
    const forkThreadId = ThreadId.make("thread:fork");
    yield* insertConversation(forkConversationId, "fork", botId, null);
    yield* insertBinding({
      bindingId: forkId,
      conversationId: forkConversationId,
      botId,
      kind: "bot_fork",
      projectId: projectA,
      threadId: forkThreadId,
    });
    const authorization = yield* SourceAuthorization.SourceAuthorization;
    const fork = caller({
      bindingId: forkId,
      conversationId: forkConversationId,
      botId,
      kind: "bot_fork",
      projectId: projectA,
      threadId: forkThreadId,
    });
    assert.deepEqual(yield* authorization.authorizeProjectAccess(fork, projectA), {
      decision: "allow",
      subject: "exodus",
    });
    assert.deepEqual(yield* authorization.authorizeProjectAccess(fork, projectB), {
      decision: "deny",
      reason: "fork_scope_denied",
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("treats a native T3 caller thread as unconstrained and an Exodus peer as isolated", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("request:grant");
    const authorization = yield* SourceAuthorization.SourceAuthorization;
    assert.deepEqual(
      yield* authorization.authorizeThreadOrProjectTool(ThreadId.make("thread:native"), {
        projectId: projectB,
      }),
      { decision: "allow", subject: "native" },
    );
    assert.deepEqual(
      yield* authorization.authorizeThreadOrProjectTool(threadId, { projectId: projectA }),
      { decision: "allow", subject: "exodus" },
    );
    assert.deepEqual(
      yield* authorization.authorizeThreadOrProjectTool(threadId, { projectId: projectB }),
      { decision: "deny", reason: "project_grant_missing" },
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("scopes a Room source to that Room and denies sources for unknown work", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedRoomMember();
    const workItemId = WorkItemId.make("work:restricted");
    const roomSource = {
      sourceId: SourceId.make("source:room"),
      revision: Revision.make(1),
      owner: { kind: "room" as const, roomId },
      locator: {
        kind: "room_message" as const,
        roomId,
        messageId: RoomMessageId.make("message:room"),
      },
      digest: "digest",
      author: { kind: "user" as const },
      publicationStatus: "committed" as const,
      createdAt: "2026-11-20T00:00:00.000Z",
      deletedAt: null,
    };
    const workSource = {
      sourceId: SourceId.make("source:work"),
      revision: Revision.make(1),
      owner: { kind: "restricted_work" as const, workItemId },
      locator: {
        kind: "work_artifact" as const,
        workItemId,
        artifactId: "artifact",
      },
      digest: "digest",
      author: { kind: "user" as const },
      publicationStatus: "committed" as const,
      createdAt: "2026-11-20T00:00:00.000Z",
      deletedAt: null,
    };
    const authorization = yield* SourceAuthorization.SourceAuthorization;
    assert.deepEqual(yield* authorization.authorizeSourceRead(roomCaller, roomSource), {
      decision: "allow",
      subject: "exodus",
    });
    assert.deepEqual(yield* authorization.authorizeSourceRead(mainCaller, roomSource), {
      decision: "deny",
      reason: "room_membership_denied",
    });
    assert.deepEqual(yield* authorization.authorizeSourceRead(mainCaller, workSource), {
      decision: "deny",
      reason: "source_scope_denied",
    });
    assert.deepEqual(yield* authorization.authorizeSourceRead(roomCaller, workSource), {
      decision: "deny",
      reason: "source_scope_denied",
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("revokes cross-project Worker results and dependent bindings", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOtherBot();
    yield* seedRoomMember();
    yield* seedWorker();
    yield* grantProject("grant-origin-project");
    yield* grantProject("grant-target-project", { projectId: projectB });
    yield* grantProject("grant-unrelated-bot-project", { botId: otherCaller.botId });
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_execution_bindings SET project_id = ${projectB} WHERE binding_id = ${workerCaller.bindingId}`;
    const retry = {
      ...workerCaller,
      projectId: projectB,
      bindingId: BindingId.make("binding:retry"),
      threadId: ThreadId.make("thread:retry"),
    };
    yield* insertBinding(retry);
    const { workItem, attempt } = yield* createWorkItemWithInitialAttemptInTx({
      goal: "Produce a result",
      completionCondition: "Result produced",
      origin: {
        conversationId: mainCaller.conversationId,
        bindingId: mainCaller.bindingId,
        messageId: null,
        initiator: { kind: "bot", botId },
        audience: { kind: "bot_private", botId },
      },
      responsibleBotId: botId,
      projectId: projectB,
      bindingId: workerCaller.bindingId,
      childThreadId: workerCaller.threadId,
      launchMode: "idle_standalone",
      parentRunId: null,
      delegatedTaskId: null,
    });
    const failed = yield* recordAttemptTerminalInTx({
      attemptId: attempt.attemptId,
      outcome: "failed",
      result: null,
    });
    yield* sql.withTransaction(
      appendRetryAttemptInTx({
        workItemId: workItem.workItemId,
        expectedVersion: failed.workItem.version,
        bindingId: retry.bindingId,
        childThreadId: retry.threadId,
        launchMode: "idle_standalone",
        parentRunId: null,
        delegatedTaskId: null,
      }),
    );
    const result = {
      sourceId: SourceId.make("source:worker-result"),
      revision: Revision.make(1),
      owner: { kind: "restricted_work", workItemId: workItem.workItemId },
      locator: {
        kind: "thread_message",
        threadId: workerCaller.threadId,
        messageId: MessageId.make("result"),
      },
      digest: "digest",
      author: { kind: "bot", botId },
      publicationStatus: "committed",
      createdAt: "2026-11-20T00:00:00.000Z",
      deletedAt: null,
    } as const;
    const authorization = yield* SourceAuthorization.SourceAuthorization;
    const allowed = { decision: "allow", subject: "exodus" } as const;
    const denied = { decision: "deny", reason: "source_scope_denied" } as const;
    yield* insertSource({
      sourceId: result.sourceId,
      ownerKind: "restricted_work",
      ownerId: workItem.workItemId,
      nativeKind: "thread_message",
      scopeId: result.locator.threadId,
      nativeId: result.locator.messageId,
      authorKind: "bot",
      authorBotId: botId,
    });
    const request = {
      sourceRef: result.sourceId,
      revision: result.revision,
      cursor: null,
      limit: 100,
    };
    const open = (identity: typeof mainCaller) =>
      openSourceReader({
        caller: identity,
        readBodyPage: () => Effect.succeed({ kind: "page", text: "Worker output", hasMore: false }),
      });
    const originReader = yield* open(mainCaller);
    const retryReader = yield* open(retry);
    const otherReader = yield* open(otherCaller);
    assert.equal((yield* originReader.read(request)).kind, "page");
    assert.equal((yield* retryReader.read(request)).kind, "page");
    assert.equal((yield* otherReader.read(request)).kind, "unauthorized");
    assert.deepEqual(yield* authorization.authorizeSourceRead(mainCaller, result), allowed);
    assert.deepEqual(
      yield* sql`
      SELECT project_id AS projectId FROM exodus_binding_source_dependencies
      WHERE binding_id = ${mainCaller.bindingId}
    `,
      [{ projectId: projectB }],
    );
    assert.deepEqual(yield* authorization.authorizeSourceRead(retry, result), allowed);
    assert.deepEqual(yield* authorization.authorizeSourceRead(otherCaller, result), denied);
    assert.deepEqual(yield* authorization.authorizeSourceRead(roomCaller, result), denied);
    const event = { ...environmentSource(result.owner, "work-event"), deletedAt: null };
    yield* createFormalSource(event);
    assert.deepEqual(yield* authorization.authorizeSourceRead(mainCaller, event), allowed);
    assert.deepEqual(yield* authorization.authorizeSourceRead(retry, event), allowed);
    assert.deepEqual(yield* authorization.authorizeSourceRead(otherCaller, event), denied);
    assert.deepEqual(
      yield* authorization.authorizeSourceRead(mainCaller, {
        ...result,
        locator: { ...result.locator, threadId: otherCaller.threadId },
      }),
      denied,
    );

    yield* sql`UPDATE exodus_execution_bindings SET status = 'invalidated', invalidation_reason = 'test' WHERE binding_id = ${retry.bindingId}`;
    assert.deepEqual(yield* authorization.authorizeSourceRead(retry, result), denied);
    yield* revokeProject("revoke-target-project", { projectId: projectB });
    assert.deepEqual(yield* authorization.authorizeSourceRead(mainCaller, result), denied);
    assert.deepEqual(yield* authorization.authorizeSourceRead(mainCaller, event), denied);
    assert.deepEqual(
      yield* sql`
      SELECT status FROM exodus_execution_bindings WHERE binding_id = ${mainCaller.bindingId}
    `,
      [{ status: "invalidated" }],
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps a Room Worker result with live members of its origin Room", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOtherBot();
    yield* seedRoomMember();
    yield* seedWorker();
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO exodus_rooms (
        room_id, conversation_id, name, coordinator_bot_id, project_id, revision, created_at, updated_at
      ) VALUES (
        ${roomId}, ${roomCaller.conversationId}, 'Auth Room', ${botId}, ${projectA}, 1, ${observedAt}, ${observedAt}
      )
    `;
    yield* sql`
      INSERT INTO exodus_room_members (room_id, bot_id, status, revision, joined_at, updated_at)
      VALUES
        (${roomId}, ${botId}, 'active', 1, ${observedAt}, ${observedAt}),
        (${roomId}, ${otherCaller.botId}, 'active', 1, ${observedAt}, ${observedAt})
    `;
    yield* grantProject("grant-room-origin");
    yield* grantProject("grant-peer-room-origin", { botId: otherCaller.botId });
    const member = caller({
      ...roomCaller,
      bindingId: BindingId.make("binding:room-peer"),
      threadId: ThreadId.make("thread:room-peer"),
      botId: otherCaller.botId,
    });
    yield* insertBinding(member);
    const { workItem } = yield* createWorkItemWithInitialAttemptInTx({
      goal: "Produce a Room result",
      completionCondition: "Result produced",
      origin: {
        conversationId: roomCaller.conversationId,
        bindingId: roomCaller.bindingId,
        messageId: null,
        initiator: { kind: "bot", botId },
        audience: { kind: "room", roomId },
      },
      responsibleBotId: botId,
      projectId: projectA,
      bindingId: workerCaller.bindingId,
      childThreadId: workerCaller.threadId,
      launchMode: "parent_run_delegation",
      parentRunId: RunId.make("room-parent"),
      delegatedTaskId: null,
    });
    const result = {
      sourceId: SourceId.make("source:room-worker-result"),
      revision: Revision.make(1),
      owner: { kind: "restricted_work", workItemId: workItem.workItemId },
      locator: { kind: "work_artifact", workItemId: workItem.workItemId, artifactId: "result" },
      digest: "digest",
      author: { kind: "bot", botId },
      publicationStatus: "committed",
      createdAt: "2026-11-20T00:00:00.000Z",
      deletedAt: null,
    } as const;
    const authorization = yield* SourceAuthorization.SourceAuthorization;
    const allowed = { decision: "allow", subject: "exodus" } as const;
    const denied = { decision: "deny", reason: "source_scope_denied" } as const;
    assert.deepEqual(yield* authorization.authorizeSourceRead(roomCaller, result), allowed);
    assert.deepEqual(yield* authorization.authorizeSourceRead(member, result), allowed);
    assert.deepEqual(yield* authorization.authorizeSourceRead(otherCaller, result), denied);
    yield* sql`UPDATE exodus_execution_bindings SET project_id = NULL WHERE binding_id = ${roomCaller.bindingId}`;
    assert.deepEqual(
      yield* authorization.authorizeSourceRead({ ...roomCaller, projectId: null }, result),
      denied,
    );
    yield* revokeProject("revoke-room-peer-project", { botId: member.botId });
    assert.deepEqual(yield* authorization.authorizeSourceRead(member, result), denied);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "authorizes user_private reads for verified human principals, active Bot disclosures, pinned Workers, and revokes dynamically",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedOtherBot();
      yield* seedRoomMember();
      yield* seedWorker();
      const sql = yield* SqlClient.SqlClient;
      yield* grantProject("user-private-grant-a");
      yield* grantProject("user-private-grant-b", { botId: otherCaller.botId });
      yield* sql`
        INSERT INTO exodus_rooms (
          room_id, conversation_id, name, coordinator_bot_id, project_id,
          next_seq, revision, created_at, updated_at
        ) VALUES (
          ${roomId}, ${roomCaller.conversationId}, 'Room', ${botId}, ${projectA}, 1, 1,
          '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z'
        )
      `;
      yield* sql`
        INSERT INTO exodus_room_members (
          room_id, bot_id, status, revision, joined_at, updated_at
        ) VALUES (${roomId}, ${botId}, 'active', 1, ${observedAt}, ${observedAt})
      `;
      const userSource = {
        sourceId: SourceId.make("source:user-private-1"),
        revision: Revision.make(1),
        owner: { kind: "user_private" },
        locator: {
          kind: "environment_event",
          subscriptionId: "sub:user-private-1",
          eventId: "evt:user-private-1",
        },
        digest: "digest-private",
        author: { kind: "user" },
        publicationStatus: "committed",
        createdAt: "2026-11-20T00:00:00.000Z",
        deletedAt: null,
      } as const;
      const extraUserSource = {
        ...userSource,
        sourceId: SourceId.make("source:user-private-2"),
        locator: {
          kind: "environment_event",
          subscriptionId: "sub:user-private-2",
          eventId: "evt:user-private-2",
        },
      } as const;
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at
        ) VALUES
          (${userSource.sourceId}, 'user_private', 'user', 'environment_event',
           'sub:user-private-1', 'evt:user-private-1', 'user', NULL, 1, 'digest-private', 'committed',
           '2026-11-20T00:00:00.000Z'),
          (${extraUserSource.sourceId}, 'user_private', 'user', 'environment_event',
           'sub:user-private-2', 'evt:user-private-2', 'user', NULL, 1, 'digest-private', 'committed',
           '2026-11-20T00:00:00.000Z')
      `;

      const authorization = yield* SourceAuthorization.SourceAuthorization;
      const allowed = { decision: "allow", subject: "exodus" } as const;
      const denied = { decision: "deny", reason: "source_scope_denied" } as const;

      const human = HumanPrincipal.verifyHumanReadPrincipal({
        sessionId: AuthSessionId.make("human-session-1"),
        subject: "local-human",
        scopes: [AuthOrchestrationReadScope],
      });
      const { authorizeHumanSourceRead, authorizePrincipalSourceRead } = authorization;
      if (!human || !authorizeHumanSourceRead || !authorizePrincipalSourceRead) {
        return yield* Effect.die("Expected verified human source authorization");
      }
      assert.deepEqual(yield* authorizeHumanSourceRead(human, userSource), allowed);
      assert.deepEqual(yield* authorizePrincipalSourceRead(human, userSource), allowed);
      const forgedHuman = {
        kind: "verified_human",
        sessionId: AuthSessionId.make("forged"),
        subject: "forged",
      } as unknown as SourceAuthorization.SourceReadPrincipal;
      assert.deepEqual(
        yield* authorizeHumanSourceRead(
          forgedHuman as unknown as HumanPrincipal.VerifiedHumanPrincipal,
          userSource,
        ),
        denied,
      );
      assert.deepEqual(yield* authorizePrincipalSourceRead(forgedHuman, userSource), denied);

      // Without an active disclosure grant, Bot, Room, and Worker are all denied.
      assert.deepEqual(yield* authorization.authorizeSourceRead(mainCaller, userSource), denied);
      assert.deepEqual(yield* authorization.authorizeSourceRead(otherCaller, userSource), denied);
      assert.deepEqual(yield* authorization.authorizeSourceRead(roomCaller, userSource), denied);
      assert.deepEqual(yield* authorization.authorizeSourceRead(workerCaller, userSource), denied);

      // Use canonical persisted subscriptions for both formal observation sources.
      yield* sql`
        INSERT INTO exodus_observation_subscriptions (
          subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
          owner_kind, owner_id, status, version, created_at, updated_at
        ) VALUES
          ('sub:user-private-1', 'webhook', 'fixture:observation-1', 'fixture', 'all',
           'user_private', 'user', 'active', 1, ${observedAt}, ${observedAt}),
          ('sub:user-private-2', 'webhook', 'fixture:observation-2', 'fixture', 'all',
           'user_private', 'user', 'active', 1, ${observedAt}, ${observedAt})
      `;

      const grantRequestId = RequestId.make("req:grant-user-priv");
      const revokeRequestId = RequestId.make("req:revoke-user-priv");
      const snapshotId = ExecutionSnapshotId.make("snapshot:worker-pinned-disclosure");
      yield* sql`
        INSERT INTO exodus_command_receipts (
          request_id, receipt_id, command, request_digest, payload_hash,
          outcome_json, created_at
        ) VALUES
          (${grantRequestId}, 'rcpt:1', 'disclosure.grant', 'd1', 'p1', '{"kind":"success","value":{}}', ${observedAt}),
          (${revokeRequestId}, 'rcpt:2', 'disclosure.revoke', 'd2', 'p2', '{"kind":"success","value":{}}', '2026-11-20T00:01:00.000Z')
      `;
      const grant1 = yield* createSourceDisclosureInTx({
        targetBotId: botId,
        sourceId: userSource.sourceId,
        sourceRevision: userSource.revision,
        commandRequestId: grantRequestId,
        now: observedAt,
      });
      yield* createSourceDisclosureInTx({
        targetBotId: botId,
        sourceId: extraUserSource.sourceId,
        sourceRevision: extraUserSource.revision,
        commandRequestId: grantRequestId,
        now: observedAt,
      });

      assert.deepEqual(yield* authorization.authorizeSourceRead(mainCaller, userSource), allowed);
      assert.deepEqual(yield* authorization.authorizeSourceRead(otherCaller, userSource), denied);
      assert.deepEqual(yield* authorization.authorizeSourceRead(roomCaller, userSource), denied);

      // Freeze worker with ONLY grant1 pinned; grant2 must remain unreadable by that Worker.
      const snapshotOk = yield* freezeExecutionSnapshot({
        snapshotId,
        bindingId: workerCaller.bindingId,
        bindingGeneration: workerCaller.generation,
        conversationId: workerCaller.conversationId,
        projectId: workerCaller.projectId,
        t3ThreadId: workerCaller.threadId,
        workspaceIdentity: {
          cwdSource: "projectRoot",
          cwd: "/workspace",
          trackedRoots: ["/workspace"],
          extraRoots: [],
        },
        modelSelection: {
          instanceId: ProviderInstanceId.make("pi-test"),
          model: "local/fixture",
          effort: "off",
        },
        allowedToolIds: [],
        toolPolicyRevision: Revision.make(1),
        allowedSkillIds: [],
        disclosures: [
          {
            disclosureId: grant1.disclosure.disclosureId,
            sourceId: grant1.disclosure.sourceId,
            sourceRevision: grant1.disclosure.sourceRevision,
            subscriptionId: grant1.disclosure.subscriptionId,
            expiresAt: grant1.disclosure.expiresAt,
            revision: grant1.disclosure.revision,
          },
        ],
        createdAt: observedAt,
      }).pipe(
        Effect.provide(
          PersonaDocuments.layer.pipe(
            Layer.provide(ServerConfig.layerTest("/tmp", { prefix: "exodus-authz-" })),
          ),
        ),
      );
      assert.isTrue(snapshotOk);

      const { workItem } = yield* createWorkItemWithInitialAttemptInTx({
        goal: "Summarize user-private source",
        completionCondition: "Report summary",
        title: null,
        origin: {
          conversationId: mainCaller.conversationId,
          bindingId: mainCaller.bindingId,
          messageId: null,
          initiator: { kind: "bot", botId },
          audience: { kind: "bot_private", botId },
        },
        responsibleBotId: botId,
        projectId: projectA,
        attemptId: WorkAttemptId.make("attempt:user-priv-1"),
        bindingId: workerCaller.bindingId,
        childThreadId: workerCaller.threadId,
        launchMode: "parent_run_delegation",
        parentRunId: RunId.make("run:user-priv-parent"),
        delegatedTaskId: null,
        executionSnapshotId: snapshotId,
        now: observedAt,
      });
      const restrictedResult = {
        sourceId: SourceId.make("source:worker-private-result"),
        revision: Revision.make(1),
        owner: { kind: "restricted_work", workItemId: workItem.workItemId },
        locator: {
          kind: "work_artifact",
          workItemId: workItem.workItemId,
          artifactId: "result",
        },
        digest: "digest-res",
        author: { kind: "bot", botId },
        publicationStatus: "committed",
        createdAt: "2026-11-20T00:00:00.000Z",
        deletedAt: null,
      } as const;

      assert.deepEqual(yield* authorization.authorizeSourceRead(workerCaller, userSource), allowed);
      assert.deepEqual(
        yield* authorization.authorizeSourceRead(workerCaller, extraUserSource),
        denied,
      );
      assert.deepEqual(
        yield* authorization.authorizeSourceRead(mainCaller, restrictedResult),
        allowed,
      );
      assert.deepEqual(
        yield* authorization.authorizeSourceRead(otherCaller, restrictedResult),
        denied,
      );

      // Revoking grant1 invalidates Main, Worker, and derived restricted_work reads immediately.
      yield* revokeSourceDisclosureInTx({
        disclosureId: grant1.disclosure.disclosureId,
        commandRequestId: revokeRequestId,
        now: "2026-11-20T00:01:00.000Z",
      });
      assert.deepEqual(yield* authorization.authorizeSourceRead(mainCaller, userSource), denied);
      assert.deepEqual(yield* authorization.authorizeSourceRead(workerCaller, userSource), denied);
      assert.deepEqual(
        yield* authorization.authorizeSourceRead(mainCaller, restrictedResult),
        denied,
      );
      // Unused grant2 remains isolated.
      assert.deepEqual(
        yield* authorization.authorizeSourceRead(workerCaller, extraUserSource),
        denied,
      );
    }).pipe(Effect.provide(Layer.merge(layer, NodeServices.layer))),
);

it.effect(
  "fails closed for an ephemeral worker when its execution snapshot is missing instead of falling through to bot disclosures",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedWorker();
      const observedAt = "2026-11-20T00:00:00.000Z";
      const userSource = {
        sourceId: SourceId.make("source:worker-missing-snapshot"),
        revision: Revision.make(1),
        owner: { kind: "user_private" as const },
        locator: {
          kind: "thread_message" as const,
          threadId,
          messageId: MessageId.make("message:worker-missing-snapshot"),
        },
        digest: "digest-worker-missing-snap",
        author: { kind: "user" as const },
        publicationStatus: "committed" as const,
        createdAt: observedAt,
        deletedAt: null,
      };
      const sql = yield* SqlClient.SqlClient;
      const grantReq = RequestId.make("req-worker-missing-snap-disclose");
      yield* sql`
        INSERT INTO exodus_command_receipts (
          request_id, receipt_id, command, request_digest, payload_hash, outcome_json, created_at
        ) VALUES (
          ${grantReq}, 'rcpt-worker-missing-snap', 'disclosure.grant', 'dm', 'pm',
          '{"kind":"success","value":{}}', ${observedAt}
        )
      `;
      yield* createFormalSource(userSource);
      yield* createSourceDisclosureInTx({
        targetBotId: botId,
        sourceId: userSource.sourceId,
        sourceRevision: userSource.revision,
        commandRequestId: grantReq,
        now: observedAt,
      });
      const authorization = yield* SourceAuthorization.SourceAuthorization;
      assert.deepEqual(yield* authorization.authorizeSourceRead(mainCaller, userSource), {
        decision: "allow",
        subject: "exodus",
      });
      assert.deepEqual(yield* authorization.authorizeSourceRead(workerCaller, userSource), {
        decision: "deny",
        reason: "source_scope_denied",
      });
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "evaluates read-only project access and history source authorization on the reader connection with zero dependency writes",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedOtherBot();
      yield* seedRoomMember();
      yield* seedWorker();
      yield* grantProject("request:ro-grant");
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-11-20T00:00:00.000Z";
      yield* sql`
        INSERT INTO exodus_rooms (
          room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at
        ) VALUES (
          ${roomId}, ${roomCaller.conversationId}, 'Auth Room', ${botId}, NULL, 2, 1, ${now}, ${now}
        )
      `;
      yield* sql`
        INSERT INTO exodus_room_members (
          room_id, bot_id, status, revision, joined_at, removed_at, updated_at
        ) VALUES (${roomId}, ${botId}, 'active', 1, ${now}, NULL, ${now})
      `;

      const authorization = yield* SourceAuthorization.SourceAuthorization;
      const { queries, trace } = traceSqlRouting();

      assert.deepEqual(
        yield* authorization.checkProjectAccessReadOnly(mainCaller, projectA).pipe(trace),
        { decision: "allow", subject: "exodus" },
      );
      assert.deepEqual(
        yield* authorization.checkProjectAccessReadOnly(mainCaller, projectB).pipe(trace),
        { decision: "deny", reason: "project_grant_missing" },
      );

      const roomMsgSource = {
        sourceId: SourceId.make("source:hist-room-msg"),
        revision: Revision.make(1),
        owner: { kind: "room" as const, roomId },
        locator: { kind: "room_message" as const, roomId, messageId: RoomMessageId.make("rm:1") },
        digest: "digest-rm",
        author: { kind: "user" as const },
        publicationStatus: "committed" as const,
        createdAt: now,
        deletedAt: null,
      };
      const roomEnvSource = {
        sourceId: SourceId.make("source:hist-room-env"),
        revision: Revision.make(1),
        owner: { kind: "room" as const, roomId },
        locator: {
          kind: "environment_event" as const,
          subscriptionId: "sub:1",
          eventId: "evt:1",
        },
        digest: "digest-env",
        author: { kind: "system" as const },
        publicationStatus: "committed" as const,
        createdAt: now,
        deletedAt: null,
      };
      const projectThreadSource = {
        sourceId: SourceId.make("source:hist-project-thread"),
        revision: Revision.make(1),
        owner: { kind: "project" as const, projectId: projectA },
        locator: {
          kind: "thread_message" as const,
          threadId,
          messageId: MessageId.make("msg:proj-1"),
        },
        digest: "digest-proj-msg",
        author: { kind: "bot" as const, botId },
        publicationStatus: "committed" as const,
        createdAt: now,
        deletedAt: null,
      };

      // bot_main can read committed room_message for its active Room via history read-only auth,
      // while non-history Room sources stay denied and standard authorizeSourceRead stays strict.
      assert.deepEqual(
        yield* authorization.authorizeHistorySourceReadOnly(mainCaller, roomMsgSource).pipe(trace),
        { decision: "allow", subject: "exodus" },
      );
      assert.deepEqual(
        yield* authorization.authorizeHistorySourceReadOnly(mainCaller, roomEnvSource).pipe(trace),
        { decision: "deny", reason: "source_scope_denied" },
      );
      assert.deepEqual(
        yield* authorization.authorizeHistorySourceReadOnly(roomCaller, roomMsgSource).pipe(trace),
        { decision: "allow", subject: "exodus" },
      );
      assert.deepEqual(
        yield* authorization
          .authorizeHistorySourceReadOnly(mainCaller, projectThreadSource)
          .pipe(trace),
        { decision: "allow", subject: "exodus" },
      );
      assert.deepEqual(
        yield* authorization
          .authorizeHistorySourceReadOnly(otherCaller, projectThreadSource)
          .pipe(trace),
        { decision: "deny", reason: "project_grant_missing" },
      );
      assert.deepEqual(
        yield* authorization
          .authorizeHistorySourceReadOnly(workerCaller, projectThreadSource)
          .pipe(trace),
        { decision: "deny", reason: "worker_scope_denied" },
      );

      // Every traced query used the reader connection with zero mutations and zero dependency rows.
      assert.isAbove(queries.length, 0);
      for (const q of queries) {
        assert.isFalse(/\b(INSERT|UPDATE|DELETE)\b/i.test(q.query));
        if (q.query.trim().toUpperCase().startsWith("SELECT")) {
          assert.equal(q.connection, "reader");
        }
      }
      assert.deepEqual(
        yield* sql`SELECT binding_id, project_id FROM exodus_binding_source_dependencies`,
        [],
      );

      // Non-history authorizeSourceRead continues to reject non-room_member callers for Room sources.
      assert.deepEqual(yield* authorization.authorizeSourceRead(mainCaller, roomMsgSource), {
        decision: "deny",
        reason: "room_membership_denied",
      });
    }).pipe(Effect.provide(layer)),
);
