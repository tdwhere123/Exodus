import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  IsoDateTime,
  MessageId,
  NodeId,
  PositiveInt,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  AutomationGrantId,
  BotId,
  BindingId,
  ConversationId,
  EntityVersion,
  ObservationDeliveryId,
  ObservationRuleId,
  ObservationSubscriptionId,
  ReceiptId,
  RequestId,
  Revision,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { ExecutionSnapshotId, type OrchestrationV2AppThread } from "@exodus/contracts/execution";
import { AutomationPutGrantCommand } from "@exodus/contracts/automation";
import { StartWorkerResult } from "@exodus/contracts/work";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as EventSink from "../../../src/execution/engine/commit/EventSink.ts";
import * as EffectOutbox from "../../../src/execution/engine/journal/EffectOutbox.ts";
import * as EventStore from "../../../src/execution/engine/journal/EventStore.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ProviderRecovery from "../../../src/execution/engine/reactions/ProviderRuntimeRecoveryService.ts";
import { ThreadManagementService } from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { createProjectGrantRequestInTx } from "../../../src/access/project-grants/projectGrantRequestStore.ts";
import {
  botId,
  grantProject,
  insertBinding,
  insertBot,
  insertConversation,
  layer as authorizationLayer,
  mainCaller,
  projectA,
  projectB,
  revokeProject,
  seedMainBot,
  seedWorker,
  workerCaller,
} from "../../access/session/Authorization.testkit.ts";
import {
  InternalStartWorkerCommand,
  type WorkService,
} from "../../../src/work/item/workService.ts";
import { nativeCommandReferences } from "../../../src/execution/binding/DispatchEffect.ts";
import { establishDeletionBarrierInTx } from "../../../src/bot/lifecycle/permanentDeletion.ts";
import { layerBotLifecycleParticipants } from "../../../src/composition/runtime/botLifecycleParticipants.ts";
import { makeObservationExecution } from "../../../src/automation/delivery/observationExecution.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
  readCursorInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { recordScheduledObservationInTx } from "../../../src/automation/delivery/webhookObservation.ts";
import {
  fingerprintRequest,
  insertInternalReceipt,
  insertReceipt,
  type InternalCommandReceipt,
} from "../../../src/protocol/command/CommandReceipts.ts";
import { RoomRecoveryService } from "../../../src/conversation/room/recovery/roomRecoveryService.ts";
import * as RoomRecovery from "../../../src/conversation/room/recovery/roomRecoveryService.ts";
import { LifecycleService } from "../../../src/bot/lifecycle/lifecycleService.ts";
import {
  associateExecutionRun,
  freezeExecutionSnapshot,
} from "../../../src/execution/binding/executionSnapshots.ts";
import * as WorkReconciler from "../../../src/work/attempt/workReconciler.ts";
import {
  attachAttemptRunIdInTx,
  cancelWorkItemInTx,
  createWorkItemWithInitialAttemptInTx,
  readWorkAttemptInTx,
  readWorkItemInTx,
  recordAttemptTerminalInTx,
} from "../../../src/work/item/workStore.ts";
import * as Recovery from "../../../src/composition/startup/exodusRecoveryService.ts";
import { reconcileObservationSubscriptionsOnStartup } from "../../../src/automation/delivery/observationRecovery.ts";
import * as Barriers from "../../../src/execution/recovery/startupBarriers.ts";

const baseLayer = Layer.mergeAll(
  Barriers.layer,
  OrchestrationEventStore.layer,
  EventSink.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        EventStore.layer,
        ProjectionStore.layer,
        EffectOutbox.layer,
        IdAllocator.layer,
      ),
    ),
  ),
).pipe(Layer.provideMerge(authorizationLayer));
const services = ProviderRecovery.layer.pipe(
  Layer.provideMerge(Layer.merge(baseLayer, layerBotLifecycleParticipants)),
  // Recovery and the subsequent execution drain both read the same confirmed budget settings.
  Layer.provideMerge(ServerSettings.layerTest()),
);
const noDeletionJobs = Layer.mock(LifecycleService)({
  resumeIncompleteDeletionJobs: () => Effect.succeed([]),
});

const commandId = CommandId.make("command:recovery-fixture");
const at = "2026-11-26T00:00:00.000Z";
const runId = RunId.make("run:lost-worker");

const decodeStartWorkerResult = Schema.decodeEffect(StartWorkerResult);
const encodeStartWorkerResultJsonString = Schema.encodeEffect(
  Schema.fromJsonString(StartWorkerResult),
);
const decodeJsonString = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));
const encodeStartWorkerResultJson = (value: typeof StartWorkerResult.Encoded) =>
  decodeStartWorkerResult(value).pipe(
    Effect.flatMap(encodeStartWorkerResultJsonString),
    Effect.flatMap(decodeJsonString),
    Effect.orDie,
  );

const seedNativeThread = Effect.fn("RecoveryFixture.seedNativeThread")(function* (
  threadId: ThreadId,
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  const providerInstanceId = ProviderInstanceId.make("pi");
  const thread: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId: projectA,
    title: "Recovery test",
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "fixture" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
  yield* store.apply({
    id: EventId.make(`event:${threadId}`),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: thread,
  });
  return store;
});

const seedWork = Effect.fn("RecoveryFixture.seedWork")(function* (
  executionSnapshotId?: ExecutionSnapshotId,
) {
  yield* seedMainBot();
  yield* seedWorker();
  return yield* createWorkItemWithInitialAttemptInTx({
    goal: "Recover an interrupted Worker",
    completionCondition: "Publish its result",
    origin: {
      conversationId: mainCaller.conversationId,
      bindingId: mainCaller.bindingId,
      initiator: { kind: "bot", botId },
      audience: { kind: "bot_private", botId },
      messageId: null,
    },
    responsibleBotId: botId,
    projectId: projectA,
    bindingId: workerCaller.bindingId,
    childThreadId: workerCaller.threadId,
    launchMode: "idle_standalone",
    parentRunId: null,
    delegatedTaskId: null,
    ...(executionSnapshotId === undefined ? {} : { executionSnapshotId }),
  });
});

