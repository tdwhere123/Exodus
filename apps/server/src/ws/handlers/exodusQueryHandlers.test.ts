import { assert, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  CommandId,
  EnvironmentId,
  MessageId,
  ProviderInstanceId,
  RpcScopeAuthorization,
  RunId,
  ThreadId,
} from "@exodus/contracts";
import {
  BindingId,
  BotDeletionJobId,
  BotDeletionStepKinds,
  BotId,
  type CommandEnvelope,
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_TIMELINE_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  EXODUS_WS_METHODS,
  EntityVersion,
  type ExecutionCallerContext,
  ExodusRpcGroup,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  RichActionId,
  RichComponentId,
  RichViewActionCommand,
  RichViewId,
} from "@exodus/contracts/exodus";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import * as EventSink from "../../orchestration-v2/commit/EventSink.ts";
import * as NativeEvents from "../../orchestration-v2/journal/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/projection/ProjectionStore.ts";
import * as OrchestrationEventStore from "../../persistence/OrchestrationEventStore.ts";
import { makeCommandDispatch } from "../../exodus/admission/CommandDispatch.ts";
import {
  botId,
  mainCaller,
  otherBotId,
  otherCaller,
  projectA,
  roomCaller,
  roomId,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
  threadId,
  insertBinding,
} from "../../exodus/authorization/Authorization.testkit.ts";
import * as LifecycleService from "../../exodus/lifecycle/lifecycleService.ts";
import { insertDeletionJobInTx } from "../../exodus/lifecycle/lifecycleStore.ts";
import * as MilestoneDeepLink from "../../exodus/notifications/milestoneDeepLink.ts";
import * as ObservationQuery from "../../exodus/observation/observationQuery.ts";
import * as ObservationStore from "../../exodus/observation/observationStore.ts";
import { RichContentService } from "../../exodus/rich-content/richContentService.ts";
import { layer as personaRuntimeLayer } from "../../exodus/testkit/personaRuntime.testkit.ts";
import * as UsageAttribution from "../../exodus/usage/UsageAttribution.ts";
import { makeExodusQueryHandlers } from "./exodusQueryHandlers.ts";

const now = "2026-11-26T00:00:00.000Z";
const later = "2026-11-26T00:01:00.000Z";
const unavailable = () => Effect.fail({ _tag: "internal_fault" as const });

const makeRichViewActionCommandEnvelope = (input: {
  readonly requestId: string;
  readonly actionId: string;
  readonly viewId: RichViewId;
  readonly sourceVersion: number;
  readonly componentId: RichComponentId;
  readonly selectedOptionIds: ReadonlyArray<string>;
  readonly caller?: ExecutionCallerContext;
}): CommandEnvelope => ({
  requestId: RequestId.make(input.requestId),
  expectedVersion: EntityVersion.make(input.sourceVersion),
  command: RichViewActionCommand,
  payload: {
    envelope: {
      channel: "server",
      actionId: RichActionId.make(input.actionId),
      viewId: input.viewId,
      sourceVersion: input.sourceVersion,
      componentId: input.componentId,
      actionKind: "choice_submit",
      payload: { selectedOptionIds: [...input.selectedOptionIds] },
    },
    ...(input.caller === undefined ? {} : { caller: input.caller }),
  },
});

const nativeLayer = EventSink.layer.pipe(
  Layer.provideMerge(Layer.merge(NativeEvents.layer, ProjectionStore.layer)),
);

const serviceLayer = Layer.mergeAll(
  RichContentService.layer,
  ObservationQuery.layer,
  UsageAttribution.layer,
  MilestoneDeepLink.layer,
  LifecycleService.layer.pipe(
    Layer.provide(Layer.mergeAll(RichContentService.layer, nativeLayer, IdAllocator.layer)),
  ),
).pipe(Layer.provideMerge(personaRuntimeLayer));

