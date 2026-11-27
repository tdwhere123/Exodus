import { assert, it } from "@effect/vitest";
import {
  ThreadId,
  BindingId,
  ConversationId,
  ObservationCorrelationId,
  ObservationSubscriptionId,
  Revision,
  RoomId,
  SourceId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import type { SourcePageCursor, SourceReader, SourceReadResult } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  botId,
  caller,
  grantProject,
  insertBinding,
  insertConversation,
  layer as authorizationLayer,
  mainCaller,
  otherBotId,
  otherCaller,
  projectA,
  projectB,
  revokeProject,
  roomCaller,
  roomId,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
  seedWorker,
  workerCaller,
} from "../authorization/Authorization.testkit.ts";
import * as SourceAuthorization from "../../../src/exodus/authorization/SourceAuthorization.ts";
import { lookupFormalSource } from "../../../src/exodus/sources/SourceReader.ts";
import { tombstoneFormalSource } from "../../../src/exodus/sources/sourceStore.ts";
import { openObservationSourceReader } from "../../../src/exodus/observation/observationSourceReader.ts";
import {
  createSubscriptionInTx,
  observationPayloadDigest,
  recordCorrelationInTx,
  recordObservationFactInTx,
} from "../../../src/exodus/observation/observationStore.ts";

const createdAt = "2026-11-26T00:00:00.000Z";
const occurredAt = "2026-11-26T00:01:00.000Z";
const receivedAt = "2026-11-26T00:02:00.000Z";
const deletedAt = "2026-11-26T00:03:00.000Z";

const forkConversationId = ConversationId.make("conversation:isolation-fork");
const forkBindingId = BindingId.make("binding:isolation-fork");
const forkThreadId = ThreadId.make("thread:isolation-fork");
const forkCaller = caller({
  bindingId: forkBindingId,
  conversationId: forkConversationId,
  botId,
  kind: "bot_fork",
  projectId: projectA,
  threadId: forkThreadId,
});

const roomBetaId = RoomId.make("room:isolation-beta");
const roomBetaConversationId = ConversationId.make("conversation:isolation-room-beta");
const otherRoomBetaBindingId = BindingId.make("binding:isolation-room-beta-other");
const otherRoomBetaThreadId = ThreadId.make("thread:isolation-room-beta-other");
const otherRoomBetaCaller = caller({
  bindingId: otherRoomBetaBindingId,
  conversationId: roomBetaConversationId,
  botId: otherBotId,
  kind: "room_member",
  projectId: projectB,
  threadId: otherRoomBetaThreadId,
});

const sameBotRoomBetaBindingId = BindingId.make("binding:isolation-room-beta-main-bot");
const sameBotRoomBetaThreadId = ThreadId.make("thread:isolation-room-beta-main-bot");
const sameBotRoomBetaCaller = caller({
  bindingId: sameBotRoomBetaBindingId,
  conversationId: roomBetaConversationId,
  botId,
  kind: "room_member",
  projectId: projectA,
  threadId: sameBotRoomBetaThreadId,
});

const subscription = (id: string, overrides: Partial<ObservationSubscription> = {}) =>
  ({
    subscriptionId: ObservationSubscriptionId.make(id),
    sourceKind: "webhook",
    targetKey: `target:${id}`,
    credentialScopeKey: `scope:${id}`,
    filterDigest: "all",
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  }) satisfies Omit<ObservationSubscription, "version">;

