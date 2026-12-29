import { layerRichContentSources } from "../../../src/composition/runtime/runtimePorts.ts";
import { expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope, type ExecutionCallerContext } from "@exodus/contracts/access";
import { IssueTrackerKind } from "@exodus/contracts/workspace";
import {
  ProjectId,
  ThreadId,
  RunId,
  EnvironmentId,
  BindingId,
  BotId,
  ConversationId,
  ObservationDeliveryId,
  ObservationEventId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceDisclosureId,
  SourceId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import { RichComponentId, RichViewId } from "@exodus/contracts/content";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import {
  layer as observationQueryLayer,
  ObservationQuery,
  type ObservationHistoryQueryPage,
} from "../../../src/observation/awareness/observationQuery.ts";
import {
  createSubscriptionInTx,
  readCursorInTx,
  recordObservationFactInTx,
} from "../../../src/observation/truth/observationStore.ts";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  botId,
  caller,
  insertBinding,
  insertBot,
  insertConversation,
  insertSource,
  layer as authorizationLayer,
  mainCaller,
  otherBotId,
  otherCaller,
  privateSourceId,
  projectA,
  projectB,
  roomCaller,
  roomId,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
  seedWorker,
} from "../../access/session/Authorization.testkit.ts";
import * as HumanPrincipal from "../../../src/access/session/HumanPrincipal.ts";
import {
  createSourceDisclosureInTx,
  revokeSourceDisclosureInTx,
} from "../../../src/access/disclosure/sourceDisclosureStore.ts";
import * as MilestoneDeepLink from "../../../src/observation/awareness/milestoneDeepLink.ts";
import { RichContentService } from "../../../src/content/rich/richContentService.ts";
import { freezeExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";

const now = "2026-11-20T00:00:00.000Z";
const decodeIssueTrackerKind = Schema.decodeUnknownSync(IssueTrackerKind);
const testLayer = Layer.mergeAll(MilestoneDeepLink.layer, RichContentService.layer).pipe(
  Layer.provide(layerRichContentSources),
  Layer.provideMerge(authorizationLayer),
);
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

const verifiedPrincipal = () =>
  HumanPrincipal.verifyHumanReadPrincipal({
    sessionId: "sess-dl",
    subject: "human-owner",
    scopes: [AuthOrchestrationReadScope],
  })!;

const grant = Effect.fn("DeepLinkFixture.grant")(function* (id = botId, project = projectA) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_bot_project_grants (
      bot_id, project_id, status, revision, created_at, updated_at
    ) VALUES (${id}, ${project}, 'active', 1, ${now}, ${now})
  `;
});

const seedProject = Effect.fn("DeepLinkFixture.seedProject")(function* (
  project = projectA,
  deletedAt: string | null = null,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_projects (
      project_id, title, workspace_root, default_model_selection_json,
      scripts_json, created_at, updated_at, deleted_at
    ) VALUES (
      ${project}, 'Granted Project', '/workspace/granted', NULL,
      '[]', ${now}, ${now}, ${deletedAt}
    )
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
      (SELECT COUNT(*) FROM exodus_runs) AS runs,
      (SELECT COUNT(*) FROM exodus_effect_outbox) AS outbox,
      (SELECT COUNT(*) FROM exodus_command_receipts WHERE request_id IS NOT NULL) AS receipts
  `;
  return {
    runs: Number(row?.runs ?? 0),
    outbox: Number(row?.outbox ?? 0),
    receipts: Number(row?.receipts ?? 0),
  };
});

const resolveForCaller = (target: ResourceRef, identity: ExecutionCallerContext) =>
  Effect.gen(function* () {
    const deepLink = yield* MilestoneDeepLink.MilestoneDeepLink;
    return yield* deepLink.resolveForCaller(target, identity);
  });

const resolveForPrincipal = (
  target: ResourceRef,
  principal: HumanPrincipal.VerifiedHumanPrincipal = verifiedPrincipal(),
) =>
  Effect.gen(function* () {
    const deepLink = yield* MilestoneDeepLink.MilestoneDeepLink;
    return yield* deepLink.resolveForPrincipal(target, principal);
  });

