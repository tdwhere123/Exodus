import { assert, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  EventId,
  type HostResourcesSnapshot,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RpcScopeAuthorization,
  RunId,
  ThreadId,
} from "@exodus/contracts";
import {
  AutomationGrantId,
  BindingId,
  BotDeletionJobId,
  BotDeletionStepKinds,
  BotId,
  type CommandEnvelope,
  EXODUS_AUTOMATION_COMMAND_METHODS,
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS,
  EXODUS_TIMELINE_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  EXODUS_WS_METHODS,
  EntityVersion,
  type ExecutionCallerContext,
  ExodusRpcGroup,
  ObservationCursor,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  RichActionId,
  RichComponentId,
  RichViewActionCommand,
  RichViewId,
  SourceDisclosureId,
} from "@exodus/contracts/exodus";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

const decodeObservationCursor = Schema.decodeUnknownSync(ObservationCursor);
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as RpcAuthorization from "../../../src/auth/RpcAuthorization.ts";
import * as EventSink from "../../../src/orchestration-v2/commit/EventSink.ts";
import * as NativeEvents from "../../../src/orchestration-v2/journal/EventStore.ts";
import * as ProjectionStore from "../../../src/orchestration-v2/projection/ProjectionStore.ts";
import * as OrchestrationEventStore from "../../../src/persistence/OrchestrationEventStore.ts";
import { makeCommandDispatch } from "../../../src/exodus/admission/CommandDispatch.ts";
import {
  botId,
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
  threadId,
  insertBinding,
} from "../../exodus/authorization/Authorization.testkit.ts";
import * as LifecycleService from "../../../src/exodus/lifecycle/lifecycleService.ts";
import { insertDeletionJobInTx } from "../../../src/exodus/lifecycle/lifecycleStore.ts";
import * as MilestoneDeepLink from "../../../src/exodus/notifications/milestoneDeepLink.ts";
import { layerAutomationGrants } from "../../../src/exodus/observation/automationGrants.ts";
import * as ObservationQuery from "../../../src/exodus/observation/observationQuery.ts";
import { RichContentService } from "../../../src/exodus/rich-content/richContentService.ts";
import { layer as personaRuntimeLayer } from "../../exodus/testkit/personaRuntime.testkit.ts";
import * as UsageAttribution from "../../../src/exodus/usage/UsageAttribution.ts";
import { createFormalSource } from "../../../src/exodus/sources/sourceStore.ts";
import { PhysicalResourceAdmission } from "../../../src/host/process/resourceAdmission.ts";
import { HostResources, HOST_RESOURCE_MAX_STALENESS_MS } from "../../../src/resourceTelemetry/HostResources.ts";
import {
  VerifiedHostWsSession,
  makeExodusHumanCommandHandlers,
  makeExodusQueryHandlers,
  makePhysicalResourceQueryHandlers,
} from "../../../src/ws/handlers/exodusQueryHandlers.ts";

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

const baseHostResourcesLayer = Layer.succeed(HostResources, {
  read: Effect.succeed<HostResourcesSnapshot>({
    epoch: "host-epoch-base",
    revision: 0,
    sampledAt: 1_000,
    freshness: { status: "fresh", maxStalenessMs: HOST_RESOURCE_MAX_STALENESS_MS },
    measurementScope: {
      containment: "cgroup_and_host",
      cgroupPath: "/sys/fs/cgroup/exodus",
      memoryDomain: "cgroup_clamped_host",
    },
    provenance: {
      cpuUtilization: "cgroup_v2",
      cpuCount: "cgroup_v2",
      availableMemoryBytes: "cgroup_v2",
      totalMemoryBytes: "cgroup_v2",
      cgroupHeadroom: "cgroup_v2",
    },
    cpuUtilization: 0.1,
    cpuCount: 4,
    availableMemoryBytes: 2 * 1024 * 1024 * 1024,
    totalMemoryBytes: 4 * 1024 * 1024 * 1024,
    limitingHeadroomBytes: 2 * 1024 * 1024 * 1024,
    swapFreeBytes: null,
    cpuQuotaPercent: null,
  }),
});

