import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import { ToolId } from "@exodus/contracts/execution";
import {
  AuthSessionId,
  BindingId,
  BotId,
  ConversationId,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  AgentRuntimeDriver,
  AgentRuntimeEvent,
  AgentRuntimeInteractionResponseInput,
  AgentRuntimeSession,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import * as ProviderMcpCredentialPort from "@exodus/provider-core/server/ProviderMcpCredentialPort";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as VcsDriverRegistry from "../../../src/workspace/source-control/git/driver/VcsDriverRegistry.ts";
import * as VcsProcess from "../../../src/workspace/source-control/git/driver/VcsProcess.ts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  putInboundPeerWorkerGrant,
  revokeInboundPeerWorkerGrant,
} from "../../../src/access/project-grants/InboundPeerWorkerGrants.ts";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import * as AuthSessions from "../../../src/access/session/store/AuthSessions.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import {
  RuntimeRequestActor,
  RuntimeRequestBotActor,
} from "../../../src/execution/binding/executionDispatch.ts";
import { ProviderAdapterRegistryV2 } from "../../../src/execution/sessions/ProviderAdapterRegistry.ts";
import { GitWorkflowService } from "../../../src/workspace/source-control/git/workflows/GitWorkflowService.ts";
import {
  readWorkAttemptInTx,
  readWorkAttemptProjectionPageInTx,
} from "../../../src/work/item/workReads.ts";
import {
  acceptRemoteWorkerLease,
  answerRemoteWorkerLease,
  readRemoteWorkerLease,
  RemoteWorkerExecutor,
  stopRemoteWorkerLease,
  type ExecutorReceipt,
  type RemotePeerCaller,
  type RemoteWorkerAcceptInput,
  type RemoteWorkerExecutorShape,
} from "../../../src/work/remote/remoteLease.ts";
import { layerProductionRemoteWorkerExecutor } from "../../../src/work/remote/remotePiExecutor.ts";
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
const ENV_ID = EnvironmentId.make("env-remote-h256");
const BOT_ID = BotId.make("bot-remote-h256");
const OTHER_BOT_ID = BotId.make("bot-other-h256");
const CONV_ID = ConversationId.make("conv-remote-h256");
const MAIN_BINDING_ID = BindingId.make("binding-main-h256");
const PROJECT_ID = ProjectId.make("proj-remote-h256");
const INSTANCE_ID = ProviderInstanceId.make("pi-local");
const PEER: RemotePeerCaller = { sessionId: "peer-h256", access: "full-access" };
const READ_ONLY_PEER: RemotePeerCaller = { sessionId: "peer-h256", access: "read-only" };
const OWNER = verifyHumanOperatePrincipal({
  sessionId: "owner-h256",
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

const seedController = Effect.fn("H256Test.seedController")(function* (input: {
  readonly attemptId: WorkAttemptId;
  readonly workItemId: WorkItemId;
  readonly initiatorKind?: "bot" | "automation";
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_projects (
      project_id, title, workspace_root, scripts_json, created_at, updated_at
    ) VALUES (${PROJECT_ID}, 'Controller Project', '/tmp/proj', '[]', ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main,
      default_provider_instance_id, default_model, version, created_at, updated_at
    ) VALUES
      (${BOT_ID}, 'Worker Bot', 'blue', 'active', 1, 'pi', 'local/model', 1, ${T0}, ${T0}),
      (${OTHER_BOT_ID}, 'Other Bot', 'green', 'active', 0, 'pi', 'local/model', 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, version, created_at, updated_at
    ) VALUES (${CONV_ID}, 'main', ${BOT_ID}, 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at, environment_id
    ) VALUES (
      ${MAIN_BINDING_ID}, ${CONV_ID}, ${BOT_ID}, 'bot_main', 1, NULL, '/tmp',
      ${ThreadId.make("thread-main-h256")}, 'valid', 1, ${T0}, ${T0}, 'local'
    )
  `;
  yield* sql`
    INSERT INTO exodus_ssh_managed_peers (
      connection_key, alias, hostname, environment_id, enabled, created_at, updated_at
    ) VALUES ('ssh-h256', 'h256', 'h256.example', ${ENV_ID}, 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_bot_host_grants (
      bot_id, environment_id, project_key, project_id, capability_ceiling_json, status, revision, created_at, updated_at
    ) VALUES (${BOT_ID}, ${ENV_ID}, ${PROJECT_ID}, ${PROJECT_ID}, '["read","dispatch"]', 'active', 1, ${T0}, ${T0})
  `;

  const remoteBindingId = BindingId.make(`remote-bind:${input.attemptId}`);
  const remoteThreadId = ThreadId.make(`remote:${input.attemptId}`);
  const receiptKey = `remote-worker:${input.attemptId}`;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at, environment_id
    ) VALUES (
      ${remoteBindingId}, NULL, ${BOT_ID}, 'ephemeral_worker', 1, ${PROJECT_ID}, '/remote',
      ${remoteThreadId}, 'valid', 1, ${T0}, ${T0}, ${ENV_ID}
    )
  `;
  const isBot = (input.initiatorKind ?? "bot") === "bot";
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
      ${input.workItemId}, 'Remote Task', 'Run remote check', 'done',
      ${CONV_ID}, ${MAIN_BINDING_ID}, NULL,
      ${isBot ? "bot" : "automation"}, ${isBot ? BOT_ID : null}, ${isBot ? null : "deliv-1"},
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
      ${input.attemptId}, ${input.workItemId}, 1, ${remoteBindingId}, ${remoteThreadId},
      'idle_standalone', NULL, NULL, NULL, NULL,
      'accepted', NULL, NULL, NULL, NULL,
      0, ${ENV_ID}, ${PROJECT_ID}, 'project_root',
      ${receiptKey}, NULL, 'origin', '["read","bash"]',
      1, ${T0}, ${T0}
    )
  `;
  yield* sql`
    UPDATE exodus_work_items SET current_attempt_id = ${input.attemptId}
    WHERE work_item_id = ${input.workItemId}
  `;
  return {
    attemptId: input.attemptId,
    workItemId: input.workItemId,
    childThreadId: remoteThreadId,
    receiptKey,
  };
});

const seedReceiver = Effect.fn("H256Test.seedReceiver")(function* (workspaceRoot: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_projects (
      project_id, title, workspace_root, scripts_json, created_at, updated_at
    ) VALUES (${PROJECT_ID}, 'H256 Project', ${workspaceRoot}, '[]', ${T0}, ${T0})
  `;
  const auth = yield* AuthSessions.AuthSessionRepository;
  const now = yield* DateTime.now;
  yield* auth.create({
    sessionId: AuthSessionId.make(PEER.sessionId),
    subject: "mcp-client",
    method: "bearer-access-token",
    scopes: [],
    client: {
      label: "h256 peer",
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
    { ...GRANT_KEY, expectedRevision: null, profile: PROFILE },
    OWNER,
  );
});

const makeScriptedPiDriver = (
  onSession: (controls: {
    readonly turnId: string;
    readonly emit: (event: AgentRuntimeEvent) => Effect.Effect<void>;
    readonly responses: Array<AgentRuntimeInteractionResponseInput>;
    readonly responded: Deferred.Deferred<AgentRuntimeInteractionResponseInput>;
  }) => Effect.Effect<void>,
) => {
  const allResponses: Array<AgentRuntimeInteractionResponseInput> = [];
  const driver: AgentRuntimeDriver = {
    driverKind: "pi" as AgentRuntimeDriver["driverKind"],
    instanceId: INSTANCE_ID,
    listCatalog: () => Effect.die("unused"),
    completeText: () => Effect.die("unused"),
    openSession: (openInput) =>
      Effect.gen(function* () {
        const events = yield* Queue.unbounded<AgentRuntimeEvent>();
        const responses: Array<AgentRuntimeInteractionResponseInput> = [];
        const responded = yield* Deferred.make<AgentRuntimeInteractionResponseInput>();
        const session: AgentRuntimeSession = {
          sessionId: openInput.sessionId,
          nativeSessionId: Effect.succeed("native-session-1"),
          events: Stream.fromQueue(events),
          startTurn: (turnInput) =>
            Effect.gen(function* () {
              yield* Effect.forkChild(
                onSession({
                  turnId: turnInput.turnId,
                  emit: (event) => Queue.offer(events, event).pipe(Effect.asVoid),
                  responses,
                  responded,
                }),
              );
              return {
                turnId: turnInput.turnId,
                startedAt: yield* DateTime.now,
                disposition: "started" as const,
                modelSelection: openInput.modelSelection,
              };
            }),
          steer: () => Effect.succeed({ status: "handled" as const }),
          abort: () => Effect.void,
          respondToInteraction: (resp) =>
            Effect.sync(() => {
              responses.push(resp);
              allResponses.push(resp);
            }).pipe(
              Effect.andThen(Deferred.succeed(responded, resp).pipe(Effect.ignore)),
              Effect.asVoid,
            ),
          compact: () => Effect.die("unused"),
          forkSession: () => Effect.die("unused"),
          readTranscript: () => Effect.die("unused"),
          setModel: () => Effect.die("unused"),
        };
        return session;
      }),
  };
  return { driver, allResponses };
};

const makeReceiverExecutorLayer = (driver: AgentRuntimeDriver) => {
  const db = NodeSqliteClient.layer({ filename: ":memory:" });
  const registry = Layer.succeed(ProviderAdapterRegistryV2, {
    get: () =>
      Effect.succeed({
        instanceId: INSTANCE_ID,
        driver: "pi" as const,
        enabled: true,
        runtimeDriver: driver,
      }),
  } as unknown as ProviderAdapterRegistryV2["Service"]);
  const creds = Layer.succeed(ProviderMcpCredentialPort.ProviderMcpCredentialPort, {
    issue: (input: { readonly threadId: ThreadId }) =>
      Effect.succeed({
        providerSessionId: `prov-sess:${input.threadId}`,
        environmentId: ENV_ID,
        endpointUrl: "http://127.0.0.1:0/mcp",
        bearerToken: "test-token",
      }),
    revokeProviderSession: () => Effect.void,
  } as unknown as ProviderMcpCredentialPort.ProviderMcpCredentialPort["Service"]);
  const base = Layer.mergeAll(
    AuthSessions.layer,
    registry,
    creds,
    Layer.mock(GitWorkflowService)({}),
    VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer), Layer.provide(NodeCrypto.layer)),
  ).pipe(Layer.provideMerge(db), Layer.provideMerge(NodeServices.layer));
  return layerProductionRemoteWorkerExecutor.pipe(Layer.provideMerge(base));
};

it.effect(
  "H2: post-claim unavailable stays unknown and reconciles to completed without starting a new run; definite non-acceptance fails immediately",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "h2-ws-" });

        // Receiver A: commits claim, then executor.accept returns unavailable, native receipt completes later.
        let acceptCalls = 0;
        let nativeDone = false;
        const receiverADb = NodeSqliteClient.layer({ filename: ":memory:" });
        const receiverALayer = AuthSessions.layer.pipe(Layer.provideMerge(receiverADb));
        const receiverACtx = yield* Layer.build(receiverALayer);
        const runReceiverA = <A, E>(
          eff: Effect.Effect<A, E, SqlClient.SqlClient | AuthSessions.AuthSessionRepository>,
        ) => eff.pipe(Effect.provide(receiverACtx));
        yield* runReceiverA(seedReceiver(workspaceRoot));

        const flakyExecutor: RemoteWorkerExecutorShape = {
          accept: () =>
            Effect.sync(() => {
              acceptCalls += 1;
            }).pipe(Effect.andThen(Effect.fail("unavailable" as const))),
          read: (key) =>
            Effect.succeed(
              nativeDone
                ? ({
                    phase: "completed",
                    threadId: `remote-thread:${key}`,
                    bindingId: `remote-binding:${key}`,
                    runId: `remote-run:${key}`,
                    workspacePath: workspaceRoot,
                    projectRoot: workspaceRoot,
                    resultText: "reconciled after unknown",
                    diffRef: null,
                    commitRef: null,
                    usage: null,
                    returns: [],
                  } satisfies ExecutorReceipt)
                : null,
            ),
          stop: () => Effect.fail("unknown" as const),
        };

        const mapPeerFailure = (reason: unknown) =>
          reason === "denied"
            ? ("denied" as const)
            : reason === "unavailable"
              ? ("unavailable" as const)
              : ("unreachable" as const);

        const uncertainPeer: RemoteWorkerPeerShape = {
          accept: (_env, input) =>
            runReceiverA(
              acceptRemoteWorkerLease(input, T1, PEER).pipe(
                Effect.provideService(RemoteWorkerExecutor, flakyExecutor),
              ),
            ).pipe(Effect.mapError(mapPeerFailure)),
          status: (_env, receiptKey) =>
            runReceiverA(
              readRemoteWorkerLease(receiptKey, PEER).pipe(
                Effect.provideService(RemoteWorkerExecutor, flakyExecutor),
              ),
            ).pipe(Effect.mapError(mapPeerFailure)),
          stop: (_env, receiptKey) =>
            runReceiverA(
              stopRemoteWorkerLease(receiptKey, T1, PEER).pipe(
                Effect.provideService(RemoteWorkerExecutor, flakyExecutor),
              ),
            ).pipe(Effect.mapError(mapPeerFailure)),
          inspect: () => Effect.die("unused"),
        };

        // Controller 1: post-claim unavailable -> stays dispatch_unknown -> later reconciles to completed!
        const controllerDb1 = NodeSqliteClient.layer({ filename: ":memory:" });
        yield* Effect.gen(function* () {
          const seeded = yield* seedController({
            attemptId: WorkAttemptId.make("attempt-h2-unknown"),
            workItemId: WorkItemId.make("work-h2-unknown"),
          });
          yield* driveRemoteAttempt(seeded.attemptId).pipe(
            Effect.provideService(RemoteWorkerPeer, uncertainPeer),
          );
          const afterFirst = yield* readWorkAttemptInTx(seeded.attemptId);
          assert.equal(afterFirst?.phase, "dispatch_unknown");
          assert.equal(afterFirst?.dispatchReceiptKey, seeded.receiptKey);
          assert.isNull(afterFirst?.terminalOutcome);
          assert.isNull(afterFirst?.failureReason);
          assert.equal(acceptCalls, 1);

          // Native receipt finishes later; reconciliation probes same receiptKey without starting a new run.
          nativeDone = true;
          const remaining = yield* reconcileRemoteWorkers().pipe(
            Effect.provideService(RemoteWorkerPeer, uncertainPeer),
          );
          assert.isFalse(remaining);
          const settled = yield* readWorkAttemptInTx(seeded.attemptId);
          assert.equal(settled?.phase, "result_committed");
          assert.equal(settled?.terminalOutcome, "completed");
          assert.equal(settled?.remoteRun?.resultText, "reconciled after unknown");
          assert.equal(acceptCalls, 1);
        }).pipe(
          Effect.provideService(RemoteDispatchCapability, { allows: () => true }),
          Effect.provide(controllerDb1),
        );

        // Receiver B: definite non-acceptance (default unavailableExecutor — no claim persisted).
        const receiverBDb = NodeSqliteClient.layer({ filename: ":memory:" });
        const receiverBLayer = AuthSessions.layer.pipe(Layer.provideMerge(receiverBDb));
        const receiverBCtx = yield* Layer.build(receiverBLayer);
        const runReceiverB = <A, E>(
          eff: Effect.Effect<A, E, SqlClient.SqlClient | AuthSessions.AuthSessionRepository>,
        ) => eff.pipe(Effect.provide(receiverBCtx));
        yield* runReceiverB(seedReceiver(workspaceRoot));

        const definiteUnavailablePeer: RemoteWorkerPeerShape = {
          accept: (_env, input) =>
            runReceiverB(acceptRemoteWorkerLease(input, T1, PEER)).pipe(
              Effect.mapError(mapPeerFailure),
            ),
          status: (_env, receiptKey) =>
            runReceiverB(readRemoteWorkerLease(receiptKey, PEER)).pipe(
              Effect.mapError(mapPeerFailure),
            ),
          stop: (_env, receiptKey) =>
            runReceiverB(stopRemoteWorkerLease(receiptKey, T1, PEER)).pipe(
              Effect.mapError(mapPeerFailure),
            ),
          inspect: () => Effect.die("unused"),
        };

        // Controller 2: definite non-acceptance immediately fails with remote_execution_unavailable.
        const controllerDb2 = NodeSqliteClient.layer({ filename: ":memory:" });
        yield* Effect.gen(function* () {
          const seeded = yield* seedController({
            attemptId: WorkAttemptId.make("attempt-h2-definite"),
            workItemId: WorkItemId.make("work-h2-definite"),
          });
          yield* driveRemoteAttempt(seeded.attemptId).pipe(
            Effect.provideService(RemoteWorkerPeer, definiteUnavailablePeer),
          );
          const failed = yield* readWorkAttemptInTx(seeded.attemptId);
          assert.equal(failed?.phase, "result_committed");
          assert.equal(failed?.terminalOutcome, "failed");
          assert.equal(failed?.failureReason, "remote_execution_unavailable");
        }).pipe(
          Effect.provideService(RemoteDispatchCapability, { allows: () => true }),
          Effect.provide(controllerDb2),
        );
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "H5: ignores ordinary notices, routes required questions and human-only approvals with idempotency and strict rejection of wrong targets/unauthorized callers",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "h5-ws-" });
        const noticeDone = yield* Deferred.make<void>();
        const questionAsked = yield* Deferred.make<void>();
        const approvalAsked = yield* Deferred.make<void>();
        const releaseFinish = yield* Deferred.make<void>();
        let sessionIndex = 0;

        const { driver, allResponses } = makeScriptedPiDriver(({ turnId, emit, responded }) =>
          Effect.gen(function* () {
            const idx = sessionIndex++;
            const now = yield* DateTime.now;
            if (idx === 0) {
              // Session 0: ordinary non-response notice -> completes without waiting.
              yield* emit({
                type: "interaction.requested",
                requestId: "notice-only-1",
                turnId,
                timestamp: now,
                kind: "status_notice",
                title: "Working",
                message: "Just a status notice",
                requiresResponse: false,
              });
              yield* Deferred.succeed(noticeDone, undefined);
              yield* emit({
                type: "turn.settled",
                turnId,
                timestamp: now,
                outcome: "completed",
                assistantText: "notice run done",
              });
              return;
            }
            if (idx === 1) {
              // Session 1: required question -> waits for response -> settles.
              yield* emit({
                type: "interaction.requested",
                requestId: "question-req-1",
                turnId,
                timestamp: now,
                kind: "ask_user",
                title: "Choose environment",
                message: "Which target branch?",
                requiresResponse: true,
              });
              yield* Deferred.succeed(questionAsked, undefined);
              const resp = yield* Deferred.await(responded);
              yield* emit({
                type: "interaction.resolved",
                requestId: "question-req-1",
                turnId,
                timestamp: now,
                origin: "response",
                status: "responded",
              });
              yield* Deferred.await(releaseFinish);
              yield* emit({
                type: "turn.settled",
                turnId,
                timestamp: now,
                outcome: "completed",
                assistantText: `answered:${JSON.stringify(resp.answers)}`,
              });
              return;
            }
            // Session 2: required approval -> waits for trusted human approval -> settles.
            yield* emit({
              type: "interaction.requested",
              requestId: "approval-req-1",
              turnId,
              timestamp: now,
              kind: "confirm",
              title: "Run rm -rf build",
              message: "Approve destructive command?",
              approvalKind: "command",
              requiresResponse: true,
            });
            yield* Deferred.succeed(approvalAsked, undefined);
            const resp = yield* Deferred.await(responded);
            yield* emit({
              type: "interaction.resolved",
              requestId: "approval-req-1",
              turnId,
              timestamp: now,
              origin: "response",
              status: "responded",
            });
            yield* emit({
              type: "turn.settled",
              turnId,
              timestamp: now,
              outcome: "completed",
              assistantText: `approved:${resp.decision}`,
            });
          }),
        );

        const receiverLayer = makeReceiverExecutorLayer(driver);
        const receiverCtx = yield* Layer.build(receiverLayer);
        const runReceiver = <A, E>(
          eff: Effect.Effect<A, E, SqlClient.SqlClient | AuthSessions.AuthSessionRepository>,
        ) => eff.pipe(Effect.provide(receiverCtx));
        yield* runReceiver(seedReceiver(workspaceRoot));

        const mapPeerFailure = (reason: unknown) =>
          reason === "denied"
            ? ("denied" as const)
            : reason === "unavailable"
              ? ("unavailable" as const)
              : ("unreachable" as const);

        const livePeer: RemoteWorkerPeerShape = {
          accept: (_env, input) =>
            runReceiver(acceptRemoteWorkerLease(input, T1, PEER)).pipe(
              Effect.mapError(mapPeerFailure),
            ),
          status: (_env, receiptKey) =>
            runReceiver(readRemoteWorkerLease(receiptKey, PEER)).pipe(
              Effect.mapError(mapPeerFailure),
            ),
          stop: (_env, receiptKey) =>
            runReceiver(stopRemoteWorkerLease(receiptKey, T1, PEER)).pipe(
              Effect.mapError(mapPeerFailure),
            ),
          answer: (_env, input) =>
            runReceiver(answerRemoteWorkerLease(input, T1, PEER)).pipe(
              Effect.mapError(mapPeerFailure),
            ),
          inspect: () => Effect.die("unused"),
        };

        const waitForCondition = <E, R>(check: Effect.Effect<boolean, E, R>) =>
          Effect.flatMap(check, (ready) =>
            ready
              ? Effect.void
              : Effect.andThen(Effect.yieldNow, Effect.fail("not_ready" as const)),
          ).pipe(Effect.retry(Schedule.recurs(200)));

        yield* Effect.gen(function* () {
          const seeded = yield* seedController({
            attemptId: WorkAttemptId.make("attempt-h5-notice"),
            workItemId: WorkItemId.make("work-h5-notice"),
          });
          yield* driveRemoteAttempt(seeded.attemptId).pipe(
            Effect.provideService(RemoteWorkerPeer, livePeer),
          );
          yield* Deferred.await(noticeDone);
          yield* waitForCondition(
            Effect.gen(function* () {
              yield* driveRemoteAttempt(seeded.attemptId).pipe(
                Effect.provideService(RemoteWorkerPeer, livePeer),
              );
              return (yield* readWorkAttemptInTx(seeded.attemptId))?.phase === "result_committed";
            }),
          );
          const settled = yield* readWorkAttemptInTx(seeded.attemptId);
          assert.equal(settled?.terminalOutcome, "completed");
          assert.equal(settled?.remoteRun?.resultText, "notice run done");
          const sql = yield* SqlClient.SqlClient;
          const projected = yield* readWorkAttemptProjectionPageInTx(sql, undefined, 10);
          assert.isUndefined(projected[0]?.remotePendingInteractions);
        }).pipe(
          Effect.provideService(RemoteDispatchCapability, { allows: () => true }),
          Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
        );

        yield* Effect.gen(function* () {
          const seeded = yield* seedController({
            attemptId: WorkAttemptId.make("attempt-h5-question"),
            workItemId: WorkItemId.make("work-h5-question"),
            initiatorKind: "bot",
          });
          yield* driveRemoteAttempt(seeded.attemptId).pipe(
            Effect.provideService(RemoteWorkerPeer, livePeer),
          );
          yield* Deferred.await(questionAsked);
          // Poll until receiver's pending interaction is recorded and projected.
          const sql = yield* SqlClient.SqlClient;
          yield* waitForCondition(
            Effect.gen(function* () {
              yield* driveRemoteAttempt(seeded.attemptId).pipe(
                Effect.provideService(RemoteWorkerPeer, livePeer),
              );
              const page = yield* readWorkAttemptProjectionPageInTx(sql, undefined, 10);
              return (page[0]?.remotePendingInteractions?.length ?? 0) === 1;
            }),
          );
          const page = yield* readWorkAttemptProjectionPageInTx(sql, undefined, 10);
          assert.deepEqual(page[0]?.remotePendingInteractions, [
            {
              returnId: "question-req-1",
              kind: "question",
              audience: "bot",
              prompt: "Which target branch?",
            },
          ]);

          // Wrong interaction ID is rejected.
          const wrongId = yield* answerRemoteWorkerAttempt({
            workItemId: seeded.workItemId,
            attemptId: seeded.attemptId,
            childThreadId: seeded.childThreadId,
            runtimeRequestId: RuntimeRequestId.make("wrong-req-id"),
            response: { kind: "user_input", answers: { branch: "main" } },
          }).pipe(Effect.provideService(RemoteWorkerPeer, livePeer), Effect.result);
          assert.equal(wrongId._tag, "Failure");

          // Wrong response kind (approval for question) is rejected.
          const wrongKind = yield* answerRemoteWorkerAttempt({
            workItemId: seeded.workItemId,
            attemptId: seeded.attemptId,
            childThreadId: seeded.childThreadId,
            runtimeRequestId: RuntimeRequestId.make("question-req-1"),
            response: { kind: "approval", decision: "accept" },
          }).pipe(Effect.provideService(RemoteWorkerPeer, livePeer), Effect.result);
          assert.equal(wrongKind._tag, "Failure");

          // Unauthorized other bot is rejected.
          const otherBot = yield* answerRemoteWorkerAttempt({
            workItemId: seeded.workItemId,
            attemptId: seeded.attemptId,
            childThreadId: seeded.childThreadId,
            runtimeRequestId: RuntimeRequestId.make("question-req-1"),
            response: { kind: "user_input", answers: { branch: "main" } },
          }).pipe(
            Effect.provideService(RemoteWorkerPeer, livePeer),
            Effect.provideService(RuntimeRequestActor, "agent"),
            Effect.provideService(RuntimeRequestBotActor, {
              botId: OTHER_BOT_ID,
              threadId: ThreadId.make("thread-other"),
            } as never),
            Effect.result,
          );
          assert.equal(otherBot._tag, "Failure");
          assert.equal(allResponses.length, 0);

          // Wrong runId directly on receiver is rejected.
          const currentAttempt = yield* readWorkAttemptInTx(seeded.attemptId);
          assert.isNotNull(currentAttempt?.remoteRun?.runId);
          const wrongRun = yield* runReceiver(
            answerRemoteWorkerLease(
              {
                receiptKey: seeded.receiptKey,
                returnId: "question-req-1",
                runId: "wrong-run-id",
                response: { kind: "user_input", answers: { branch: "main" } },
              },
              T1,
              PEER,
            ),
          ).pipe(Effect.result);
          assert.equal(wrongRun._tag, "Failure");

          // Read-only peer directly on receiver is rejected.
          const readOnlyAns = yield* runReceiver(
            answerRemoteWorkerLease(
              {
                receiptKey: seeded.receiptKey,
                returnId: "question-req-1",
                runId: currentAttempt!.remoteRun!.runId!,
                response: { kind: "user_input", answers: { branch: "main" } },
              },
              T1,
              READ_ONLY_PEER,
            ),
          ).pipe(Effect.result);
          assert.equal(readOnlyAns._tag, "Failure");

          // Authorized origin bot answers the question.
          const answered = yield* answerRemoteWorkerAttempt({
            workItemId: seeded.workItemId,
            attemptId: seeded.attemptId,
            childThreadId: seeded.childThreadId,
            runtimeRequestId: RuntimeRequestId.make("question-req-1"),
            response: { kind: "user_input", answers: { branch: "main" } },
          }).pipe(
            Effect.provideService(RemoteWorkerPeer, livePeer),
            Effect.provideService(RuntimeRequestActor, "agent"),
            Effect.provideService(RuntimeRequestBotActor, {
              botId: BOT_ID,
              threadId: ThreadId.make("thread-main-h256"),
            } as never),
          );
          assert.isFalse(answered.alreadyResolved);
          assert.equal(allResponses.length, 1);
          assert.equal(allResponses[0]?.requestId, "question-req-1");
          assert.deepEqual(allResponses[0]?.answers, { branch: "main" });

          // Projection clears pending interactions immediately after answering.
          const afterPage = yield* readWorkAttemptProjectionPageInTx(sql, undefined, 10);
          assert.isUndefined(afterPage[0]?.remotePendingInteractions);

          // Duplicate identical answer is idempotent (alreadyResolved: true, no second native call).
          const replay = yield* answerRemoteWorkerAttempt({
            workItemId: seeded.workItemId,
            attemptId: seeded.attemptId,
            childThreadId: seeded.childThreadId,
            runtimeRequestId: RuntimeRequestId.make("question-req-1"),
            response: { kind: "user_input", answers: { branch: "main" } },
          }).pipe(Effect.provideService(RemoteWorkerPeer, livePeer));
          assert.isTrue(replay.alreadyResolved);
          assert.equal(allResponses.length, 1);

          // Conflicting duplicate answer is rejected.
          const conflicting = yield* answerRemoteWorkerAttempt({
            workItemId: seeded.workItemId,
            attemptId: seeded.attemptId,
            childThreadId: seeded.childThreadId,
            runtimeRequestId: RuntimeRequestId.make("question-req-1"),
            response: { kind: "user_input", answers: { branch: "other" } },
          }).pipe(Effect.provideService(RemoteWorkerPeer, livePeer), Effect.result);
          assert.equal(conflicting._tag, "Failure");

          // Let session 1 finish cleanly.
          yield* Deferred.succeed(releaseFinish, undefined);
          yield* waitForCondition(
            Effect.gen(function* () {
              yield* driveRemoteAttempt(seeded.attemptId).pipe(
                Effect.provideService(RemoteWorkerPeer, livePeer),
              );
              return (yield* readWorkAttemptInTx(seeded.attemptId))?.phase === "result_committed";
            }),
          );
        }).pipe(
          Effect.provideService(RemoteDispatchCapability, { allows: () => true }),
          Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
        );

        yield* Effect.gen(function* () {
          const seeded = yield* seedController({
            attemptId: WorkAttemptId.make("attempt-h5-approval"),
            workItemId: WorkItemId.make("work-h5-approval"),
            initiatorKind: "bot",
          });
          yield* driveRemoteAttempt(seeded.attemptId).pipe(
            Effect.provideService(RemoteWorkerPeer, livePeer),
          );
          yield* Deferred.await(approvalAsked);
          const sql = yield* SqlClient.SqlClient;
          yield* waitForCondition(
            Effect.gen(function* () {
              yield* driveRemoteAttempt(seeded.attemptId).pipe(
                Effect.provideService(RemoteWorkerPeer, livePeer),
              );
              const page = yield* readWorkAttemptProjectionPageInTx(sql, undefined, 10);
              return (page[0]?.remotePendingInteractions?.length ?? 0) === 1;
            }),
          );
          const page = yield* readWorkAttemptProjectionPageInTx(sql, undefined, 10);
          assert.deepEqual(page[0]?.remotePendingInteractions, [
            {
              returnId: "approval-req-1",
              kind: "approval",
              audience: "user",
              prompt: "Approve destructive command?",
            },
          ]);

          // Even the dispatching origin bot is strictly forbidden from approving.
          const botApproval = yield* answerRemoteWorkerAttempt({
            workItemId: seeded.workItemId,
            attemptId: seeded.attemptId,
            childThreadId: seeded.childThreadId,
            runtimeRequestId: RuntimeRequestId.make("approval-req-1"),
            response: { kind: "approval", decision: "accept" },
          }).pipe(
            Effect.provideService(RemoteWorkerPeer, livePeer),
            Effect.provideService(RuntimeRequestActor, "agent"),
            Effect.provideService(RuntimeRequestBotActor, {
              botId: BOT_ID,
              threadId: ThreadId.make("thread-main-h256"),
            } as never),
            Effect.result,
          );
          assert.equal(botApproval._tag, "Failure");

          // Bot attribution on payload is also rejected.
          const botClaimedApproval = yield* answerRemoteWorkerAttempt({
            workItemId: seeded.workItemId,
            attemptId: seeded.attemptId,
            childThreadId: seeded.childThreadId,
            runtimeRequestId: RuntimeRequestId.make("approval-req-1"),
            response: { kind: "approval", decision: "accept" },
            answeredBy: { kind: "bot", botId: BOT_ID },
          }).pipe(Effect.provideService(RemoteWorkerPeer, livePeer), Effect.result);
          assert.equal(botClaimedApproval._tag, "Failure");
          assert.equal(allResponses.length, 1);

          // Trusted human approval routes to native session.
          const humanApproved = yield* answerRemoteWorkerAttempt({
            workItemId: seeded.workItemId,
            attemptId: seeded.attemptId,
            childThreadId: seeded.childThreadId,
            runtimeRequestId: RuntimeRequestId.make("approval-req-1"),
            response: { kind: "approval", decision: "accept" },
          }).pipe(Effect.provideService(RemoteWorkerPeer, livePeer));
          assert.isFalse(humanApproved.alreadyResolved);
          assert.equal(allResponses.length, 2);
          assert.equal(allResponses[1]?.requestId, "approval-req-1");
          assert.equal(allResponses[1]?.decision, "accept");
          assert.isTrue(allResponses[1]?.confirmed);

          // Wait for approval session to settle.
          yield* waitForCondition(
            Effect.gen(function* () {
              yield* driveRemoteAttempt(seeded.attemptId).pipe(
                Effect.provideService(RemoteWorkerPeer, livePeer),
              );
              return (yield* readWorkAttemptInTx(seeded.attemptId))?.phase === "result_committed";
            }),
          );
          const settled = yield* readWorkAttemptInTx(seeded.attemptId);
          assert.equal(settled?.terminalOutcome, "completed");
          assert.equal(settled?.remoteRun?.resultText, "approved:accept");
        }).pipe(
          Effect.provideService(RemoteDispatchCapability, { allows: () => true }),
          Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
        );

        // Revoking grant on receiver prevents answering any lease.
        yield* runReceiver(
          revokeInboundPeerWorkerGrant({ ...GRANT_KEY, expectedRevision: 1 }, OWNER),
        );
        const afterRevoke = yield* runReceiver(
          answerRemoteWorkerLease(
            {
              receiptKey: "remote-worker:attempt-h5-approval",
              returnId: "approval-req-1",
              runId: "any-run",
              response: { kind: "approval", decision: "accept" },
            },
            T1,
            PEER,
          ),
        ).pipe(Effect.result);
        assert.equal(afterRevoke._tag, "Failure");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "H6: releases completed batch workers after durable commit, serves late reads from SQLite, and retains worker when persistence fails",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "h6-ws-" });
        const { driver } = makeScriptedPiDriver(({ turnId, emit }) =>
          Effect.gen(function* () {
            const now = yield* DateTime.now;
            yield* emit({
              type: "turn.settled",
              turnId,
              timestamp: now,
              outcome: "completed",
              assistantText: `done:${turnId}`,
            });
          }),
        );

        const receiverLayer = makeReceiverExecutorLayer(driver);
        const receiverCtx = yield* Layer.build(receiverLayer);
        const runReceiver = <A, E>(
          eff: Effect.Effect<A, E, SqlClient.SqlClient | AuthSessions.AuthSessionRepository>,
        ) => eff.pipe(Effect.provide(receiverCtx));
        yield* runReceiver(seedReceiver(workspaceRoot));

        const makeInput = (receiptKey: string): RemoteWorkerAcceptInput => ({
          receiptKey,
          delegatedBotId: BOT_ID,
          workspaceStrategy: "project_root",
          projectId: PROJECT_ID,
          prompt: `short task ${receiptKey}`,
          allowedToolIds: [ToolId.make("read")],
          completionWake: "origin",
        });

        // 1. Run a batch of 12 short tasks to completion.
        const keys = Array.from({ length: 12 }, (_, i) => `h6-batch-${i}`);
        for (const key of keys) {
          yield* runReceiver(acceptRemoteWorkerLease(makeInput(key), T1, PEER));
        }

        // Wait until all 12 durable receipts reach status = 'completed'.
        yield* runReceiver(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const [row] = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM inbound_peer_worker_runs
              WHERE status = 'completed' AND receipt_key LIKE 'h6-batch-%'
            `;
            if (row?.count !== keys.length) yield* Effect.yieldNow;
            return row?.count ?? 0;
          }).pipe(
            // Query the durable state; scheduler iterations do not measure SQLite progress.
            Effect.repeat({ until: (count) => count === keys.length }),
            Effect.timeout("8 seconds"),
          ),
        );

        // Prove active Map entries were released and late reads hit durable SQLite receipt:
        // Mutating receipt_json in SQLite is immediately reflected by executor.read(key),
        // and deleting a durable row causes executor.read(key) to return null.
        yield* runReceiver(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const executor = yield* RemoteWorkerExecutor;
            const probeKey = keys[0]!;
            const [row] = yield* sql<{ readonly receipt_json: string }>`
              SELECT receipt_json FROM inbound_peer_worker_runs WHERE receipt_key = ${probeKey}
            `;
            const parsed = JSON.parse(row!.receipt_json) as ExecutorReceipt;
            const mutated = JSON.stringify({ ...parsed, resultText: "from-durable-sqlite" });
            yield* sql`
              UPDATE inbound_peer_worker_runs SET receipt_json = ${mutated}
              WHERE receipt_key = ${probeKey}
            `;
            const lateRead = yield* executor.read(probeKey);
            assert.equal(lateRead?.phase, "completed");
            assert.equal(lateRead?.resultText, "from-durable-sqlite");

            const deletedKey = keys[1]!;
            yield* sql`DELETE FROM inbound_peer_worker_runs WHERE receipt_key = ${deletedKey}`;
            const afterDelete = yield* executor.read(deletedKey);
            assert.isNull(afterDelete);
          }),
        );

        // 2. Persistence failure must NOT release the active worker early.
        const failKey = "h6-persist-fail";
        yield* runReceiver(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
              CREATE TRIGGER block_h6_persist
              BEFORE UPDATE ON inbound_peer_worker_runs
              WHEN NEW.receipt_key = 'h6-persist-fail'
              BEGIN
                SELECT RAISE(ABORT, 'simulated sqlite write failure');
              END
            `;
            yield* acceptRemoteWorkerLease(makeInput(failKey), T1, PEER);
            const executor = yield* RemoteWorkerExecutor;
            // Wait until in-memory worker reaches completed phase while DB stays 'starting'.
            yield* executor.read(failKey).pipe(
              Effect.tap((entry) => (entry?.phase === "completed" ? Effect.void : Effect.yieldNow)),
              Effect.repeat({ until: (entry) => entry?.phase === "completed" }),
              Effect.timeout("8 seconds"),
            );
            const [dbRow] = yield* sql<{ readonly status: string }>`
              SELECT status FROM inbound_peer_worker_runs WHERE receipt_key = ${failKey}
            `;
            assert.equal(dbRow?.status, "starting");
            // Because persistence failed, worker was NOT released early: read still returns completed!
            const stillInMemory = yield* executor.read(failKey);
            assert.equal(stillInMemory?.phase, "completed");

            // Drop trigger, retry persistence via read (no manual stop!) -> persists durably and releases active Map entry.
            yield* sql`DROP TRIGGER block_h6_persist`;
            const persisted = yield* executor.read(failKey);
            assert.equal(persisted?.phase, "completed");
            const [dbAfter] = yield* sql<{ readonly status: string }>`
              SELECT status FROM inbound_peer_worker_runs WHERE receipt_key = ${failKey}
            `;
            assert.equal(dbAfter?.status, "completed");
            // Deleting DB row now proves the active Map entry was released after durable commit.
            yield* sql`DELETE FROM inbound_peer_worker_runs WHERE receipt_key = ${failKey}`;
            assert.isNull(yield* executor.read(failKey));
          }),
        );
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);
