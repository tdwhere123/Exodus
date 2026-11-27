import { layerRichContentSources } from "../../../../src/composition/runtime/runtimeLayer.ts";
import { assert, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import {
  AuthSessionId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  AutomationGrantId,
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  ObservationEventId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceDisclosureId,
} from "@exodus/contracts/protocol/identity";
import type { HostResourcesSnapshot } from "@exodus/contracts/host";
import {
  RpcScopeAuthorization,
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  EXODUS_WS_METHODS,
  ExodusRpcGroup,
} from "@exodus/contracts/protocol/rpc";
import {
  AutomationConfirmProposalCommand,
  AutomationPutGrantCommand,
  AutomationRejectProposalCommand,
  AutomationRevokeGrantCommand,
  GrantSourceDisclosureCommand,
  RevokeSourceDisclosureCommand,
} from "@exodus/contracts/automation";
import { BotDeletionJobId, BotDeletionStepKinds } from "@exodus/contracts/bot";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { ObservationCursor } from "@exodus/contracts/observation";
import {
  RichActionId,
  RichComponentId,
  RichViewActionCommand,
  RichViewId,
} from "@exodus/contracts/content";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import { type RpcMessage, RpcSerialization, RpcServer } from "effect/rpc";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

const decodeObservationCursor = Schema.decodeUnknownSync(ObservationCursor);
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as RpcAuthorization from "../../../../src/access/session/RpcAuthorization.ts";
import * as EventSink from "../../../../src/execution/engine/commit/EventSink.ts";
import * as NativeEvents from "../../../../src/execution/engine/journal/EventStore.ts";
import * as ProjectionStore from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import * as OrchestrationEventStore from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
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
} from "../../../access/session/Authorization.testkit.ts";
import * as LifecycleService from "../../../../src/bot/lifecycle/lifecycleService.ts";
import { layerBotLifecycleParticipants } from "../../../../src/composition/runtime/botLifecycleParticipants.ts";
import { insertDeletionJobInTx } from "../../../../src/bot/lifecycle/lifecycleStore.ts";
import * as MilestoneDeepLink from "../../../../src/observation/awareness/milestoneDeepLink.ts";
import { layerObservationCrud } from "../../../../src/automation/rule/observationCrudService.ts";
import { layerAutomationGrants } from "../../../../src/automation/grant/automationGrants.ts";
import * as CommandDispatch from "../../../../src/composition/runtime/CommandDispatch.ts";
import * as ObservationQuery from "../../../../src/observation/awareness/observationQuery.ts";
import { RichContentService } from "../../../../src/content/rich/richContentService.ts";
import { layer as personaRuntimeLayer } from "../../../testkit/persona/personaRuntime.testkit.ts";
import * as UsageAttribution from "../../../../src/execution/usage/UsageAttribution.ts";
import { canonicalJsonDigest } from "../../../../src/protocol/command/CommandReceipts.ts";
import { createRuleInTx } from "../../../../src/observation/truth/observationStore.ts";
import { createFormalSource } from "../../../../src/source/reader/sourceStore.ts";
import {
  PhysicalResourceProjection,
  layer as physicalResourceProjectionLayer,
} from "../../../../src/host/admission/PhysicalResourceProjection.ts";
import { PhysicalResourceAdmission } from "../../../../src/host/admission/resourceAdmission.ts";
import {
  HostResources,
  HOST_RESOURCE_MAX_STALENESS_MS,
} from "../../../../src/host/perception/telemetry/HostResources.ts";
import {
  VerifiedHostWsSession,
  makeExodusQueryHandlers,
} from "../../../../src/transport/ws/handlers/exodusQueryHandlers.ts";
import { makeExodusCommandHandlers } from "../../../../src/transport/ws/handlers/orchestrationHandlers.ts";

const now = "2026-11-26T00:00:00.000Z";
const later = "2026-11-26T00:01:00.000Z";

