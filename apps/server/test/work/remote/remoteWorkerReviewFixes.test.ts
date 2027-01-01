import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type ExecutionCallerContext,
} from "@exodus/contracts/access";
import { ToolId } from "@exodus/contracts/execution";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  AuthSessionId,
  BindingId,
  BotId,
  ConversationId,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  RequestId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { WorkAnswerRuntimeRequestCommand } from "@exodus/contracts/work";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { McpSchema, McpServer } from "effect/ai";

import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { putInboundPeerWorkerGrant } from "../../../src/access/project-grants/InboundPeerWorkerGrants.ts";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import * as AuthSessions from "../../../src/access/session/store/AuthSessions.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import * as CommandAdmissionModule from "../../../src/execution/binding/CommandAdmission.ts";
import {
  RuntimeRequestActor,
  RuntimeRequestBotActor,
} from "../../../src/execution/binding/executionDispatch.ts";
import * as EffectOutbox from "../../../src/execution/outbox/EffectOutbox.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";
import * as ThreadSearch from "../../../src/execution/streams/ThreadSearch.ts";
import * as ThreadCommandExecutor from "../../../src/execution/kernel/ThreadCommandExecutor.ts";
import { ThreadManagementService } from "../../../src/execution/threads/ThreadManagementService.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as McpInvocationContext from "../../../src/protocol/command/McpInvocationContext.ts";
import * as McpHttpServer from "../../../src/transport/mcp/server/McpHttpServer.ts";
import * as McpToolAccessTestkit from "../../transport/mcp/access/McpToolAccess.testkit.ts";
import { readWorkAttemptInTx } from "../../../src/work/item/workReads.ts";
import {
  enforceUsageBudgetsInTx,
  readBudgetStatus,
  recordUsageCostInTx,
  type UsagePeriodCheck,
} from "../../../src/execution/usage/usageBudget.ts";
import { settleUnstartedCancellationInTx } from "../../../src/work/item/workStore.ts";
import * as DueHint from "../../../src/platform/clock/DueHint.ts";
import { ObservationExecutionDueHint } from "../../../src/platform/clock/SchedulerDueHints.ts";
import { answerWorkRuntimeRequest } from "../../../src/work/item/workRuntimeRequestAnswer.ts";
import {
  escalateRemoteWorkerQuestion,
  reserveRemoteDispatch,
  remoteReturnNoticeId,
  remoteReturnStorageId,
} from "../../../src/work/remote/remoteAttemptSettlement.ts";
import {
  acceptRemoteWorkerLease,
  answerRemoteWorkerLease,
  readRemoteWorkerLease,
  RemoteWorkerExecutor,
  stopRemoteWorkerLease,
  type ExecutorReceipt,
  type RemotePeerCaller,
  type RemoteWorkerExecutorShape,
} from "../../../src/work/remote/remoteLease.ts";
import {
  answerRemoteWorkerAttempt,
  driveRemoteAttempt,
  reconcileRemoteWorkers,
  RemoteDispatchCapability,
  RemoteWorkerPeer,
  type RemoteWorkerPeerShape,
} from "../../../src/work/remote/remoteWorkerDriver.ts";