it.effect("loads durable barriers before releasing startup waiters or admitting effects", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const registry = yield* Barriers.StartupBarrierRegistry;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const { workItem, attempt } = yield* seedWork();
    yield* attachAttemptRunIdInTx({ attemptId: attempt.attemptId, runId });
    const cancelled = yield* cancelWorkItemInTx({
      workItemId: workItem.workItemId,
      expectedVersion: null,
    });
    const targets = [workerCaller.threadId];
    for (const lifecycle of ["archived", "deleted"] as const) {
      const id = BotId.make(`bot:${lifecycle}`);
      const conversationId = ConversationId.make(`conversation:${lifecycle}`);
      const threadId = ThreadId.make(`thread:${lifecycle}`);
      yield* insertBot(id, lifecycle);
      yield* insertConversation(conversationId, "main", id, null);
      yield* insertBinding({
        bindingId: BindingId.make(`binding:${lifecycle}`),
        conversationId,
        botId: id,
        kind: "bot_main",
        projectId: null,
        threadId,
      });
      targets.push(threadId);
    }
    yield* outbox.enqueue(
      targets.map((threadId) => ({
        id: `effect:${threadId}`,
        commandId,
        threadId,
        request: { type: "provider-turn.start", runId },
      })),
    );
    assert.isTrue(Option.isSome(yield* outbox.claimNext({ workerId: "lost" })));

    const waiter = yield* registry.awaitBarriersLoaded.pipe(
      Effect.andThen(outbox.claimNext({ workerId: "restarted" })),
      Effect.forkChild,
    );
    assert.throws(() => registry.assertBarriersLoaded());
    const first = yield* registry.loadBarriers();
    assert.strictEqual(yield* registry.loadBarriers(), first);
    assert.strictEqual(registry.assertBarriersLoaded(), first);
    assert.isTrue(Option.isNone(yield* Fiber.join(waiter)));
    assert.equal(first.cancelledEffects, 3);
    assert.isTrue(registry.isBlocked({ botId: BotId.make("bot:archived") }));
    assert.isTrue(registry.isBlocked({ workItemId: workItem.workItemId }));
    assert.deepEqual(
      yield* sql`SELECT status FROM orchestration_v2_effect_outbox`,
      targets.map(() => ({ status: "cancelled" })),
    );

    const late = yield* recordAttemptTerminalInTx({
      attemptId: attempt.attemptId,
      outcome: "failed",
      result: null,
    });
    assert.isTrue(late.attempt.isArchivedLateResult);
    assert.deepEqual(yield* readWorkItemInTx(workItem.workItemId), cancelled.workItem);
  }).pipe(Effect.provide(services)),
);

const subscription = (id: string, overrides: Partial<ObservationSubscription> = {}) =>
  ({
    subscriptionId: ObservationSubscriptionId.make(id),
    sourceKind: "schedule",
    targetKey: id,
    credentialScopeKey: "user:fixture",
    filterDigest: "all",
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
    exclusiveBotId: null,
    schedule: { type: "interval", everyMs: 60_000 },
    nextDueAt: "2026-11-26T00:09:00.000Z",
    status: "active",
    createdAt: at,
    updatedAt: at,
    ...overrides,
  }) satisfies Omit<ObservationSubscription, "version">;

it.effect(
  "expires lost callbacks, holds native dispatch, and records phases in startup order",
  () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:lost-native");
      const store = yield* seedNativeThread(threadId);
      const now = yield* DateTime.now;
      const requestId = RuntimeRequestId.make("request:approval");
      yield* store.apply({
        id: EventId.make("event:pending-approval"),
        type: "runtime-request.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: requestId,
          nodeId: NodeId.make("node:approval"),
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "permission",
          status: "pending",
          createdAt: now,
          resolvedAt: null,
          responseCapability: {
            type: "live",
            providerSessionId: ProviderSessionId.make("session:lost"),
          },
        },
      });
      yield* outbox.enqueue([
        {
          id: "effect:dispatch-lost",
          commandId,
          threadId,
          request: {
            type: "exodus.native.dispatch",
            create: null,
            message: {
              type: "message.dispatch",
              messageId: MessageId.make("message:dispatch-lost"),
              text: "dispatch",
              createdBy: "user",
              creationSource: "web",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
            },
          },
        },
      ]);
      assert.isTrue(Option.isSome(yield* outbox.claimNext({ workerId: "lost" })));
      const schedule = yield* createSubscriptionInTx(subscription("continuous"));
      yield* createSubscriptionInTx(
        subscription("over-budget", {
          nextDueAt: "2026-11-25T22:00:00.000Z",
          createdAt: "2026-11-25T22:00:00.000Z",
        }),
      );
      const snapshot = yield* createSubscriptionInTx(
        subscription("snapshot-only", {
          sourceKind: "pull_request",
          schedule: null,
          nextDueAt: null,
        }),
      );
      yield* sql`
      INSERT INTO exodus_observation_cursors (subscription_id, cursor_value, coverage_mode,
        covered_from_at, covered_through_at, last_sync_at, version)
      VALUES (${snapshot.subscriptionId}, 'snapshot', 'latest_snapshot', ${at}, ${at}, ${at}, 1)
    `;
      let domainCalled = false;
      const roomLayer = Layer.succeed(RoomRecoveryService, {
        reconcile: (input) =>
          Effect.gen(function* () {
            assert.isTrue(input?.processLost);
            assert.equal((yield* store.getRuntimeRequest(threadId, requestId))?.status, "expired");
            assert.equal(
              (yield* readCursorInTx(schedule.subscriptionId).pipe(
                Effect.provideService(SqlClient.SqlClient, sql),
              ))?.coverageMode,
              "full_catchup",
            );
            domainCalled = true;
            return {
              deliveriesChanged: 0,
              effectsSettled: 0,
              effectsRequeued: 0,
              repliesInterrupted: 0,
            };
          }).pipe(Effect.orDie),
      });
      yield* TestClock.setTime(Date.parse("2026-11-26T00:10:00.000Z"));
      const report = yield* Effect.flatMap(Recovery.ExodusRecoveryService, (recovery) =>
        recovery.recoverOnStartup(),
      ).pipe(
        Effect.provide(Recovery.layer.pipe(Layer.provide(Layer.merge(roomLayer, noDeletionJobs)))),
      );
      assert.isTrue(domainCalled);
      assert.deepEqual(report.phaseOrder, [
        "barriers",
        "provider_and_observation",
        "domain_reconciliation",
        "ready_for_dispatch",
      ]);
      assert.equal(report.nativeRecovery.closedRequests, 1);
      assert.equal(report.unknownEffectsHeld, 1);
      assert.deepEqual(report.observationRecovery.cursorCounts, [
        { coverageMode: "full_catchup", count: 1 },
        { coverageMode: "history_gap", count: 1 },
        { coverageMode: "latest_snapshot", count: 1 },
      ]);
      assert.isTrue(Option.isNone(yield* outbox.claimNext({ workerId: "restarted" })));
      assert.include(yield* readCursorInTx(snapshot.subscriptionId), { coveredThroughAt: at });
    }).pipe(Effect.provide(services)),
);