const seedAllBotCallers = Effect.fn("ObservationIsolationFixture.seedAllBotCallers")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* seedMainBot();
  yield* seedOtherBot();
  yield* seedRoomMember();
  yield* seedWorker();

  yield* sql`UPDATE exodus_bots SET is_main = 1 WHERE bot_id = ${botId}`;

  yield* insertConversation(forkConversationId, "fork", botId, null);
  yield* insertBinding({
    bindingId: forkBindingId,
    conversationId: forkConversationId,
    botId,
    kind: "bot_fork",
    projectId: projectA,
    threadId: forkThreadId,
  });

  yield* sql`
    INSERT INTO exodus_rooms (
      room_id, conversation_id, name, coordinator_bot_id, project_id,
      next_seq, revision, created_at, updated_at
    ) VALUES (${roomId}, ${roomCaller.conversationId}, 'Room Alpha', ${otherBotId}, ${projectA}, 1, 1, ${createdAt}, ${createdAt})
  `;
  yield* sql`
    INSERT INTO exodus_room_members (room_id, bot_id, status, revision, joined_at, updated_at)
    VALUES
      (${roomId}, ${otherBotId}, 'active', 1, ${createdAt}, ${createdAt}),
      (${roomId}, ${botId}, 'active', 1, ${createdAt}, ${createdAt})
  `;

  yield* insertConversation(roomBetaConversationId, "room", null, roomBetaId);
  yield* sql`
    INSERT INTO exodus_rooms (
      room_id, conversation_id, name, coordinator_bot_id, project_id,
      next_seq, revision, created_at, updated_at
    ) VALUES (${roomBetaId}, ${roomBetaConversationId}, 'Room Beta', ${otherBotId}, ${projectB}, 1, 1, ${createdAt}, ${createdAt})
  `;
  yield* sql`
    INSERT INTO exodus_room_members (room_id, bot_id, status, revision, joined_at, updated_at)
    VALUES
      (${roomBetaId}, ${otherBotId}, 'active', 1, ${createdAt}, ${createdAt}),
      (${roomBetaId}, ${botId}, 'active', 1, ${createdAt}, ${createdAt})
  `;
  yield* insertBinding({
    bindingId: otherRoomBetaBindingId,
    conversationId: roomBetaConversationId,
    botId: otherBotId,
    kind: "room_member",
    projectId: projectB,
    threadId: otherRoomBetaThreadId,
  });
  yield* insertBinding({
    bindingId: sameBotRoomBetaBindingId,
    conversationId: roomBetaConversationId,
    botId,
    kind: "room_member",
    projectId: projectA,
    threadId: sameBotRoomBetaThreadId,
  });

  yield* grantProject("grant-main-project-alpha", { botId, projectId: projectA });
});

const readAllPages = Effect.fn("ObservationIsolationFixture.readAllPages")(function* (
  reader: SourceReader,
  sourceRef: SourceId,
  revision: Revision,
  limit: number,
) {
  let cursor: SourcePageCursor | null = null;
  const chunks: string[] = [];
  let pageCount = 0;
  let lastMetadata: unknown;
  while (true) {
    const page: SourceReadResult = yield* reader.read({ sourceRef, revision, cursor, limit });
    if (page.kind !== "page") {
      return { kind: "stopped", outcome: page, chunks, pageCount } as const;
    }
    pageCount += 1;
    chunks.push(page.text);
    lastMetadata = page.metadata;
    if (page.nextCursor === null) {
      return {
        kind: "complete",
        outcome: page,
        fullText: chunks.join(""),
        pageCount,
        metadata: lastMetadata,
      } as const;
    }
    cursor = page.nextCursor;
  }
});

const assertDeniedForCaller = Effect.fn("ObservationIsolationFixture.assertDeniedForCaller")(
  function* (
    auth: (typeof SourceAuthorization.SourceAuthorization)["Service"],
    callerContext: ExecutionCallerContext,
    sourceId: SourceId,
    revision: Revision,
    expectedReason?: string,
  ) {
    const source = yield* lookupFormalSource(sourceId);
    if (source === undefined) return yield* Effect.die(`Expected formal source ${sourceId}`);
    const decision = yield* auth.authorizeSourceRead(callerContext, source);
    assert.equal(decision.decision, "deny");
    if (expectedReason !== undefined && decision.decision === "deny") {
      assert.equal(decision.reason, expectedReason);
    }
    const reader = yield* openObservationSourceReader(callerContext);
    assert.deepEqual(
      yield* reader.read({ sourceRef: sourceId, revision, cursor: null, limit: 64 }),
      { kind: "unauthorized" },
    );
  },
);