const makeRichViewActionCommandEnvelope = (input: {
  readonly requestId: string;
  readonly actionId: string;
  readonly viewId: RichViewId;
  readonly sourceVersion: number;
  readonly componentId: RichComponentId;
  readonly selectedOptionIds: ReadonlyArray<string>;
}): CommandEnvelope<typeof RichViewActionCommand> => ({
  requestId: RequestId.make(input.requestId),
  command: RichViewActionCommand,
  payload: {
    envelope: {
      channel: "server",
      actionId: RichActionId.make(input.actionId),
      viewId: input.viewId,
      sourceVersion: EntityVersion.make(input.sourceVersion),
      componentId: input.componentId,
      actionKind: "choice_submit",
      payload: { selectedOptionIds: [...input.selectedOptionIds] },
    },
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

const basePhysicalProjectionLayer = physicalResourceProjectionLayer.pipe(
  Layer.provideMerge(Layer.merge(baseHostResourcesLayer, basePhysicalAdmissionLayer)),
);

const serviceLayer = CommandDispatch.layerCommandDispatcher.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      RichContentService.layer.pipe(Layer.provide(layerRichContentSources)),
      ObservationQuery.layer,
      UsageAttribution.layer,
      MilestoneDeepLink.layer,
      layerAutomationGrants,
      layerObservationCrud,
      basePhysicalProjectionLayer,
      LifecycleService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            RichContentService.layer.pipe(Layer.provide(layerRichContentSources)),
            layerBotLifecycleParticipants,
            nativeLayer,
            IdAllocator.layer,
          ),
        ),
      ),
    ).pipe(Layer.provideMerge(personaRuntimeLayer)),
  ),
);

const expectUnauthorized = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.flip,
    Effect.map((denied) => {
      expect(denied._tag).toBe("EnvironmentAuthorizationError");
    }),
  );