it.effect(
  "records non-negative startup phase durations from elapsed time when wall clock steps backward",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-26T00:10:00.000Z"));
      const roomLayer = Layer.succeed(RoomRecoveryService, {
        reconcile: () =>
          TestClock.setTime(Date.parse("2026-11-26T00:00:00.000Z")).pipe(
            Effect.as({
              deliveriesChanged: 0,
              effectsSettled: 0,
              effectsRequeued: 0,
              repliesInterrupted: 0,
            }),
          ),
      });
      const report = yield* Effect.flatMap(Recovery.ExodusRecoveryService, (recovery) =>
        recovery.recoverOnStartup(TestClock.adjust("50 millis")),
      ).pipe(
        Effect.provide(Recovery.layer.pipe(Layer.provide(Layer.merge(roomLayer, noDeletionJobs)))),
      );
      for (const ms of Object.values(report.phaseTimingsMs)) {
        assert.isAtLeast(ms, 0);
      }
      assert.isAtLeast(report.phaseTimingsMs.ready_for_dispatch, 50);
    }).pipe(Effect.provide(services)),
);

const seedWake = Effect.fn("RecoveryFixture.seedWake")(function* (
  id: string,
  offlineCatchupEnabled: boolean,
  subscriptionOverrides: Partial<ObservationSubscription> = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const sub = yield* createSubscriptionInTx(
    subscription(id, {
      sourceKind: "webhook",
      ownerKind: "project",
      ownerId: projectA,
      projectId: projectA,
      schedule: null,
      nextDueAt: null,
      ...subscriptionOverrides,
    }),
  );
  const grantId = AutomationGrantId.make(`grant:${id}`);
  const grantEnvelope = {
    requestId: RequestId.make(`grant-req:${id}`),
    command: AutomationPutGrantCommand,
    expectedVersion: null,
    payload: { id },
  };
  yield* insertReceipt(
    sql,
    fingerprintRequest(grantEnvelope),
    {
      requestId: grantEnvelope.requestId,
      receiptId: ReceiptId.make(`receipt-grant:${id}`),
      command: AutomationPutGrantCommand,
      createdAt: IsoDateTime.make(at),
      outcome: {
        kind: "success",
        value: { grantId, revision: Revision.make(1) },
      },
    },
    { attemptId: null, nativeCommands: [] },
  );
  const audience = { kind: "bot_private" as const, botId };
  yield* sql`
    INSERT INTO exodus_automation_grants (
      grant_id, bot_id, project_id, ceiling_json, revision, revoked_at,
      command_request_id, created_at, updated_at
    ) VALUES (
      ${grantId}, ${botId}, ${projectA},
      ${JSON.stringify({
        schemaVersion: 1,
        sourceSelectors: [{ ownerKind: "project", projectId: projectA }],
        triggers: ["webhook"],
        allowedActions: [{ schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience }],
        allowedToolIds: [],
        runtimeCeiling: { maxRuntimeMode: "approval-required" },
        allowedAudiences: [audience],
        minIntervalMs: 0,
        quotaWindowMs: 60_000,
        maxRunsPerWindow: 10,
        maxCostUnitsPerWindow: null,
        maxConcurrency: 5,
        maxDepth: 0,
        maxFanOut: 10,
        allowWebhook: true,
        allowOfflineCatchup: true,
      })},
      1, NULL, ${grantEnvelope.requestId}, ${at}, ${at}
    )
  `;
  const rule = yield* createRuleInTx({
    ruleId: ObservationRuleId.make(`rule:${id}`),
    subscriptionId: sub.subscriptionId,
    executorKind: "bot_worker",
    responsibleBotId: botId,
    targetProjectId: projectA,
    workflowName: null,
    creatorKind: "user",
    grantId,
    grantRevision: Revision.make(1),
    action: {
      schemaVersion: 1,
      executorKind: "bot_worker",
      subject: "Inspect recovered observation",
      params: {},
      toolIds: [],
      audience,
    },
    pendingProposal: null,
    resumeAfterSequence: null,
    coalesceWindowMs: 0,
    offlineCatchupEnabled,
    maxWakesPerWindow: 10,
    quotaWindowMs: 60_000,
    status: "active",
    createdAt: at,
    updatedAt: at,
  });
  for (const seconds of [1, 2]) {
    const now = DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(at), { seconds }));
    yield* sql.withTransaction(
      recordScheduledObservationInTx({
        subscription: sub,
        dedupeKey: now,
        occurredAt: now,
        now,
        relayReceivedAt: null,
        summaryTitle: "Observed a change",
        payload: { raw: "excluded from prompt" },
        group: now,
      }),
    );
  }
  return rule;
});