it.effect(
  "reads authorized project observation sources with cursor pagination and matching digest",
  () =>
    Effect.gen(function* () {
      yield* seedAllBotCallers();
      const sub = yield* createSubscriptionInTx(
        subscription("botless-project-alpha", {
          ownerKind: "project",
          ownerId: projectA,
          projectId: projectA,
          exclusiveBotId: null,
        }),
      );
      const payload = {
        eventType: "deployment.completed",
        environment: "staging",
        notes: "Botless observation payload verified across multiple UTF-16 pages 🌿",
      };
      const recorded = yield* recordObservationFactInTx({
        subscriptionId: sub.subscriptionId,
        expectedSubscriptionVersion: sub.version,
        dedupeKey: "deploy:1",
        occurredAt,
        receivedAt,
        relayReceivedAt: null,
        summaryTitle: "Staging deployment completed",
        payload,
        createdAt: receivedAt,
        cursor: {
          expectedVersion: null,
          cursorValue: "deploy:1",
          coverageMode: "full_catchup",
          coveredFromAt: occurredAt,
          coveredThroughAt: occurredAt,
          gapReason: null,
          lastSyncAt: receivedAt,
        },
        notificationView: true,
      });
      if (recorded.kind !== "recorded") return yield* Effect.die("Expected recorded fact");

      const stored = yield* lookupFormalSource(recorded.event.sourceRef.sourceId);
      if (stored === undefined) return yield* Effect.die("Expected formal SourceRef");
      assert.deepEqual(stored.owner, { kind: "project", projectId: projectA });
      assert.deepEqual(stored.locator, {
        kind: "environment_event",
        subscriptionId: sub.subscriptionId,
        eventId: recorded.event.eventId,
      });

      const reader = yield* openObservationSourceReader(mainCaller);
      const firstPage = yield* reader.read({
        sourceRef: stored.sourceId,
        revision: stored.revision,
        cursor: null,
        limit: 19,
      });
      if (firstPage.kind !== "page" || firstPage.nextCursor === null) {
        return yield* Effect.die("Expected first paginated slice with non-null nextCursor");
      }

      const complete = yield* readAllPages(reader, stored.sourceId, stored.revision, 19);
      if (complete.kind !== "complete") {
        return yield* Effect.die("Expected full paginated readback to succeed");
      }
      assert.isAbove(complete.pageCount, 2);
      assert.deepEqual(JSON.parse(complete.fullText), payload);
      assert.equal(observationPayloadDigest(complete.fullText), stored.digest);
      assert.deepEqual(complete.metadata, {
        resourceKind: "event",
        mimeType: "application/json",
        byteSize: Buffer.byteLength(complete.fullText),
        location: { kind: "inline_data" },
      });
    }).pipe(Effect.provide(authorizationLayer)),
);