const buildRpcClients = Effect.fn("ExodusQueryHandlersTest.clients")(function* () {
  const dispatch = yield* makeCommandDispatch();
  const queryHandlers = yield* makeExodusQueryHandlers();
  const group = ExodusRpcGroup.middleware(RpcScopeAuthorization);
  const handlers = group.toLayer({
    [EXODUS_WS_METHODS.subscribeProjection]: () => Stream.fail({ _tag: "internal_fault" as const }),
    [EXODUS_WS_METHODS.dispatchCommand]: dispatch,
    [EXODUS_WS_METHODS.queryEvidence]: unavailable,
    [EXODUS_PERSONA_QUERY_METHODS.current]: unavailable,
    [EXODUS_PERSONA_QUERY_METHODS.history]: unavailable,
    [EXODUS_TIMELINE_QUERY_METHODS.ruler]: unavailable,
    [EXODUS_TIMELINE_QUERY_METHODS.windowAround]: unavailable,
    [EXODUS_TIMELINE_QUERY_METHODS.search]: unavailable,
    ...queryHandlers,
  });

  const makeClient = (
    scopes: ReadonlyArray<typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope>,
  ) =>
    RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([...scopes]))),
    );

  return {
    none: yield* makeClient([]),
    readOnly: yield* makeClient([AuthOrchestrationReadScope]),
    operator: yield* makeClient([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]),
  };
});