const seedRetiredNativeScheduleWake = Effect.fn("RecoveryFixture.seedRetiredNativeScheduleWake")(
  function* (id: string, task: "enabled" | "disabled" | "missing") {
    const sql = yield* SqlClient.SqlClient;
    const taskId = `task:${id}`;
    const subscriptionId = JSON.stringify(["scheduled-task", taskId, at]);
    if (task !== "missing") {
      yield* sql`
        INSERT INTO scheduled_tasks (
          task_id, title, prompt, enabled, schedule_json, project_id, workspace_strategy_json,
          model_selection_json, runtime_mode, interaction_mode, created_by, creation_source,
          created_at, updated_at, last_run_status, run_count
        ) VALUES (
          ${taskId}, ${id}, 'Leftover native schedule', ${task === "enabled" ? 1 : 0}, '{}',
          ${projectA}, '{}', '{}', 'full-access', 'default', 'user', 'web', ${at}, ${at}, 'never', 0
        )
      `;
    }
    return yield* seedWake(id, true, {
      subscriptionId: ObservationSubscriptionId.make(subscriptionId),
      sourceKind: "webhook",
      targetKey: taskId,
      credentialScopeKey: subscriptionId,
      ownerKind: "project",
      ownerId: projectA,
      projectId: projectA,
      schedule: null,
      nextDueAt: null,
    });
  },
);

it.effect("denies leftover native scheduled-task wakes unless the leftover row stays enabled", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("observations-grant");
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO exodus_current_bindings (
        binding_id, conversation_id, bot_id, binding_kind, version, updated_at
      ) VALUES (${mainCaller.bindingId}, ${mainCaller.conversationId}, ${botId}, 'bot_main', 1, ${at})
    `;
    const missing = yield* seedRetiredNativeScheduleWake("native-missing", "missing");
    const disabled = yield* seedRetiredNativeScheduleWake("native-disabled", "disabled");
    const enabled = yield* seedRetiredNativeScheduleWake("native-enabled", "enabled");
    const startedAt = "2026-11-26T00:00:05.000Z";
    yield* TestClock.setTime(Date.parse(startedAt));
    const report = yield* reconcileObservationSubscriptionsOnStartup(startedAt);
    assert.isAtLeast(report.deniedAuth, 2);
    assert.isAtLeast(report.eligibleWakes, 1);
    const statuses = yield* sql<{ ruleId: string; status: string }>`
      SELECT rule_id AS ruleId, status FROM exodus_observation_deliveries
      WHERE rule_id IN ${sql.in([missing.ruleId, disabled.ruleId, enabled.ruleId])}
      ORDER BY rule_id, status
    `;
    assert.deepEqual(
      statuses.filter(({ ruleId }) => ruleId === missing.ruleId).map(({ status }) => status),
      ["denied_auth", "denied_auth"],
    );
    assert.deepEqual(
      statuses.filter(({ ruleId }) => ruleId === disabled.ruleId).map(({ status }) => status),
      ["denied_auth", "denied_auth"],
    );
    assert.isFalse(
      statuses.some(({ ruleId, status }) => ruleId === enabled.ruleId && status === "denied_auth"),
    );
  }).pipe(Effect.provide(services)),
);

it.effect("suppresses offline wakes by default and only admits one authorized opt-in wake", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("observations-grant");
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO exodus_current_bindings (
        binding_id, conversation_id, bot_id, binding_kind, version, updated_at
      ) VALUES (${mainCaller.bindingId}, ${mainCaller.conversationId}, ${botId}, 'bot_main', 1, ${at})
    `;
    const off = yield* seedWake("offline-default", false);
    const optIn = yield* seedWake("offline-opt-in", true);
    const paused = yield* seedWake("offline-paused", true);
    yield* sql`UPDATE exodus_observation_rules SET status = 'paused' WHERE rule_id = ${paused.ruleId}`;
    const startedAt = "2026-11-26T00:00:05.000Z";
    yield* TestClock.setTime(Date.parse(startedAt));
    const previousCursor = yield* readCursorInTx(off.subscriptionId);
    const report = yield* reconcileObservationSubscriptionsOnStartup(startedAt);
    assert.include(report, {
      eligibleWakes: 1,
      suppressedOffline: 3,
      withheldPaused: 2,
      deniedAuth: 0,
    });
    assert.include(yield* readCursorInTx(off.subscriptionId), {
      coverageMode: "history_gap",
      coveredThroughAt: previousCursor?.coveredThroughAt ?? null,
    });
    const calls: string[] = [];
    const work: Pick<WorkService["Service"], "startWorker"> = {
      startWorker: (envelope) =>
        Effect.sync(() => {
          calls.push(JSON.stringify(envelope.payload));
          return {
            requestId: envelope.requestId,
            receiptId: ReceiptId.make("receipt:worker-mock"),
            command: InternalStartWorkerCommand,
            createdAt: IsoDateTime.make(startedAt),
            outcome: { kind: "error", error: { _tag: "internal_fault" } },
          };
        }),
    };
    const execution = makeObservationExecution({ work });
    yield* execution.drain();
    yield* execution.drain();
    assert.lengthOf(calls, 1);
    assert.include(calls[0], optIn.subscriptionId);
    assert.notInclude(calls[0], "excluded from prompt");

    const revoked = yield* seedWake("offline-revoked", true);
    yield* revokeProject("observations-revoke");
    assert.include(yield* reconcileObservationSubscriptionsOnStartup(startedAt), {
      eligibleWakes: 0,
      deniedAuth: 2,
    });
    assert.deepEqual(
      yield* sql`
      SELECT status FROM exodus_observation_deliveries WHERE rule_id = ${revoked.ruleId}
    `,
      [{ status: "denied_auth" }, { status: "denied_auth" }],
    );
    yield* execution.drain();
    assert.lengthOf(calls, 1);
  }).pipe(Effect.provide(services)),
);