const basePhysicalAdmissionLayer = Layer.effect(
  PhysicalResourceAdmission,
  SubscriptionRef.make<PhysicalResourceAdmission["Service"]["snapshot"]["value"]>({
    epoch: "epoch-res-base",
    revision: 0,
    operations: [],
    notices: [],
    reservedBytes: 0,
    availableBytes: null,
  }).pipe(
    Effect.map((snapshot) =>
      PhysicalResourceAdmission.of({
        snapshot,
        handle: () => Effect.succeed({ status: 200, reason: "ok", epoch: "epoch-res-base" }),
        reconcileStartup: () => Effect.succeed(true),
      }),
    ),
  ),
);

const serviceLayer = Layer.mergeAll(
  RichContentService.layer,
  ObservationQuery.layer,
  UsageAttribution.layer,
  MilestoneDeepLink.layer,
  layerAutomationGrants,
  baseHostResourcesLayer,
  basePhysicalAdmissionLayer,
  LifecycleService.layer.pipe(
    Layer.provide(Layer.mergeAll(RichContentService.layer, nativeLayer, IdAllocator.layer)),
  ),
).pipe(Layer.provideMerge(personaRuntimeLayer));

const buildRpcClients = Effect.fn("ExodusQueryHandlersTest.clients")(function* () {
  const dispatch = yield* makeCommandDispatch();
  const queryHandlers = yield* makeExodusQueryHandlers();
  const commandHandlers = yield* makeExodusHumanCommandHandlers();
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
    ...commandHandlers,
  });

  const makeClient = (
    scopes: ReadonlyArray<typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope>,
    options?: { readonly verifiedSession?: boolean },
  ) =>
    RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          handlers,
          RpcAuthorization.layer([...scopes]),
          ...(options?.verifiedSession === false
            ? []
            : [
                Layer.succeed(VerifiedHostWsSession, {
                  sessionId: AuthSessionId.make("ws-verified-human"),
                  subject: "human-owner",
                  method: "browser-session-cookie",
                  scopes: [...scopes],
                }),
              ]),
        ),
      ),
    );

  return {
    none: yield* makeClient([]),
    unverifiedSession: yield* makeClient([AuthOrchestrationReadScope], { verifiedSession: false }),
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

      const { none, unverifiedSession, readOnly, operator } = yield* buildRpcClients();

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

      // milestoneDeepLink.open derives human principal from verified WS session (ignores forged client caller, allows user_private source, denies without verified session)
      yield* createFormalSource({
        sourceId: privateSourceId,
        revision: Revision.make(1),
        owner: { kind: "user_private" },
        locator: {
          kind: "environment_event",
          subscriptionId: "sub:private",
          eventId: "evt-private-1",
        },
        digest: "digest",
        author: { kind: "system" },
        publicationStatus: "committed",
        createdAt: now,
      });
      expect(
        yield* readOnly[EXODUS_MILESTONE_DEEP_LINK_METHODS.open]({
          target: { kind: "thread", threadId },
          caller: roomCaller,
        }),
      ).toMatchObject({ status: "allowed", route: { threadId, botId } });
      expect(
        yield* readOnly[EXODUS_MILESTONE_DEEP_LINK_METHODS.open]({
          target: { kind: "source", sourceId: privateSourceId },
          caller: roomCaller,
        }),
      ).toMatchObject({ status: "allowed", route: { sourceId: privateSourceId } });
      expect(
        yield* unverifiedSession[EXODUS_MILESTONE_DEEP_LINK_METHODS.open]({
          target: { kind: "thread", threadId },
          caller: mainCaller,
        }),
      ).toEqual({ status: "denied", reason: "source_scope_denied" });
      expect(
        yield* readOnly[EXODUS_MILESTONE_DEEP_LINK_METHODS.open]({
          target: { kind: "thread", threadId: ThreadId.make("thread:missing") },
          caller: mainCaller,
        }),
      ).toEqual({ status: "denied", reason: "not_found" });

      // usage.query
      const runId = RunId.make("run-rpc-usage");
      const piMain = ProviderInstanceId.make("pi-main");
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, provider_instance_id, runtime_mode,
          interaction_mode, created_at, updated_at, payload_json
        ) VALUES (
          ${threadId}, ${projectA}, 'Usage', 'pi', ${piMain}, 'full-access', 'default',
          ${now}, ${now}, '{}'
        )
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, provider_instance_id, status, requested_at, payload_json
        ) VALUES (
          ${runId}, ${threadId}, 1, 'pi', ${piMain}, 'completed', ${now}, '{}'
        )
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_run_attempts (
          attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
          provider_thread_id, status, payload_json, provider_instance_id
        ) VALUES (
          'attempt-rpc-1', ${threadId}, ${runId}, 1, 'attempt-rpc-1', 'pi',
          ${threadId}, 'completed', '{}', ${piMain}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_provider_turns (
          provider_turn_id, thread_id, provider_thread_id, node_id, run_attempt_id,
          ordinal, status, payload_json
        ) VALUES (
          'pt-rpc-1', ${threadId}, ${threadId}, 'attempt-rpc-1', 'attempt-rpc-1',
          1, 'completed',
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
      const ruleAction = {
        schemaVersion: 1 as const,
        executorKind: "bot_worker" as const,
        subject: "Inspect webhook",
        params: {},
        toolIds: [],
        audience: { kind: "bot_private" as const, botId },
      };
      yield* sql`
        INSERT INTO exodus_observation_subscriptions (
          subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
          owner_kind, owner_id, project_id, exclusive_bot_id, schedule_json, next_due_at,
          status, version, created_at, updated_at
        ) VALUES (
          ${subId}, 'webhook', 'hook:rpc', 'cred:rpc', 'digest:rpc', 'bot_private', ${botId},
          NULL, ${botId}, NULL, NULL, 'active', 1, ${now}, ${now}
        )
      `;
      yield* sql`
        INSERT INTO exodus_observation_rules (
          rule_id, subscription_id, executor_kind, responsible_bot_id, target_project_id,
          workflow_name, creator_kind, grant_id, grant_revision, action_json, pending_proposal_json,
          resume_after_sequence, coalesce_window_ms, offline_catchup_enabled, max_wakes_per_window,
          quota_window_ms, status, version, created_at, updated_at
        ) VALUES (
          ${ruleId}, ${subId}, 'bot_worker', ${botId}, NULL, NULL, 'user', NULL, NULL,
          ${JSON.stringify(ruleAction)}, NULL, NULL, 0, 0, 5, 60_000, 'active', 1, ${now}, ${now}
        )
      `;
      const obsSnap = yield* readOnly[EXODUS_OBSERVATION_QUERY_METHODS.snapshot]({ botId });
      expect(obsSnap.subscriptions?.map((s) => s.subscriptionId)).toEqual([subId]);

      const syncedObs = yield* Deferred.make<void>();
      const obsFiber = yield* readOnly[EXODUS_OBSERVATION_QUERY_METHODS.subscribe]({
        subscriptionId: subId,
      }).pipe(
        Stream.tap((item) =>
          item.kind === "synchronized" ? Deferred.succeed(syncedObs, undefined) : Effect.void,
        ),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(syncedObs);
      const nextCursor = decodeObservationCursor({
        subscriptionId: subId,
        cursorValue: "v1",
        coverageMode: "latest_snapshot",
        coveredFromAt: null,
        coveredThroughAt: later,
        gapReason: null,
        lastSyncAt: later,
        version: 1,
      });
      yield* sql.withTransaction(
        ObservationQuery.appendObservationEventsInTx(sql, [
          {
            eventId: EventId.make("obs-rpc-evt-1"),
            requestId: RequestId.make("req-obs-rpc-1"),
            occurredAt: later,
            change: { kind: "upsert", entity: { entity: "cursor", value: nextCursor } },
          },
        ]),
      );
      yield* Effect.flatMap(
        OrchestrationEventStore.OrchestrationEventStore,
        (events) => events.notifyExodusCommitted,
      );
      const obsUpdates = Array.from(yield* Fiber.join(obsFiber));
      expect(obsUpdates[0]?.kind).toBe("snapshot");
      expect(obsUpdates[1]?.kind).toBe("synchronized");
      expect(obsUpdates[2]?.kind).toBe("delta");
      if (obsUpdates[2]?.kind === "delta") {
        expect(obsUpdates[2].delta.change).toMatchObject({
          kind: "upsert",
          entity: { entity: "cursor", value: nextCursor },
        });
      }

      const obsSummary = yield* readOnly[EXODUS_OBSERVATION_QUERY_METHODS.summary]({ botId });
      expect(obsSummary.rulesActive).toBe(1);
      const obsHistory = yield* readOnly[EXODUS_OBSERVATION_QUERY_METHODS.history]({
        kind: "events",
        subscriptionId: subId,
      });
      expect(obsHistory.kind).toBe("events");

      const physSnap = yield* readOnly[EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.snapshot]({});
      expect(physSnap.epoch).toBe("epoch-res-base");

      // Human principal replay & list works on user_private views without forged caller; unverified sessions fail closed.
      const privateViewId = RichViewId.make("view-rpc-private");
      yield* richContent.createView({
        viewId: privateViewId,
        author: { kind: "system", originBindingId: mainCaller.bindingId },
        conversationId: mainCaller.conversationId,
        projectId: null,
        title: "Private Review",
        components: [
          {
            kind: "choice_checklist",
            componentId: RichComponentId.make("choice-priv"),
            selectionMode: "single",
            minSelections: 1,
            maxSelections: 1,
            allowContinue: false,
            options: [{ optionId: "opt-p", label: "Confirm", selected: false }],
            sourceRef: { sourceId: privateSourceId, revision: Revision.make(1) },
          },
        ],
      });
      expect(
        (yield* readOnly[EXODUS_RICH_CONTENT_QUERY_METHODS.replay]({ viewId: privateViewId }))
          .kind,
      ).toBe("ready");
      expect(
        (
          yield* unverifiedSession[EXODUS_RICH_CONTENT_QUERY_METHODS.replay]({
            viewId: privateViewId,
          })
        ).kind,
      ).toBe("unavailable");

      // Disclosure and Automation human commands enforce operate scope + persist live grants.
      const disclosureId = SourceDisclosureId.make("disc:rpc-1");
      yield* expectUnauthorized(
        readOnly[EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS.grant]({
          requestId: RequestId.make("req-disc-denied"),
          disclosureId,
          targetBotId: botId,
          sourceId: privateSourceId,
          sourceRevision: Revision.make(1),
        }),
      );
      const grantedDisclosure = yield* operator[EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS.grant]({
        requestId: RequestId.make("req-disc-grant"),
        disclosureId,
        targetBotId: botId,
        sourceId: privateSourceId,
        sourceRevision: Revision.make(1),
      });
      expect(grantedDisclosure.outcome).toMatchObject({
        kind: "success",
        value: { disclosureId, revision: 1 },
      });
      const revokedDisclosure = yield* operator[EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS.revoke]({
        requestId: RequestId.make("req-disc-revoke"),
        disclosureId,
        expectedRevision: Revision.make(1),
      });
      expect(revokedDisclosure.outcome).toMatchObject({
        kind: "success",
        value: { disclosureId, revision: 2 },
      });

      const grantId = AutomationGrantId.make("grant:rpc-1");
      const putGrant = yield* operator[EXODUS_AUTOMATION_COMMAND_METHODS.putGrant]({
        requestId: RequestId.make("req-grant-put"),
        expectedVersion: null,
        grantId,
        botId,
        projectId: ProjectId.make(projectA),
        ceiling: {
          schemaVersion: 1,
          sourceSelectors: [{ ownerKind: "project", projectId: ProjectId.make(projectA) }],
          triggers: ["webhook"],
          allowedActions: [
            {
              schemaVersion: 1,
              executorKind: "bot_worker",
              toolIds: [],
              audience: { kind: "bot_private", botId },
            },
          ],
          allowedToolIds: [],
          runtimeCeiling: { maxRuntimeMode: "approval-required" },
          allowedAudiences: [{ kind: "bot_private", botId }],
          minIntervalMs: 0,
          quotaWindowMs: 60_000,
          maxRunsPerWindow: 2,
          maxCostUnitsPerWindow: null,
          maxConcurrency: 1,
          maxDepth: 0,
          maxFanOut: 1,
          allowWebhook: true,
          allowOfflineCatchup: false,
        },
      });
      expect(putGrant.outcome).toMatchObject({ kind: "success", value: { grantId, revision: 1 } });
      const revokedGrant = yield* operator[EXODUS_AUTOMATION_COMMAND_METHODS.revokeGrant]({
        requestId: RequestId.make("req-grant-revoke"),
        expectedVersion: Revision.make(1),
        grantId,
        botId,
        projectId: ProjectId.make(projectA),
      });
      expect(revokedGrant.outcome).toMatchObject({
        kind: "success",
        value: { grantId, revision: 2 },
      });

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

it.effect(
  "projects PhysicalResourceAdmission operations, waits, and bounded notices cleanly",
  () =>
    Effect.gen(function* () {
      const admissionRef = yield* SubscriptionRef.make<
        PhysicalResourceAdmission["Service"]["snapshot"]["value"]
      >({
        epoch: "epoch-res-1",
        revision: 3,
        operations: [
          {
            operationId: "op-wait-1",
            runId: "run-wait-1",
            phase: "waiting" as const,
            requestedBytes: 1024 * 1024 * 1024,
            containment: "unknown" as const,
            waitReason: "pressure" as const,
            queuePosition: 1,
          },
          {
            operationId: "op-run-2",
            runId: "run-run-2",
            phase: "running" as const,
            requestedBytes: 512 * 1024 * 1024,
            containment: "verified" as const,
            waitReason: null,
            queuePosition: null,
          },
        ],
        notices: [
          {
            sequence: 1,
            runId: "run-wait-1",
            operationId: "op-wait-1",
            phase: "waiting" as const,
            reason: "wait_entry",
          },
          {
            sequence: 2,
            runId: "run-run-2",
            operationId: "op-run-2",
            phase: "running" as const,
            reason: "pressure",
          },
        ],
        reservedBytes: 512 * 1024 * 1024,
        availableBytes: 2 * 1024 * 1024 * 1024,
      });

      const hostLayer = Layer.succeed(HostResources, {
        read: Effect.succeed<HostResourcesSnapshot>({
          epoch: "host-epoch-1",
          revision: 1,
          sampledAt: 1_000,
          freshness: { status: "fresh", maxStalenessMs: HOST_RESOURCE_MAX_STALENESS_MS },
          measurementScope: {
            containment: "cgroup_and_host",
            cgroupPath: "/sys/fs/cgroup/exodus",
            memoryDomain: "cgroup_clamped_host",
          },
          provenance: {
            cpuUtilization: "cgroup_v2",
            cpuCount: "cgroup_v2",
            availableMemoryBytes: "cgroup_v2",
            totalMemoryBytes: "cgroup_v2",
            cgroupHeadroom: "cgroup_v2",
          },
          cpuUtilization: 0.25,
          cpuCount: 4,
          availableMemoryBytes: 2 * 1024 * 1024 * 1024,
          totalMemoryBytes: 4 * 1024 * 1024 * 1024,
          limitingHeadroomBytes: 2 * 1024 * 1024 * 1024,
          swapFreeBytes: null,
          cpuQuotaPercent: null,
        }),
      });
      const admissionLayer = Layer.succeed(PhysicalResourceAdmission, {
        snapshot: admissionRef,
        handle: () =>
          Effect.succeed({ status: 200, reason: "ok", epoch: "epoch-res-1" }),
        reconcileStartup: () => Effect.succeed(true),
      });

      const queryHandlers = yield* makePhysicalResourceQueryHandlers().pipe(
        Effect.provide(Layer.merge(hostLayer, admissionLayer)),
      );
      const snapshot = yield* queryHandlers.snapshot();
      expect(snapshot.epoch).toBe("epoch-res-1");
      expect(snapshot.operations).toEqual([
        expect.objectContaining({
          operationId: "op-wait-1",
          phase: "waiting",
          waitReason: "memory_headroom",
          queuePosition: 1,
          containmentLevel: "unknown",
          executionRef: { runId: "run-wait-1" },
        }),
        expect.objectContaining({
          operationId: "op-run-2",
          phase: "running",
          waitReason: null,
          queuePosition: null,
          containmentLevel: "cgroup",
          executionRef: { runId: "run-run-2" },
        }),
      ]);
      expect(snapshot.notices.map((n) => n.kind)).toEqual([
        "pressure_threshold",
        "wait_entered",
      ]);
    }).pipe(Effect.provide(serviceLayer)),
);