const buildRpcClients = Effect.fn("ExodusQueryHandlersTest.clients")(function* () {
  const commandHandlers = yield* makeExodusCommandHandlers();
  const queryHandlers = yield* makeExodusQueryHandlers();
  const group = ExodusRpcGroup.middleware(RpcScopeAuthorization);
  const handlers = group.toLayer({
    ...commandHandlers,
    ...queryHandlers,
  });

  const makeClient = (
    scopes: ReadonlyArray<typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope>,
    options?: { readonly verifiedSession?: boolean },
  ) => {
    const sessionLayer =
      options?.verifiedSession === false
        ? Layer.empty
        : Layer.succeed(VerifiedHostWsSession, {
            sessionId: AuthSessionId.make("ws-verified-human"),
            subject: "human-owner",
            method: "browser-session-cookie",
            scopes: [...scopes],
          });
    return RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          handlers.pipe(Layer.provide(sessionLayer)),
          RpcAuthorization.layer([...scopes]),
        ),
      ),
    );
  };

  const sendWireRequest = (
    scopes: ReadonlyArray<typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope>,
    tag: string,
    payload: unknown,
  ) =>
    Effect.gen(function* () {
      const responses = yield* Queue.unbounded<RpcMessage.FromServerEncoded>();
      const receive = yield* Deferred.make<Parameters<RpcServer.Protocol["Service"]["run"]>[0]>();
      const protocol = yield* RpcServer.Protocol.make((write) =>
        Effect.gen(function* () {
          yield* Deferred.succeed(receive, write);
          const serialization = yield* RpcSerialization.RpcSerialization;
          return {
            disconnects: yield* Queue.unbounded<number>(),
            send: (_clientId, response) => Queue.offer(responses, response),
            end: () => Effect.void,
            clientIds: Effect.succeed(new Set([0])),
            initialMessage: Effect.succeedNone,
            supportsAck: true,
            supportsTransferables: false,
            supportsSpanPropagation: false,
            supportsNotifications: true,
            codecFor: serialization.codecFor,
          };
        }),
      );
      const sessionLayer = Layer.succeed(VerifiedHostWsSession, {
        sessionId: AuthSessionId.make("ws-verified-human"),
        subject: "human-owner",
        method: "browser-session-cookie",
        scopes: [...scopes],
      });
      yield* RpcServer.make(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            handlers.pipe(Layer.provide(sessionLayer)),
            RpcAuthorization.layer([...scopes]),
          ),
        ),
        Effect.provideService(RpcServer.Protocol, protocol),
        Effect.forkScoped,
      );
      const write = yield* Deferred.await(receive);
      yield* write(0, { _tag: "Request", id: "wire-1", tag, payload, headers: [] });
      return yield* Queue.take(responses);
    }).pipe(Effect.scoped, Effect.provide(RpcSerialization.layerJson));

  return {
    none: yield* makeClient([]),
    unverifiedSession: yield* makeClient([AuthOrchestrationReadScope], { verifiedSession: false }),
    unverifiedOperator: yield* makeClient(
      [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      { verifiedSession: false },
    ),
    readOnly: yield* makeClient([AuthOrchestrationReadScope]),
    operator: yield* makeClient([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]),
    sendWireRequest,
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

      const { none, unverifiedSession, unverifiedOperator, readOnly, operator, sendWireRequest } =
        yield* buildRpcClients();

      // Unscoped calls fail authorization cleanly across all 8 new RPCs.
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
          target: { kind: "conversation", conversationId: mainCaller.conversationId },
        }),
      );

      // richContent.list + richContent.replay derive human principal exclusively from session
      const listed = yield* readOnly[EXODUS_RICH_CONTENT_QUERY_METHODS.list]({
        conversationId: mainCaller.conversationId,
      });
      expect(listed.views.map((view) => view.viewId)).toEqual([viewId]);
      const replayed = yield* readOnly[EXODUS_RICH_CONTENT_QUERY_METHODS.replay]({
        viewId,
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
        }),
      ).pipe(Effect.flip);
      expect(versionConflict).toMatchObject({
        _tag: "version_conflict",
        expectedVersion: 1,
        actualVersion: 99,
      });

      const dispatchRpc = ExodusRpcGroup.requests.get(EXODUS_WS_METHODS.dispatchCommand)!;
      const decodeWireDispatch = Schema.decodeUnknownExit(dispatchRpc.payloadSchema, {
        onExcessProperty: "error",
      });

      // Forged caller field on public WS command payload is rejected by strict schema validation
      const forgedCallerBase = makeRichViewActionCommandEnvelope({
        requestId: "req-rich-perm-denied",
        actionId: "act-rpc-perm",
        viewId,
        sourceVersion: 1,
        componentId: choiceComponentId,
        selectedOptionIds: ["opt-a"],
      });
      assert.isTrue(
        Exit.isFailure(
          decodeWireDispatch({
            ...forgedCallerBase,
            payload: {
              ...forgedCallerBase.payload,
              caller: otherCaller,
            },
          }),
        ),
      );

      // Invalid action option -> configuration_unavailable with rich_view_invalid_action detail
      const invalidAction = yield* operator[EXODUS_WS_METHODS.dispatchCommand](
        makeRichViewActionCommandEnvelope({
          requestId: "req-rich-invalid-action",
          actionId: "act-rpc-invalid",
          viewId,
          sourceVersion: 1,
          componentId: choiceComponentId,
          selectedOptionIds: ["does-not-exist"],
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
        }),
      ).pipe(Effect.flip);
      expect(invalidatedErr).toMatchObject({
        _tag: "target_invalidated",
        detail: { _tag: "rich_view_invalidated", viewId, reason: "view_invalidated" },
      });

      // milestoneDeepLink.open derives human principal from verified WS session (rejects legacy thread targets and forged client caller, allows user_private observation source, denies without verified session)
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
      const convResolution = yield* readOnly[EXODUS_MILESTONE_DEEP_LINK_METHODS.open]({
        target: { kind: "conversation", conversationId: mainCaller.conversationId },
      });
      expect(convResolution).toEqual({
        status: "allowed",
        route: {
          resource: { kind: "conversation", conversationId: mainCaller.conversationId },
          conversationId: mainCaller.conversationId,
          botId,
          bindingId: mainCaller.bindingId,
          projectId: projectA,
        },
      });
      if (convResolution.status === "allowed") {
        expect("threadId" in convResolution.route).toBe(false);
      }
      expect(
        yield* readOnly[EXODUS_MILESTONE_DEEP_LINK_METHODS.open]({
          target: {
            kind: "observation",
            subscriptionId: ObservationSubscriptionId.make("sub:private"),
            eventId: ObservationEventId.make("evt-private-1"),
            sourceId: privateSourceId,
          },
        }),
      ).toMatchObject({
        status: "allowed",
        route: {
          sourceId: privateSourceId,
          subscriptionId: ObservationSubscriptionId.make("sub:private"),
        },
      });
      expect(
        yield* unverifiedSession[EXODUS_MILESTONE_DEEP_LINK_METHODS.open]({
          target: { kind: "conversation", conversationId: mainCaller.conversationId },
        }),
      ).toEqual({ status: "denied", reason: "source_scope_denied" });
      expect(
        yield* readOnly[EXODUS_MILESTONE_DEEP_LINK_METHODS.open]({
          target: {
            kind: "conversation",
            conversationId: ConversationId.make("conversation:missing"),
          },
        }),
      ).toEqual({ status: "denied", reason: "not_found" });
      expect(
        yield* readOnly[EXODUS_MILESTONE_DEEP_LINK_METHODS.open]({
          target: { kind: "contacts" },
        }),
      ).toEqual({ status: "denied", reason: "unsupported_resource_kind" });
      const validWireExit = yield* sendWireRequest(
        [AuthOrchestrationReadScope],
        EXODUS_MILESTONE_DEEP_LINK_METHODS.open,
        {
          target: { kind: "conversation", conversationId: mainCaller.conversationId },
        },
      );
      expect(validWireExit).toMatchObject({
        _tag: "Exit",
        exit: { _tag: "Success" },
      });
      const forgedCallerWireExit = yield* sendWireRequest(
        [AuthOrchestrationReadScope],
        EXODUS_MILESTONE_DEEP_LINK_METHODS.open,
        {
          target: { kind: "conversation", conversationId: mainCaller.conversationId },
          caller: roomCaller,
        },
      );
      expect(forgedCallerWireExit).toMatchObject({
        _tag: "Exit",
        exit: { _tag: "Failure" },
      });
      const legacyThreadWireExit = yield* sendWireRequest(
        [AuthOrchestrationReadScope],
        EXODUS_MILESTONE_DEEP_LINK_METHODS.open,
        {
          target: { kind: "thread", threadId },
        },
      );
      expect(legacyThreadWireExit).toMatchObject({
        _tag: "Exit",
        exit: { _tag: "Failure" },
      });
      const legacyThreadClientExit = yield* readOnly[EXODUS_MILESTONE_DEEP_LINK_METHODS.open]({
        target: { kind: "thread", threadId },
      } as never).pipe(Effect.exit);
      expect(Exit.isFailure(legacyThreadClientExit)).toBe(true);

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
        (yield* readOnly[EXODUS_RICH_CONTENT_QUERY_METHODS.replay]({ viewId: privateViewId })).kind,
      ).toBe("ready");
      expect(
        (yield* unverifiedSession[EXODUS_RICH_CONTENT_QUERY_METHODS.replay]({
          viewId: privateViewId,
        })).kind,
      ).toBe("invalidated");
      expect(
        (yield* unverifiedSession[EXODUS_RICH_CONTENT_QUERY_METHODS.list]({
          conversationId: mainCaller.conversationId,
        })).views,
      ).toEqual([]);

      // Disclosure and Automation human commands route through exodus.command.dispatch with verified-human operate enforcement.
      const disclosureId = SourceDisclosureId.make("disc:rpc-1");
      const grantDisclosureEnv: CommandEnvelope<typeof GrantSourceDisclosureCommand> = {
        requestId: RequestId.make("req-disc-grant"),
        command: GrantSourceDisclosureCommand,
        payload: {
          disclosureId,
          targetBotId: botId,
          sourceId: privateSourceId,
          sourceRevision: Revision.make(1),
        },
      };
      yield* expectUnauthorized(
        readOnly[EXODUS_WS_METHODS.dispatchCommand]({
          ...grantDisclosureEnv,
          requestId: RequestId.make("req-disc-denied-readonly"),
        }),
      );
      yield* expectUnauthorized(
        unverifiedOperator[EXODUS_WS_METHODS.dispatchCommand]({
          ...grantDisclosureEnv,
          requestId: RequestId.make("req-disc-denied-unverified"),
        }),
      );
      expect(
        yield* sql`SELECT disclosure_id FROM exodus_source_disclosure_grants WHERE disclosure_id = ${disclosureId}`,
      ).toEqual([]);

      assert.isTrue(
        Exit.isFailure(
          decodeWireDispatch({
            ...grantDisclosureEnv,
            requestId: RequestId.make("req-disc-forged-actor"),
            payload: {
              ...grantDisclosureEnv.payload,
              actor: { kind: "user" },
            },
          }),
        ),
      );

      const grantedDisclosure =
        yield* operator[EXODUS_WS_METHODS.dispatchCommand](grantDisclosureEnv);
      expect(grantedDisclosure.outcome).toMatchObject({
        kind: "success",
        value: { disclosureId, revision: 1 },
      });
      expect(yield* operator[EXODUS_WS_METHODS.dispatchCommand](grantDisclosureEnv)).toEqual(
        grantedDisclosure,
      );

      const revokedDisclosure = yield* operator[EXODUS_WS_METHODS.dispatchCommand]({
        requestId: RequestId.make("req-disc-revoke"),
        expectedVersion: Revision.make(1),
        command: RevokeSourceDisclosureCommand,
        payload: { disclosureId },
      });
      expect(revokedDisclosure.outcome).toMatchObject({
        kind: "success",
        value: { disclosureId, revision: 2 },
      });

      const grantId = AutomationGrantId.make("grant:rpc-1");
      const grantCeiling = {
        schemaVersion: 1 as const,
        sourceSelectors: [
          { ownerKind: "project" as const, projectId: ProjectId.make(projectA) },
          { ownerKind: "bot_private" as const, botId },
        ],
        triggers: ["webhook" as const],
        allowedActions: [
          {
            schemaVersion: 1 as const,
            executorKind: "bot_worker" as const,
            toolIds: [],
            audience: { kind: "bot_private" as const, botId },
          },
        ],
        allowedToolIds: [],
        runtimeCeiling: { maxRuntimeMode: "approval-required" as const },
        allowedAudiences: [{ kind: "bot_private" as const, botId }],
        minIntervalMs: 0,
        quotaWindowMs: 60_000,
        maxRunsPerWindow: 2,
        maxCostUnitsPerWindow: null,
        maxConcurrency: 1,
        maxDepth: 0,
        maxFanOut: 1,
        allowWebhook: true,
        allowOfflineCatchup: false,
      };
      const putGrantEnv: CommandEnvelope<typeof AutomationPutGrantCommand> = {
        requestId: RequestId.make("req-grant-put"),
        expectedVersion: null,
        command: AutomationPutGrantCommand,
        payload: {
          grantId,
          botId,
          projectId: ProjectId.make(projectA),
          ceiling: grantCeiling,
        },
      };
      yield* expectUnauthorized(
        unverifiedOperator[EXODUS_WS_METHODS.dispatchCommand]({
          ...putGrantEnv,
          requestId: RequestId.make("req-grant-unverified"),
        }),
      );
      expect(
        yield* sql`SELECT grant_id FROM exodus_automation_grants WHERE grant_id = ${grantId}`,
      ).toEqual([]);

      assert.isTrue(
        Exit.isFailure(
          decodeWireDispatch({
            ...putGrantEnv,
            requestId: RequestId.make("req-grant-forged-caller"),
            payload: {
              ...putGrantEnv.payload,
              caller: otherCaller,
            },
          }),
        ),
      );

      const putGrant = yield* operator[EXODUS_WS_METHODS.dispatchCommand](putGrantEnv);
      expect(putGrant.outcome).toMatchObject({ kind: "success", value: { grantId, revision: 1 } });

      // Revoke with omitted ceiling reads the live ceiling atomically in the admission tx and replays idempotently.
      const revokeOmittedEnv: CommandEnvelope = {
        requestId: RequestId.make("req-grant-revoke-omitted"),
        expectedVersion: Revision.make(1),
        command: AutomationRevokeGrantCommand,
        payload: {
          grantId,
          botId,
          projectId: ProjectId.make(projectA),
        },
      };
      const revokedGrant = yield* operator[EXODUS_WS_METHODS.dispatchCommand](revokeOmittedEnv);
      expect(revokedGrant.outcome).toMatchObject({
        kind: "success",
        value: { grantId, revision: 2 },
      });
      expect(yield* operator[EXODUS_WS_METHODS.dispatchCommand](revokeOmittedEnv)).toEqual(
        revokedGrant,
      );

      // Revoke with supplied ceiling also succeeds cleanly.
      const suppliedGrantId = AutomationGrantId.make("grant:rpc-2");
      yield* operator[EXODUS_WS_METHODS.dispatchCommand]({
        requestId: RequestId.make("req-grant-put-2"),
        expectedVersion: null,
        command: AutomationPutGrantCommand,
        payload: {
          grantId: suppliedGrantId,
          botId,
          projectId: ProjectId.make(projectA),
          ceiling: grantCeiling,
        },
      });
      const revokedSupplied = yield* operator[EXODUS_WS_METHODS.dispatchCommand]({
        requestId: RequestId.make("req-grant-revoke-supplied"),
        expectedVersion: Revision.make(1),
        command: AutomationRevokeGrantCommand,
        payload: {
          grantId: suppliedGrantId,
          botId,
          projectId: ProjectId.make(projectA),
          ceiling: grantCeiling,
        },
      });
      expect(revokedSupplied.outcome).toMatchObject({
        kind: "success",
        value: { grantId: suppliedGrantId, revision: 2 },
      });

      // Confirm and reject proposals via exodus.command.dispatch, verifying version_conflict vs stale proposal semantics.
      const activeGrantId = AutomationGrantId.make("grant:rpc-active");
      yield* operator[EXODUS_WS_METHODS.dispatchCommand]({
        requestId: RequestId.make("req-grant-put-active"),
        expectedVersion: null,
        command: AutomationPutGrantCommand,
        payload: {
          grantId: activeGrantId,
          botId,
          projectId: ProjectId.make(projectA),
          ceiling: grantCeiling,
        },
      });
      const proposedAction = {
        schemaVersion: 1 as const,
        executorKind: "bot_worker" as const,
        subject: "Approved project observation",
        params: {},
        toolIds: [],
        audience: { kind: "bot_private" as const, botId },
      };
      const proposalDigest = canonicalJsonDigest(proposedAction);
      const proposalReqConfirm = RequestId.make("req-proposal-confirm");
      const confirmRule = yield* sql.withTransaction(
        createRuleInTx({
          ruleId: ObservationRuleId.make("rule:rpc-confirm"),
          subscriptionId: subId,
          executorKind: "bot_worker",
          responsibleBotId: botId,
          targetProjectId: ProjectId.make(projectA),
          workflowName: null,
          creatorKind: "bot",
          grantId: null,
          grantRevision: null,
          action: { ...proposedAction, subject: "Initial" },
          pendingProposal: {
            schemaVersion: 1,
            proposalDigest,
            expectedRuleVersion: EntityVersion.make(1),
            expectedGrantRevision: Revision.make(1),
            requestId: proposalReqConfirm,
            proposedAction,
          },
          resumeAfterSequence: null,
          coalesceWindowMs: 0,
          offlineCatchupEnabled: false,
          maxWakesPerWindow: 2,
          quotaWindowMs: 60_000,
          status: "awaiting_approval",
          createdAt: now,
          updatedAt: now,
        }),
      );
      const confirmedProposal = yield* operator[EXODUS_WS_METHODS.dispatchCommand]({
        requestId: RequestId.make("req-confirm-proposal-1"),
        expectedVersion: EntityVersion.make(1),
        command: AutomationConfirmProposalCommand,
        payload: {
          subscriptionId: subId,
          ruleId: confirmRule.ruleId,
          proposalDigest,
          proposalRequestId: proposalReqConfirm,
          grantId: activeGrantId,
          expectedGrantRevision: Revision.make(1),
        },
      });
      expect(confirmedProposal.outcome).toMatchObject({
        kind: "success",
        value: { ruleId: confirmRule.ruleId, version: 2 },
      });

      const proposalReqReject = RequestId.make("req-proposal-reject");
      const rejectRuleId = ObservationRuleId.make("rule:rpc-reject");
      yield* sql.withTransaction(
        createRuleInTx({
          ruleId: rejectRuleId,
          subscriptionId: subId,
          executorKind: "bot_worker",
          responsibleBotId: botId,
          targetProjectId: ProjectId.make(projectA),
          workflowName: null,
          creatorKind: "bot",
          grantId: null,
          grantRevision: null,
          action: { ...proposedAction, subject: "Before reject" },
          pendingProposal: {
            schemaVersion: 1,
            proposalDigest,
            expectedRuleVersion: EntityVersion.make(1),
            expectedGrantRevision: Revision.make(1),
            requestId: proposalReqReject,
            proposedAction,
          },
          resumeAfterSequence: null,
          coalesceWindowMs: 0,
          offlineCatchupEnabled: false,
          maxWakesPerWindow: 2,
          quotaWindowMs: 60_000,
          status: "awaiting_approval",
          createdAt: now,
          updatedAt: now,
        }),
      );

      // 1) rule.version !== expectedVersion -> version_conflict with non-swapped expected/actual + rule unchanged.
      const rejectVersionConflictEnv: CommandEnvelope = {
        requestId: RequestId.make("req-reject-version-conflict"),
        expectedVersion: EntityVersion.make(2),
        command: AutomationRejectProposalCommand,
        payload: {
          subscriptionId: subId,
          ruleId: rejectRuleId,
          proposalDigest,
          proposalRequestId: proposalReqReject,
        },
      };
      const rejectConflict =
        yield* operator[EXODUS_WS_METHODS.dispatchCommand](rejectVersionConflictEnv);
      expect(rejectConflict.outcome).toEqual({
        kind: "error",
        error: { _tag: "version_conflict", expectedVersion: 2, actualVersion: 1 },
      });
      expect(yield* operator[EXODUS_WS_METHODS.dispatchCommand](rejectVersionConflictEnv)).toEqual(
        rejectConflict,
      );
      expect(
        yield* sql`SELECT version, status, pending_proposal_json IS NOT NULL AS hasProposal FROM exodus_observation_rules WHERE rule_id = ${rejectRuleId}`,
      ).toEqual([{ version: 1, status: "awaiting_approval", hasProposal: 1 }]);

      // 2) rule.version === expectedVersion AND stale proposal.expectedRuleVersion !== rule.version -> target_invalidated + rule unchanged.
      yield* sql`
        UPDATE exodus_observation_rules
        SET version = 2
        WHERE rule_id = ${rejectRuleId}
      `;
      const rejectStaleProposalEnv: CommandEnvelope = {
        requestId: RequestId.make("req-reject-stale-proposal"),
        expectedVersion: EntityVersion.make(2),
        command: AutomationRejectProposalCommand,
        payload: {
          subscriptionId: subId,
          ruleId: rejectRuleId,
          proposalDigest,
          proposalRequestId: proposalReqReject,
        },
      };
      const rejectStale =
        yield* operator[EXODUS_WS_METHODS.dispatchCommand](rejectStaleProposalEnv);
      expect(rejectStale.outcome).toEqual({
        kind: "error",
        error: { _tag: "target_invalidated" },
      });
      expect(yield* operator[EXODUS_WS_METHODS.dispatchCommand](rejectStaleProposalEnv)).toEqual(
        rejectStale,
      );
      expect(
        yield* sql`SELECT version, status, pending_proposal_json IS NOT NULL AS hasProposal FROM exodus_observation_rules WHERE rule_id = ${rejectRuleId}`,
      ).toEqual([{ version: 2, status: "awaiting_approval", hasProposal: 1 }]);

      // 3) Matching versions -> proposal rejected cleanly and bot-created ungranted rule becomes revoked.
      yield* sql`
        UPDATE exodus_observation_rules
        SET pending_proposal_json = ${JSON.stringify({
          schemaVersion: 1,
          proposalDigest,
          expectedRuleVersion: 2,
          expectedGrantRevision: 1,
          requestId: proposalReqReject,
          proposedAction,
        })}
        WHERE rule_id = ${rejectRuleId}
      `;
      const rejectSucceeded = yield* operator[EXODUS_WS_METHODS.dispatchCommand]({
        requestId: RequestId.make("req-reject-proposal-ok"),
        expectedVersion: EntityVersion.make(2),
        command: AutomationRejectProposalCommand,
        payload: {
          subscriptionId: subId,
          ruleId: rejectRuleId,
          proposalDigest,
          proposalRequestId: proposalReqReject,
        },
      });
      expect(rejectSucceeded.outcome).toEqual({
        kind: "success",
        value: { ruleId: rejectRuleId, version: 3, status: "revoked" },
      });
      expect(
        yield* sql`SELECT version, status, pending_proposal_json AS pendingProposal FROM exodus_observation_rules WHERE rule_id = ${rejectRuleId}`,
      ).toEqual([{ version: 3, status: "revoked", pendingProposal: null }]);

      // lifecycle.archiveImpact + lifecycle.deletionJob
      const impact = yield* readOnly[EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact]({ botId });
      expect(impact.botId).toBe(botId);
      expect(impact.activeObservationRuleIds).toEqual([ruleId, confirmRule.ruleId]);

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