it.effect("settles an unknown observation wake from a durable receipt or execution record", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("observations-grant");
    const sql = yield* SqlClient.SqlClient;
    const rule = yield* seedWake("unknown-wakes", true);
    const [admitted, unproven] = yield* sql<{ id: string }>`
      UPDATE exodus_observation_deliveries SET status = 'unknown'
      WHERE rule_id = ${rule.ruleId} AND channel = 'worker_execution' RETURNING delivery_id AS id
    `;
    if (admitted === undefined || unproven === undefined) return yield* Effect.die("Missing wakes");
    const admittedAttemptId = WorkAttemptId.make(`attempt:${admitted.id}`);
    const admittedWorkItemId = WorkItemId.make(`work:${admitted.id}`);
    const admittedBindingId = BindingId.make(`binding:${admitted.id}`);
    const admittedThreadId = ThreadId.make(`thread:${admitted.id}`);
    const envelope = {
      requestId: RequestId.make(`observation:${admitted.id}`),
      command: InternalStartWorkerCommand,
      payload: {},
    };
    const admittedResultJson = yield* encodeStartWorkerResultJson({
      workItem: {
        workItemId: admittedWorkItemId,
        title: null,
        goal: "Recovered observation wake",
        completionCondition: "Report wake execution",
        origin: {
          conversationId: null,
          bindingId: null,
          messageId: null,
          initiator: {
            kind: "automation",
            deliveryId: ObservationDeliveryId.make(admitted.id),
          },
          audience: { kind: "bot_private", botId },
        },
        responsibleBotId: botId,
        projectId: projectA,
        currentAttemptId: admittedAttemptId,
        result: null,
        artifacts: [],
        version: EntityVersion.make(1),
        createdAt: IsoDateTime.make(at),
        updatedAt: IsoDateTime.make(at),
        status: "running",
      },
      attempt: {
        attemptId: admittedAttemptId,
        workItemId: admittedWorkItemId,
        attemptOrdinal: PositiveInt.make(1),
        bindingId: admittedBindingId,
        childThreadId: admittedThreadId,
        launchMode: "idle_standalone",
        parentRunId: null,
        delegatedTaskId: null,
        runId: null,
        executionSnapshotId: null,
        phase: "accepted",
        terminalOutcome: null,
        result: null,
        failureReason: null,
        isArchivedLateResult: false,
        version: EntityVersion.make(1),
        createdAt: IsoDateTime.make(at),
        updatedAt: IsoDateTime.make(at),
      },
      workerBindingId: admittedBindingId,
      childThreadId: admittedThreadId,
    });
    const admittedReceipt: InternalCommandReceipt = {
      requestId: envelope.requestId,
      receiptId: ReceiptId.make("receipt:observation-admitted"),
      createdAt: IsoDateTime.make(at),
      outcome: {
        kind: "success",
        value: admittedResultJson,
      },
    };
    yield* insertInternalReceipt(
      sql,
      InternalStartWorkerCommand,
      fingerprintRequest(envelope),
      admittedReceipt,
      {
        attemptId: null,
        nativeCommands: [],
      },
    );

    // Also test restoring a receiptless unknown delivery from its durable Worker attempt.
    const restoredRule = yield* seedWake("unknown-restored", true);
    const [restoredDelivery] = yield* sql<{ id: string }>`
      UPDATE exodus_observation_deliveries SET status = 'unknown'
      WHERE rule_id = ${restoredRule.ruleId} AND channel = 'worker_execution'
      RETURNING delivery_id AS id
    `;
    if (restoredDelivery === undefined) return yield* Effect.die("Missing restored delivery");
    yield* sql`
      UPDATE exodus_observation_deliveries SET status = 'suppressed_offline'
      WHERE rule_id = ${restoredRule.ruleId} AND delivery_id <> ${restoredDelivery.id}
    `;
    yield* seedWorker();
    const seededWork = yield* createWorkItemWithInitialAttemptInTx({
      goal: "Recovered observation work",
      completionCondition: "Report recovered result",
      origin: {
        conversationId: null,
        bindingId: null,
        initiator: {
          kind: "automation",
          deliveryId: ObservationDeliveryId.make(restoredDelivery.id),
        },
        audience: { kind: "bot_private", botId },
        messageId: null,
      },
      responsibleBotId: botId,
      projectId: projectA,
      bindingId: workerCaller.bindingId,
      childThreadId: workerCaller.threadId,
      launchMode: "idle_standalone",
      parentRunId: null,
      delegatedTaskId: null,
    });

    yield* sql`UPDATE exodus_observation_rules SET status = 'paused'
      WHERE rule_id IN (${rule.ruleId}, ${restoredRule.ruleId})`;
    const startedAt = "2026-11-26T00:00:05.000Z";
    yield* TestClock.setTime(Date.parse(startedAt));
    assert.include(yield* reconcileObservationSubscriptionsOnStartup(startedAt), {
      settledReceipts: 1,
      restoredExecutions: 1,
      eligibleWakes: 0,
    });
    assert.deepEqual(
      yield* sql`
      SELECT delivery_id AS id, status, execution_ref AS executionRef FROM exodus_observation_deliveries
      WHERE delivery_id IN (${admitted.id}, ${unproven.id}, ${restoredDelivery.id}) ORDER BY delivery_id
    `,
      [admitted, unproven, { id: restoredDelivery.id }]
        .map((row) => ({
          id: row.id,
          status: row.id === unproven.id ? "unknown" : "admitted",
          executionRef:
            row.id === admitted.id
              ? admittedAttemptId
              : row.id === restoredDelivery.id
                ? seededWork.attempt.attemptId
                : null,
        }))
        .sort((l, r) => (l.id < r.id ? -1 : l.id > r.id ? 1 : 0)),
    );
  }).pipe(Effect.provide(services)),
);