it.effect(
  "strictly separates not_found, revision_mismatch, deleted, and unauthorized outcomes",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedAllBotCallers();
      const sub = yield* createSubscriptionInTx(
        subscription("error-separation", {
          ownerKind: "project",
          ownerId: projectB,
          projectId: projectB,
          exclusiveBotId: null,
        }),
      );
      yield* grantProject("grant-main-project-beta", { botId, projectId: projectB });

      const recorded = yield* recordObservationFactInTx({
        subscriptionId: sub.subscriptionId,
        expectedSubscriptionVersion: sub.version,
        dedupeKey: "err:1",
        occurredAt,
        receivedAt,
        relayReceivedAt: null,
        summaryTitle: "Project beta check",
        payload: { status: "ok", count: 42 },
        createdAt: receivedAt,
        cursor: {
          expectedVersion: null,
          cursorValue: "err:1",
          coverageMode: "latest_snapshot",
          coveredFromAt: occurredAt,
          coveredThroughAt: occurredAt,
          gapReason: null,
          lastSyncAt: receivedAt,
        },
      });
      if (recorded.kind !== "recorded") return yield* Effect.die("Expected recorded fact");
      const { sourceId, revision } = recorded.event.sourceRef;

      const authorizedReader = yield* openObservationSourceReader(mainCaller);
      const ungrantedReader = yield* openObservationSourceReader(otherCaller);

      assert.deepEqual(
        yield* authorizedReader.read({
          sourceRef: SourceId.make("source:missing"),
          revision,
          cursor: null,
          limit: 64,
        }),
        { kind: "not_found" },
      );

      assert.deepEqual(
        yield* authorizedReader.read({
          sourceRef: sourceId,
          revision: Revision.make(2),
          cursor: null,
          limit: 64,
        }),
        { kind: "revision_mismatch" },
      );

      // Tampering the persisted event payload must fail digest verification with revision_mismatch.
      const [originalPayloadRow] = yield* sql<{ payloadJson: string }>`
        SELECT payload_json AS payloadJson FROM exodus_observation_events
        WHERE event_id = ${recorded.event.eventId}
      `;
      yield* sql`
        UPDATE exodus_observation_events SET payload_json = '{"tampered":true}'
        WHERE event_id = ${recorded.event.eventId}
      `;
      assert.deepEqual(
        yield* authorizedReader.read({ sourceRef: sourceId, revision, cursor: null, limit: 64 }),
        { kind: "revision_mismatch" },
      );
      yield* sql`
        UPDATE exodus_observation_events SET payload_json = ${originalPayloadRow!.payloadJson}
        WHERE event_id = ${recorded.event.eventId}
      `;

      // Unauthorized caller must receive unauthorized before tombstone and still unauthorized after tombstone.
      assert.deepEqual(
        yield* ungrantedReader.read({ sourceRef: sourceId, revision, cursor: null, limit: 64 }),
        { kind: "unauthorized" },
      );

      assert.isTrue(yield* tombstoneFormalSource({ sourceId, revision, deletedAt }));
      assert.deepEqual(
        yield* authorizedReader.read({ sourceRef: sourceId, revision, cursor: null, limit: 64 }),
        { kind: "deleted" },
      );
      assert.deepEqual(
        yield* ungrantedReader.read({ sourceRef: sourceId, revision, cursor: null, limit: 64 }),
        { kind: "unauthorized" },
      );
    }).pipe(Effect.provide(authorizationLayer)),
);

it.effect("hard-denies user_private observation sources to all four Bot caller kinds", () =>
  Effect.gen(function* () {
    yield* seedAllBotCallers();
    const auth = yield* SourceAuthorization.SourceAuthorization;
    const personalSub = yield* createSubscriptionInTx(subscription("personal-private"));
    const recorded = yield* recordObservationFactInTx({
      subscriptionId: personalSub.subscriptionId,
      expectedSubscriptionVersion: personalSub.version,
      dedupeKey: "personal:1",
      occurredAt,
      receivedAt,
      relayReceivedAt: null,
      summaryTitle: "Personal reminder event",
      payload: { privateNote: "user-only secret" },
      createdAt: receivedAt,
      cursor: {
        expectedVersion: null,
        cursorValue: "personal:1",
        coverageMode: "full_catchup",
        coveredFromAt: occurredAt,
        coveredThroughAt: occurredAt,
        gapReason: null,
        lastSyncAt: receivedAt,
      },
      notificationView: true,
    });
    if (recorded.kind !== "recorded") return yield* Effect.die("Expected recorded private fact");
    const { sourceId, revision } = recorded.event.sourceRef;

    const callers: ReadonlyArray<ExecutionCallerContext> = [
      mainCaller,
      roomCaller,
      forkCaller,
      workerCaller,
    ];
    for (const botCaller of callers) {
      yield* assertDeniedForCaller(auth, botCaller, sourceId, revision, "source_scope_denied");
    }
  }).pipe(Effect.provide(authorizationLayer)),
);