const T0 = IsoDateTime.make("2026-01-01T00:00:00.000Z");
const T1 = IsoDateTime.make("2026-01-01T00:01:00.000Z");
const ENV_ID = EnvironmentId.make("env-remote-rev");
const BOT_ID = BotId.make("bot-remote-rev");
const OTHER_BOT_ID = BotId.make("bot-other-rev");
const CONV_ID = ConversationId.make("conv-remote-rev");
const OTHER_CONV_ID = ConversationId.make("conv-other-rev");
const MAIN_BINDING_ID = BindingId.make("binding-main-rev");
const OTHER_BINDING_ID = BindingId.make("binding-other-rev");
const MAIN_THREAD_ID = ThreadId.make("thread-main-rev");
const OTHER_THREAD_ID = ThreadId.make("thread-other-rev");
const PROJECT_ID = ProjectId.make("proj-remote-rev");
const INSTANCE_ID = ProviderInstanceId.make("pi-local");
const PEER: RemotePeerCaller = { sessionId: "peer-rev", access: "full-access" };
const OWNER = verifyHumanOperatePrincipal({
  sessionId: "owner-rev",
  subject: "owner",
  scopes: [AuthAccessWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
})!;
const GRANT_KEY = {
  peerSessionId: AuthSessionId.make(PEER.sessionId),
  delegatedAlias: BOT_ID,
  projectId: PROJECT_ID,
};
const PROFILE = {
  modelSelection: {
    instanceId: INSTANCE_ID,
    model: "local/scripted",
    effort: "off" as const,
  },
  workspaceStrategy: "project_root" as const,
  access: "auto-accept-edits" as const,
  allowedToolIds: [ToolId.make("read"), ToolId.make("bash")],
};

const seedSenderBase = Effect.fn("ReviewFixesTest.seedSenderBase")(function* (room = false) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_projects (
      project_id, title, workspace_root, scripts_json, created_at, updated_at
    ) VALUES (${PROJECT_ID}, 'Sender Project', '/tmp/proj', '[]', ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main,
      default_provider_instance_id, default_model, version, created_at, updated_at
    ) VALUES
      (${BOT_ID}, 'Origin Bot', 'blue', 'active', 1, 'pi', 'local/model', 1, ${T0}, ${T0}),
      (${OTHER_BOT_ID}, 'Other Bot', 'green', 'active', 0, 'pi', 'local/model', 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES
      (${CONV_ID}, ${room ? "room" : "main"}, ${room ? null : BOT_ID}, ${room ? "ops" : null}, 1, ${T0}, ${T0}),
      (${OTHER_CONV_ID}, 'main', ${OTHER_BOT_ID}, NULL, 1, ${T0}, ${T0})
  `;
  if (room) {
    yield* sql`INSERT INTO exodus_rooms
      (room_id, conversation_id, name, coordinator_bot_id, project_id, revision, created_at, updated_at)
      VALUES ('ops', ${CONV_ID}, 'Ops', ${BOT_ID}, ${PROJECT_ID}, 1, ${T0}, ${T0})`;
    yield* sql`INSERT INTO exodus_room_members (room_id, bot_id, status, revision, joined_at, updated_at)
      VALUES ('ops', ${BOT_ID}, 'active', 1, ${T0}, ${T0})`;
  }
  yield* sql`
    INSERT INTO exodus_threads (thread_id, payload_json) VALUES
      (${MAIN_THREAD_ID}, ${JSON.stringify({ id: MAIN_THREAD_ID, projectId: null, title: "Origin Thread", interactionMode: "default", createdAt: T0, updatedAt: T0, archivedAt: null, deletedAt: null })}),
      (${OTHER_THREAD_ID}, ${JSON.stringify({ id: OTHER_THREAD_ID, projectId: null, title: "Other Thread", interactionMode: "default", createdAt: T0, updatedAt: T0, archivedAt: null, deletedAt: null })})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      environment_id, status, version, created_at, updated_at
    ) VALUES
      (${MAIN_BINDING_ID}, ${CONV_ID}, ${BOT_ID}, ${room ? "room_member" : "bot_main"}, 1, ${room ? PROJECT_ID : null}, '/tmp', ${MAIN_THREAD_ID}, 'local', 'valid', 1, ${T0}, ${T0}),
      (${OTHER_BINDING_ID}, ${OTHER_CONV_ID}, ${OTHER_BOT_ID}, 'bot_main', 1, NULL, '/tmp', ${OTHER_THREAD_ID}, 'local', 'valid', 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_ssh_managed_peers (
      connection_key, alias, hostname, environment_id, enabled, created_at, updated_at
    ) VALUES ('ssh-rev', 'rev', 'rev.example', ${ENV_ID}, 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_bot_host_grants (
      bot_id, environment_id, project_key, project_id, capability_ceiling_json, status, revision, created_at, updated_at
    ) VALUES (${BOT_ID}, ${ENV_ID}, ${PROJECT_ID}, ${PROJECT_ID}, '["read","dispatch"]', 'active', 1, ${T0}, ${T0})
  `;
});

const insertRemoteAttempt = Effect.fn("ReviewFixesTest.insertRemoteAttempt")(function* (input: {
  readonly workItemId: WorkItemId;
  readonly attemptId: WorkAttemptId;
}) {
  const sql = yield* SqlClient.SqlClient;
  const workerBindingId = BindingId.make(`binding-${input.attemptId}`);
  const childThreadId = ThreadId.make(`thread-${input.attemptId}`);
  const receiptKey = `remote-worker:${input.attemptId}`;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at, environment_id
    ) VALUES (
      ${workerBindingId}, NULL, ${BOT_ID}, 'ephemeral_worker', 1,
      ${PROJECT_ID}, '/remote', ${childThreadId}, 'valid', 1, ${T0}, ${T0}, ${ENV_ID}
    )
  `;
  yield* sql`
    INSERT INTO exodus_work_items (
      work_item_id, title, goal, completion_condition,
      origin_conversation_id, origin_binding_id, origin_message_id,
      origin_initiator_kind, origin_initiator_bot_id, origin_delivery_id,
      origin_audience_json, responsible_bot_id, project_id,
      target_environment_id, remote_project_id, workspace_strategy,
      current_attempt_id, result_source_id, result_source_revision,
      artifacts_json, status, waiting_reason, rejection_reason,
      version, created_at, updated_at
    ) VALUES (
      ${input.workItemId}, 'Remote Task', 'Run remote task', 'Done',
      ${CONV_ID}, ${MAIN_BINDING_ID}, NULL,
      'bot', ${BOT_ID}, NULL,
      ${JSON.stringify({ kind: "bot_private", botId: BOT_ID })}, ${BOT_ID}, ${PROJECT_ID},
      ${ENV_ID}, ${PROJECT_ID}, 'project_root',
      NULL, NULL, NULL,
      '[]', 'open', NULL, NULL,
      1, ${T0}, ${T0}
    )
  `;
  yield* sql`
    INSERT INTO exodus_work_attempts (
      attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id,
      launch_mode, parent_run_id, delegated_task_id, run_id, execution_snapshot_id,
      phase, terminal_outcome, result_source_id, result_source_revision, failure_reason,
      is_archived_late_result, target_environment_id, remote_project_id, workspace_strategy,
      dispatch_receipt_key, remote_run_json, completion_wake, remote_allowed_tool_ids_json,
      version, created_at, updated_at
    ) VALUES (
      ${input.attemptId}, ${input.workItemId}, 1, ${workerBindingId}, ${childThreadId},
      'idle_standalone', NULL, NULL, NULL, NULL,
      'accepted', NULL, NULL, NULL, NULL,
      0, ${ENV_ID}, ${PROJECT_ID}, 'project_root',
      ${receiptKey}, NULL, 'origin', '["read"]',
      1, ${T0}, ${T0}
    )
  `;
  yield* sql`
    UPDATE exodus_work_items SET current_attempt_id = ${input.attemptId}
    WHERE work_item_id = ${input.workItemId}
  `;
  return { workerBindingId, childThreadId, receiptKey };
});

const dayLimit: UsagePeriodCheck = {
  period: "day",
  scope: "bot",
  maxCostUnits: 10,
  maxTokens: 50,
  enforcement: "hard",
};
const budget = (botId = BOT_ID, periods: ReadonlyArray<UsagePeriodCheck> = [dayLimit]) =>
  enforceUsageBudgetsInTx({
    botId,
    periods,
    maxCostUnitsPerWindow: null,
    quotaWindowMs: 0,
  });

it.effect("holds remote admission reservations across usage windows and isolates Bot scope", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-02-02T00:00:00.000Z"));
    yield* seedSenderBase();
    const sql = yield* SqlClient.SqlClient;
    const workItemId = WorkItemId.make("work-remote-budget");
    const attemptId = WorkAttemptId.make("att-remote-budget");
    const { receiptKey } = yield* insertRemoteAttempt({ workItemId, attemptId });
    const unsettled = {
      kind: "unknown",
      reason: "An outstanding remote Worker has not settled its usage",
      retry: { kind: "settlement" },
    } as const;
    assert.deepEqual(yield* budget(), unsettled);
    assert.isUndefined(yield* budget(OTHER_BOT_ID));
    assert.deepEqual(yield* budget(OTHER_BOT_ID, [{ ...dayLimit, scope: "global" }]), unsettled);
    assert.isUndefined(yield* budget(BOT_ID, []));
    assert.isUndefined(yield* budget(BOT_ID, [{ ...dayLimit, enforcement: "soft" }]));
    assert.deepEqual(
      (yield* readBudgetStatus({ botId: BOT_ID, periods: [{ ...dayLimit, enforcement: "soft" }] }))
        .alerts,
      [
        { period: "day", scope: "bot", limit: "cost", kind: "unknown" },
        { period: "day", scope: "bot", limit: "tokens", kind: "unknown" },
      ],
    );
    assert.deepEqual(
      yield* enforceUsageBudgetsInTx({
        botId: BOT_ID,
        periods: [],
        maxCostUnitsPerWindow: 10,
        quotaWindowMs: 86_400_000,
      }),
      unsettled,
    );
    const prior = yield* readWorkAttemptInTx(attemptId);
    if (!prior) return yield* Effect.die("Expected remote Attempt");
    assert.equal((yield* reserveRemoteDispatch(prior, T1))?.phase, "dispatch_unknown");
    yield* TestClock.setTime(Date.parse("2026-03-02T00:00:00.000Z"));
    assert.deepEqual(yield* budget(), unsettled);
    assert.deepEqual(yield* sql`SELECT run_id FROM exodus_usage_cost_ledger`, []);
    // A terminal Work projection is not a settlement when a known remote Run
    // exists and its exact usage receipt is missing.
    yield* sql`
      UPDATE exodus_work_attempts SET phase = 'result_committed',
        terminal_outcome = 'cancelled', run_id = 'remote-run-budget'
      WHERE attempt_id = ${attemptId}
    `;
    assert.deepEqual(yield* budget(), unsettled);
    const usage = {
      runId: `remote:${receiptKey}`,
      botId: BOT_ID,
      providerInstanceId: `remote:${ENV_ID}`,
      occurredAt: DateTime.formatIso(yield* DateTime.now),
      inputTokens: 3,
      outputTokens: 4,
      costUnits: 1,
      costState: "known" as const,
      tokenState: "known" as const,
    };
    yield* recordUsageCostInTx({ ...usage, attemptId: "not-this-attempt" });
    assert.deepEqual(yield* budget(), unsettled);
    yield* recordUsageCostInTx({ ...usage, attemptId });
    assert.isUndefined(yield* budget());
    assert.equal((yield* budget(BOT_ID, [{ ...dayLimit, maxTokens: 7 }]))?.kind, "exceeded");
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("releases a remote reservation only on proven pre-dispatch cancellation", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-02-02T00:00:00.000Z"));
    yield* seedSenderBase();
    const sql = yield* SqlClient.SqlClient;
    const workItemId = WorkItemId.make("work-remote-budget-cancel");
    const attemptId = WorkAttemptId.make("att-remote-budget-cancel");
    yield* insertRemoteAttempt({ workItemId, attemptId });
    assert.equal((yield* budget())?.kind, "unknown");
    const hint = DueHint.make();
    const version = yield* hint.version;
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE exodus_work_items SET status = 'cancelled' WHERE work_item_id = ${workItemId}`;
          assert.equal(
            (yield* settleUnstartedCancellationInTx(attemptId, T1))?.phase,
            "result_committed",
          );
          assert.equal(yield* hint.version, version);
        }),
      )
      .pipe(Effect.provideService(ObservationExecutionDueHint, hint));
    assert.equal(yield* hint.version, version + 1);
    assert.isUndefined(yield* budget());
    assert.deepEqual(yield* sql`SELECT run_id FROM exodus_usage_cost_ledger`, []);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

const seedReceiver = Effect.fn("ReviewFixesTest.seedReceiver")(function* (workspaceRoot: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_projects (
      project_id, title, workspace_root, scripts_json, created_at, updated_at
    ) VALUES (${PROJECT_ID}, 'Remote Project', ${workspaceRoot}, '[]', ${T0}, ${T0})
  `;
  const auth = yield* AuthSessions.AuthSessionRepository;
  const now = yield* DateTime.now;
  yield* auth.create({
    sessionId: AuthSessionId.make(PEER.sessionId),
    subject: "mcp-client",
    method: "bearer-access-token",
    scopes: [],
    client: {
      label: "rev peer",
      ipAddress: null,
      userAgent: null,
      deviceType: "bot",
      os: null,
      browser: null,
    },
    issuedAt: now,
    expiresAt: DateTime.addDuration(now, Duration.hours(1)),
    peerLinkAttested: true,
  });
  yield* putInboundPeerWorkerGrant(
    {
      ...GRANT_KEY,
      profile: PROFILE,
      expectedRevision: null,
    },
    OWNER,
  );
});

const makeReceiverPeer = (
  runReceiver: <A, E>(
    eff: Effect.Effect<A, E, SqlClient.SqlClient | AuthSessions.AuthSessionRepository>,
  ) => Effect.Effect<A, E>,
): RemoteWorkerPeerShape => ({
  accept: (_envId, input) =>
    runReceiver(acceptRemoteWorkerLease(input, T1, PEER)).pipe(
      Effect.mapError((e) => (e === "denied" ? "denied" : "unavailable")),
    ),
  status: (_envId, receiptKey) =>
    runReceiver(readRemoteWorkerLease(receiptKey, PEER)).pipe(
      Effect.mapError((e) => (e === "denied" ? "denied" : "unavailable")),
    ),
  stop: (_envId, receiptKey) =>
    runReceiver(stopRemoteWorkerLease(receiptKey, T1, PEER)).pipe(
      Effect.mapError((e) => (e === "denied" ? "denied" : "unavailable")),
    ),
  answer: (_envId, input) =>
    runReceiver(answerRemoteWorkerLease(input, T1, PEER)).pipe(
      Effect.mapError((e) => (e === "denied" ? "denied" : "unavailable")),
    ),
  inspect: () => Effect.fail("unavailable"),
});

it.effect(
  "P1-H2: claim-only unknown state stops an actually-running remote worker on cancel and converges cleanly",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "rev-h2-run-" });
        const receipts = new Map<string, ExecutorReceipt>();
        const stops: string[] = [];

        const fakeExecutor: RemoteWorkerExecutorShape = {
          accept: (input, scope) =>
            Effect.gen(function* () {
              // Simulate native worker starting, then post-start unavailability before lease row commit!
              receipts.set(input.receiptKey, {
                phase: "running",
                threadId: `remote-thread:${input.receiptKey}`,
                bindingId: `remote-binding:${input.receiptKey}`,
                runId: `remote-run:${input.receiptKey}`,
                workspacePath: scope.projectRoot,
                projectRoot: scope.projectRoot,
                resultText: null,
                diffRef: null,
                commitRef: null,
                usage: null,
                returns: [],
              });
              return yield* Effect.fail("unavailable" as const);
            }),
          read: (key) => Effect.succeed(receipts.get(key) ?? null),
          stop: (key) =>
            Effect.gen(function* () {
              stops.push(key);
              const current = receipts.get(key);
              if (!current) return yield* Effect.fail("unknown" as const);
              const cancelled: ExecutorReceipt = { ...current, phase: "cancelled", returns: [] };
              receipts.set(key, cancelled);
              return cancelled;
            }),
        };

        const receiverDb = NodeSqliteClient.layer({ filename: ":memory:" });
        const receiverLayer = Layer.mergeAll(
          AuthSessions.layer.pipe(Layer.provideMerge(receiverDb)),
          Layer.succeed(RemoteWorkerExecutor, fakeExecutor),
        );
        const receiverCtx = yield* Layer.build(receiverLayer);
        const runReceiver = <A, E>(
          eff: Effect.Effect<A, E, SqlClient.SqlClient | AuthSessions.AuthSessionRepository>,
        ) => eff.pipe(Effect.provide(receiverCtx));
        yield* runReceiver(seedReceiver(workspaceRoot));

        const senderCtx = yield* Layer.build(NodeSqliteClient.layer({ filename: ":memory:" }));
        const peer = makeReceiverPeer(runReceiver);
        const runSender = <A, E>(eff: Effect.Effect<A, E, SqlClient.SqlClient>) =>
          eff.pipe(
            Effect.provideService(RemoteDispatchCapability, { allows: () => true }),
            Effect.provideService(RemoteWorkerPeer, peer),
            Effect.provide(senderCtx),
          );

        const workItemId = WorkItemId.make("work-rev-h2-running");
        const attemptId = WorkAttemptId.make("att-rev-h2-running");
        yield* runSender(seedSenderBase());
        const { receiptKey } = yield* runSender(insertRemoteAttempt({ workItemId, attemptId }));

        // 1. First dispatch commits claim on receiver, starts native worker, returns unknown (no lease row!).
        yield* runSender(driveRemoteAttempt(attemptId));
        const afterFirst = yield* runSender(readWorkAttemptInTx(attemptId));
        assert.equal(afterFirst?.phase, "dispatch_unknown");
        const leaseRowsBeforeStop = yield* runReceiver(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            return yield* sql`SELECT receipt_key FROM exodus_remote_worker_leases WHERE receipt_key = ${receiptKey}`;
          }),
        );
        assert.equal(leaseRowsBeforeStop.length, 0);

        // 2. Human cancels work item -> reconcileRemoteWorkers calls stopRemoteWorkerLease ->
        //    recovers lease row AND calls executor.stop(receiptKey), settling cleanly!
        yield* runSender(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`UPDATE exodus_work_items SET status = 'cancelled' WHERE work_item_id = ${workItemId}`;
          }),
        );
        const hasMore = yield* runSender(reconcileRemoteWorkers());
        assert.isFalse(hasMore);
        assert.deepEqual(stops, [receiptKey]);
        assert.equal(receipts.get(receiptKey)?.phase, "cancelled");
        const settled = yield* runSender(readWorkAttemptInTx(attemptId));
        assert.equal(settled?.phase, "result_committed");
        assert.equal(settled?.terminalOutcome, "cancelled");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each(["cancelled", "revoked"] as const)(
  "P1-H2: claim-only unknown state with never-started remote worker converges on %s without infinite polling",
  (trigger) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: `rev-h2-${trigger}-` });
        const stops: string[] = [];

        const neverStartedExecutor: RemoteWorkerExecutorShape = {
          accept: () => Effect.fail("unavailable" as const),
          read: () => Effect.succeed(null),
          stop: (key) =>
            Effect.sync(() => {
              stops.push(key);
            }).pipe(Effect.andThen(Effect.fail("unknown" as const))),
        };

        const receiverDb = NodeSqliteClient.layer({ filename: ":memory:" });
        const receiverLayer = Layer.mergeAll(
          AuthSessions.layer.pipe(Layer.provideMerge(receiverDb)),
          Layer.succeed(RemoteWorkerExecutor, neverStartedExecutor),
        );
        const receiverCtx = yield* Layer.build(receiverLayer);
        const runReceiver = <A, E>(
          eff: Effect.Effect<A, E, SqlClient.SqlClient | AuthSessions.AuthSessionRepository>,
        ) => eff.pipe(Effect.provide(receiverCtx));
        yield* runReceiver(seedReceiver(workspaceRoot));

        const senderCtx = yield* Layer.build(NodeSqliteClient.layer({ filename: ":memory:" }));
        const peer = makeReceiverPeer(runReceiver);
        const runSender = <A, E>(eff: Effect.Effect<A, E, SqlClient.SqlClient>) =>
          eff.pipe(
            Effect.provideService(RemoteDispatchCapability, { allows: () => true }),
            Effect.provideService(RemoteWorkerPeer, peer),
            Effect.provide(senderCtx),
          );

        const workItemId = WorkItemId.make(`work-rev-h2-${trigger}`);
        const attemptId = WorkAttemptId.make(`att-rev-h2-${trigger}`);
        yield* runSender(seedSenderBase());
        const { receiptKey } = yield* runSender(insertRemoteAttempt({ workItemId, attemptId }));

        // 1. First dispatch leaves claim on receiver with no lease row and no worker; sender enters dispatch_unknown.
        yield* runSender(driveRemoteAttempt(attemptId));
        assert.equal((yield* runSender(readWorkAttemptInTx(attemptId)))?.phase, "dispatch_unknown");

        // 2. Trigger human cancel or sender-side grant revocation.
        yield* runSender(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            if (trigger === "cancelled") {
              yield* sql`UPDATE exodus_work_items SET status = 'cancelled' WHERE work_item_id = ${workItemId}`;
            } else {
              yield* sql`UPDATE exodus_bot_host_grants SET status = 'revoked', revision = 2, revoked_at = ${T1}`;
            }
          }),
        );

        // 3. Reconcile stops, fences claim, converges to result_committed/cancelled, and stops polling!
        const hasMore = yield* runSender(reconcileRemoteWorkers());
        assert.isFalse(hasMore);
        assert.deepEqual(stops, [receiptKey]);
        const settled = yield* runSender(readWorkAttemptInTx(attemptId));
        assert.equal(settled?.phase, "result_committed");
        assert.equal(settled?.terminalOutcome, "cancelled");

        // 4. Late accept retry with same receiptKey is denied because claim was fenced.
        const lateAccept = yield* runReceiver(
          acceptRemoteWorkerLease(
            {
              receiptKey,
              delegatedBotId: BOT_ID,
              workspaceStrategy: "project_root",
              projectId: PROJECT_ID,
              prompt: "Run remote task",
              allowedToolIds: [ToolId.make("read")],
              completionWake: "origin",
            },
            T1,
            PEER,
          ),
        ).pipe(Effect.result);
        assert.equal(lateAccept._tag, "Failure");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "P1-H5: two attempts reusing the same remote native requestId do not collide and route answers independently",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "rev-h5-collision-" });
        const sharedRequestId = RuntimeRequestId.make("req-shared-1");
        const receipts = new Map<string, ExecutorReceipt>();
        const answeredCalls: Array<{ receiptKey: string; returnId: string; answer: string }> = [];

        const fakeExecutor: RemoteWorkerExecutorShape = {
          accept: (input, scope) =>
            Effect.sync(() => {
              const receipt: ExecutorReceipt = {
                phase: "running",
                threadId: `remote-thread:${input.receiptKey}`,
                bindingId: `remote-binding:${input.receiptKey}`,
                runId: `remote-run:${input.receiptKey}`,
                workspacePath: scope.projectRoot,
                projectRoot: scope.projectRoot,
                resultText: null,
                diffRef: null,
                commitRef: null,
                usage: null,
                returns: [
                  {
                    returnId: sharedRequestId,
                    kind: "question",
                    audience: "user",
                    prompt: `Question for ${input.receiptKey}`,
                  },
                ],
              };
              receipts.set(input.receiptKey, receipt);
              return receipt;
            }),
          read: (key) => Effect.succeed(receipts.get(key) ?? null),
          stop: (key) => Effect.succeed({ ...receipts.get(key)!, phase: "cancelled", returns: [] }),
          answer: (input) =>
            Effect.sync(() => {
              const answerText =
                input.response.kind === "user_input"
                  ? String(Object.values(input.response.answers)[0] ?? "")
                  : input.response.decision;
              answeredCalls.push({
                receiptKey: input.receiptKey,
                returnId: input.returnId,
                answer: answerText,
              });
              const updated: ExecutorReceipt = {
                ...receipts.get(input.receiptKey)!,
                phase: "completed",
                resultText: `answered:${answerText}`,
                returns: [],
              };
              receipts.set(input.receiptKey, updated);
              return { receipt: updated, alreadyResolved: false };
            }),
        };

        const receiverDb = NodeSqliteClient.layer({ filename: ":memory:" });
        const receiverLayer = Layer.mergeAll(
          AuthSessions.layer.pipe(Layer.provideMerge(receiverDb)),
          Layer.succeed(RemoteWorkerExecutor, fakeExecutor),
        );
        const receiverCtx = yield* Layer.build(receiverLayer);
        const runReceiver = <A, E>(
          eff: Effect.Effect<A, E, SqlClient.SqlClient | AuthSessions.AuthSessionRepository>,
        ) => eff.pipe(Effect.provide(receiverCtx));
        yield* runReceiver(seedReceiver(workspaceRoot));

        const senderCtx = yield* Layer.build(NodeSqliteClient.layer({ filename: ":memory:" }));
        const peer = makeReceiverPeer(runReceiver);
        const runSender = <A, E>(eff: Effect.Effect<A, E, SqlClient.SqlClient>) =>
          eff.pipe(
            Effect.provideService(RemoteDispatchCapability, { allows: () => true }),
            Effect.provideService(RemoteWorkerPeer, peer),
            Effect.provide(senderCtx),
          );

        const workA = WorkItemId.make("work-rev-h5-a");
        const attA = WorkAttemptId.make("att-rev-h5-a");
        const workB = WorkItemId.make("work-rev-h5-b");
        const attB = WorkAttemptId.make("att-rev-h5-b");
        yield* runSender(seedSenderBase());
        const a = yield* runSender(insertRemoteAttempt({ workItemId: workA, attemptId: attA }));
        const b = yield* runSender(insertRemoteAttempt({ workItemId: workB, attemptId: attB }));

        yield* runSender(driveRemoteAttempt(attA));
        yield* runSender(driveRemoteAttempt(attB));

        // Verify both returns and both notices are persisted without PK collision!
        const dbCheck = yield* runSender(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const returns = yield* sql<{ readonly return_id: string; readonly attempt_id: string }>`
              SELECT return_id, attempt_id FROM exodus_remote_worker_returns ORDER BY attempt_id
            `;
            const notices = yield* sql<{ readonly notice_id: string; readonly attempt_id: string }>`
              SELECT notice_id, attempt_id FROM exodus_remote_worker_notices ORDER BY attempt_id
            `;
            return { returns, notices };
          }),
        );
        assert.deepEqual(dbCheck.returns, [
          { return_id: remoteReturnStorageId(attA, sharedRequestId), attempt_id: attA },
          { return_id: remoteReturnStorageId(attB, sharedRequestId), attempt_id: attB },
        ]);
        assert.deepEqual(dbCheck.notices, [
          { notice_id: remoteReturnNoticeId(attA, sharedRequestId), attempt_id: attA },
          { notice_id: remoteReturnNoticeId(attB, sharedRequestId), attempt_id: attB },
        ]);

        // Answer both attempts independently with the shared native requestId.
        yield* runSender(
          answerRemoteWorkerAttempt({
            workItemId: workA,
            attemptId: attA,
            childThreadId: a.childThreadId,
            runtimeRequestId: sharedRequestId,
            response: { kind: "user_input", answers: { [sharedRequestId]: "answer-A" } },
          }).pipe(
            Effect.provideService(RuntimeRequestActor, "user"),
            Effect.provideService(RuntimeRequestBotActor, undefined),
          ),
        );
        yield* runSender(
          answerRemoteWorkerAttempt({
            workItemId: workB,
            attemptId: attB,
            childThreadId: b.childThreadId,
            runtimeRequestId: sharedRequestId,
            response: { kind: "user_input", answers: { [sharedRequestId]: "answer-B" } },
          }).pipe(
            Effect.provideService(RuntimeRequestActor, "user"),
            Effect.provideService(RuntimeRequestBotActor, undefined),
          ),
        );

        assert.deepEqual(answeredCalls, [
          { receiptKey: a.receiptKey, returnId: sharedRequestId, answer: "answer-A" },
          { receiptKey: b.receiptKey, returnId: sharedRequestId, answer: "answer-B" },
        ]);
        assert.equal(
          (yield* runSender(readWorkAttemptInTx(attA)))?.remoteRun?.resultText,
          "answered:answer-A",
        );
        assert.equal(
          (yield* runSender(readWorkAttemptInTx(attB)))?.remoteRun?.resultText,
          "answered:answer-B",
        );
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "P2-H5: committed remote answer command replays idempotently offline without sending a duplicate RPC",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "rev-h5-replay-" });
        const reqId = RuntimeRequestId.make("req-replay-1");
        let answerCalls = 0;
        const receipts = new Map<string, ExecutorReceipt>();

        const fakeExecutor: RemoteWorkerExecutorShape = {
          accept: (input, scope) =>
            Effect.sync(() => {
              const receipt: ExecutorReceipt = {
                phase: "running",
                threadId: `remote-thread:${input.receiptKey}`,
                bindingId: `remote-binding:${input.receiptKey}`,
                runId: `remote-run:${input.receiptKey}`,
                workspacePath: scope.projectRoot,
                projectRoot: scope.projectRoot,
                resultText: null,
                diffRef: null,
                commitRef: null,
                usage: null,
                returns: [
                  {
                    returnId: reqId,
                    kind: "question",
                    audience: "user",
                    prompt: "Need confirmation",
                  },
                ],
              };
              receipts.set(input.receiptKey, receipt);
              return receipt;
            }),
          read: (key) => Effect.succeed(receipts.get(key) ?? null),
          stop: (key) => Effect.succeed({ ...receipts.get(key)!, phase: "cancelled", returns: [] }),
          answer: (input) =>
            Effect.sync(() => {
              answerCalls += 1;
              const updated: ExecutorReceipt = {
                ...receipts.get(input.receiptKey)!,
                phase: "completed",
                resultText: "done",
                returns: [],
              };
              receipts.set(input.receiptKey, updated);
              return { receipt: updated, alreadyResolved: false };
            }),
        };

        const receiverDb = NodeSqliteClient.layer({ filename: ":memory:" });
        const receiverLayer = Layer.mergeAll(
          AuthSessions.layer.pipe(Layer.provideMerge(receiverDb)),
          Layer.succeed(RemoteWorkerExecutor, fakeExecutor),
        );
        const receiverCtx = yield* Layer.build(receiverLayer);
        const runReceiver = <A, E>(
          eff: Effect.Effect<A, E, SqlClient.SqlClient | AuthSessions.AuthSessionRepository>,
        ) => eff.pipe(Effect.provide(receiverCtx));
        yield* runReceiver(seedReceiver(workspaceRoot));

        const sqliteLayer = NodeSqliteClient.layer({ filename: ":memory:" });
        const senderLayer = CommandAdmissionModule.layer.pipe(
          Layer.provideMerge(OrchestrationEventStore.layer),
          Layer.provideMerge(EffectOutbox.layer),
          Layer.provideMerge(sqliteLayer),
        );
        const senderCtx = yield* Layer.build(senderLayer);
        const onlinePeer = makeReceiverPeer(runReceiver);
        const offlinePeer: RemoteWorkerPeerShape = {
          accept: () => Effect.die("offline peer must not be called on replay"),
          status: () => Effect.die("offline peer must not be called on replay"),
          stop: () => Effect.die("offline peer must not be called on replay"),
          answer: () => Effect.fail("unreachable"),
          inspect: () => Effect.fail("unreachable"),
        };

        const workItemId = WorkItemId.make("work-rev-h5-replay");
        const attemptId = WorkAttemptId.make("att-rev-h5-replay");
        const { childThreadId } = yield* Effect.gen(function* () {
          yield* seedSenderBase();
          const inserted = yield* insertRemoteAttempt({ workItemId, attemptId });
          yield* driveRemoteAttempt(attemptId);
          return inserted;
        }).pipe(
          Effect.provideService(RemoteDispatchCapability, { allows: () => true }),
          Effect.provideService(RemoteWorkerPeer, onlinePeer),
          Effect.provide(senderCtx),
        );

        const commandRequestId = RequestId.make("cmd-remote-replay-1");
        const envelope: CommandEnvelope<typeof WorkAnswerRuntimeRequestCommand> = {
          command: WorkAnswerRuntimeRequestCommand,
          requestId: commandRequestId,
          payload: {
            workItemId,
            attemptId,
            childThreadId,
            runtimeRequestId: reqId,
            response: { kind: "user_input", answers: { [reqId]: "yes" } },
          },
        };

        // 1. First execution hits remote peer and commits receipt.
        const firstReceipt = yield* Effect.gen(function* () {
          const admission = yield* CommandAdmissionModule.CommandAdmission;
          return yield* answerWorkRuntimeRequest(admission, envelope);
        }).pipe(
          Effect.provideService(RuntimeRequestActor, "user"),
          Effect.provideService(RuntimeRequestBotActor, undefined),
          Effect.provideService(RemoteWorkerPeer, onlinePeer),
          Effect.provide(senderCtx),
        );
        assert.equal(firstReceipt.outcome.kind, "success");
        assert.equal(answerCalls, 1);

        // 2. Replay exact same envelope while remote peer is OFFLINE -> returns exact committed receipt!
        const replayedReceipt = yield* Effect.gen(function* () {
          const admission = yield* CommandAdmissionModule.CommandAdmission;
          return yield* answerWorkRuntimeRequest(admission, envelope);
        }).pipe(
          Effect.provideService(RuntimeRequestActor, "user"),
          Effect.provideService(RuntimeRequestBotActor, undefined),
          Effect.provideService(RemoteWorkerPeer, offlinePeer),
          Effect.provide(senderCtx),
        );
        assert.deepEqual(replayedReceipt, firstReceipt);
        assert.equal(answerCalls, 1);

        // 3. Replay same requestId with DIFFERENT payload while offline -> fails with request_conflict!
        const conflict = yield* Effect.gen(function* () {
          const admission = yield* CommandAdmissionModule.CommandAdmission;
          return yield* answerWorkRuntimeRequest(admission, {
            ...envelope,
            payload: {
              ...envelope.payload,
              response: { kind: "user_input", answers: { [reqId]: "different" } },
            },
          });
        }).pipe(
          Effect.provideService(RuntimeRequestActor, "user"),
          Effect.provideService(RuntimeRequestBotActor, undefined),
          Effect.provideService(RemoteWorkerPeer, offlinePeer),
          Effect.provide(senderCtx),
          Effect.result,
        );
        assert.isTrue(Result.isFailure(conflict));
        if (Result.isFailure(conflict)) {
          assert.equal(conflict.failure._tag, "request_conflict");
        }
        assert.equal(answerCalls, 1);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "agent", version: "1.0.0" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "agent", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