it.effect(
  "settles an unknown pull-request watch wake from a durable receipt without mutating opaque keys",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      const sql = yield* SqlClient.SqlClient;
      const created = yield* createSubscriptionInTx(
        subscription("pull-request-watches:recovery", {
          sourceKind: "pull_request",
          targetKey: "pull-request-watches",
          schedule: null,
          nextDueAt: null,
        }),
      );
      const prRule = yield* createRuleInTx({
        ruleId: ObservationRuleId.make("rule:pr-recovery"),
        subscriptionId: created.subscriptionId,
        executorKind: "bot_worker",
        responsibleBotId: botId,
        targetProjectId: null,
        workflowName: null,
        creatorKind: "user",
        grantId: null,
        grantRevision: null,
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Review PR update",
          params: {},
          toolIds: [],
          audience: { kind: "bot_private", botId },
        },
        pendingProposal: null,
        resumeAfterSequence: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 5,
        quotaWindowMs: 60_000,
        status: "active",
        createdAt: at,
        updatedAt: at,
      });
      const admittedId = "delivery:pr-watch-admitted";
      const unprovenId = "delivery:pr-watch-unproven";
      for (const deliveryId of [admittedId, unprovenId]) {
        yield* sql`
          INSERT INTO exodus_observation_deliveries (
            delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
            event_ids_json, source_refs_json, status, reason, created_at, updated_at
          ) VALUES (
            ${deliveryId}, ${created.subscriptionId}, ${prRule.ruleId}, 1, 'worker_execution',
            ${deliveryId}, '[]', '[]', 'unknown', 'Native admission outcome is unsettled', ${at}, ${at}
          )
        `;
      }
      const envelope = {
        requestId: RequestId.make(`observation:${admittedId}`),
        command: InternalStartWorkerCommand,
        payload: {},
      };
      const prAttemptId = WorkAttemptId.make(`attempt:${admittedId}`);
      const prWorkItemId = WorkItemId.make(`work:${admittedId}`);
      const prBindingId = BindingId.make(`binding:${admittedId}`);
      const prThreadId = ThreadId.make(`thread:${admittedId}`);
      const prResultJson = yield* encodeStartWorkerResultJson({
        workItem: {
          workItemId: prWorkItemId,
          title: null,
          goal: "PR watch recovery",
          completionCondition: "Report PR watch",
          origin: {
            conversationId: null,
            bindingId: null,
            messageId: null,
            initiator: {
              kind: "automation",
              deliveryId: ObservationDeliveryId.make(admittedId),
            },
            audience: { kind: "bot_private", botId },
          },
          responsibleBotId: botId,
          projectId: null,
          currentAttemptId: prAttemptId,
          result: null,
          artifacts: [],
          version: EntityVersion.make(1),
          createdAt: IsoDateTime.make(at),
          updatedAt: IsoDateTime.make(at),
          status: "running",
        },
        attempt: {
          attemptId: prAttemptId,
          workItemId: prWorkItemId,
          attemptOrdinal: PositiveInt.make(1),
          bindingId: prBindingId,
          childThreadId: prThreadId,
          launchMode: "idle_standalone",
          parentRunId: null,
          delegatedTaskId: null,
          runId: null,
          executionSnapshotId: null,
          phase: "accepted",
          terminalOutcome: null,
          result: null,
          failureReason: null,
          isArchivedLateResult: false,
          version: EntityVersion.make(1),
          createdAt: IsoDateTime.make(at),
          updatedAt: IsoDateTime.make(at),
        },
        workerBindingId: prBindingId,
        childThreadId: prThreadId,
      });
      const prReceipt: InternalCommandReceipt = {
        requestId: envelope.requestId,
        receiptId: ReceiptId.make("receipt:pr-watch-admitted"),
        createdAt: IsoDateTime.make(at),
        outcome: {
          kind: "success",
          value: prResultJson,
        },
      };
      yield* insertInternalReceipt(
        sql,
        InternalStartWorkerCommand,
        fingerprintRequest(envelope),
        prReceipt,
        {
          attemptId: null,
          nativeCommands: [],
        },
      );
      const startedAt = "2026-11-26T00:00:05.000Z";
      yield* TestClock.setTime(Date.parse(startedAt));
      assert.include(yield* reconcileObservationSubscriptionsOnStartup(startedAt), {
        settledReceipts: 1,
        eligibleWakes: 0,
      });
      assert.deepEqual(
        yield* sql`
          SELECT delivery_id AS id, status, coalesce_key AS coalesceKey
          FROM exodus_observation_deliveries
          WHERE delivery_id IN (${admittedId}, ${unprovenId}) ORDER BY status
        `,
        [
          { id: admittedId, status: "admitted", coalesceKey: admittedId },
          { id: unprovenId, status: "unknown", coalesceKey: unprovenId },
        ],
      );
    }).pipe(Effect.provide(services)),
);