it.effect("resolves Main, Room, and Fork conversations without threadId or model dispatch", () =>
  Effect.gen(function* () {
    yield* seedRoom();
    const forkConversationId = ConversationId.make("conversation:fork-1");
    const forkBindingId = BindingId.make("binding:fork-1");
    const forkThreadId = ThreadId.make("thread:fork-1");
    yield* insertConversation(forkConversationId, "fork", botId, null);
    yield* insertBinding({
      bindingId: forkBindingId,
      conversationId: forkConversationId,
      botId,
      kind: "bot_fork",
      projectId: projectA,
      threadId: forkThreadId,
    });
    const forkCaller = caller({
      bindingId: forkBindingId,
      conversationId: forkConversationId,
      botId,
      kind: "bot_fork",
      projectId: projectA,
      threadId: forkThreadId,
    });

    const before = yield* dispatchCounts();
    const mainRef: ResourceRef = {
      kind: "conversation",
      conversationId: mainCaller.conversationId,
      presentation: "timeline",
    };
    const roomRef: ResourceRef = {
      kind: "conversation",
      conversationId: roomCaller.conversationId,
    };
    const forkRef: ResourceRef = {
      kind: "conversation",
      conversationId: forkConversationId,
      presentation: "composer",
    };

    const mainCallerRes = yield* resolveForCaller(mainRef, mainCaller);
    const mainPrincipalRes = yield* resolveForPrincipal(mainRef);
    const roomPrincipalRes = yield* resolveForPrincipal(roomRef);
    const forkCallerRes = yield* resolveForCaller(forkRef, forkCaller);
    const forkPrincipalRes = yield* resolveForPrincipal(forkRef);

    expect(mainCallerRes).toEqual({
      status: "allowed",
      route: {
        resource: mainRef,
        conversationId: mainCaller.conversationId,
        botId,
        bindingId: mainCaller.bindingId,
        projectId: projectA,
      },
    });
    if (mainCallerRes.status === "allowed") {
      expect("threadId" in mainCallerRes.route).toBe(false);
    }
    expect(mainPrincipalRes).toEqual(mainCallerRes);
    expect(roomPrincipalRes).toEqual({
      status: "allowed",
      route: {
        resource: roomRef,
        conversationId: roomCaller.conversationId,
        roomId,
        botId,
        projectId: projectA,
      },
    });
    expect(forkCallerRes).toEqual({
      status: "allowed",
      route: {
        resource: forkRef,
        conversationId: forkConversationId,
        botId,
        bindingId: forkBindingId,
        projectId: projectA,
      },
    });
    expect(forkPrincipalRes).toEqual(forkCallerRes);
    expect(yield* resolveForCaller(forkRef, otherCaller)).toEqual({
      status: "denied",
      reason: "cross_conversation_denied",
    });
    expect(yield* dispatchCounts()).toEqual(before);
    expect(before).toEqual({ runs: 0, outbox: 0, receipts: 0 });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("denies removed Room members, revoked project grants, and deleted Bots", () =>
  Effect.gen(function* () {
    yield* seedRoom();
    const sql = yield* SqlClient.SqlClient;
    const roomRef: ResourceRef = {
      kind: "conversation",
      conversationId: roomCaller.conversationId,
    };
    const mainRef: ResourceRef = {
      kind: "conversation",
      conversationId: mainCaller.conversationId,
    };

    expect((yield* resolveForCaller(roomRef, otherRoomCaller)).status).toBe("allowed");
    yield* sql`
      UPDATE exodus_room_members
      SET status = 'removed', removed_at = ${now}, revision = 2, updated_at = ${now}
      WHERE room_id = ${roomId} AND bot_id = ${otherBotId}
    `;
    expect(yield* resolveForCaller(roomRef, otherRoomCaller)).toEqual({
      status: "denied",
      reason: "room_membership_denied",
    });
    expect(yield* resolveForCaller(roomRef, roomCaller)).toMatchObject({
      status: "allowed",
      route: { roomId, conversationId: roomCaller.conversationId },
    });

    yield* sql`
      UPDATE exodus_bot_project_grants
      SET status = 'revoked', revision = 2, updated_at = ${now}
      WHERE bot_id = ${botId} AND project_id = ${projectA}
    `;
    expect(yield* resolveForCaller(mainRef, mainCaller)).toEqual({
      status: "denied",
      reason: "project_grant_revoked",
    });
    expect(yield* resolveForCaller(roomRef, roomCaller)).toEqual({
      status: "denied",
      reason: "project_grant_revoked",
    });

    yield* sql`
      UPDATE exodus_bots
      SET is_main = 0, lifecycle = 'deleted', deletion_barrier_at = ${now},
          version = 2, updated_at = ${now}
      WHERE bot_id = ${botId}
    `;
    expect(yield* resolveForCaller(mainRef, mainCaller)).toEqual({
      status: "denied",
      reason: "bot_not_active",
    });
    expect(yield* resolveForPrincipal(mainRef)).toEqual({
      status: "denied",
      reason: "bot_not_active",
    });
    expect(yield* resolveForPrincipal(roomRef)).toEqual({
      status: "denied",
      reason: "bot_not_active",
    });
    expect(
      yield* resolveForPrincipal({
        kind: "conversation",
        conversationId: ConversationId.make("conversation:missing"),
      }),
    ).toEqual({
      status: "denied",
      reason: "not_found",
    });
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "authorizes bot-profile, automation rules, and project-scoped file/diff/git resources",
  () =>
    Effect.gen(function* () {
      yield* seedRoom();
      yield* seedProject(projectA);
      yield* seedProject(projectB, now);
      const sql = yield* SqlClient.SqlClient;
      const archivedBot = BotId.make("bot:archived");
      yield* insertBot(archivedBot, "archived");

      expect(yield* resolveForPrincipal({ kind: "bot-profile", botId: archivedBot })).toEqual({
        status: "allowed",
        route: { resource: { kind: "bot-profile", botId: archivedBot }, botId: archivedBot },
      });
      expect(
        yield* resolveForCaller({ kind: "bot-profile", botId: archivedBot }, mainCaller),
      ).toEqual({
        status: "denied",
        reason: "source_scope_denied",
      });
      expect(yield* resolveForCaller({ kind: "bot-profile", botId }, roomCaller)).toEqual({
        status: "denied",
        reason: "source_scope_denied",
      });
      expect(
        yield* resolveForPrincipal({ kind: "bot-profile", botId: BotId.make("bot:missing") }),
      ).toEqual({
        status: "denied",
        reason: "not_found",
      });

      const subId = ObservationSubscriptionId.make("sub:auto-1");
      const ruleId = ObservationRuleId.make("rule:auto-1");
      yield* sql`
      INSERT INTO exodus_observation_subscriptions (
        subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
        owner_kind, owner_id, project_id, exclusive_bot_id, schedule_json, next_due_at,
        status, version, created_at, updated_at
      ) VALUES (
        ${subId}, 'webhook', 'hook:auto', 'cred:auto', 'all', 'project', ${projectA},
        ${projectA}, ${botId}, NULL, NULL, 'active', 1, ${now}, ${now}
      )
    `;
      yield* sql`
      INSERT INTO exodus_observation_rules (
        rule_id, subscription_id, executor_kind, responsible_bot_id, target_project_id,
        workflow_name, creator_kind, grant_id, grant_revision, action_json,
        pending_proposal_json, resume_after_sequence, coalesce_window_ms,
        offline_catchup_enabled, max_wakes_per_window, quota_window_ms, status,
        version, created_at, updated_at
      ) VALUES (
        ${ruleId}, ${subId}, 'bot_worker', ${botId}, ${projectA}, NULL, 'user', NULL, NULL,
        ${JSON.stringify({
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Check project",
          params: {},
          toolIds: [],
          audience: { kind: "bot_private", botId },
        })},
        NULL, NULL, 0, 0, 5, 60_000, 'active', 1, ${now}, ${now}
      )
    `;

      const autoRef: ResourceRef = { kind: "automation", ruleId };
      expect(yield* resolveForCaller(autoRef, mainCaller)).toEqual({
        status: "allowed",
        route: {
          resource: autoRef,
          ruleId,
          subscriptionId: subId,
          botId,
          projectId: projectA,
        },
      });
      expect(yield* resolveForCaller(autoRef, otherCaller)).toEqual({
        status: "denied",
        reason: "source_scope_denied",
      });
      expect(yield* resolveForPrincipal({ kind: "automation" })).toEqual({
        status: "denied",
        reason: "unsupported_resource_kind",
      });

      const fileRef: ResourceRef = {
        kind: "file",
        projectId: projectA,
        path: "src/index.ts",
        revealLine: 12,
      };
      const turnDiffRef: ResourceRef = {
        kind: "diff",
        projectId: projectA,
        scope: {
          kind: "turn_range",
          conversationId: mainCaller.conversationId,
          fromTurnCount: 0,
          toTurnCount: 2,
        },
      };
      const gitRef: ResourceRef = { kind: "git", projectId: projectA };

      expect(yield* resolveForCaller(fileRef, mainCaller)).toEqual({
        status: "allowed",
        route: { resource: fileRef, projectId: projectA, botId },
      });
      expect(yield* resolveForCaller(turnDiffRef, mainCaller)).toEqual({
        status: "allowed",
        route: {
          resource: turnDiffRef,
          conversationId: mainCaller.conversationId,
          botId,
          bindingId: mainCaller.bindingId,
          projectId: projectA,
        },
      });
      const pinned = {
        kind: "diff" as const,
        projectId: projectA,
        scope: {
          kind: "turn" as const,
          environmentId: EnvironmentId.make("local"),
          bindingId: mainCaller.bindingId,
          bindingGeneration: mainCaller.generation,
          conversationId: mainCaller.conversationId!,
          threadId: mainCaller.threadId,
          runId: RunId.make("recorded-run"),
          checkpoint: null,
        },
      };
      expect((yield* resolveForCaller(pinned, mainCaller)).status).toBe("allowed");
      expect((yield* resolveForCaller(pinned, otherCaller)).status).toBe("denied");
      expect(
        (yield* resolveForPrincipal({
          ...pinned,
          scope: { ...pinned.scope, bindingGeneration: 2 },
        })).status,
      ).toBe("denied");
      expect(
        (yield* resolveForPrincipal({
          ...pinned,
          scope: { ...pinned.scope, threadId: otherCaller.threadId },
        })).status,
      ).toBe("denied");
      expect(yield* resolveForPrincipal(gitRef)).toEqual({
        status: "allowed",
        route: { resource: gitRef, projectId: projectA },
      });
      expect(yield* resolveForPrincipal({ kind: "git", projectId: projectB })).toEqual({
        status: "denied",
        reason: "not_found",
      });
      expect(
        yield* resolveForCaller(
          { kind: "file", projectId: projectA, path: "README.md" },
          caller({
            bindingId: BindingId.make("bind:ungranted-fork"),
            conversationId: mainCaller.conversationId,
            botId: BotId.make("bot:ungranted"),
            kind: "bot_fork",
            projectId: null,
            threadId: ThreadId.make("thread:ungranted"),
          }),
        ),
      ).toEqual({
        status: "denied",
        reason: "binding_invalidated",
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "resolves background-work WorkItems and observation facts with live disclosures and fails closed on revocation",
  () =>
    Effect.gen(function* () {
      yield* seedRoom();
      yield* seedWorker();
      const sql = yield* SqlClient.SqlClient;
      const subId = ObservationSubscriptionId.make("sub:dl");
      const evtId = ObservationEventId.make("evt:dl");

      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
        ) VALUES (
          ${privateSourceId}, 'user_private', 'user', 'environment_event', ${subId}, ${evtId},
          'system', NULL, 1, 'dl-digest', 'committed', ${now}, NULL
        )
      `;
      yield* sql`
        INSERT INTO exodus_observation_subscriptions (
          subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
          owner_kind, owner_id, project_id, exclusive_bot_id, schedule_json, next_due_at,
          status, version, created_at, updated_at
        ) VALUES (
          ${subId}, 'webhook', 'hook:dl', 'user:dl', 'all', 'user_private', 'user',
          NULL, NULL, NULL, NULL, 'active', 1, ${now}, ${now}
        )
      `;
      yield* sql`
        INSERT INTO exodus_observation_events (
          event_id, subscription_id, dedupe_key, source_id, source_revision,
          occurred_at, received_at, relay_received_at, summary_title, payload_json, created_at
        ) VALUES (
          ${evtId}, ${subId}, 'dedupe-dl', ${privateSourceId}, 1,
          ${now}, ${now}, NULL, 'Private webhook event', '{}', ${now}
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
          ${ruleId}, ${subId}, 'bot_worker', ${botId}, NULL, NULL, 'user', NULL, NULL,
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
          'del:dl', ${subId}, ${ruleId}, 1, 'worker_execution', 'del:dl',
          '[]', '[]', 'admitted', ${now}, ${now}
        )
      `;
      yield* sql`
        INSERT INTO exodus_command_receipts (
          request_id, receipt_id, command, request_digest, payload_hash,
          outcome_json, attempt_id, native_commands_json, created_at
        ) VALUES
          ('req-dl-grant', 'rec-dl-grant', 'disclosure.grant', 'd1', 'p1', '{"kind":"success","value":{}}', NULL, '[]', ${now}),
          ('req-dl-revoke', 'rec-dl-revoke', 'disclosure.revoke', 'd2', 'p2', '{"kind":"success","value":{}}', NULL, '[]', ${now})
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
        origin: { kind: "automation", deliveryId: ObservationDeliveryId.make("del:dl") },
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
          ${botId}, NULL, 'running', NULL, NULL, 1, ${now}, ${now}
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
      yield* sql`
        UPDATE exodus_work_items SET current_attempt_id = ${attemptId} WHERE work_item_id = ${workItemId}
      `;

      const obsSubRef: ResourceRef = { kind: "observation", subscriptionId: subId };
      const obsEventRef: ResourceRef = {
        kind: "observation",
        subscriptionId: subId,
        eventId: evtId,
      };
      const obsSourceRef: ResourceRef = {
        kind: "observation",
        subscriptionId: subId,
        eventId: evtId,
        sourceId: privateSourceId,
      };
      const workRef: ResourceRef = {
        kind: "background-work",
        filter: { workItemId },
      };

      const workerCaller = caller({
        bindingId,
        conversationId: ConversationId.make(`detached:${bindingId}`),
        botId,
        kind: "ephemeral_worker",
        projectId: null,
        threadId: childThreadId,
      });

      expect(yield* resolveForPrincipal(obsSourceRef)).toEqual({
        status: "allowed",
        route: {
          resource: obsSourceRef,
          subscriptionId: subId,
          sourceId: privateSourceId,
        },
      });
      expect(yield* resolveForPrincipal(obsEventRef)).toEqual({
        status: "allowed",
        route: {
          resource: obsEventRef,
          subscriptionId: subId,
          sourceId: privateSourceId,
        },
      });
      expect(
        yield* resolveForPrincipal({ ...obsEventRef, sourceRevision: Revision.make(1) }),
      ).toEqual({
        status: "allowed",
        route: {
          resource: obsEventRef,
          subscriptionId: subId,
          sourceId: privateSourceId,
          revision: Revision.make(1),
        },
      });
      expect(
        yield* resolveForPrincipal({ ...obsEventRef, sourceRevision: Revision.make(2) }),
      ).toEqual({ status: "denied", reason: "not_found" });
      expect(
        yield* resolveForCaller({ ...obsEventRef, sourceRevision: Revision.make(1) }, mainCaller),
      ).toEqual({ status: "denied", reason: "source_scope_denied" });
      expect(yield* resolveForCaller(obsSubRef, mainCaller)).toEqual({
        status: "denied",
        reason: "source_scope_denied",
      });
      expect(yield* resolveForCaller(obsEventRef, mainCaller)).toEqual({
        status: "denied",
        reason: "source_scope_denied",
      });
      expect(yield* resolveForCaller(obsEventRef, workerCaller)).toEqual({
        status: "allowed",
        route: {
          resource: obsEventRef,
          subscriptionId: subId,
          sourceId: privateSourceId,
          projectId: null,
        },
      });
      expect(yield* resolveForCaller(obsEventRef, otherCaller)).toEqual({
        status: "denied",
        reason: "source_scope_denied",
      });

      const subDisclosureId = SourceDisclosureId.make("disc:dl-sub");
      yield* sql`
        INSERT INTO exodus_command_receipts (
          request_id, receipt_id, command, request_digest, payload_hash,
          outcome_json, attempt_id, native_commands_json, created_at
        ) VALUES (
          'req-dl-sub-grant', 'rec-dl-sub-grant', 'disclosure.grant', 'd3', 'p3',
          '{"kind":"success","value":{}}', NULL, '[]', ${now}
        )
      `;
      yield* sql.withTransaction(
        createSourceDisclosureInTx({
          disclosureId: subDisclosureId,
          targetBotId: botId,
          subscriptionId: subId,
          commandRequestId: RequestId.make("req-dl-sub-grant"),
        }),
      );
      expect(yield* resolveForCaller(obsSubRef, mainCaller)).toEqual({
        status: "allowed",
        route: { resource: obsSubRef, subscriptionId: subId },
      });
      expect(yield* resolveForCaller(obsSubRef, roomCaller)).toEqual({
        status: "denied",
        reason: "source_scope_denied",
      });
      yield* sql`
        UPDATE exodus_source_disclosure_grants SET revoked_at = ${now}, revision = 2
        WHERE disclosure_id = ${subDisclosureId}
      `;

      expect(yield* resolveForCaller(workRef, mainCaller)).toEqual({
        status: "allowed",
        route: { resource: workRef, workItemId, botId, projectId: null },
      });
      expect(yield* resolveForPrincipal(workRef)).toEqual({
        status: "allowed",
        route: { resource: workRef, workItemId, botId, projectId: null },
      });
      expect(yield* resolveForCaller(workRef, otherCaller)).toEqual({
        status: "denied",
        reason: "source_scope_denied",
      });
      expect(yield* resolveForPrincipal({ kind: "background-work", filter: {} })).toEqual({
        status: "denied",
        reason: "unsupported_resource_kind",
      });

      yield* sql.withTransaction(
        revokeSourceDisclosureInTx({
          disclosureId,
          commandRequestId: RequestId.make("req-dl-revoke"),
        }),
      );
      expect(yield* resolveForCaller(workRef, mainCaller)).toEqual({
        status: "denied",
        reason: "source_scope_denied",
      });
      expect(yield* resolveForCaller(obsEventRef, workerCaller)).toEqual({
        status: "denied",
        reason: "source_scope_denied",
      });

      yield* sql`UPDATE exodus_source_refs SET deleted_at = ${now} WHERE source_id = ${privateSourceId}`;
      expect(yield* resolveForPrincipal(obsSourceRef)).toEqual({
        status: "denied",
        reason: "not_found",
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "authorizes artifact RichViews, work_artifacts, workflows, and rejects client-local kinds",
  () =>
    Effect.gen(function* () {
      yield* seedRoom();
      const sql = yield* SqlClient.SqlClient;
      const richContent = yield* RichContentService;

      const viewId = RichViewId.make("view:artifact-1");
      yield* richContent.createView({
        viewId,
        author: { kind: "system", originBindingId: mainCaller.bindingId },
        conversationId: mainCaller.conversationId,
        projectId: projectA,
        title: "Artifact RichView",
        nodes: [
          [
            "metric",
            {
              id: RichComponentId.make("metric-1"),
              label: "Latency",
              value: 12,
              unit: "ms",
            },
          ],
        ],
      });

      const viewArtifactRef: ResourceRef = {
        kind: "artifact",
        artifactId: "art-view-1",
        viewId,
      };
      expect(yield* resolveForPrincipal(viewArtifactRef)).toEqual({
        status: "allowed",
        route: {
          resource: viewArtifactRef,
          viewId,
          conversationId: mainCaller.conversationId,
          projectId: projectA,
        },
      });
      expect(yield* resolveForCaller(viewArtifactRef, mainCaller)).toEqual({
        status: "allowed",
        route: {
          resource: viewArtifactRef,
          viewId,
          conversationId: mainCaller.conversationId,
          projectId: projectA,
        },
      });
      expect(yield* resolveForCaller(viewArtifactRef, otherCaller)).toEqual({
        status: "denied",
        reason: "cross_conversation_denied",
      });

      yield* richContent.invalidateView(viewId);
      expect(yield* resolveForPrincipal(viewArtifactRef)).toEqual({
        status: "denied",
        reason: "source_scope_denied",
      });

      const workArtSourceId = SourceId.make("src:work-artifact-1");
      yield* insertSource({
        sourceId: workArtSourceId,
        ownerKind: "bot_private",
        ownerId: botId,
        nativeKind: "work_artifact",
        scopeId: "wi:art",
        nativeId: "report.md",
      });
      const sourceArtifactRef: ResourceRef = {
        kind: "artifact",
        artifactId: "report.md",
        sourceId: workArtSourceId,
      };
      expect(
        (yield* resolveForCaller({ ...sourceArtifactRef, revision: Revision.make(1) }, mainCaller))
          .status,
      ).toBe("allowed");
      expect(
        (yield* resolveForPrincipal({ ...sourceArtifactRef, revision: Revision.make(2) })).status,
      ).toBe("denied");
      expect(yield* resolveForCaller(sourceArtifactRef, mainCaller)).toEqual({
        status: "allowed",
        route: {
          resource: sourceArtifactRef,
          sourceId: workArtSourceId,
          botId,
          projectId: projectA,
        },
      });
      expect(yield* resolveForCaller(sourceArtifactRef, otherCaller)).toEqual({
        status: "denied",
        reason: "source_scope_denied",
      });
      expect(
        yield* resolveForPrincipal({ kind: "artifact", artifactId: "missing-artifact" }),
      ).toEqual({
        status: "denied",
        reason: "not_found",
      });

      yield* sql`
      INSERT INTO workflow_runs (
        run_id, workflow, version, engine_tag, idempotency_key, title, status, started_at, updated_at
      ) VALUES (
        'wf:run-1', 'nightly-audit', 1, 'nightly-audit@1', 'k-wf-1', 'Nightly', 'running', ${now}, ${now}
      )
    `;
      const workflowRef: ResourceRef = {
        kind: "workflow",
        runId: "wf:run-1",
        workflow: "nightly-audit",
      };
      expect(yield* resolveForPrincipal(workflowRef)).toEqual({
        status: "allowed",
        route: { resource: workflowRef },
      });
      expect(yield* resolveForCaller(workflowRef, otherCaller)).toEqual({
        status: "denied",
        reason: "source_scope_denied",
      });
      expect(
        yield* resolveForPrincipal({
          kind: "workflow",
          runId: "wf:run-1",
          workflow: "wrong-name",
        }),
      ).toEqual({
        status: "denied",
        reason: "not_found",
      });

      const clientLocalRefs: ReadonlyArray<ResourceRef> = [
        { kind: "contacts" },
        { kind: "attention" },
        { kind: "activity-feed", filter: { botId } },
        { kind: "terminal", terminalId: "term-1" },
        { kind: "preview", sessionId: "tab-1" },
        { kind: "pr", projectId: ProjectId.make("proj-1"), repository: "acme/exodus", number: 1 },
        {
          kind: "issue",
          projectId: ProjectId.make("proj-1"),
          tracker: decodeIssueTrackerKind("linear"),
          scope: "ENG",
          key: "ENG-1",
        },
        { kind: "device", hostId: "local", deviceId: "sim-1" },
      ];
      const unverified = {
        kind: "verified_human",
      } as unknown as HumanPrincipal.VerifiedHumanPrincipal;
      for (const ref of clientLocalRefs) {
        expect(yield* resolveForPrincipal(ref)).toEqual({
          status: "denied",
          reason: "unsupported_resource_kind",
        });
        expect(yield* resolveForPrincipal(ref, unverified)).toEqual({
          status: "denied",
          reason: "source_scope_denied",
        });
      }
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "reads the original cold and hot observation by authorized exact tuple, without exposing private title or payload",
  () =>
    Effect.gen(function* () {
      const query = yield* ObservationQuery;
      const resolver = yield* MilestoneDeepLink.MilestoneDeepLink;
      const sub = yield* createSubscriptionInTx({
        subscriptionId: ObservationSubscriptionId.make("cold-durable-source"),
        sourceKind: "webhook",
        targetKey: "fixture-only",
        credentialScopeKey: "test",
        filterDigest: "all",
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
        exclusiveBotId: null,
        status: "active",
        schedule: null,
        nextDueAt: null,
        createdAt: now,
        updatedAt: now,
      });
      const append = Effect.fn("Test.observationFocus.append")(function* (
        index: number,
        notified: boolean,
      ) {
        const at = DateTime.formatIso(
          DateTime.makeUnsafe(DateTime.makeUnsafe(now).epochMilliseconds + index),
        );
        const cursor = yield* readCursorInTx(sub.subscriptionId);
        const { event } = yield* recordObservationFactInTx({
          subscriptionId: sub.subscriptionId,
          expectedSubscriptionVersion: sub.version,
          dedupeKey: `event-${index}`,
          occurredAt: at,
          receivedAt: at,
          relayReceivedAt: null,
          summaryTitle: `Private title ${index}`,
          payload: { body: "not returned" },
          createdAt: at,
          cursor: {
            expectedVersion: cursor?.version ?? null,
            cursorValue: String(index),
            coverageMode: "latest_snapshot",
            coveredFromAt: at,
            coveredThroughAt: at,
            gapReason: null,
            lastSyncAt: at,
          },
          notificationView: notified,
        });
        return event;
      });
      const cold = yield* append(0, true);
      yield* Effect.forEach(
        Array.from({ length: 129 }, (_, index) => index + 1),
        (index) => append(index, false),
        { discard: true },
      );
      const hot = yield* append(130, true);
      const snapshot = yield* query.snapshot();
      expect(snapshot.events).toHaveLength(128);
      expect(snapshot.events.some(({ eventId }) => eventId === cold.eventId)).toBe(false);
      expect(snapshot.deliveries.flatMap(({ eventIds }) => eventIds)).toEqual(
        expect.arrayContaining([cold.eventId, hot.eventId]),
      );
      let after: string | null = null;
      for (let pageIndex = 1; pageIndex <= 7; pageIndex++) {
        const page: ObservationHistoryQueryPage = yield* query.queryHistory({
          kind: "events",
          subscriptionId: sub.subscriptionId,
          limit: 20,
          after,
        });
        expect(page.kind).toBe("events");
        expect(page.items.some((item) => "eventId" in item && item.eventId === cold.eventId)).toBe(
          pageIndex === 7,
        );
        after = page.nextCursor;
      }
      const refFor = (event: typeof cold) => ({
        kind: "observation" as const,
        subscriptionId: sub.subscriptionId,
        eventId: event.eventId,
        sourceId: event.sourceRef.sourceId,
        sourceRevision: event.sourceRef.revision,
      });
      for (const event of [cold, hot]) {
        const target = refFor(event);
        const { sourceRevision, ...resource } = target;
        const principal = verifiedPrincipal();
        expect(yield* resolver.resolveForPrincipal(target, principal, true)).toEqual({
          status: "allowed",
          route: {
            resource,
            subscriptionId: sub.subscriptionId,
            sourceId: target.sourceId,
            revision: sourceRevision,
            observationEvent: {
              eventId: event.eventId,
              subscriptionVersion: sub.version,
              occurredAt: event.occurredAt,
              summaryTitle: "Private observation event",
            },
          },
        });
        expect(yield* resolver.resolveForPrincipal(target, principal)).toEqual({
          status: "allowed",
          route: {
            resource,
            subscriptionId: sub.subscriptionId,
            sourceId: target.sourceId,
            revision: sourceRevision,
          },
        });
        expect(yield* resolver.resolveForPrincipal(resource, principal, true)).toEqual({
          status: "denied",
          reason: "not_found",
        });
        expect(
          yield* resolver.resolveForPrincipal(
            { ...target, sourceRevision: Revision.make(2) },
            principal,
            true,
          ),
        ).toEqual({
          status: "denied",
          reason: "not_found",
        });
        expect(
          yield* resolver.resolveForPrincipal(
            target,
            {
              sessionId: "no-read-scope",
              subject: "fixture",
              scopes: [],
            } as unknown as typeof principal,
            true,
          ),
        ).toEqual({
          status: "denied",
          reason: "source_scope_denied",
        });
      }
      expect(
        yield* resolver.resolveForPrincipal(
          { ...refFor(cold), eventId: hot.eventId },
          verifiedPrincipal(),
          true,
        ),
      ).toEqual({ status: "denied", reason: "not_found" });
      const principal = verifiedPrincipal();
      const target = refFor(cold);
      const denied = { status: "denied", reason: "not_found" };
      expect(
        yield* resolver.resolveForPrincipal(
          { ...target, subscriptionId: ObservationSubscriptionId.make("different") },
          principal,
          true,
        ),
      ).toEqual(denied);
      expect(
        yield* resolver.resolveForPrincipal(
          { ...target, sourceId: hot.sourceRef.sourceId },
          principal,
          true,
        ),
      ).toEqual(denied);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_observation_subscriptions SET status='paused' WHERE subscription_id=${sub.subscriptionId}`;
      expect(yield* resolver.resolveForPrincipal(target, principal, true)).toMatchObject({
        status: "allowed",
        route: { observationEvent: { eventId: cold.eventId } },
      });
      yield* sql`UPDATE exodus_observation_subscriptions SET status='revoked' WHERE subscription_id=${sub.subscriptionId}`;
      expect(yield* resolver.resolveForPrincipal(refFor(cold), verifiedPrincipal(), true)).toEqual({
        status: "denied",
        reason: "not_found",
      });
    }).pipe(Effect.provide(observationQueryLayer.pipe(Layer.provideMerge(testLayer)))),
);
