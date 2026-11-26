import { expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope, ProjectId, ThreadId } from "@exodus/contracts";
import {
  BindingId,
  ConversationId,
  ExecutionSnapshotId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceDisclosureId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import {
  botId,
  caller,
  insertBinding,
  insertSource,
  layer as authorizationLayer,
  mainCaller,
  otherBotId,
  otherCaller,
  privateSourceId,
  projectA,
  roomCaller,
  roomId,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
  seedWorker,
  sourceId,
  threadId,
  workerCaller,
} from "../authorization/Authorization.testkit.ts";
import * as SourceAuthorization from "../../../src/exodus/authorization/SourceAuthorization.ts";
import {
  createSourceDisclosureInTx,
  revokeSourceDisclosureInTx,
} from "../../../src/exodus/authorization/sourceDisclosureStore.ts";
import { freezeExecutionSnapshot } from "../../../src/exodus/runtime/executionSnapshots.ts";
import * as MilestoneDeepLink from "../../../src/exodus/notifications/milestoneDeepLink.ts";

const now = "2026-11-20T00:00:00.000Z";
const testLayer = MilestoneDeepLink.layer.pipe(Layer.provideMerge(authorizationLayer));
const otherRoomBindingId = BindingId.make("binding:room-other");
const otherRoomThreadId = ThreadId.make("thread:room-other");
const otherRoomCaller = caller({
  bindingId: otherRoomBindingId,
  conversationId: roomCaller.conversationId,
  botId: otherBotId,
  kind: "room_member",
  projectId: projectA,
  threadId: otherRoomThreadId,
});

const grant = Effect.fn("DeepLinkFixture.grant")(function* (id = botId) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_bot_project_grants (
      bot_id, project_id, status, revision, created_at, updated_at
    ) VALUES (${id}, ${projectA}, 'active', 1, ${now}, ${now})
  `;
});

const seedRoom = Effect.fn("DeepLinkFixture.seedRoom")(function* () {
  yield* seedMainBot();
  yield* seedOtherBot();
  yield* seedRoomMember();
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_rooms (
      room_id, conversation_id, name, coordinator_bot_id, project_id,
      next_seq, revision, created_at, updated_at
    ) VALUES (
      ${roomId}, ${roomCaller.conversationId}, 'Auth Room', ${botId}, ${projectA},
      1, 1, ${now}, ${now}
    )
  `;
  yield* sql`
    INSERT INTO exodus_room_members (
      room_id, bot_id, status, revision, joined_at, removed_at, updated_at
    ) VALUES
      (${roomId}, ${botId}, 'active', 1, ${now}, NULL, ${now}),
      (${roomId}, ${otherBotId}, 'active', 1, ${now}, NULL, ${now})
  `;
  yield* insertBinding({
    bindingId: otherRoomBindingId,
    conversationId: roomCaller.conversationId,
    botId: otherBotId,
    kind: "room_member",
    projectId: projectA,
    threadId: otherRoomThreadId,
  });
  yield* grant();
  yield* grant(otherBotId);
});

const dispatchCounts = Effect.fn("DeepLinkFixture.dispatchCounts")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly runs: number;
    readonly outbox: number;
    readonly receipts: number;
  }>`
    SELECT
      (SELECT COUNT(*) FROM orchestration_v2_projection_runs) AS runs,
      (SELECT COUNT(*) FROM orchestration_v2_effect_outbox) AS outbox,
      (SELECT COUNT(*) FROM exodus_command_receipts) AS receipts
  `;
  return {
    runs: Number(row?.runs ?? 0),
    outbox: Number(row?.outbox ?? 0),
    receipts: Number(row?.receipts ?? 0),
  };
});

const open = (target: MilestoneDeepLink.DeepLinkTarget, identity: typeof mainCaller) =>
  Effect.gen(function* () {
    const deepLink = yield* MilestoneDeepLink.MilestoneDeepLink;
    return yield* deepLink.open(target, identity);
  });