it.effect("cancels a pending Main project switch at the Bot deletion barrier", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedMainBot();
    const { conversationId, bindingId } = mainCaller;
    if (conversationId === null) return yield* Effect.die("Expected a Main conversation.");
    const { request } = yield* createProjectGrantRequestInTx({
      targetKind: "main_project_switch",
      botId,
      projectId: projectB,
      conversationId,
      workItemId: null,
      pendingPayload: {
        kind: "main_project_switch",
        botId,
        conversationId,
        projectId: projectB,
        expectedBindingId: bindingId,
        expectedVersion: null,
      },
    });
    const { changes } = yield* establishDeletionBarrierInTx({ botId });
    assert.deepEqual(
      yield* sql`
      SELECT status, reason, version FROM exodus_project_grant_requests
      WHERE request_id = ${request.requestId}
    `,
      [{ status: "cancelled", reason: "Bot deleted", version: 2 }],
    );
    assert.isTrue(
      changes.some(
        (change) =>
          change.kind === "upsert" &&
          change.entity.entity === "project_grant_request" &&
          change.entity.value.requestId === request.requestId &&
          change.entity.value.status === "cancelled",
      ),
    );
  }).pipe(Effect.provide(services)),
);

it.effect.each(["pending", "running", "admitted"] as const)(
  "cancels work at deletion and recovers a %s native dispatch from durable evidence",
  (dispatchState) =>
    Effect.gen(function* () {
      const snapshotId = ExecutionSnapshotId.make("snapshot:worker-deletion");
      const { workItem, attempt } = yield* seedWork(snapshotId);
      const sql = yield* SqlClient.SqlClient;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const effect = {
        id: "effect:deleting-worker",
        commandId,
        threadId: attempt.childThreadId,
        request: {
          type: "exodus.native.dispatch",
          snapshotId,
          create: null,
          message: {
            type: "message.dispatch",
            messageId: MessageId.make("message:deleting-worker"),
            text: "Pending worker",
            createdBy: "user",
            creationSource: "web",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            worker: { attemptId: attempt.attemptId, launchMode: "idle_standalone" },
          },
        },
      } as const;
      yield* outbox.enqueue([effect]);
      if (dispatchState !== "pending") {
        assert.isTrue(Option.isSome(yield* outbox.claimNext({ workerId: "previous-process" })));
      }
      if (dispatchState === "admitted") {
        const [native] = nativeCommandReferences(effect);
        yield* sql`
        INSERT INTO orchestration_command_receipts
          (command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type)
        VALUES (${native!.commandId}, 'thread', ${effect.threadId}, ${at}, 1, 'accepted', 'message.dispatch')
      `;
      }
      yield* establishDeletionBarrierInTx({ botId });
      assert.include(yield* readWorkItemInTx(workItem.workItemId), { status: "cancelled" });
      const phase = dispatchState === "pending" ? "result_committed" : "dispatch_unknown";
      assert.include(yield* readWorkAttemptInTx(attempt.attemptId), {
        phase,
        terminalOutcome: dispatchState === "pending" ? "cancelled" : null,
      });
      const effectState = sql`
      SELECT status, outcome_code AS outcomeCode, last_error AS reason
      FROM orchestration_v2_effect_outbox WHERE effect_id = ${effect.id}
    `;
      assert.deepEqual(yield* effectState, [
        dispatchState === "pending"
          ? { status: "cancelled", outcomeCode: "cancelled", reason: Barriers.blockedEffectReason }
          : { status: "running", outcomeCode: null, reason: null },
      ]);

      const recovery = yield* Recovery.ExodusRecoveryService;
      const report = yield* recovery.recoverOnStartup();
      assert.equal(report.unknownEffectsHeld, dispatchState === "running" ? 1 : 0);
      assert.deepEqual(yield* effectState, [
        dispatchState === "admitted"
          ? { status: "succeeded", outcomeCode: "succeeded", reason: null }
          : {
              status: "cancelled",
              outcomeCode: dispatchState === "running" ? "unknown_native_effect" : "cancelled",
              reason:
                dispatchState === "running"
                  ? Barriers.blockedUnknownEffectReason
                  : Barriers.blockedEffectReason,
            },
      ]);
      assert.include(yield* readWorkItemInTx(workItem.workItemId), { status: "cancelled" });
      assert.include(yield* readWorkAttemptInTx(attempt.attemptId), { phase });
    }).pipe(
      Effect.provide(
        Recovery.layer.pipe(
          Layer.provide(Layer.merge(RoomRecovery.layer, noDeletionJobs)),
          Layer.provideMerge(services),
        ),
      ),
    ),
);