it.effect("wires first-class observation queries and restricts CRUD to verified human operators", () =>
  Effect.gen(function* () {
    const { none, readOnly, unverifiedOperator, operator } = yield* buildRpcClients();
    const { subscriptionGet, subscriptionList, ruleGet, ruleList } = EXODUS_OBSERVATION_QUERY_METHODS;
    const subscriptionId = ObservationSubscriptionId.make("rpc-crud-subscription");
    const ruleId = ObservationRuleId.make("rpc-crud-rule");
    const command = {
      command: "observation.subscription.create",
      requestId: RequestId.make("rpc-crud-create"),
      payload: {
        subscriptionId,
        sourceKind: "webhook",
        targetKey: "incoming",
        credentialScopeKey: "private",
        filterDigest: "all",
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
      },
    } as const;

    yield* expectUnauthorized(none[subscriptionGet]({ subscriptionId }));
    yield* expectUnauthorized(none[subscriptionList]({}));
    yield* expectUnauthorized(none[ruleGet]({ ruleId }));
    yield* expectUnauthorized(none[ruleList]({}));
    yield* expectUnauthorized(readOnly[EXODUS_WS_METHODS.dispatchCommand](command));
    yield* expectUnauthorized(unverifiedOperator[EXODUS_WS_METHODS.dispatchCommand](command));
    expect(yield* readOnly[subscriptionGet]({ subscriptionId })).toEqual({
      subscription: null, cursor: null, supported: false,
    });
    expect((yield* operator[EXODUS_WS_METHODS.dispatchCommand](command)).outcome.kind).toBe("success");
    const { subscription } = yield* readOnly[subscriptionGet]({ subscriptionId });
    expect(subscription).toMatchObject({ subscriptionId, sourceKind: "webhook", status: "active" });
    expect(yield* readOnly[subscriptionList]({ sourceKind: "webhook" })).toEqual({
      subscriptions: [subscription],
    });
    expect(yield* readOnly[ruleGet]({ ruleId })).toEqual({ rule: null });
    expect(yield* readOnly[ruleList]({ subscriptionId })).toEqual({ rules: [] });
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("projects PhysicalResourceAdmission operations, waits, and bounded notices cleanly", () =>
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
      handle: () => Effect.succeed({ status: 200, reason: "ok", epoch: "epoch-res-1" }),
      reconcileStartup: () => Effect.succeed(true),
    });

    const projection = yield* PhysicalResourceProjection.pipe(
      Effect.provide(
        physicalResourceProjectionLayer.pipe(Layer.provide(Layer.merge(hostLayer, admissionLayer))),
      ),
    );
    const snapshot = yield* projection.readSnapshot();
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
    expect(snapshot.notices.map((n) => n.kind)).toEqual(["pressure_threshold", "wait_entered"]);
  }).pipe(Effect.provide(personaRuntimeLayer)),
);