it.effect(
  "denies observation reads immediately on project grant revocation, cross-Room access, and Room member removal",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedAllBotCallers();
      const auth = yield* SourceAuthorization.SourceAuthorization;

      yield* grantProject("grant-project-beta-for-revocation", { botId, projectId: projectB });
      yield* grantProject("grant-other-bot-project-beta", {
        botId: otherBotId,
        projectId: projectB,
      });

      const projectSub = yield* createSubscriptionInTx(
        subscription("project-beta-revocation", {
          ownerKind: "project",
          ownerId: projectB,
          projectId: projectB,
          exclusiveBotId: null,
        }),
      );
      const projectFact = yield* recordObservationFactInTx({
        subscriptionId: projectSub.subscriptionId,
        expectedSubscriptionVersion: projectSub.version,
        dedupeKey: "proj:1",
        occurredAt,
        receivedAt,
        relayReceivedAt: null,
        summaryTitle: "Project beta build",
        payload: { artifact: "build-log", chunks: "abcdefghijklmnopqrstuvwxyz" },
        createdAt: receivedAt,
        cursor: {
          expectedVersion: null,
          cursorValue: "proj:1",
          coverageMode: "full_catchup",
          coveredFromAt: occurredAt,
          coveredThroughAt: occurredAt,
          gapReason: null,
          lastSyncAt: receivedAt,
        },
      });
      if (projectFact.kind !== "recorded") return yield* Effect.die("Expected project fact");

      const mainReader = yield* openObservationSourceReader(mainCaller);
      const firstProjectPage = yield* mainReader.read({
        sourceRef: projectFact.event.sourceRef.sourceId,
        revision: projectFact.event.sourceRef.revision,
        cursor: null,
        limit: 12,
      });
      if (firstProjectPage.kind !== "page" || firstProjectPage.nextCursor === null) {
        return yield* Effect.die("Expected initial page for project observation");
      }

      // Cross-Room member in Room Beta cannot read unauthorized project observation in Project Alpha.
      const projectAlphaSub = yield* createSubscriptionInTx(
        subscription("project-alpha-for-room-check", {
          ownerKind: "project",
          ownerId: projectA,
          projectId: projectA,
          exclusiveBotId: null,
        }),
      );
      const projectAlphaFact = yield* recordObservationFactInTx({
        subscriptionId: projectAlphaSub.subscriptionId,
        expectedSubscriptionVersion: projectAlphaSub.version,
        dedupeKey: "proj-alpha:1",
        occurredAt,
        receivedAt,
        relayReceivedAt: null,
        summaryTitle: "Project alpha build",
        payload: { secretProjectAlpha: true },
        createdAt: receivedAt,
        cursor: {
          expectedVersion: null,
          cursorValue: "proj-alpha:1",
          coverageMode: "full_catchup",
          coveredFromAt: occurredAt,
          coveredThroughAt: occurredAt,
          gapReason: null,
          lastSyncAt: receivedAt,
        },
      });
      if (projectAlphaFact.kind !== "recorded") {
        return yield* Effect.die("Expected project alpha fact");
      }

      yield* assertDeniedForCaller(
        auth,
        otherRoomBetaCaller,
        projectAlphaFact.event.sourceRef.sourceId,
        projectAlphaFact.event.sourceRef.revision,
        "source_scope_denied",
      );

      // Revoking Bot's grant on Project Beta immediately denies subsequent pages.
      yield* revokeProject("revoke-project-beta", { botId, projectId: projectB });
      assert.deepEqual(
        yield* mainReader.read({
          sourceRef: projectFact.event.sourceRef.sourceId,
          revision: projectFact.event.sourceRef.revision,
          cursor: firstProjectPage.nextCursor,
          limit: 12,
        }),
        { kind: "unauthorized" },
      );

      // Room Alpha observation is readable by Room Alpha member, denied to Room Beta callers, and denied after removal.
      const roomAlphaSub = yield* createSubscriptionInTx(
        subscription("room-alpha-obs", {
          ownerKind: "room",
          ownerId: roomId,
          projectId: projectA,
          exclusiveBotId: null,
        }),
      );
      const roomAlphaFact = yield* recordObservationFactInTx({
        subscriptionId: roomAlphaSub.subscriptionId,
        expectedSubscriptionVersion: roomAlphaSub.version,
        dedupeKey: "room-alpha:1",
        occurredAt,
        receivedAt,
        relayReceivedAt: null,
        summaryTitle: "Room alpha status update",
        payload: { channel: "room-alpha", message: "status-payload-across-pages" },
        createdAt: receivedAt,
        cursor: {
          expectedVersion: null,
          cursorValue: "room-alpha:1",
          coverageMode: "latest_snapshot",
          coveredFromAt: occurredAt,
          coveredThroughAt: occurredAt,
          gapReason: null,
          lastSyncAt: receivedAt,
        },
      });
      if (roomAlphaFact.kind !== "recorded") return yield* Effect.die("Expected room alpha fact");

      const roomAlphaReader = yield* openObservationSourceReader(roomCaller);
      const firstRoomPage = yield* roomAlphaReader.read({
        sourceRef: roomAlphaFact.event.sourceRef.sourceId,
        revision: roomAlphaFact.event.sourceRef.revision,
        cursor: null,
        limit: 12,
      });
      if (firstRoomPage.kind !== "page" || firstRoomPage.nextCursor === null) {
        return yield* Effect.die("Expected Room Alpha member to read page 1");
      }

      yield* assertDeniedForCaller(
        auth,
        otherRoomBetaCaller,
        roomAlphaFact.event.sourceRef.sourceId,
        roomAlphaFact.event.sourceRef.revision,
        "room_membership_denied",
      );
      yield* assertDeniedForCaller(
        auth,
        sameBotRoomBetaCaller,
        roomAlphaFact.event.sourceRef.sourceId,
        roomAlphaFact.event.sourceRef.revision,
        "room_membership_denied",
      );

      yield* sql`
        UPDATE exodus_room_members
        SET status = 'removed', revision = 2, removed_at = ${deletedAt}, updated_at = ${deletedAt}
        WHERE room_id = ${roomId} AND bot_id = ${botId}
      `;
      assert.deepEqual(
        yield* roomAlphaReader.read({
          sourceRef: roomAlphaFact.event.sourceRef.sourceId,
          revision: roomAlphaFact.event.sourceRef.revision,
          cursor: firstRoomPage.nextCursor,
          limit: 12,
        }),
        { kind: "unauthorized" },
      );
      yield* assertDeniedForCaller(
        auth,
        roomCaller,
        roomAlphaFact.event.sourceRef.sourceId,
        roomAlphaFact.event.sourceRef.revision,
        "room_membership_denied",
      );
    }).pipe(Effect.provide(authorizationLayer)),
);