it.effect.each([
  { runStatus: "failed", cancelled: false, workStatus: "waiting" },
  { runStatus: "completed", cancelled: false, workStatus: "completed" },
  { runStatus: "completed", cancelled: true, workStatus: "cancelled" },
  { runStatus: "completed", cancelled: false, workStatus: "running", liveQuestion: true },
] as const)("reconciles a $runStatus Run into a $workStatus WorkItem", (input) =>
  Effect.gen(function* () {
    const snapshotId = ExecutionSnapshotId.make("snapshot:worker-restart");
    const { workItem, attempt } = yield* seedWork(snapshotId);
    const threadId = workerCaller.threadId;
    const store = yield* seedNativeThread(threadId);
    const now = yield* DateTime.now;
    const providerInstanceId = ProviderInstanceId.make("pi");
    const modelSelection = {
      instanceId: providerInstanceId,
      model: "local/fixture",
      effort: "low",
    } as const;
    assert.isTrue(
      yield* freezeExecutionSnapshot({
        snapshotId,
        bindingId: workerCaller.bindingId,
        bindingGeneration: workerCaller.generation,
        conversationId: workerCaller.conversationId,
        projectId: projectA,
        t3ThreadId: threadId,
        workspaceIdentity: {
          cwdSource: "override",
          cwd: "/fixture",
          trackedRoots: [],
          extraRoots: [],
        },
        modelSelection,
        allowedToolIds: [],
        allowedSkillIds: [],
        toolPolicyRevision: Revision.make(1),
        createdAt: at,
      }),
    );
    yield* store.apply({
      id: EventId.make("event:work-run"),
      type: "run.created",
      threadId,
      runId,
      occurredAt: now,
      payload: {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId,
        modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make("message:work-prompt"),
        rootNodeId: null,
        activeAttemptId: null,
        status: input.runStatus,
        requestedAt: now,
        startedAt: now,
        completedAt: now,
        checkpointId: null,
        contextHandoffId: null,
      },
    });
    yield* associateExecutionRun({ snapshotId, threadId, runId });
    if ("liveQuestion" in input) {
      const nodeId = NodeId.make("worker-question-node");
      const requestId = RuntimeRequestId.make("worker-question");
      yield* store.apply({
        id: EventId.make("event:worker-question-node"),
        type: "node.updated",
        threadId,
        runId,
        nodeId,
        occurredAt: now,
        payload: {
          id: nodeId,
          threadId,
          runId,
          rootNodeId: nodeId,
          parentNodeId: null,
          kind: "user_input_request",
          status: "pending",
          countsForRun: true,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: requestId,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: null,
        },
      });
      yield* store.apply({
        id: EventId.make("event:worker-question"),
        type: "runtime-request.updated",
        threadId,
        runId,
        nodeId,
        occurredAt: now,
        payload: {
          id: requestId,
          nodeId,
          kind: "user_input",
          status: "pending",
          providerTurnId: null,
          nativeRequestRef: null,
          createdAt: now,
          resolvedAt: null,
          responseCapability: {
            type: "live",
            providerSessionId: ProviderSessionId.make("lost-worker"),
          },
        },
      });
      yield* store.apply({
        id: EventId.make("event:worker-question-card"),
        type: "turn-item.updated",
        threadId,
        runId,
        nodeId,
        occurredAt: now,
        payload: {
          id: TurnItemId.make("worker-question-card"),
          threadId,
          runId,
          nodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          type: "user_input_request",
          requestId,
          status: "pending",
          title: null,
          questions: [
            {
              id: "source",
              header: "Source",
              question: "Which source?",
              multiSelect: false,
              required: true,
              options: [{ label: "Project", description: "Use the project source" }],
            },
          ],
          startedAt: now,
          completedAt: null,
          updatedAt: now,
        },
      });
      yield* Effect.gen(function* () {
        const barriers = yield* Barriers.StartupBarrierRegistry;
        const recovery = yield* Recovery.ExodusRecoveryService;
        yield* barriers.loadBarriers();
        yield* TestClock.adjust("1 second");
        assert.include(yield* readWorkAttemptInTx(attempt.attemptId), { phase: "accepted" });
        assert.deepEqual(
          (yield* store.getRuntimeRequest(threadId, requestId))?.responseCapability,
          {
            type: "live",
            providerSessionId: ProviderSessionId.make("lost-worker"),
          },
        );
        yield* recovery.recoverOnStartup();
        assert.include(yield* store.getRuntimeRequest(threadId, requestId), { status: "pending" });
        assert.deepEqual(
          (yield* store.getRuntimeRequest(threadId, requestId))?.responseCapability,
          {
            type: "message",
          },
        );
        yield* barriers.markReady;
        yield* TestClock.adjust("1 second");
        assert.include(yield* readWorkAttemptInTx(attempt.attemptId), {
          phase: "result_pending",
          terminalOutcome: null,
        });
      }).pipe(
        Effect.provide(
          Layer.merge(
            WorkReconciler.layer.pipe(Layer.provide(Layer.mock(ThreadManagementService)({}))),
            Recovery.layer.pipe(Layer.provide(Layer.merge(RoomRecovery.layer, noDeletionJobs))),
          ),
        ),
      );
      return;
    }
    if (input.runStatus === "completed") {
      yield* store.apply({
        id: EventId.make("event:work-result"),
        type: "message.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          id: MessageId.make("result:work"),
          threadId,
          runId,
          nodeId: null,
          role: "assistant",
          text: "Worker result",
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
          createdBy: "agent",
          creationSource: "provider",
        },
      });
    }
    if (input.cancelled)
      yield* cancelWorkItemInTx({ workItemId: workItem.workItemId, expectedVersion: null });
    const report = yield* Effect.flatMap(Recovery.ExodusRecoveryService, (recovery) =>
      recovery.recoverOnStartup(),
    ).pipe(
      Effect.provide(
        Recovery.layer.pipe(Layer.provide(Layer.merge(RoomRecovery.layer, noDeletionJobs))),
      ),
    );
    assert.equal(report.workRecovery.attemptsChanged, 1);
    assert.include(yield* readWorkItemInTx(workItem.workItemId), { status: input.workStatus });
    assert.include(yield* readWorkAttemptInTx(attempt.attemptId), {
      phase: "result_committed",
      terminalOutcome: input.runStatus,
      isArchivedLateResult: input.cancelled,
    });
  }).pipe(Effect.provide(services)),
);

it.effect(
  "ignores corrupt non-JSON outbox payloads during startup recovery instead of aborting",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
      INSERT INTO orchestration_v2_effect_outbox (
        effect_id, command_id, thread_id, effect_type, payload_json, status,
        attempt_count, available_at, created_at, updated_at
      ) VALUES (
        'effect:corrupt-json', 'cmd:corrupt-json', 'thread:corrupt-json', 'provider-turn.start',
        '{corrupt-json', 'pending', 0, ${at}, ${at}, ${at}
      )
    `;
      const report = yield* Effect.flatMap(Recovery.ExodusRecoveryService, (recovery) =>
        recovery.recoverOnStartup(),
      ).pipe(
        Effect.provide(
          Recovery.layer.pipe(Layer.provide(Layer.merge(RoomRecovery.layer, noDeletionJobs))),
        ),
      );
      assert.deepEqual(report.phaseOrder, [
        "barriers",
        "provider_and_observation",
        "domain_reconciliation",
        "ready_for_dispatch",
      ]);
    }).pipe(Effect.provide(services)),
);
