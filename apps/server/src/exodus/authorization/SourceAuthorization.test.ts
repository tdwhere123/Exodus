import { assert, it } from "@effect/vitest";
import { MessageId, ThreadId } from "@t3tools/contracts";
import {
  BindingId,
  BotId,
  ConversationId,
  MessageId as RoomMessageId,
  Revision,
  SourceId,
  WorkItemId,
} from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  botId,
  caller,
  grantProject,
  insertBinding,
  insertConversation,
  insertSource,
  layer,
  mainCaller,
  privateSourceId,
  projectA,
  projectB,
  revokeProject,
  roomCaller,
  roomId,
  seedMainBot,
  seedRoomMember,
  sourceId,
  threadId,
} from "./Authorization.testkit.ts";
import * as SourceAuthorization from "./SourceAuthorization.ts";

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

it.effect("scopes a Room source to that Room and restricted work to a non-Room binding", () =>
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