it.effect(
  "never treats observation correlation edges as read disclosure or source authorization",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedAllBotCallers();
      const auth = yield* SourceAuthorization.SourceAuthorization;

      const personalSub = yield* createSubscriptionInTx(subscription("corr-private"));
      const ungrantedSub = yield* createSubscriptionInTx(
        subscription("corr-ungranted-project", {
          ownerKind: "project",
          ownerId: projectB,
          projectId: projectB,
          exclusiveBotId: null,
        }),
      );

      const privateFact = yield* recordObservationFactInTx({
        subscriptionId: personalSub.subscriptionId,
        expectedSubscriptionVersion: personalSub.version,
        dedupeKey: "corr-priv:1",
        occurredAt,
        receivedAt,
        relayReceivedAt: null,
        summaryTitle: "Private bank sync",
        payload: { sensitive: "never-disclose-via-correlation" },
        createdAt: receivedAt,
        cursor: {
          expectedVersion: null,
          cursorValue: "corr-priv:1",
          coverageMode: "latest_snapshot",
          coveredFromAt: occurredAt,
          coveredThroughAt: occurredAt,
          gapReason: null,
          lastSyncAt: receivedAt,
        },
      });
      const ungrantedFact = yield* recordObservationFactInTx({
        subscriptionId: ungrantedSub.subscriptionId,
        expectedSubscriptionVersion: ungrantedSub.version,
        dedupeKey: "corr-proj:1",
        occurredAt,
        receivedAt,
        relayReceivedAt: null,
        summaryTitle: "Ungranted repo release",
        payload: { sensitive: "never-disclose-ungranted-project" },
        createdAt: receivedAt,
        cursor: {
          expectedVersion: null,
          cursorValue: "corr-proj:1",
          coverageMode: "latest_snapshot",
          coveredFromAt: occurredAt,
          coveredThroughAt: occurredAt,
          gapReason: null,
          lastSyncAt: receivedAt,
        },
      });
      if (privateFact.kind !== "recorded" || ungrantedFact.kind !== "recorded") {
        return yield* Effect.die("Expected both observation events to record");
      }

      const workItemId = WorkItemId.make("work:isolation-corr");
      const targets: ReadonlyArray<{
        readonly kind: "conversation" | "room" | "work_item" | "project";
        readonly id: string;
      }> = [
        { kind: "conversation", id: mainCaller.conversationId },
        { kind: "conversation", id: forkCaller.conversationId },
        { kind: "conversation", id: otherCaller.conversationId },
        { kind: "room", id: roomId },
        { kind: "room", id: roomBetaId },
        { kind: "work_item", id: workItemId },
        { kind: "project", id: projectA },
      ];

      let edgeIndex = 0;
      for (const eventId of [privateFact.event.eventId, ungrantedFact.event.eventId]) {
        for (const target of targets) {
          edgeIndex += 1;
          assert.isTrue(
            yield* recordCorrelationInTx({
              correlationId: ObservationCorrelationId.make(`corr:${edgeIndex}`),
              eventId,
              targetKind: target.kind,
              targetId: target.id,
              createdAt: receivedAt,
            }),
          );
        }
      }

      const [corrCount] = yield* sql<{ readonly total: number }>`
        SELECT COUNT(*) AS total FROM exodus_observation_correlations
      `;
      assert.equal(Number(corrCount?.total ?? 0), 14);

      const allCallers: ReadonlyArray<ExecutionCallerContext> = [
        mainCaller,
        roomCaller,
        forkCaller,
        workerCaller,
        otherCaller,
        otherRoomBetaCaller,
      ];
      for (const callerContext of allCallers) {
        yield* assertDeniedForCaller(
          auth,
          callerContext,
          privateFact.event.sourceRef.sourceId,
          privateFact.event.sourceRef.revision,
          "source_scope_denied",
        );
      }

      yield* assertDeniedForCaller(
        auth,
        mainCaller,
        ungrantedFact.event.sourceRef.sourceId,
        ungrantedFact.event.sourceRef.revision,
        "project_grant_missing",
      );
      yield* assertDeniedForCaller(
        auth,
        otherCaller,
        ungrantedFact.event.sourceRef.sourceId,
        ungrantedFact.event.sourceRef.revision,
        "project_grant_missing",
      );
      yield* assertDeniedForCaller(
        auth,
        roomCaller,
        ungrantedFact.event.sourceRef.sourceId,
        ungrantedFact.event.sourceRef.revision,
        "source_scope_denied",
      );
      yield* assertDeniedForCaller(
        auth,
        forkCaller,
        ungrantedFact.event.sourceRef.sourceId,
        ungrantedFact.event.sourceRef.revision,
        "fork_scope_denied",
      );
      yield* assertDeniedForCaller(
        auth,
        workerCaller,
        ungrantedFact.event.sourceRef.sourceId,
        ungrantedFact.event.sourceRef.revision,
        "worker_scope_denied",
      );
    }).pipe(Effect.provide(authorizationLayer)),
);