it.effect.each(["live Main", "Room unmounted", "Host revoked"] as const)(
  "limits remote MCP questions to authorized Bots and keeps approvals human-only (%s)",
  (scenario) =>
    Effect.scoped(
      Effect.gen(function* () {
        const kind = scenario === "Room unmounted" ? "room_member" : "bot_main";
        const fs = yield* FileSystem.FileSystem;
        const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "rev-h5-mcp-" });
        const questionId = RuntimeRequestId.make("req-mcp-question");
        const approvalId = RuntimeRequestId.make("req-mcp-approval");
        const receipts = new Map<string, ExecutorReceipt>();
        const answered: Array<{ returnId: string; kind: string }> = [];

        const fakeExecutor: RemoteWorkerExecutorShape = {
          accept: (input, scope) =>
            Effect.sync(() => {
              const receipt: ExecutorReceipt = {
                phase: "running",
                threadId: `remote-thread:${input.receiptKey}`,
                bindingId: `remote-binding:${input.receiptKey}`,
                runId: `remote-run:${input.receiptKey}`,
                workspacePath: scope.projectRoot,
                projectRoot: scope.projectRoot,
                resultText: null,
                diffRef: null,
                commitRef: null,
                usage: null,
                returns: [
                  {
                    returnId: questionId,
                    kind: "question",
                    audience: "user",
                    prompt: "Which target branch should I use?",
                  },
                  {
                    returnId: approvalId,
                    kind: "approval",
                    audience: "user",
                    prompt: "Approve destructive rm -rf?",
                  },
                ],
              };
              receipts.set(input.receiptKey, receipt);
              return receipt;
            }),
          read: (key) => Effect.succeed(receipts.get(key) ?? null),
          stop: (key) => Effect.succeed({ ...receipts.get(key)!, phase: "cancelled", returns: [] }),
          answer: (input) =>
            Effect.sync(() => {
              answered.push({ returnId: input.returnId, kind: input.response.kind });
              const current = receipts.get(input.receiptKey)!;
              const updated: ExecutorReceipt = {
                ...current,
                returns: current.returns.filter((item) => item.returnId !== input.returnId),
              };
              receipts.set(input.receiptKey, updated);
              return { receipt: updated, alreadyResolved: false };
            }),
        };

        const receiverDb = NodeSqliteClient.layer({ filename: ":memory:" });
        const receiverLayer = Layer.mergeAll(
          AuthSessions.layer.pipe(Layer.provideMerge(receiverDb)),
          Layer.succeed(RemoteWorkerExecutor, fakeExecutor),
        );
        const receiverCtx = yield* Layer.build(receiverLayer);
        const runReceiver = <A, E>(
          eff: Effect.Effect<A, E, SqlClient.SqlClient | AuthSessions.AuthSessionRepository>,
        ) => eff.pipe(Effect.provide(receiverCtx));
        yield* runReceiver(seedReceiver(workspaceRoot));

        const peer = makeReceiverPeer(runReceiver);

        const originBot: ExecutionCallerContext = {
          botId: BOT_ID,
          bindingId: MAIN_BINDING_ID,
          conversationId: CONV_ID,
          threadId: MAIN_THREAD_ID,
          generation: 1,
          projectId: kind === "room_member" ? PROJECT_ID : null,
          kind,
        };
        const otherBot: ExecutionCallerContext = {
          botId: OTHER_BOT_ID,
          bindingId: OTHER_BINDING_ID,
          conversationId: OTHER_CONV_ID,
          threadId: OTHER_THREAD_ID,
          generation: 1,
          projectId: null,
          kind: "bot_main",
        };
        const mockAuthLayer = Layer.mock(SourceAuthorization)({
          authorizeExecution: () =>
            Effect.succeed({ decision: "allow" as const, subject: "exodus" as const }),
          readLiveCallerByThread: (id) =>
            Effect.succeed([originBot, otherBot].find((bot) => bot.threadId === id)),
          isWorkerThread: () => Effect.succeed(false),
        });

        const sqliteLayer = NodeSqliteClient.layer({ filename: ":memory:" });
        const mockThreads = Layer.mock(ThreadManagementService)(
          McpToolAccessTestkit.withThreadOwnerQueries({
            getThreadShell: (id) => Effect.succeed(McpToolAccessTestkit.liveThreadShell(id)),
            getThreadRecords: (id) =>
              Effect.succeed(
                McpToolAccessTestkit.idleThreadProjection(
                  McpToolAccessTestkit.liveThreadShell(id),
                ) as never,
              ),
          }),
        );
        const mcpLayer = McpHttpServer.layerThreadToolkit.pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provideMerge(sqliteLayer),
          Layer.provide(NodeServices.layer),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(ThreadCommandExecutor.layer),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(mockThreads),
          Layer.provide(Layer.mock(ProjectionStoreV2)({})),
          Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
          Layer.provide(mockAuthLayer),
        );
        const mcpCtx = yield* Layer.build(mcpLayer);

        const workItemId = WorkItemId.make("work-rev-h5-mcp");
        const attemptId = WorkAttemptId.make("att-rev-h5-mcp");
        const { childThreadId } = yield* Effect.gen(function* () {
          yield* seedSenderBase(kind === "room_member");
          const inserted = yield* insertRemoteAttempt({ workItemId, attemptId });
          yield* driveRemoteAttempt(attemptId);
          return inserted;
        }).pipe(
          Effect.provideService(RemoteDispatchCapability, { allows: () => true }),
          Effect.provideService(RemoteWorkerPeer, peer),
          Effect.provide(mcpCtx),
        );

        const callAs = (bot: ExecutionCallerContext, args: Record<string, unknown>) =>
          Effect.gen(function* () {
            const server = yield* McpServer.McpServer;
            return yield* server.callTool({ name: "exodus_pending_request", arguments: args });
          }).pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, {
              sessionId: "mcp-session",
              environmentId: "local",
              executionKind: bot.kind,
              capabilities: new Set(["orchestration" as const]),
              issuedAt: 0,
              client: undefined,
              thread: {
                threadId: bot.threadId,
                providerSessionId: "session_mcp_test",
                providerInstanceId: ProviderInstanceId.make("codex"),
                execution: {
                  runId: RunId.make("run-origin"),
                  bindingId: bot.bindingId,
                  bindingGeneration: 1,
                },
              },
            } as never),
            Effect.provideService(McpSchema.McpServerClient, client),
            Effect.provideService(RemoteWorkerPeer, peer),

            Effect.provide(mcpCtx),
          );

        // 1. Origin Bot list shows ONLY the question, never the human-only approval.
        const listed = yield* callAs(originBot, { action: "list", threadId: childThreadId });
        expect(listed.isError).not.toBe(true);
        expect(listed.structuredContent).toEqual({ requestIds: [questionId] });

        // 2. Origin Bot read succeeds for question, denies approval.
        const readQ = yield* callAs(originBot, {
          action: "read",
          threadId: childThreadId,
          requestId: questionId,
        });
        expect(readQ.isError).not.toBe(true);
        expect(readQ.structuredContent).toMatchObject({
          requestId: questionId,
          questions: [{ id: questionId, question: "Which target branch should I use?" }],
        });
        const readA = yield* callAs(originBot, {
          action: "read",
          threadId: childThreadId,
          requestId: approvalId,
        });
        expect(readA.isError).toBe(true);

        // 3. Origin Bot CANNOT answer the approval (human-only boundary preserved!).
        const respondA = yield* callAs(originBot, {
          action: "respond",
          threadId: childThreadId,
          requestId: approvalId,
          answers: { [approvalId]: "accept" },
        });
        expect(respondA.isError).toBe(true);

        // 4. Non-origin Bot is denied even on the question.
        const otherList = yield* callAs(otherBot, { action: "list", threadId: childThreadId });
        expect(otherList.structuredContent).toEqual({ requestIds: [] });
        const otherRespond = yield* callAs(otherBot, {
          action: "respond",
          threadId: childThreadId,
          requestId: questionId,
          answers: { [questionId]: "hijack" },
        });
        expect(otherRespond.isError).toBe(true);

        if (scenario !== "live Main") {
          const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(mcpCtx));
          if (scenario === "Room unmounted")
            yield* sql`UPDATE exodus_rooms SET project_id = NULL, revision = 2 WHERE room_id = 'ops'`;
          else
            yield* sql`UPDATE exodus_bot_host_grants SET status = 'revoked', revision = 2, revoked_at = ${T1}
              WHERE bot_id = ${BOT_ID} AND environment_id = ${ENV_ID} AND project_id = ${PROJECT_ID}`;
          const hidden = yield* callAs(originBot, { action: "list", threadId: childThreadId });
          expect(hidden.structuredContent).toEqual({ requestIds: [] });
          for (const action of ["read", "escalate"]) {
            const blocked = yield* callAs(originBot, {
              action,
              threadId: childThreadId,
              requestId: questionId,
            });
            expect(blocked.isError).toBe(true);
          }
          assert.isFalse(
            yield* escalateRemoteWorkerQuestion(attemptId, questionId, originBot).pipe(
              Effect.provide(mcpCtx),
            ),
          );
          assert.deepEqual(
            yield* sql`SELECT audience FROM exodus_remote_worker_returns
            WHERE return_id = ${remoteReturnStorageId(attemptId, questionId)}`,
            [{ audience: "bot" }],
          );
          return;
        }
        const respondQ = yield* callAs(originBot, {
          action: "respond",
          threadId: childThreadId,
          requestId: questionId,
          answers: { [questionId]: "main" },
        });
        expect(respondQ.isError).not.toBe(true);
        assert.deepEqual(answered, [{ returnId: questionId, kind: "user_input" }]);

        // After answering, question is gone from list while approval remains hidden from Bot.
        const listedAfter = yield* callAs(originBot, { action: "list", threadId: childThreadId });
        expect(listedAfter.structuredContent).toEqual({ requestIds: [] });
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "P2-H5: escalating a remote question survives the next reconcile and publishes an attempt event",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "rev-h5-esc-" });
        const questionId = RuntimeRequestId.make("req-esc-question");
        const receipts = new Map<string, ExecutorReceipt>();

        const fakeExecutor: RemoteWorkerExecutorShape = {
          accept: (input, scope) =>
            Effect.sync(() => {
              const receipt: ExecutorReceipt = {
                phase: "running",
                threadId: `remote-thread:${input.receiptKey}`,
                bindingId: `remote-binding:${input.receiptKey}`,
                runId: `remote-run:${input.receiptKey}`,
                workspacePath: scope.projectRoot,
                projectRoot: scope.projectRoot,
                resultText: null,
                diffRef: null,
                commitRef: null,
                usage: null,
                returns: [
                  {
                    returnId: questionId,
                    kind: "question",
                    audience: "user",
                    prompt: "Which branch?",
                  },
                ],
              };
              receipts.set(input.receiptKey, receipt);
              return receipt;
            }),
          read: (key) => Effect.succeed(receipts.get(key) ?? null),
          stop: (key) => Effect.succeed({ ...receipts.get(key)!, phase: "cancelled", returns: [] }),
        };

        const receiverDb = NodeSqliteClient.layer({ filename: ":memory:" });
        const receiverLayer = Layer.mergeAll(
          AuthSessions.layer.pipe(Layer.provideMerge(receiverDb)),
          Layer.succeed(RemoteWorkerExecutor, fakeExecutor),
        );
        const receiverCtx = yield* Layer.build(receiverLayer);
        const runReceiver = <A, E>(
          eff: Effect.Effect<A, E, SqlClient.SqlClient | AuthSessions.AuthSessionRepository>,
        ) => eff.pipe(Effect.provide(receiverCtx));
        yield* runReceiver(seedReceiver(workspaceRoot));
        const peer = makeReceiverPeer(runReceiver);

        const mockAuthLayer = Layer.mock(SourceAuthorization)({
          authorizeExecution: () =>
            Effect.succeed({ decision: "allow" as const, subject: "exodus" as const }),
          readLiveCallerByThread: (id) =>
            Effect.succeed(
              id === MAIN_THREAD_ID
                ? {
                    botId: BOT_ID,
                    bindingId: MAIN_BINDING_ID,
                    generation: 1,
                    conversationId: CONV_ID,
                    threadId: MAIN_THREAD_ID,
                    projectId: null,
                    kind: "bot_main" as const,
                  }
                : undefined,
            ),
          isWorkerThread: () => Effect.succeed(false),
        });
        const sqliteLayer = NodeSqliteClient.layer({ filename: ":memory:" });
        const mockThreads = Layer.mock(ThreadManagementService)(
          McpToolAccessTestkit.withThreadOwnerQueries({
            getThreadShell: (id) => Effect.succeed(McpToolAccessTestkit.liveThreadShell(id)),
            getThreadRecords: (id) =>
              Effect.succeed(
                McpToolAccessTestkit.idleThreadProjection(
                  McpToolAccessTestkit.liveThreadShell(id),
                ) as never,
              ),
          }),
        );
        const mcpLayer = McpHttpServer.layerThreadToolkit.pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provideMerge(OrchestrationEventStore.layer),
          Layer.provideMerge(sqliteLayer),
          Layer.provide(NodeServices.layer),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(ThreadCommandExecutor.layer),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(mockThreads),
          Layer.provide(Layer.mock(ProjectionStoreV2)({})),
          Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
          Layer.provide(mockAuthLayer),
        );
        const mcpCtx = yield* Layer.build(mcpLayer);

        const workItemId = WorkItemId.make("work-rev-h5-esc");
        const attemptId = WorkAttemptId.make("att-rev-h5-esc");
        const { childThreadId } = yield* Effect.gen(function* () {
          yield* seedSenderBase();
          const inserted = yield* insertRemoteAttempt({ workItemId, attemptId });
          yield* driveRemoteAttempt(attemptId);
          return inserted;
        }).pipe(
          Effect.provideService(RemoteDispatchCapability, { allows: () => true }),
          Effect.provideService(RemoteWorkerPeer, peer),
          Effect.provide(mcpCtx),
        );

        const audienceOf = Effect.gen(function* () {
          const attempt = yield* readWorkAttemptInTx(attemptId);
          return attempt?.remoteRun?.pendingInteractions?.find(
            (item) => item.returnId === questionId,
          )?.audience;
        }).pipe(Effect.provide(mcpCtx));
        assert.equal(yield* audienceOf, "bot");

        const eventsBefore = yield* Effect.gen(function* () {
          const events = yield* OrchestrationEventStore.OrchestrationEventStore;
          return yield* events.latestExodusSequence;
        }).pipe(Effect.provide(mcpCtx));

        const escalated = yield* Effect.gen(function* () {
          const server = yield* McpServer.McpServer;
          return yield* server.callTool({
            name: "exodus_pending_request",
            arguments: { action: "escalate", threadId: childThreadId, requestId: questionId },
          });
        }).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            sessionId: "mcp-session",
            environmentId: "local",
            executionKind: "bot_main",
            capabilities: new Set(["orchestration" as const]),
            issuedAt: 0,
            client: undefined,
            thread: {
              threadId: MAIN_THREAD_ID,
              providerSessionId: "session_mcp_test",
              providerInstanceId: ProviderInstanceId.make("codex"),
              execution: {
                runId: RunId.make("run-origin"),
                bindingId: MAIN_BINDING_ID,
                bindingGeneration: 1,
              },
            },
          } as never),
          Effect.provideService(McpSchema.McpServerClient, client),
          Effect.provideService(RemoteWorkerPeer, peer),
          Effect.provide(mcpCtx),
        );
        expect(escalated.isError).not.toBe(true);
        assert.equal(yield* audienceOf, "user");

        const storedAudience = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const [row] = yield* sql<{ readonly audience: string }>`
            SELECT audience FROM exodus_remote_worker_returns
            WHERE return_id = ${remoteReturnStorageId(attemptId, questionId)}
          `;
          return row?.audience;
        }).pipe(Effect.provide(mcpCtx));
        assert.equal(storedAudience, "user");

        const published = yield* Effect.gen(function* () {
          const events = yield* OrchestrationEventStore.OrchestrationEventStore;
          const page = yield* events.readExodusEventsPage({
            afterSequence: eventsBefore,
            throughSequence: yield* events.latestExodusSequence,
            limit: 100,
          });
          return page.map((entry) => entry.event.change);
        }).pipe(Effect.provide(mcpCtx));
        assert.isTrue(
          published.some(
            (change) =>
              change.kind === "upsert" &&
              change.entity.entity === "work_attempt" &&
              change.entity.value.attemptId === attemptId,
          ),
        );

        // The next reconcile re-projects the remote lease; escalation must survive it.
        yield* reconcileRemoteWorkers().pipe(
          Effect.provideService(RemoteDispatchCapability, { allows: () => true }),
          Effect.provideService(RemoteWorkerPeer, peer),
          Effect.provide(mcpCtx),
        );
        assert.equal(yield* audienceOf, "user");
        yield* reconcileRemoteWorkers().pipe(
          Effect.provideService(RemoteDispatchCapability, { allows: () => true }),
          Effect.provideService(RemoteWorkerPeer, peer),
          Effect.provide(mcpCtx),
        );
        assert.equal(yield* audienceOf, "user");

        // Escalated question is no longer answerable by the origin Bot.
        const listed = yield* Effect.gen(function* () {
          const server = yield* McpServer.McpServer;
          return yield* server.callTool({
            name: "exodus_pending_request",
            arguments: { action: "list", threadId: childThreadId },
          });
        }).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            sessionId: "mcp-session",
            environmentId: "local",
            executionKind: "bot_main",
            capabilities: new Set(["orchestration" as const]),
            issuedAt: 0,
            client: undefined,
            thread: {
              threadId: MAIN_THREAD_ID,
              providerSessionId: "session_mcp_test",
              providerInstanceId: ProviderInstanceId.make("codex"),
              execution: {
                runId: RunId.make("run-origin"),
                bindingId: MAIN_BINDING_ID,
                bindingGeneration: 1,
              },
            },
          } as never),
          Effect.provideService(McpSchema.McpServerClient, client),
          Effect.provideService(RemoteWorkerPeer, peer),
          Effect.provide(mcpCtx),
        );
        expect(listed.structuredContent).toEqual({ requestIds: [] });
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "P2-H2: a stop that fences a claim while accept is in flight rejects the late acceptance and stops the remote run",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "rev-h2-race-" });
        const receiptKey = "remote-worker:race";
        const receipts = new Map<string, ExecutorReceipt>();
        const stops: string[] = [];
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();

        const fakeExecutor: RemoteWorkerExecutorShape = {
          accept: (input, scope) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              const receipt: ExecutorReceipt = {
                phase: "running",
                threadId: `remote-thread:${input.receiptKey}`,
                bindingId: `remote-binding:${input.receiptKey}`,
                runId: `remote-run:${input.receiptKey}`,
                workspacePath: scope.projectRoot,
                projectRoot: scope.projectRoot,
                resultText: null,
                diffRef: null,
                commitRef: null,
                usage: null,
                returns: [],
              };
              receipts.set(input.receiptKey, receipt);
              return receipt;
            }),
          // The in-flight run is not observable until acceptance returns.
          read: (key) => Effect.succeed(receipts.get(key) ?? null),
          stop: (key) =>
            Effect.suspend(() => {
              stops.push(key);
              const current = receipts.get(key);
              if (!current) return Effect.fail("unknown" as const);
              const cancelled: ExecutorReceipt = { ...current, phase: "cancelled", returns: [] };
              receipts.set(key, cancelled);
              return Effect.succeed(cancelled);
            }),
        };

        const receiverDb = NodeSqliteClient.layer({ filename: ":memory:" });
        const receiverLayer = Layer.mergeAll(
          AuthSessions.layer.pipe(Layer.provideMerge(receiverDb)),
          Layer.succeed(RemoteWorkerExecutor, fakeExecutor),
        );
        const receiverCtx = yield* Layer.build(receiverLayer);
        const runReceiver = <A, E>(
          eff: Effect.Effect<A, E, SqlClient.SqlClient | AuthSessions.AuthSessionRepository>,
        ) => eff.pipe(Effect.provide(receiverCtx));
        yield* runReceiver(seedReceiver(workspaceRoot));

        const input = {
          receiptKey,
          delegatedBotId: BOT_ID,
          workspaceStrategy: "project_root" as const,
          projectId: PROJECT_ID,
          prompt: "Run remote task",
          allowedToolIds: [ToolId.make("read")],
          completionWake: "origin" as const,
        };
        const accepting = yield* Effect.forkChild(
          runReceiver(acceptRemoteWorkerLease(input, T1, PEER)).pipe(Effect.result),
        );
        yield* Deferred.await(started);

        const stopped = yield* runReceiver(stopRemoteWorkerLease(receiptKey, T1, PEER));
        assert.equal(stopped.phase, "unknown");
        const fenced = yield* runReceiver(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const [row] = yield* sql<{ readonly rejection: string | null }>`
              SELECT rejection FROM remote_worker_accept_claims WHERE receipt_key = ${receiptKey}
            `;
            return row?.rejection;
          }),
        );
        assert.equal(fenced, "denied");

        yield* Deferred.succeed(release, undefined);
        const accepted = yield* Fiber.join(accepting);
        assert.equal(accepted._tag, "Failure");
        if (accepted._tag === "Failure") assert.equal(accepted.failure, "denied");
        assert.deepEqual(stops, [receiptKey, receiptKey]);
        assert.equal(receipts.get(receiptKey)?.phase, "cancelled");
        const leases = yield* runReceiver(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            return yield* sql<{ readonly phase: string }>`
              SELECT phase FROM exodus_remote_worker_leases WHERE receipt_key = ${receiptKey}
            `;
          }),
        );
        assert.equal(leases.length, 0);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "P2-H2: a stop whose fence meets a concurrently persisted running lease stops that lease instead of reporting unknown",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "rev-h2-reverse-" });
        const receiptKey = "remote-worker:reverse-race";
        const receipts = new Map<string, ExecutorReceipt>();
        const stops: string[] = [];
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const leasePersisted = yield* Deferred.make<void>();

        const fakeExecutor: RemoteWorkerExecutorShape = {
          accept: (input, scope) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              const receipt: ExecutorReceipt = {
                phase: "running",
                threadId: `remote-thread:${input.receiptKey}`,
                bindingId: `remote-binding:${input.receiptKey}`,
                runId: `remote-run:${input.receiptKey}`,
                workspacePath: scope.projectRoot,
                projectRoot: scope.projectRoot,
                resultText: null,
                diffRef: null,
                commitRef: null,
                usage: null,
                returns: [],
              };
              receipts.set(input.receiptKey, receipt);
              return receipt;
            }),
          read: (key) => Effect.succeed(receipts.get(key) ?? null),
          stop: (key) =>
            Effect.suspend(() => {
              stops.push(key);
              const current = receipts.get(key);
              if (stops.length === 1) {
                // Reverse interleaving: the in-flight accept persists its running lease
                // after this stop probe found nothing and before the fence transaction.
                return Deferred.succeed(release, undefined).pipe(
                  Effect.andThen(Deferred.await(leasePersisted)),
                  Effect.andThen(Effect.fail("unknown" as const)),
                );
              }
              if (!current) return Effect.fail("unknown" as const);
              const cancelled: ExecutorReceipt = { ...current, phase: "cancelled", returns: [] };
              receipts.set(key, cancelled);
              return Effect.succeed(cancelled);
            }),
        };

        const receiverDb = NodeSqliteClient.layer({ filename: ":memory:" });
        const receiverLayer = Layer.mergeAll(
          AuthSessions.layer.pipe(Layer.provideMerge(receiverDb)),
          Layer.succeed(RemoteWorkerExecutor, fakeExecutor),
        );
        const receiverCtx = yield* Layer.build(receiverLayer);
        const runReceiver = <A, E>(
          eff: Effect.Effect<A, E, SqlClient.SqlClient | AuthSessions.AuthSessionRepository>,
        ) => eff.pipe(Effect.provide(receiverCtx));
        yield* runReceiver(seedReceiver(workspaceRoot));

        const input = {
          receiptKey,
          delegatedBotId: BOT_ID,
          workspaceStrategy: "project_root" as const,
          projectId: PROJECT_ID,
          prompt: "Run remote task",
          allowedToolIds: [ToolId.make("read")],
          completionWake: "origin" as const,
        };
        const accepting = yield* Effect.forkChild(
          runReceiver(acceptRemoteWorkerLease(input, T1, PEER)).pipe(
            Effect.result,
            // The lease row is committed before acceptance returns.
            Effect.tap(() => Deferred.succeed(leasePersisted, undefined)),
          ),
        );
        yield* Deferred.await(started);

        const stopped = yield* runReceiver(stopRemoteWorkerLease(receiptKey, T1, PEER));
        const accepted = yield* Fiber.join(accepting);
        assert.equal(accepted._tag, "Success");
        assert.equal(stopped.phase, "cancelled");
        assert.deepEqual(stops, [receiptKey, receiptKey]);
        assert.equal(receipts.get(receiptKey)?.phase, "cancelled");
        const leases = yield* runReceiver(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            return yield* sql<{ readonly phase: string }>`
              SELECT phase FROM exodus_remote_worker_leases WHERE receipt_key = ${receiptKey}
            `;
          }),
        );
        assert.deepEqual(
          leases.map((row) => row.phase),
          ["cancelled"],
        );
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);