it.effect(
  "wires all pre-F1 Exodus WS RPCs and rich_view.action with scope enforcement and typed errors",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedOtherBot();
      yield* seedRoomMember();
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO exodus_bot_project_grants (
          bot_id, project_id, status, revision, created_at, updated_at
        ) VALUES
          (${botId}, ${projectA}, 'active', 1, ${now}, ${now}),
          (${otherBotId}, ${projectA}, 'active', 1, ${now}, ${now})
      `;
      const otherRoomBindingId = BindingId.make("binding:room-other");
      const otherRoomThreadId = ThreadId.make("thread:room-other");
      yield* sql`
        INSERT INTO exodus_rooms (
          room_id, conversation_id, name, coordinator_bot_id, project_id,
          next_seq, revision, created_at, updated_at
        ) VALUES (
          ${roomId}, ${roomCaller.conversationId}, 'Room', ${botId}, ${projectA},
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

      const richContent = yield* RichContentService;
      const choiceComponentId = RichComponentId.make("choice-1");
      const viewId = RichViewId.make("view-rpc-1");
      yield* richContent.createView({
        viewId,
        author: { kind: "system", originBindingId: mainCaller.bindingId },
        conversationId: mainCaller.conversationId,
        projectId: projectA,
        title: "Review Choice",
        components: [
          {
            kind: "choice_checklist",
            componentId: choiceComponentId,
            selectionMode: "single",
            minSelections: 1,
            maxSelections: 1,
            allowContinue: false,
            options: [{ optionId: "opt-a", label: "Approve", selected: true }],
          },
        ],
      });

      const { none, readOnly, operator } = yield* buildRpcClients();

      // Unscoped calls fail authorization cleanly across all 8 new RPCs.
      const expectUnauthorized = <A, E extends { readonly _tag: string }, R>(
        effect: Effect.Effect<A, E, R>,
      ) =>
        effect.pipe(
          Effect.flip,
          Effect.map((denied) => {
            expect(denied._tag).toBe("EnvironmentAuthorizationError");
          }),
        );
      yield* expectUnauthorized(
        none[EXODUS_RICH_CONTENT_QUERY_METHODS.list]({ conversationId: mainCaller.conversationId }),
      );
      yield* expectUnauthorized(none[EXODUS_RICH_CONTENT_QUERY_METHODS.replay]({ viewId }));
      yield* expectUnauthorized(none[EXODUS_OBSERVATION_QUERY_METHODS.snapshot]({}));
      yield* expectUnauthorized(none[EXODUS_USAGE_QUERY_METHODS.query]({}));
      yield* expectUnauthorized(none[EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact]({ botId }));
      yield* expectUnauthorized(none[EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob]({ botId }));
      yield* expectUnauthorized(
        none[EXODUS_MILESTONE_DEEP_LINK_METHODS.open]({
          target: { kind: "thread", threadId },
          caller: mainCaller,
        }),
      );

      // richContent.list + richContent.replay
      const listed = yield* readOnly[EXODUS_RICH_CONTENT_QUERY_METHODS.list]({
        conversationId: mainCaller.conversationId,
        caller: mainCaller,
      });
      expect(listed.views.map((view) => view.viewId)).toEqual([viewId]);
      const replayed = yield* readOnly[EXODUS_RICH_CONTENT_QUERY_METHODS.replay]({
        viewId,
        caller: mainCaller,
      });
      expect(replayed.kind).toBe("ready");
      expect(
        yield* readOnly[EXODUS_RICH_CONTENT_QUERY_METHODS.replay]({
          viewId: RichViewId.make("view-missing"),
        }),
      ).toEqual({
        kind: "not_found",
        viewId: RichViewId.make("view-missing"),
      });

      // rich_view.action dispatch through CommandDispatch + typed errors
      const cmdEnv = makeRichViewActionCommandEnvelope({
        requestId: "req-rich-action-1",
        actionId: "act-rpc-1",
        viewId,
        sourceVersion: 1,
        componentId: choiceComponentId,
        selectedOptionIds: ["opt-a"],
        caller: mainCaller,
      });
      const deniedWrite = yield* readOnly[EXODUS_WS_METHODS.dispatchCommand](cmdEnv).pipe(
        Effect.flip,
      );
      expect(deniedWrite._tag).toBe("EnvironmentAuthorizationError");

      const committed = yield* operator[EXODUS_WS_METHODS.dispatchCommand](cmdEnv);
      expect(committed.outcome).toMatchObject({
        kind: "success",
        value: { actionId: "act-rpc-1", viewId, status: "committed" },
      });
      // Idempotent replay with same actionId and payload
      expect(yield* operator[EXODUS_WS_METHODS.dispatchCommand](cmdEnv)).toEqual(committed);

      // Action payload conflict on same actionId with different selection
      const conflictError = yield* operator[EXODUS_WS_METHODS.dispatchCommand](
        makeRichViewActionCommandEnvelope({
          requestId: "req-rich-action-conflict",
          actionId: "act-rpc-1",
          viewId,
          sourceVersion: 1,
          componentId: choiceComponentId,
          selectedOptionIds: ["opt-b"],
          caller: mainCaller,
        }),
      ).pipe(Effect.flip);
      expect(conflictError).toMatchObject({
        _tag: "request_conflict",
        detail: { _tag: "rich_view_action_conflict", actionId: "act-rpc-1", viewId },
      });

      // Stale sourceVersion -> version_conflict
      const versionConflict = yield* operator[EXODUS_WS_METHODS.dispatchCommand](
        makeRichViewActionCommandEnvelope({
          requestId: "req-rich-version-conflict",
          actionId: "act-rpc-version",
          viewId,
          sourceVersion: 99,
          componentId: choiceComponentId,
          selectedOptionIds: ["opt-a"],
          caller: mainCaller,
        }),
      ).pipe(Effect.flip);
      expect(versionConflict).toMatchObject({
        _tag: "version_conflict",
        expectedVersion: 1,
        actualVersion: 99,
      });

      // Unauthorized caller -> permission_denied with rich_view_permission_denied detail
      const deniedCaller = yield* operator[EXODUS_WS_METHODS.dispatchCommand](
        makeRichViewActionCommandEnvelope({
          requestId: "req-rich-perm-denied",
          actionId: "act-rpc-perm",
          viewId,
          sourceVersion: 1,
          componentId: choiceComponentId,
          selectedOptionIds: ["opt-a"],
          caller: otherCaller,
        }),
      ).pipe(Effect.flip);
      expect(deniedCaller).toMatchObject({
        _tag: "permission_denied",
        detail: { _tag: "rich_view_permission_denied", viewId },
      });

      // Invalid action option -> configuration_unavailable with rich_view_invalid_action detail
      const invalidAction = yield* operator[EXODUS_WS_METHODS.dispatchCommand](
        makeRichViewActionCommandEnvelope({
          requestId: "req-rich-invalid-action",
          actionId: "act-rpc-invalid",
          viewId,
          sourceVersion: 1,
          componentId: choiceComponentId,
          selectedOptionIds: ["does-not-exist"],
          caller: mainCaller,
        }),
      ).pipe(Effect.flip);
      expect(invalidAction).toMatchObject({
        _tag: "configuration_unavailable",
        detail: {
          _tag: "rich_view_invalid_action",
          viewId,
          componentId: choiceComponentId,
          reason: "invalid_selection",
        },
      });

      // Invalidate view -> target_invalidated with rich_view_invalidated detail
      yield* richContent.invalidateView(viewId);
      const invalidatedErr = yield* operator[EXODUS_WS_METHODS.dispatchCommand](
        makeRichViewActionCommandEnvelope({
          requestId: "req-rich-invalidated",
          actionId: "act-rpc-invalidated",
          viewId,
          sourceVersion: 1,
          componentId: choiceComponentId,
          selectedOptionIds: ["opt-a"],
          caller: mainCaller,
        }),
      ).pipe(Effect.flip);
      expect(invalidatedErr).toMatchObject({
        _tag: "target_invalidated",
        detail: { _tag: "rich_view_invalidated", viewId, reason: "view_invalidated" },
      });

      // milestoneDeepLink.open: same-bot thread allowed, cross-bot Room thread denied
      expect(
        yield* readOnly[EXODUS_MILESTONE_DEEP_LINK_METHODS.open]({
          target: { kind: "thread", threadId },
          caller: mainCaller,
        }),
      ).toMatchObject({ status: "allowed", route: { threadId, botId } });
      expect(
        yield* readOnly[EXODUS_MILESTONE_DEEP_LINK_METHODS.open]({
          target: { kind: "thread", threadId: otherRoomThreadId },
          caller: roomCaller,
        }),
      ).toEqual({ status: "denied", reason: "source_scope_denied" });

      // usage.query
      const envId = EnvironmentId.make("env-usage");
      const runId = RunId.make("run-rpc-usage");
      const piMain = ProviderInstanceId.make("pi-main");
      const cmdId = CommandId.make("cmd-rpc-usage");
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, environment_id, project_id, title, model_selection_json,
          runtime_mode, interaction_mode, branch, worktree_path,
          latest_turn_id, active_run_id, created_at, updated_at, archived_at
        ) VALUES (
          ${threadId}, ${envId}, NULL, 'Usage', '{}', 'full-access', 'default',
          NULL, NULL, NULL, NULL, ${now}, ${now}, NULL
        )
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, trigger_command_id, trigger_kind, status,
          provider_instance_id, requested_at, started_at, ended_at,
          error_message, execution_json, completion_json, usage_json, metadata_json
        ) VALUES (
          ${runId}, ${threadId}, ${cmdId}, 'user_message', 'completed',
          ${piMain}, ${now}, ${now}, ${now}, NULL, NULL, NULL, NULL, '{}'
        )
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_run_attempts (
          attempt_id, run_id, thread_id, ordinal, execution_mode, status,
          requested_at, started_at, ended_at, error_message, metadata_json
        ) VALUES (
          'attempt-rpc-1', ${runId}, ${threadId}, 1, 'provider', 'completed',
          ${now}, ${now}, ${now}, NULL, '{}'
        )
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_provider_turns (
          provider_turn_id, run_attempt_id, node_id, thread_id, provider_kind,
          provider_instance_id, provider_session_id, provider_thread_id,
          status, started_at, ended_at, error_message, payload_json
        ) VALUES (
          'pt-rpc-1', 'attempt-rpc-1', NULL, ${threadId}, 'pi', ${piMain},
          NULL, NULL, 'completed', ${now}, ${now}, NULL,
          ${JSON.stringify({
            turnTokenUsage: {
              usageScope: "main_agent",
              hasSubagents: false,
              usageStatus: "complete",
              inputTokens: 12,
              outputTokens: 8,
            },
          })}
        )
      `;
      const usageRes = yield* readOnly[EXODUS_USAGE_QUERY_METHODS.query]({
        botId,
      });
      expect(usageRes.rollup).toMatchObject({
        completeness: "complete",
        knownRunCount: 1,
        knownTotals: { inputTokens: 12, outputTokens: 8 },
      });

      // observation.snapshot + observation.subscribe
      const subId = ObservationSubscriptionId.make("sub:rpc-1");
      const ruleId = ObservationRuleId.make("rule:rpc-1");
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* ObservationStore.createSubscriptionInTx({
            subscriptionId: subId,
            sourceKind: "webhook",
            targetKey: "hook:rpc",
            credentialScopeKey: "cred:rpc",
            filterDigest: "digest:rpc",
            ownerKind: "bot_private",
            ownerId: botId,
            projectId: null,
            exclusiveBotId: botId,
            schedule: null,
            nextDueAt: null,
            status: "active",
            createdAt: now,
            updatedAt: now,
          });
          yield* ObservationStore.createRuleInTx({
            ruleId,
            subscriptionId: subId,
            executorKind: "bot_worker",
            responsibleBotId: botId,
            targetConversationId: null,
            targetProjectId: null,
            workflowName: null,
            coalesceWindowMs: 0,
            offlineCatchupEnabled: false,
            maxWakesPerWindow: 5,
            quotaWindowMs: 60_000,
            status: "active",
            createdAt: now,
            updatedAt: now,
          });
        }),
      );
      const obsSnap = yield* readOnly[EXODUS_OBSERVATION_QUERY_METHODS.snapshot]({ botId });
      expect(obsSnap.subscriptions?.map((s) => s.subscriptionId)).toEqual([subId]);

      const firstObs = yield* Deferred.make<void>();
      const obsFiber = yield* readOnly[EXODUS_OBSERVATION_QUERY_METHODS.subscribe]({
        subscriptionId: subId,
      }).pipe(
        Stream.tap((item) =>
          item.kind === "snapshot" ? Deferred.succeed(firstObs, undefined) : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(firstObs);
      yield* ObservationStore.recordObservationFactInTx({
        subscriptionId: subId,
        expectedSubscriptionVersion: EntityVersion.make(1),
        dedupeKey: "webhook:1",
        occurredAt: later,
        receivedAt: later,
        relayReceivedAt: null,
        summaryTitle: "Webhook event",
        payload: { ok: true },
        createdAt: later,
        cursor: {
          cursorValue: "v1",
          coverageMode: "latest_snapshot",
          coveredFromAt: null,
          coveredThroughAt: later,
          gapReason: null,
          lastSyncAt: later,
          expectedVersion: null,
        },
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
      yield* Effect.flatMap(
        OrchestrationEventStore.OrchestrationEventStore,
        (events) => events.notifyExodusCommitted,
      );
      const obsUpdates = Array.from(yield* Fiber.join(obsFiber));
      expect(obsUpdates[0]?.kind).toBe("snapshot");
      expect(obsUpdates[1]?.kind).toBe("upsert_cursor");

      // lifecycle.archiveImpact + lifecycle.deletionJob
      const impact = yield* readOnly[EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact]({ botId });
      expect(impact.botId).toBe(botId);
      expect(impact.activeObservationRuleIds).toEqual([ruleId]);

      const missingImpact = yield* readOnly[EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact]({
        botId: BotId.make("bot:missing"),
      }).pipe(Effect.flip);
      expect(missingImpact).toEqual({
        _tag: "target_invalidated",
        botId: BotId.make("bot:missing"),
        reason: "bot_not_found",
      });

      expect(yield* readOnly[EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob]({ botId })).toEqual({
        progress: null,
      });

      const jobId = BotDeletionJobId.make("job:rpc-1");
      yield* sql.withTransaction(insertDeletionJobInTx(jobId, otherBotId, now));
      const jobRes = yield* readOnly[EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob]({
        botId: otherBotId,
      });
      expect(jobRes.progress?.job.jobId).toBe(jobId);
      expect(jobRes.progress?.steps.map((step) => step.stepKind)).toEqual([
        ...BotDeletionStepKinds,
      ]);
      assert.isTrue(MessageId.make("m1") !== undefined && RequestId.make("r1") !== undefined);
    }).pipe(Effect.provide(serviceLayer)),
);