it.effect("allows a live caller to open its thread and conversation without dispatch", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grant();
    yield* insertSource({
      sourceId,
      ownerKind: "bot_private",
      ownerId: botId,
      nativeKind: "thread_message",
      scopeId: threadId,
      nativeId: "msg-main",
    });
    const before = yield* dispatchCounts();
    const thread = yield* open({ kind: "thread", threadId }, mainCaller);
    const conversation = yield* open(
      { kind: "conversation", conversationId: mainCaller.conversationId },
      mainCaller,
    );
    const source = yield* open({ kind: "source", sourceId }, mainCaller);
    expect(thread).toEqual({
      status: "allowed",
      route: {
        conversationId: mainCaller.conversationId,
        threadId,
        botId,
        bindingId: mainCaller.bindingId,
        projectId: projectA,
      },
    });
    expect(conversation.status).toBe("allowed");
    if (conversation.status === "allowed") {
      expect(conversation.route.conversationId).toBe(mainCaller.conversationId);
      expect(conversation.route.threadId).toBe(threadId);
    }
    expect(source).toMatchObject({
      status: "allowed",
      route: { sourceId, projectId: projectA },
    });
    expect(yield* dispatchCounts()).toEqual(before);
    expect(before).toEqual({ runs: 0, outbox: 0, receipts: 0 });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("denies a removed Room member while the coordinator can still open", () =>
  Effect.gen(function* () {
    yield* seedRoom();
    const sql = yield* SqlClient.SqlClient;
    const allowed = yield* open({ kind: "room", roomId }, otherRoomCaller);
    expect(allowed.status).toBe("allowed");
    yield* sql`
      UPDATE exodus_room_members
      SET status = 'removed', removed_at = ${now}, revision = 2, updated_at = ${now}
      WHERE room_id = ${roomId} AND bot_id = ${otherBotId}
    `;
    expect(yield* open({ kind: "room", roomId }, otherRoomCaller)).toEqual({
      status: "denied",
      reason: "room_membership_denied",
    });
    expect(yield* open({ kind: "room", roomId }, roomCaller)).toMatchObject({
      status: "allowed",
      route: { roomId, conversationId: roomCaller.conversationId },
    });
    expect(yield* dispatchCounts()).toEqual({ runs: 0, outbox: 0, receipts: 0 });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("denies a revoked project grant on open", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grant();
    expect((yield* open({ kind: "thread", threadId }, mainCaller)).status).toBe("allowed");
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE exodus_bot_project_grants
      SET status = 'revoked', revision = 2, updated_at = ${now}
      WHERE bot_id = ${botId} AND project_id = ${projectA}
    `;
    expect(yield* open({ kind: "thread", threadId }, mainCaller)).toEqual({
      status: "denied",
      reason: "project_grant_revoked",
    });
    expect(
      yield* open({ kind: "conversation", conversationId: mainCaller.conversationId }, mainCaller),
    ).toEqual({
      status: "denied",
      reason: "project_grant_revoked",
    });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("denies a deleted Bot on open", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grant();
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE exodus_bots
      SET is_main = 0, lifecycle = 'deleted', deletion_barrier_at = ${now},
          version = 2, updated_at = ${now}
      WHERE bot_id = ${botId}
    `;
    expect(yield* open({ kind: "thread", threadId }, mainCaller)).toEqual({
      status: "denied",
      reason: "bot_not_active",
    });
    expect(
      yield* open({ kind: "conversation", conversationId: mainCaller.conversationId }, mainCaller),
    ).toEqual({
      status: "denied",
      reason: "bot_not_active",
    });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("denies an unauthorized caller and missing targets", () =>
  Effect.gen(function* () {
    yield* seedRoom();
    yield* insertSource({
      sourceId: privateSourceId,
      ownerKind: "bot_private",
      ownerId: botId,
      nativeKind: "thread_message",
      scopeId: threadId,
      nativeId: "msg-private",
    });
    expect(yield* open({ kind: "thread", threadId }, otherCaller)).toEqual({
      status: "denied",
      reason: "cross_conversation_denied",
    });
    expect(yield* open({ kind: "source", sourceId: privateSourceId }, otherCaller)).toEqual({
      status: "denied",
      reason: "source_scope_denied",
    });
    expect(yield* open({ kind: "thread", threadId: otherRoomThreadId }, roomCaller)).toEqual({
      status: "denied",
      reason: "source_scope_denied",
    });
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE exodus_bots
      SET is_main = 0, lifecycle = 'archived', version = 2, updated_at = ${now}
      WHERE bot_id = ${otherBotId}
    `;
    expect(yield* open({ kind: "thread", threadId: otherRoomThreadId }, roomCaller)).toEqual({
      status: "denied",
      reason: "source_scope_denied",
    });
    yield* sql`
      UPDATE exodus_bots
      SET is_main = 0, lifecycle = 'deleted', deletion_barrier_at = ${now},
          version = 3, updated_at = ${now}
      WHERE bot_id = ${otherBotId}
    `;
    expect(yield* open({ kind: "thread", threadId: otherRoomThreadId }, roomCaller)).toEqual({
      status: "denied",
      reason: "source_scope_denied",
    });
    expect(
      yield* open({ kind: "thread", threadId: ThreadId.make("thread:missing") }, mainCaller),
    ).toEqual({
      status: "denied",
      reason: "not_found",
    });
    expect(yield* dispatchCounts()).toEqual({ runs: 0, outbox: 0, receipts: 0 });
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "opens detached automation WorkItems with live disclosures and fails closed on revocation, Room laundering, or deleted sources",
  () =>
    Effect.gen(function* () {
      yield* seedRoom();
      yield* seedWorker();
      const sql = yield* SqlClient.SqlClient;
      const deepLink = yield* MilestoneDeepLink.MilestoneDeepLink;

      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
        ) VALUES
          (${privateSourceId}, 'user_private', 'user', 'environment_event', 'sub:dl', 'evt:dl',
           'system', NULL, 1, 'dl-digest', 'committed', ${now}, NULL)
      `;
      yield* sql`
        INSERT INTO exodus_observation_subscriptions (
          subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
          owner_kind, owner_id, project_id, exclusive_bot_id, schedule_json, next_due_at,
          status, version, created_at, updated_at
        ) VALUES (
          'sub:dl', 'webhook', 'hook:dl', 'user:dl', 'all', 'user_private', 'user',
          NULL, NULL, NULL, NULL, 'active', 1, ${now}, ${now}
        )
      `;
      const ruleId = ObservationRuleId.make("rule:dl");
      yield* sql`
        INSERT INTO exodus_observation_rules (
          rule_id, subscription_id, executor_kind, responsible_bot_id, target_project_id,
          workflow_name, creator_kind, grant_id, grant_revision, action_json,
          pending_proposal_json, resume_after_sequence, coalesce_window_ms,
          offline_catchup_enabled, max_wakes_per_window, quota_window_ms, status,
          version, created_at, updated_at
        ) VALUES (
          ${ruleId}, 'sub:dl', 'bot_worker', ${botId}, NULL, NULL, 'user', NULL, NULL,
          ${JSON.stringify({
            schemaVersion: 1,
            executorKind: "bot_worker",
            subject: "DeepLink private observation",
            params: {},
            toolIds: [],
            audience: { kind: "bot_private", botId },
          })},
          NULL, NULL, 0, 0, 5, 60_000, 'active', 1, ${now}, ${now}
        )
      `;
      yield* sql`
        INSERT INTO exodus_observation_deliveries (
          delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
          event_ids_json, source_refs_json, status, created_at, updated_at
        ) VALUES (
          'del:dl', 'sub:dl', ${ruleId}, 1, 'worker_execution', 'del:dl',
          '[]', '[]', 'admitted', ${now}, ${now}
        )
      `;
      yield* sql`
        INSERT INTO exodus_command_receipts (
          request_id, receipt_id, command, request_digest, payload_hash,
          outcome_json, attempt_id, native_commands_json, created_at
        ) VALUES
          ('req-dl-grant', 'rec-dl-grant', 'exodus.disclosure.grant', 'd1', 'p1', '{"kind":"success","value":{}}', NULL, '[]', ${now}),
          ('req-dl-revoke', 'rec-dl-revoke', 'exodus.disclosure.revoke', 'd2', 'p2', '{"kind":"success","value":{}}', NULL, '[]', ${now})
      `;
      const disclosureId = SourceDisclosureId.make("disc:dl-1");
      yield* sql.withTransaction(
        createSourceDisclosureInTx({
          disclosureId,
          targetBotId: botId,
          ruleId,
          sourceId: privateSourceId,
          sourceRevision: Revision.make(1),
          commandRequestId: RequestId.make("req-dl-grant"),
        }),
      );

      const snapshotId = ExecutionSnapshotId.make("snap:dl-detached");
      const bindingId = BindingId.make("bind:dl-detached");
      const childThreadId = ThreadId.make("thread:dl-detached");
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id,
          cwd, thread_id, status, version, created_at, updated_at
        ) VALUES (
          ${bindingId}, NULL, ${botId}, 'ephemeral_worker', 1, NULL,
          '/isolated/dl', ${childThreadId}, 'valid', 1, ${now}, ${now}
        )
      `;
      const frozen = yield* freezeExecutionSnapshot({
        snapshotId,
        bindingId,
        bindingGeneration: 1 as never,
        conversationId: null,
        projectId: null,
        t3ThreadId: childThreadId,
        workspaceIdentity: {
          cwdSource: "override",
          cwd: "/isolated/dl",
          trackedRoots: [],
          extraRoots: [],
        },
        modelSelection: { instanceId: "pi" as never, model: "local/baseline", effort: "off" },
        allowedToolIds: [],
        toolPolicyRevision: Revision.make(1),
        allowedSkillIds: [],
        personaVersionRefs: {
          publicBaselineVersion: null,
          aboutMeVersion: null,
          selfAgreementVersion: null,
          selfHabitsVersion: null,
        },
        origin: { kind: "automation", deliveryId: "del:dl" },
        disclosures: [
          {
            disclosureId,
            sourceId: privateSourceId,
            sourceRevision: Revision.make(1),
            subscriptionId: null,
            expiresAt: null,
            revision: Revision.make(1),
          },
        ],
        sourceDependencies: [{ sourceId: privateSourceId, revision: 1 as never }],
        audience: { kind: "bot_private", botId },
        createdAt: now as never,
      });
      expect(frozen).toBe(true);

      const workItemId = WorkItemId.make("wi:dl-detached");
      const attemptId = WorkAttemptId.make("att:dl-detached");
      yield* sql`
        INSERT INTO exodus_work_items (
          work_item_id, goal, completion_condition, origin_conversation_id, origin_binding_id,
          origin_message_id, origin_initiator_kind, origin_delivery_id, origin_audience_json,
          responsible_bot_id, project_id, status, waiting_reason, current_attempt_id,
          version, created_at, updated_at
        ) VALUES (
          ${workItemId}, 'Inspect private observation', 'Report safely', NULL, NULL, NULL,
          'automation', 'del:dl', ${JSON.stringify({ kind: "bot_private", botId })},
          ${botId}, NULL, 'running', NULL, ${attemptId}, 1, ${now}, ${now}
        )
      `;
      yield* sql`
        INSERT INTO exodus_work_attempts (
          attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id,
          launch_mode, phase, execution_snapshot_id, version, created_at, updated_at
        ) VALUES (
          ${attemptId}, ${workItemId}, 1, ${bindingId}, ${childThreadId},
          'idle_standalone', 'accepted', ${snapshotId}, 1, ${now}, ${now}
        )
      `;

      const principal = SourceAuthorization.verifyHumanReadPrincipal({
        sessionId: "sess-dl",
        subject: "human-owner",
        scopes: [AuthOrchestrationReadScope],
      })!;
      expect(yield* deepLink.openForPrincipal({ kind: "source", sourceId: privateSourceId }, principal)).toEqual({
        status: "allowed",
        route: { sourceId: privateSourceId },
      });
      expect(yield* open({ kind: "workItem", workItemId }, mainCaller)).toEqual({
        status: "allowed",
        route: { workItemId, botId, projectId: null },
      });
      expect(yield* deepLink.openForPrincipal({ kind: "workItem", workItemId }, principal)).toEqual({
        status: "allowed",
        route: { workItemId, botId, projectId: null },
      });
      expect(yield* open({ kind: "workItem", workItemId }, otherCaller)).toEqual({
        status: "denied",
        reason: "source_scope_denied",
      });

      // Revoking disclosure denies the WorkItem deep link and deleting source hides it.
      yield* sql.withTransaction(
        revokeSourceDisclosureInTx({
          disclosureId,
          commandRequestId: RequestId.make("req-dl-revoke"),
        }),
      );
      expect(yield* open({ kind: "workItem", workItemId }, mainCaller)).toEqual({
        status: "denied",
        reason: "source_scope_denied",
      });
      yield* sql`UPDATE exodus_source_refs SET deleted_at = ${now} WHERE source_id = ${privateSourceId}`;
      expect(yield* deepLink.openForPrincipal({ kind: "source", sourceId: privateSourceId }, principal)).toEqual({
        status: "denied",
        reason: "not_found",
      });
    }).pipe(Effect.provide(testLayer)),
);
