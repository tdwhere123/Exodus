import { ThreadManagementService } from "../../../src/execution/threads/ThreadManagementService.ts";
import { cancelWorkItemInTx } from "../../../src/work/item/workStore.ts";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  AuthSessionId,
  BindingId,
  BotId,
  ConversationId,
  EnvironmentId,
  ObservationDeliveryId,
  ProjectId,
  ProviderInstanceId,
  RequestId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import { ToolId } from "@exodus/contracts/execution";
import {
  WorkDecideHostGrantCommand,
  WorkRetryCommand,
  WorkSetForkRemoteFocusCommand,
} from "@exodus/contracts/work";
import { SnapshotPersonaVersions } from "../../../src/execution/binding/executionSnapshots.ts";
import { noPersonaVersions } from "../../../src/execution/context/stableContext.ts";
import { resolveFrozenToolIds } from "../../../src/execution/context/frozenToolAdmission.ts";
import { seedExecutionRun } from "../../testkit/access/executionHttpTestkit.ts";
import { WorkService } from "../../../src/work/item/workService.ts";
import { enforceUsageBudgetsInTx } from "../../../src/execution/usage/usageBudget.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { JourneyHarness, makeJourneyLayer } from "../../integration/journeyTestkit.ts";
import { readReceipt } from "../../../src/protocol/command/UnifiedCommandReceiptStore.ts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";

import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import {
  putInboundPeerWorkerGrant,
  revokeInboundPeerWorkerGrant,
  type InboundPeerWorkerProfile,
} from "../../../src/access/project-grants/InboundPeerWorkerGrants.ts";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { remoteDiffRef } from "../../../src/work/remote/artifacts/remoteWorkerDiff.ts";
import { readRemoteWorkerDiff } from "../../../src/work/remote/artifacts/remoteWorkerDiffRead.ts";
import * as AuthSessions from "../../../src/access/session/store/AuthSessions.ts";
import { layer as botHostGrantLayer } from "../../../src/access/project-grants/BotHostGrants.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import { PeerLinks } from "../../../src/host/connection/peer/PeerLinks.ts";
import { toolkitRegistration } from "../../../src/transport/mcp/server/McpHttpServer.ts";
import * as RemoteHostHandlers from "../../../src/transport/mcp/toolkits/environment/remoteHost/handlers.ts";
import { RemoteHostToolkit } from "../../../src/transport/mcp/toolkits/environment/remoteHost/tools.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "../../host/connection/peer/PeerLinks.testkit.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import { WorkOriginNoticeWrites } from "../../../src/execution/kernel/BindingExecution.ts";
import { flushOwedOriginConfirmations } from "../../../src/work/attempt/originConfirmation.ts";
import {
  OrchestrationEventStore,
  layer as eventStoreLayer,
} from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import {
  readWorkAttemptProjectionPageInTx,
  readWorkAttemptInTx,
  readWorkItemPageInTx,
} from "../../../src/work/item/workReads.ts";
import { projectWorkAttempt } from "../../../src/work/item/workRowCodec.ts";
import { WorkspaceFileSystem } from "../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import {
  acceptRemoteWorkerLease,
  inspectRemoteWorkspace,
  readRemoteWorkerLease,
  RemoteWorkerExecutor,
  stopRemoteWorkerLease,
  type ExecutorReceipt,
  type RemotePeerCaller,
  type RemoteLeaseView,
  type RemoteWorkerExecutorShape,
} from "../../../src/work/remote/remoteLease.ts";
import {
  admitRemoteStartWorker,
  decideHostGrant,
  driveRemoteAttempt,
  readRemoteWorkspace,
  reconcileRemoteWorkers,
  RemoteDispatchCapability,
  RemoteWorkerPeer,
  resolveStartPlacement,
  type RemoteWorkerPeerShape,
} from "../../../src/work/remote/remoteWorkerDriver.ts";
import {
  readForkSnapshotBatchInTx,
  setForkRemoteFocusInTx,
} from "../../../src/conversation/fork/forkStore.ts";

const t1 = "2026-12-05T00:00:00.000Z";
const workspaceRoot = "/work/remote-project";
const peerA: RemotePeerCaller = { sessionId: "peer-a", access: "full-access" };
const botId = BotId.make("bot-remote");
const environmentId = EnvironmentId.make("remote-host");
const projectId = ProjectId.make("remote-project");
const origin = {
  conversationId: ConversationId.make("conv-main"),
  bindingId: BindingId.make("bind-main"),
  messageId: null,
  initiator: { kind: "bot" as const, botId },
  audience: { kind: "bot_private" as const, botId },
};

const caller = {
  bindingId: origin.bindingId,
  conversationId: origin.conversationId,
  botId,
  kind: "bot_main" as const,
  generation: 1 as const,
  projectId: null,
  threadId: ThreadId.make("thread-main"),
};

const payloadUsingHostFocus = {
  responsibleBotId: botId,
  parentRunId: null,
  projectId: null,
  goal: "Summarize the remote tree",
  completionCondition: "A written conclusion",
  prompt: "Look at the remote workspace.",
  origin,
  remoteProjectId: projectId,
  workspaceStrategy: "worktree" as const,
};
const payload = { ...payloadUsingHostFocus, targetEnvironmentId: environmentId };

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES (${botId}, 'Remote', 'sage', 'active', 1, 1, ${t1}, ${t1})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES
      (${origin.conversationId}, 'main', ${botId}, NULL, 1, ${t1}, ${t1}),
      ('conv-fork', 'fork', ${botId}, NULL, 1, ${t1}, ${t1})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at
    ) VALUES
      (${origin.bindingId}, ${origin.conversationId}, ${botId}, 'bot_main', 1, NULL, '/local',
       ${caller.threadId}, 'valid', 1, ${t1}, ${t1}),
      ('bind-fork', 'conv-fork', ${botId}, 'bot_fork', 1, NULL, '/fork', 'thread-fork',
       'valid', 1, ${t1}, ${t1})
  `;
});

const seedFork = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_forks (
      fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
      origin_cut_run_id, mode, binding_id, title, status, version, created_at, updated_at
    ) VALUES ('conv-fork', ${botId}, ${origin.conversationId}, ${origin.bindingId}, ${caller.threadId},
              'cut', 'native_fork', 'bind-fork', 'Branch', 'active', 1, ${t1}, ${t1})
  `;
});

const registerHost = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_ssh_managed_peers (
      connection_key, alias, hostname, environment_id, enabled, created_at, updated_at
    ) VALUES ('ssh-remote', 'remote', 'remote.example', ${environmentId}, 1, ${t1}, ${t1})
  `;
});

const remoteExecution = {
  allows: (id: string) => id === environmentId,
};

const receivingDatabase = (options: { readonly filename: string }) =>
  AuthSessions.layer.pipe(Layer.provideMerge(NodeSqliteClient.layer(options)));

const grantOwner = verifyHumanOperatePrincipal({
  sessionId: "verified-receiver-owner",
  subject: "owner",
  scopes: [AuthAccessWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
})!;

const withoutPersona = Effect.provideService(SnapshotPersonaVersions, {
  resolveVersionRefs: () => Effect.succeed(noPersonaVersions),
});
const receivingProfile: InboundPeerWorkerProfile = {
  modelSelection: {
    instanceId: ProviderInstanceId.make("pi-local"),
    model: "local/scripted",
    effort: "off",
  },
  workspaceStrategy: "project_root",
  access: "auto-accept-edits",
};

const insertReceivingGrant = (input: {
  readonly sessionId: string;
  readonly projectId: string;
  readonly delegatedAlias?: string;
  readonly access?: InboundPeerWorkerProfile["access"];
}) =>
  Effect.gen(function* () {
    const auth = yield* AuthSessions.AuthSessionRepository;
    const now = yield* DateTime.now;
    const peerSessionId = AuthSessionId.make(input.sessionId);
    yield* auth.createIfAbsent({
      sessionId: peerSessionId,
      subject: "mcp-client",
      method: "bearer-access-token",
      scopes: [],
      client: {
        label: "Receiver test peer",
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
    return yield* putInboundPeerWorkerGrant(
      {
        peerSessionId,
        delegatedAlias: input.delegatedAlias ?? botId,
        projectId: ProjectId.make(input.projectId),
        expectedRevision: null,
        profile: { ...receivingProfile, access: input.access ?? receivingProfile.access },
      },
      grantOwner,
    );
  }).pipe(Effect.provide(AuthSessions.layer));

const grantHost = (project: string | null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO exodus_bot_host_grants (
        bot_id, environment_id, project_id, project_key, capability_ceiling_json, status,
        revision, revoked_at, created_at, updated_at
      ) VALUES (
        ${botId}, ${environmentId}, ${project}, ${project ?? ""}, '["read","dispatch"]', 'active',
        1, NULL, ${t1}, ${t1}
      )
    `;
  });

const seedReceivingProject = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_projects (
      project_id, title, workspace_root, scripts_json, created_at, updated_at
    ) VALUES (${projectId}, 'Remote', ${workspaceRoot}, '[]', ${t1}, ${t1})
  `;
});

const seedRemoteProject = Effect.gen(function* () {
  yield* seedReceivingProject;
  yield* insertReceivingGrant({
    sessionId: peerA.sessionId,
    projectId,
  });
});

const runningReceipt = (receiptKey: string): ExecutorReceipt => ({
  phase: "running",
  threadId: `exec-thread:${receiptKey}`,
  bindingId: `exec-bind:${receiptKey}`,
  runId: `exec-run:${receiptKey}`,
  workspacePath: workspaceRoot,
  resultText: null,
  diffRef: null,
  commitRef: null,
  usage: null,
  returns: [],
});

const admitNoticeWorker = Effect.gen(function* () {
  yield* seed;
  yield* registerHost;
  yield* grantHost(projectId);
  const admitted = yield* admitRemoteStartWorker({
    actor: { kind: "bot", caller, runId: RunId.make("notice-run") },
    payload,
    origin,
    responsibleBotId: botId,
  });
  if (!("attempt" in admitted.value)) return yield* Effect.die("worker was not admitted");
  const attempt = admitted.value.attempt;
  const receiptKey = attempt.dispatchReceiptKey;
  if (!receiptKey) return yield* Effect.die("missing receipt");
  const lease: RemoteLeaseView = {
    ...runningReceipt(receiptKey),
    receiptKey,
    workspaceStrategy: payload.workspaceStrategy,
    remoteProjectId: projectId,
    reused: true,
  };
  return { attempt, lease };
});

it.effect("does not issue a remote accept when the conversation is locked after admission", () =>
  Effect.gen(function* () {
    const { attempt } = yield* admitNoticeWorker;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_work_location_policies SET locked = 1, version = 2,
      environment_id = 'local', canonical_cwd = '/locked' WHERE conversation_id = ${origin.conversationId}`;
    const blocked = yield* admitRemoteStartWorker({
      actor: { kind: "bot", caller, runId: RunId.make("next-worker") },
      payload,
      origin,
      responsibleBotId: botId,
    }).pipe(Effect.flip);
    assert.equal(blocked._tag, "permission_denied");
    yield* driveRemoteAttempt(attempt.attemptId).pipe(
      Effect.provideService(RemoteWorkerPeer, {
        accept: () => Effect.die("locked worker dispatched"),
        status: () => Effect.die("no prior dispatch"),
        stop: () => Effect.die("no prior dispatch"),
        inspect: () => Effect.die("unexpected inspection"),
      }),
    );
    assert.equal((yield* readWorkAttemptInTx(attempt.attemptId))?.phase, "accepted");
  }).pipe(
    Effect.provideService(RemoteDispatchCapability, remoteExecution),
    Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
  ),
);

it.effect.each(["denied", "unavailable"] as const)(
  "keeps an unknown dispatch unresolved when stop returns %s after revocation",
  (failure) =>
    Effect.gen(function* () {
      const { attempt } = yield* admitNoticeWorker;
      const sql = yield* SqlClient.SqlClient;
      let stops = 0;
      const peer: RemoteWorkerPeerShape = {
        accept: () => Effect.fail("unreachable"),
        status: () => Effect.fail(failure),
        stop: () =>
          Effect.sync(() => {
            stops += 1;
          }).pipe(Effect.andThen(Effect.fail(failure))),
        inspect: () => Effect.die("unexpected inspection"),
      };
      yield* driveRemoteAttempt(attempt.attemptId).pipe(
        Effect.provideService(RemoteWorkerPeer, peer),
      );
      // A later accept refusal also cannot establish the first unknown call's outcome.
      yield* driveRemoteAttempt(attempt.attemptId).pipe(
        Effect.provideService(RemoteWorkerPeer, {
          ...peer,
          accept: () => Effect.fail(failure),
        }),
      );
      yield* sql`UPDATE exodus_bot_host_grants SET status = 'revoked', revision = 2, revoked_at = ${t1}`;
      yield* driveRemoteAttempt(attempt.attemptId).pipe(
        Effect.provideService(RemoteWorkerPeer, peer),
      );
      const current = yield* readWorkAttemptInTx(attempt.attemptId);
      assert.equal(current?.phase, "dispatch_unknown");
      assert.isNull(current?.terminalOutcome);
      assert.isNull(current?.failureReason);
      assert.equal(stops, 1);
    }).pipe(
      Effect.provideService(RemoteDispatchCapability, remoteExecution),
      Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
    ),
);

it.effect.each([
  { kind: "question", reject: true },
  { kind: "confirmed", reject: true },
  { kind: "question", reject: false },
  { kind: "confirmed", reject: false },
] as const)(
  "reopens SQLite with the same $kind body and no duplicate after success (reject=$reject)",
  ({ kind, reject }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-remote-notice-" });
        const filename = `${dir}/origin.sqlite`;
        const { attempt, lease } = yield* admitNoticeWorker.pipe(
          Effect.provide(NodeSqliteClient.layer({ filename })),
        );
        const returned: RemoteLeaseView =
          kind === "question"
            ? {
                ...lease,
                returns: [
                  {
                    returnId: "durable-question",
                    kind: "question",
                    audience: "bot",
                    prompt: "Which file?",
                  },
                ],
              }
            : { ...lease, phase: "completed", resultText: "The remote conclusion" };
        const peer: RemoteWorkerPeerShape = {
          accept: () => Effect.succeed(returned),
          status: () => Effect.succeed(returned),
          stop: () => Effect.fail("unreachable"),
          inspect: () => Effect.die("unexpected inspection"),
        };
        type Notice = Parameters<WorkOriginNoticeWrites["Service"]["deliver"]>[0];
        const sent: Notice[] = [];
        const drive = (writes: WorkOriginNoticeWrites["Service"]) =>
          driveRemoteAttempt(attempt.attemptId).pipe(
            Effect.provideService(RemoteWorkerPeer, peer),
            Effect.provideService(WorkOriginNoticeWrites, writes),
            Effect.provide(NodeSqliteClient.layer({ filename })),
          );
        yield* drive({
          deliver: (notice) =>
            Effect.sync(() => {
              sent.push(notice);
            }).pipe(
              Effect.andThen(
                reject
                  ? Effect.fail({
                      _tag: "BindingCommandFailed" as const,
                      cause: "temporary rejection",
                    })
                  : Effect.void,
              ),
            ),
        });
        assert.equal(sent.length, 1);
        const deliver: WorkOriginNoticeWrites["Service"]["deliver"] = (notice) =>
          Effect.sync(() => {
            sent.push(notice);
          });
        // Each provide closes its SQLite connection. No in-memory settlement state survives.
        yield* flushOwedOriginConfirmations(deliver).pipe(
          Effect.provide(NodeSqliteClient.layer({ filename })),
        );
        const expected = reject ? 2 : 1;
        assert.equal(sent.length, expected);
        if (reject) assert.deepEqual(sent[1], sent[0]);
        if (kind === "confirmed") assert.include(sent[0]!.text, "The remote conclusion");
        yield* flushOwedOriginConfirmations(deliver).pipe(
          Effect.provide(NodeSqliteClient.layer({ filename })),
        );
        yield* drive({ deliver });
        assert.equal(sent.length, expected);
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const [notice] = yield* sql<{
            readonly delivered_at: string | null;
          }>`SELECT delivered_at FROM exodus_remote_worker_notices WHERE attempt_id = ${attempt.attemptId}`;
          assert.isString(notice?.delivered_at);
          if (kind === "confirmed") {
            const owed =
              yield* sql`SELECT 1 FROM exodus_work_origin_confirmations WHERE attempt_id = ${attempt.attemptId}`;
            assert.equal(owed.length, 0);
          }
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));
      }),
    ).pipe(
      Effect.provideService(RemoteDispatchCapability, remoteExecution),
      Effect.provide(NodeServices.layer),
    ),
);

it.effect.each([
  "revoked",
  "reissued",
  "origin_invalidated",
  "worker_invalidated",
  "cancelled",
  "stale",
  "quiet",
] as const)("withholds a durable remote notice during recovery when %s", (blocker) =>
  Effect.gen(function* () {
    const { attempt, lease } = yield* admitNoticeWorker;
    const peer: RemoteWorkerPeerShape = {
      accept: () => Effect.succeed({ ...lease, phase: "completed", resultText: "Private result" }),
      status: () => Effect.succeed(lease),
      stop: () => Effect.fail("unreachable"),
      inspect: () => Effect.die("unexpected inspection"),
    };
    // No notice service: only the persistent obligation is committed online.
    yield* driveRemoteAttempt(attempt.attemptId).pipe(
      Effect.provideService(RemoteWorkerPeer, peer),
    );
    const sql = yield* SqlClient.SqlClient;
    if (blocker === "revoked")
      yield* sql`UPDATE exodus_bot_host_grants SET status = 'revoked', revision = 2, revoked_at = ${t1}`;
    if (blocker === "reissued") yield* sql`UPDATE exodus_bot_host_grants SET revision = 3`;
    if (blocker === "origin_invalidated")
      yield* sql`UPDATE exodus_execution_bindings SET status = 'invalidated', invalidation_reason = 'cancelled' WHERE binding_id = ${origin.bindingId}`;
    if (blocker === "worker_invalidated")
      yield* sql`UPDATE exodus_execution_bindings SET status = 'invalidated', invalidation_reason = 'cancelled' WHERE binding_id = ${attempt.bindingId}`;
    if (blocker === "cancelled")
      yield* sql`UPDATE exodus_work_items SET status = 'cancelled' WHERE work_item_id = ${attempt.workItemId}`;
    if (blocker === "stale")
      yield* sql`UPDATE exodus_work_items SET current_attempt_id = NULL WHERE work_item_id = ${attempt.workItemId}`;
    if (blocker === "quiet")
      yield* sql`UPDATE exodus_work_attempts SET completion_wake = 'never' WHERE attempt_id = ${attempt.attemptId}`;
    let sent = 0;
    const pending = yield* flushOwedOriginConfirmations(() =>
      Effect.sync(() => {
        sent += 1;
      }),
    );
    assert.equal(sent, 0);
    assert.equal(pending, false);
    const [notice] = yield* sql<{
      readonly delivered_at: string | null;
    }>`SELECT delivered_at FROM exodus_remote_worker_notices WHERE attempt_id = ${attempt.attemptId}`;
    assert.isNull(notice?.delivered_at);
  }).pipe(
    Effect.provideService(RemoteDispatchCapability, remoteExecution),
    Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
  ),
);

it.effect("routes only new remote questions through the current authorized Bot origin", () =>
  Effect.gen(function* () {
    yield* seed;
    yield* registerHost;
    yield* grantHost(projectId);
    const sql = yield* SqlClient.SqlClient;
    const admitted = yield* admitRemoteStartWorker({
      actor: { kind: "bot", caller, runId: RunId.make("run-return") },
      payload,
      origin,
      responsibleBotId: botId,
    });
    if (!("attempt" in admitted.value)) return yield* Effect.die("worker was not admitted");
    const { attemptId, dispatchReceiptKey } = admitted.value.attempt;
    if (!dispatchReceiptKey) return yield* Effect.die("missing receipt");
    const running = {
      ...runningReceipt(dispatchReceiptKey),
      receiptKey: dispatchReceiptKey,
      workspaceStrategy: payload.workspaceStrategy,
      remoteProjectId: projectId,
      reused: true,
    };
    const notices: Array<[string, string]> = [];
    const drive = (peer: RemoteWorkerPeerShape) =>
      driveRemoteAttempt(attemptId).pipe(
        Effect.provideService(RemoteWorkerPeer, peer),
        Effect.provideService(WorkOriginNoticeWrites, {
          deliver: (notice) =>
            Effect.sync(() => {
              notices.push([notice.threadId, notice.text]);
            }),
        }),
      );
    const question = {
      returnId: "question",
      kind: "question" as const,
      audience: "user" as const,
      prompt: "Which file?",
    };
    const peer: RemoteWorkerPeerShape = {
      accept: () => Effect.succeed(running),
      status: () =>
        Effect.succeed<RemoteLeaseView>({
          ...running,
          returns: [
            question,
            { returnId: "approval", kind: "approval", audience: "bot", prompt: "Allow write?" },
          ],
        }),
      stop: () =>
        Effect.succeed<RemoteLeaseView>({
          ...running,
          phase: "cancelled",
          returns: [{ ...question, returnId: "stopped" }],
        }),
      inspect: () => Effect.die("unexpected inspection"),
    };
    yield* drive(peer);
    for (const stale of [{ receiptKey: "other" }, { runId: "previous" }]) {
      yield* drive({
        ...peer,
        status: () => Effect.succeed({ ...running, ...stale, returns: [question] }),
      });
    }
    assert.deepEqual(notices, []);
    yield* drive(peer);
    yield* drive(peer);
    assert.deepEqual(notices, [[caller.threadId, question.prompt]]);
    const rows = yield* sql<{ readonly kind: string; readonly audience: string }>`
      SELECT kind, audience FROM exodus_remote_worker_returns
      WHERE attempt_id = ${attemptId} ORDER BY kind
    `;
    assert.deepEqual(
      rows.map((row) => [row.kind, row.audience]),
      [
        ["approval", "user"],
        ["question", "bot"],
      ],
    );
    yield* drive({
      ...peer,
      status: () =>
        Effect.gen(function* () {
          yield* sql`UPDATE exodus_bot_host_grants SET revision = revision + 2`;
          return { ...running, returns: [{ ...question, returnId: "reissued" }] };
        }).pipe(Effect.orDie),
    });
    yield* sql`
      UPDATE exodus_execution_bindings
      SET status = 'invalidated', invalidation_reason = 'cancelled', version = version + 1
      WHERE binding_id = ${origin.bindingId}
    `;
    yield* drive({
      ...peer,
      status: () => Effect.succeed({ ...running, returns: [{ ...question, returnId: "invalid" }] }),
    });
    yield* sql`
      UPDATE exodus_bot_host_grants SET status = 'revoked', revoked_at = ${t1}, revision = 4
    `;
    yield* drive(peer);
    assert.deepEqual(notices, [[caller.threadId, question.prompt]]);
    const denied = yield* sql`
      SELECT return_id FROM exodus_remote_worker_returns WHERE return_id IN ('reissued', 'stopped')
    `;
    assert.equal(denied.length, 0);
  }).pipe(
    Effect.provideService(RemoteDispatchCapability, remoteExecution),
    Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
  ),
);

it.effect("publishes the Fork default and its removal once, including after reconnect", () =>
  Effect.gen(function* () {
    yield* seed;
    yield* registerHost;
    yield* seedFork;
    const dispatch = yield* makeCommandDispatch(grantOwner);
    const envelope = {
      command: WorkSetForkRemoteFocusCommand,
      requestId: RequestId.make("set-focus"),
      payload: {
        bindingId: BindingId.make("bind-fork"),
        defaultTargetEnvironmentId: environmentId,
        defaultRemoteProjectId: projectId,
      },
    } as const;
    const saved = yield* dispatch(envelope);
    assert.equal(saved.outcome.kind, "success");
    assert.deepEqual(yield* dispatch(envelope), saved);
    const { paths } = yield* JourneyHarness;
    const snapshot = Effect.gen(function* () {
      const [fork] = yield* readForkSnapshotBatchInTx(yield* SqlClient.SqlClient, undefined, 1);
      return fork;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: paths.dbPath })));
    const before = yield* snapshot;
    assert.equal(before?.remoteFocus?.defaultRemoteProjectId, projectId);
    const clear = yield* dispatch({
      ...envelope,
      requestId: RequestId.make("clear-focus"),
      payload: {
        ...envelope.payload,
        defaultTargetEnvironmentId: "local",
        defaultRemoteProjectId: null,
      },
    });
    assert.equal(clear.outcome.kind, "success");
    assert.deepEqual(yield* dispatch(envelope), saved);
    const after = yield* snapshot;
    assert.isUndefined(after?.remoteFocus);
    assert.equal(after?.threadId, "thread-fork");
    const events = yield* OrchestrationEventStore;
    const changes = yield* events.readExodusEventsPage({
      afterSequence: 0,
      throughSequence: yield* events.latestExodusSequence,
      limit: 100,
    });
    assert.deepEqual(
      changes.flatMap(({ event: { change } }) =>
        change.kind === "upsert" && change.entity.entity === "fork" ? [change.entity.value] : [],
      ),
      [before, after],
    );
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_forks SET status='archived', version = version + 1 WHERE binding_id='bind-fork'`;
    const denied = yield* dispatch({ ...envelope, requestId: RequestId.make("archived-focus") });
    assert.equal(denied.outcome.kind, "error");
  }).pipe(Effect.provide(makeJourneyLayer())),
);

const startWaitingWorker = Effect.fn("Test.startWaitingWorker")(function* (id: string) {
  const work = yield* WorkService;
  const receipt = yield* work.startWorker(
    { requestId: RequestId.make(id), payload },
    { kind: "bot", caller, runId: RunId.make("host-run") },
  );
  if (
    receipt.outcome.kind !== "success" ||
    !("kind" in receipt.outcome.value) ||
    receipt.outcome.value.kind !== "host_grant_pending"
  )
    return yield* Effect.die(receipt);
  return receipt.outcome.value.request;
});

it.effect("requires host write access to reject and closes only the original request", () =>
  Effect.gen(function* () {
    yield* seed;
    yield* registerHost;
    const first = yield* startWaitingWorker("first");
    const second = yield* startWaitingWorker("second");
    const deny = {
      command: WorkDecideHostGrantCommand,
      requestId: RequestId.make("deny"),
      payload: { requestId: first.requestId, decision: "reject" },
    } as const;
    const anonymous = yield* makeCommandDispatch();
    assert.deepEqual(yield* Effect.flip(anonymous(deny)), { _tag: "permission_denied" });
    const owner = yield* makeCommandDispatch(grantOwner);
    const denied = yield* owner(deny);
    if (denied.command !== WorkDecideHostGrantCommand || denied.outcome.kind !== "success")
      return yield* Effect.die(denied);
    assert.equal(denied.outcome.value.request.status, "rejected");
    assert.equal(denied.outcome.value.workItem.status, "rejected");
    assert.equal(denied.outcome.value.workItem.currentAttemptId, null);
    assert.deepEqual(yield* owner(deny), denied);
    const items = yield* readWorkItemPageInTx(yield* SqlClient.SqlClient, undefined, 2);
    assert.deepEqual(
      items.find((item) => item.workItemId === second.workItemId)?.hostGrantRequest,
      second,
    );
    assert.equal(items.find((item) => item.workItemId === first.workItemId)?.status, "rejected");
  }).pipe(
    Effect.provideService(RemoteDispatchCapability, remoteExecution),
    Effect.provide(makeJourneyLayer()),
  ),
);

it.effect(
  "requires host write access even for replay and restores the original dispatch after a lost reply",
  () =>
    Effect.gen(function* () {
      yield* seed;
      yield* registerHost;
      const request = yield* startWaitingWorker("start-grant");
      const envelope = {
        command: WorkDecideHostGrantCommand,
        requestId: RequestId.make("decision"),
        payload: { requestId: request.requestId, decision: "approve" },
      } as const;
      const operator = yield* makeCommandDispatch(
        verifyHumanOperatePrincipal({
          sessionId: "operator",
          subject: "owner",
          scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        }),
      );
      const owner = yield* makeCommandDispatch(grantOwner);
      assert.deepEqual(yield* Effect.flip(operator(envelope)), { _tag: "permission_denied" });
      const calls: string[] = [];
      const peer: RemoteWorkerPeerShape = {
        accept: (_, input) => {
          calls.push(input.receiptKey);
          return Effect.fail("unreachable");
        },
        status: () => Effect.die("no lease yet"),
        inspect: () => Effect.die("unexpected inspect"),
        stop: () => Effect.die("unexpected stop"),
      };
      const approve = owner(envelope).pipe(
        Effect.provide(botHostGrantLayer),
        Effect.provideService(RemoteWorkerPeer, peer),
      );
      const receipt = yield* approve;
      if (receipt.command !== WorkDecideHostGrantCommand || receipt.outcome.kind !== "success")
        return yield* Effect.die(receipt);
      const { workItem } = receipt.outcome.value;
      assert.equal(workItem.hostGrantRequest?.status, "approved");
      assert.deepEqual(yield* approve, receipt);
      assert.deepEqual(yield* Effect.flip(operator(envelope)), { _tag: "permission_denied" });
      assert.deepEqual(calls, [`remote-worker:${workItem.currentAttemptId}`]);
      const late = yield* owner({
        ...envelope,
        requestId: RequestId.make("late"),
        payload: { ...envelope.payload, decision: "reject" },
      });
      assert.equal(late.outcome.kind, "error");
      const events = yield* OrchestrationEventStore;
      const changes = yield* events.readExodusEventsPage({
        afterSequence: 0,
        throughSequence: yield* events.latestExodusSequence,
        limit: 100,
      });
      assert.deepEqual(
        changes
          .flatMap(({ event: { change } }) =>
            change.kind === "upsert" && change.entity.entity === "work_item"
              ? [change.entity.value.hostGrantRequest?.status]
              : [],
          )
          .slice(0, 2),
        ["pending", "approved"],
      );
      const { paths } = yield* JourneyHarness;
      yield* Effect.gen(function* () {
        const reopened = yield* SqlClient.SqlClient;
        assert.deepEqual((yield* readReceipt(reopened, envelope.requestId))?.receipt, receipt);
        const [restored] = yield* readWorkItemPageInTx(reopened, undefined, 1);
        assert.deepEqual(restored?.hostGrantRequest, workItem.hostGrantRequest);
        yield* reconcileRemoteWorkers().pipe(Effect.provideService(RemoteWorkerPeer, peer));
        const attempts = yield* reopened`SELECT attempt_id FROM exodus_work_attempts`;
        assert.equal(attempts.length, 1);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: paths.dbPath })));
      assert.deepEqual(calls, [calls[0], calls[0]]);
    }).pipe(
      Effect.provideService(RemoteDispatchCapability, remoteExecution),
      Effect.provide(makeJourneyLayer()),
    ),
);

it.effect.each([
  { requested: ["read", "write", "bash", "mcp__exodus__tool_search"], expected: ["read"] },
  { requested: [], expected: [] },
])(
  "keeps the parent and request intersection through Host approval and retry for $requested",
  ({ requested, expected }) =>
    Effect.gen(function* () {
      yield* seed;
      yield* registerHost;
      const runId = RunId.make("remote-origin");
      yield* seedExecutionRun({
        runId,
        caller,
        ordinal: 1,
        cwd: "/local",
        modelSelection: receivingProfile.modelSelection,
        allowedToolIds: ["read", "edit", "mcp__exodus__tool_search"],
      }).pipe(withoutPersona);
      const work = yield* WorkService;
      const started = yield* work.startWorker(
        {
          requestId: RequestId.make("remote-ceiling"),
          payload: { ...payload, allowedToolIds: requested.map((id) => ToolId.make(id)) },
        },
        { kind: "bot", caller, runId },
      );
      if (
        started.outcome.kind !== "success" ||
        !("kind" in started.outcome.value) ||
        started.outcome.value.kind !== "host_grant_pending"
      )
        return yield* Effect.die(started);
      const attempts: Array<readonly string[]> = [];
      const peer: RemoteWorkerPeerShape = {
        accept: (_, input) => {
          attempts.push(input.allowedToolIds);
          return Effect.fail("denied");
        },
        status: () => Effect.die("Unexpected probe"),
        stop: () => Effect.die("Unexpected stop"),
        inspect: () => Effect.die("Unexpected inspection"),
      };
      const owner = yield* makeCommandDispatch(grantOwner);
      const approved = yield* owner({
        command: WorkDecideHostGrantCommand,
        requestId: RequestId.make("approve-remote-tools"),
        payload: { requestId: started.outcome.value.request.requestId, decision: "approve" },
      }).pipe(Effect.provide(botHostGrantLayer), Effect.provideService(RemoteWorkerPeer, peer));
      assert.equal(approved.outcome.kind, "success");
      assert.deepEqual(attempts, [expected]);
      const sql = yield* SqlClient.SqlClient;
      const retry = Effect.fn("RemotePlacementTest.retry")(function* (id: string) {
        const [failed] = yield* readWorkItemPageInTx(sql, undefined, 1);
        if (!failed) return yield* Effect.die("Missing failed remote task");
        return yield* work
          .dispatch({
            command: WorkRetryCommand,
            requestId: RequestId.make(id),
            payload: { workItemId: failed.workItemId, expectedVersion: failed.version },
          })
          .pipe(Effect.provideService(RemoteWorkerPeer, peer));
      });
      assert.equal((yield* retry("retry-remote-tools")).outcome.kind, "success");
      assert.deepEqual(attempts, [expected, expected]);
      yield* sql`UPDATE exodus_bot_host_grants SET status = 'revoked', revision = 2, revoked_at = ${t1}`;
      assert.deepEqual((yield* retry("retry-after-revoke")).outcome, {
        kind: "error",
        error: { _tag: "permission_denied" },
      });
      assert.equal(attempts.length, 2);
    }).pipe(
      Effect.provideService(RemoteDispatchCapability, remoteExecution),
      Effect.provide(makeJourneyLayer()),
    ),
);

it.effect("places, reconciles, and stops a remote worker without a second run", () =>
  Effect.gen(function* () {
    yield* seed;
    const unregistered = yield* admitRemoteStartWorker({
      actor: { kind: "bot", caller, runId: RunId.make("run-1") },
      payload,
      origin,
      responsibleBotId: botId,
    }).pipe(Effect.result);
    assert.isTrue(unregistered._tag === "Failure");

    yield* registerHost;
    const pending = yield* admitRemoteStartWorker({
      actor: { kind: "bot", caller, runId: RunId.make("run-1") },
      payload,
      origin,
      responsibleBotId: botId,
    });
    assert.equal(pending.value.kind, "host_grant_pending");
    if (pending.value.kind !== "host_grant_pending") return;
    const requestId = pending.value.request.requestId;
    const sqlBefore = yield* SqlClient.SqlClient;
    const [waiting] = yield* readWorkItemPageInTx(sqlBefore, undefined, 1);
    assert.deepEqual(waiting?.hostGrantRequest, pending.value.request);
    assert.deepEqual(pending.changes, [
      { kind: "upsert", entity: { entity: "work_item", value: pending.value.workItem } },
    ]);

    const remoteFile = `/tmp/exodus-be13-remote-${process.pid}-place.sqlite`;
    const remoteLayer = receivingDatabase({ filename: remoteFile });
    yield* seedRemoteProject.pipe(Effect.provide(remoteLayer));
    const receipts = new Map<string, ExecutorReceipt>();
    let acceptFailures = 1;
    let stopConfirmed = false;
    let acceptCalls = 0;
    let originalToolIds: readonly ToolId[] = [];
    const executor: RemoteWorkerExecutorShape = {
      accept: (input) =>
        Effect.sync(() => {
          const receipt = runningReceipt(input.receiptKey);
          receipts.set(input.receiptKey, receipt);
          return receipt;
        }),
      read: (key) => Effect.sync(() => receipts.get(key) ?? null),
      stop: (key) => {
        if (!stopConfirmed) return Effect.fail("unknown" as const);
        const current = receipts.get(key);
        if (current === undefined) return Effect.fail("unknown" as const);
        const cancelled: ExecutorReceipt = { ...current, phase: "cancelled" };
        receipts.set(key, cancelled);
        return Effect.succeed(cancelled);
      },
    };
    const runRemote = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(RemoteWorkerExecutor, executor),
        Effect.provide(remoteLayer),
      );
    const peer: RemoteWorkerPeerShape = {
      accept: (_environmentId, input) =>
        acceptFailures > 0
          ? Effect.sync(() => {
              acceptFailures -= 1;
            }).pipe(Effect.flatMap(() => Effect.fail("unreachable" as const)))
          : Effect.sync(() => {
              acceptCalls += 1;
            }).pipe(
              Effect.flatMap(() => {
                originalToolIds = input.allowedToolIds;
                assert.equal(input.prompt, payload.prompt);
                return runRemote(acceptRemoteWorkerLease(input, t1, peerA)).pipe(
                  Effect.mapError(() => "unreachable" as const),
                );
              }),
            ),
      status: (_environmentId, receiptKey) =>
        runRemote(readRemoteWorkerLease(receiptKey, peerA)).pipe(
          Effect.mapError(() => "unreachable" as const),
        ),
      stop: (_environmentId, receiptKey) =>
        runRemote(stopRemoteWorkerLease(receiptKey, t1, peerA)).pipe(
          Effect.mapError(() => "unreachable" as const),
        ),
      inspect: (_environmentId, input) =>
        runRemote(inspectRemoteWorkspace(input, peerA)).pipe(
          Effect.mapError(() => "unreachable" as const),
        ),
    };
    const withPeer = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(Effect.provideService(RemoteWorkerPeer, peer));

    const approved = yield* decideHostGrant({ requestId, decision: "approve" }).pipe(
      Effect.provide(botHostGrantLayer),
    );
    assert.notEqual(approved.attemptId, null);
    assert.equal(approved.workItem.hostGrantRequest?.status, "approved");
    assert.deepEqual(
      approved.changes.map((change) => change.kind === "upsert" && change.entity.entity),
      ["work_item", "work_attempt"],
    );
    const attemptId = approved.attemptId!;
    const sql = yield* SqlClient.SqlClient;
    const [storedTools] = yield* sql<{ readonly remote_allowed_tool_ids_json: string | null }>`
      SELECT remote_allowed_tool_ids_json
      FROM exodus_work_attempts
      WHERE attempt_id = ${attemptId}
    `;
    assert.isNotNull(storedTools?.remote_allowed_tool_ids_json);
    assert.isTrue(Array.isArray(JSON.parse(storedTools!.remote_allowed_tool_ids_json!)));
    const tamper = yield* sql`
      UPDATE exodus_work_attempts
      SET remote_allowed_tool_ids_json = '["tampered-tool"]'
      WHERE attempt_id = ${attemptId}
    `.pipe(Effect.result);
    assert.equal(tamper._tag, "Failure");
    const [receiptRow] = yield* sql<{ readonly dispatch_receipt_key: string }>`
      SELECT dispatch_receipt_key FROM exodus_work_attempts WHERE attempt_id = ${attemptId}
    `;
    const receiptKey = receiptRow?.dispatch_receipt_key;
    assert.equal(receiptKey, `remote-worker:${attemptId}`);

    yield* withPeer(driveRemoteAttempt(attemptId));
    const unknown = yield* sql<{ readonly phase: string; readonly dispatch_receipt_key: string }>`
      SELECT phase, dispatch_receipt_key FROM exodus_work_attempts WHERE attempt_id = ${attemptId}
    `;
    assert.equal(unknown[0]?.phase, "dispatch_unknown");
    assert.equal(unknown[0]?.dispatch_receipt_key, receiptKey);
    const initial = yield* readWorkAttemptProjectionPageInTx(sql, undefined, 10);
    assert.isUndefined(initial.find((a) => a.attemptId === attemptId)?.remoteWorkspacePath);
    const remoteCount = yield* runRemote(
      Effect.gen(function* () {
        const remoteSql = yield* SqlClient.SqlClient;
        const [row] = yield* remoteSql<{ readonly count: number }>`
        SELECT count(*) AS count FROM exodus_remote_worker_leases
      `;
        return row?.count ?? 0;
      }),
    );
    assert.equal(remoteCount, 0);

    yield* withPeer(driveRemoteAttempt(attemptId));
    const running = yield* sql<{ readonly phase: string }>`
      SELECT phase FROM exodus_work_attempts WHERE attempt_id = ${attemptId}
    `;
    assert.equal(running[0]?.phase, "result_pending");
    const snapshot = yield* readWorkAttemptProjectionPageInTx(sql, undefined, 10);
    const started = snapshot.find((a) => a.attemptId === attemptId);
    assert.equal(started?.remoteWorkspacePath, workspaceRoot);
    assert.notProperty(started!, "remoteRun");
    const again = yield* runRemote(
      acceptRemoteWorkerLease(
        {
          receiptKey: receiptKey!,
          delegatedBotId: botId,
          workspaceStrategy: "worktree",
          projectId,
          prompt: payload.prompt,
          allowedToolIds: originalToolIds,
          completionWake: "origin",
        },
        t1,
        peerA,
      ),
    );
    assert.equal(again.reused, true);
    assert.equal(again.threadId, `exec-thread:${receiptKey}`);

    receipts.set(receiptKey!, {
      ...runningReceipt(receiptKey!),
      phase: "completed",
      resultText: "Remote conclusion",
      diffRef: remoteDiffRef(runningReceipt(receiptKey!).runId, "frozen patch"),
      diff: { baseline: "before", result: "after", patch: "frozen patch" },
      commitRef: "abc123",
      usage: null,
      returns: [
        { returnId: "question-1", kind: "question", audience: "bot", prompt: "Which file?" },
      ],
    });
    yield* withPeer(driveRemoteAttempt(attemptId));
    const done = yield* sql<{
      readonly phase: string;
      readonly terminal_outcome: string | null;
      readonly input_tokens: number | null;
      readonly token_state: string;
    }>`
      SELECT attempt.phase, attempt.terminal_outcome, ledger.input_tokens, ledger.token_state
      FROM exodus_work_attempts attempt
      JOIN exodus_usage_cost_ledger ledger ON ledger.attempt_id = attempt.attempt_id
      WHERE attempt.attempt_id = ${attemptId}
    `;
    assert.equal(done[0]?.phase, "result_committed");
    assert.equal(done[0]?.terminal_outcome, "completed");
    const settled = yield* readWorkAttemptInTx(attemptId);
    if (!settled?.remoteRun) return yield* Effect.die("Expected peer receipt");
    assert.equal(settled.remoteRun.resultText, "Remote conclusion");
    assert.isUndefined(
      projectWorkAttempt({ ...settled, runId: RunId.make("other-run") }).remoteWorkspacePath,
    );
    assert.isUndefined(
      projectWorkAttempt({ ...settled, targetEnvironmentId: EnvironmentId.make("other-host") })
        .remoteWorkspacePath,
    );
    const reconnected = yield* readWorkAttemptProjectionPageInTx(sql, undefined, 10);
    const finished = reconnected.find((a) => a.attemptId === attemptId);
    assert.equal(finished?.remoteWorkspacePath, workspaceRoot);
    assert.notProperty(finished!, "remoteRun");
    assert.equal(finished?.remoteDiff, "changed");
    assert.notProperty(finished!, "diffRef");
    const readDiff = withPeer(readRemoteWorkerDiff(attemptId, grantOwner));
    assert.deepEqual(yield* readDiff, { status: "ready", text: "frozen patch" });
    const botReader = {
      kind: "bot" as const,
      botId,
      bindingId: origin.bindingId,
      environmentId,
      projectId,
    };
    assert.deepEqual(yield* withPeer(readRemoteWorkerDiff(attemptId, botReader)), {
      status: "ready",
      text: "frozen patch",
    });
    assert.deepEqual(
      yield* withPeer(
        readRemoteWorkerDiff(attemptId, {
          ...botReader,
          bindingId: BindingId.make("bind-fork"),
        }),
      ),
      { status: "denied" },
    );
    assert.deepEqual(
      yield* readRemoteWorkerDiff(attemptId, grantOwner).pipe(
        Effect.provideService(RemoteWorkerPeer, {
          ...peer,
          inspect: () => Effect.succeed({ text: "different patch" }),
        }),
      ),
      { status: "unavailable" },
    );
    const events = yield* OrchestrationEventStore;
    const page = yield* events.readExodusEventsPage({
      afterSequence: 0,
      throughSequence: yield* events.latestExodusSequence,
      limit: 100,
    });
    const attemptsWithPath = page.flatMap(({ event: { change } }) =>
      change.kind === "upsert" &&
      change.entity.entity === "work_attempt" &&
      change.entity.value.remoteWorkspacePath
        ? [change.entity.value]
        : [],
    );
    assert.deepEqual(attemptsWithPath, [started, finished]);
    assert.equal(done[0]?.input_tokens, null);
    assert.equal(done[0]?.token_state, "unknown");
    const [confirmation] = yield* sql<{ readonly attempt_id: string }>`
      SELECT attempt_id FROM exodus_work_origin_confirmations WHERE attempt_id = ${attemptId}
    `;
    assert.equal(confirmation?.attempt_id, attemptId);
    const [question] = yield* sql<{ readonly audience: string }>`
      SELECT audience FROM exodus_remote_worker_returns
      WHERE attempt_id = ${attemptId} AND return_id = ${`${attemptId}:question-1`}
    `;
    assert.equal(question?.audience, "bot");
    const attempts = yield* sql<{ readonly count: number }>`
      SELECT count(*) AS count FROM exodus_work_attempts WHERE dispatch_receipt_key = ${receiptKey}
    `;
    assert.equal(attempts[0]?.count, 1);

    yield* withPeer(driveRemoteAttempt(attemptId));
    const stillOne = yield* runRemote(
      Effect.gen(function* () {
        const remoteSql = yield* SqlClient.SqlClient;
        const [row] = yield* remoteSql<{ readonly count: number }>`
        SELECT count(*) AS count FROM exodus_remote_worker_leases
      `;
        return row?.count ?? 0;
      }),
    );
    assert.equal(stillOne, 1);

    const stopped = yield* admitRemoteStartWorker({
      actor: { kind: "bot", caller, runId: RunId.make("run-2") },
      payload: { ...payload, goal: "Stop me" },
      origin,
      responsibleBotId: botId,
    });
    assert.equal("attempt" in stopped.value, true);
    if (!("attempt" in stopped.value)) return;
    yield* withPeer(driveRemoteAttempt(stopped.value.attempt.attemptId));
    const acceptsBeforeRevoke = acceptCalls;
    yield* sql`
      UPDATE exodus_bot_host_grants SET status = 'revoked', revoked_at = ${t1}, revision = 2
      WHERE bot_id = ${botId}
    `;
    assert.deepEqual(yield* readDiff, { status: "denied" });
    yield* withPeer(driveRemoteAttempt(stopped.value.attempt.attemptId));
    const offline = yield* sql<{
      readonly phase: string;
      readonly terminal_outcome: string | null;
    }>`
      SELECT phase, terminal_outcome FROM exodus_work_attempts
      WHERE attempt_id = ${stopped.value.attempt.attemptId}
    `;
    assert.equal(offline[0]?.terminal_outcome, null);
    assert.notEqual(offline[0]?.phase, "result_committed");
    assert.equal(acceptCalls, acceptsBeforeRevoke);
    stopConfirmed = true;
    yield* withPeer(driveRemoteAttempt(stopped.value.attempt.attemptId));
    const cancelled = yield* sql<{ readonly terminal_outcome: string | null }>`
      SELECT terminal_outcome FROM exodus_work_attempts
      WHERE attempt_id = ${stopped.value.attempt.attemptId}
    `;
    assert.equal(cancelled[0]?.terminal_outcome, "cancelled");
    assert.equal(acceptCalls, acceptsBeforeRevoke);

    const blocked = yield* admitRemoteStartWorker({
      actor: { kind: "bot", caller, runId: RunId.make("run-3") },
      payload,
      origin,
      responsibleBotId: botId,
    });
    assert.equal(blocked.value.kind, "host_grant_pending");
    if (blocked.value.kind !== "host_grant_pending") return;
    const rejectedRequestId = blocked.value.request.requestId;
    const rejected = yield* decideHostGrant({ requestId: rejectedRequestId, decision: "reject" });
    assert.equal(rejected.request.status, "rejected");
    assert.deepEqual(rejected.workItem.hostGrantRequest, rejected.request);
    assert.deepEqual(rejected.changes, [
      { kind: "upsert", entity: { entity: "work_item", value: rejected.workItem } },
    ]);
    if (rejected.workItem.status !== "rejected") return yield* Effect.die("not rejected");
    assert.equal(rejected.workItem.rejectionReason, "host_grant_rejected");
    assert.equal(rejected.attemptId, null);
    yield* withPeer(reconcileRemoteWorkers());
    assert.equal(acceptCalls, acceptsBeforeRevoke);

    const lateApproval = yield* decideHostGrant({
      requestId: rejectedRequestId,
      decision: "approve",
    }).pipe(Effect.result);
    assert.equal(lateApproval._tag, "Failure");
    if (lateApproval._tag === "Failure") {
      assert.deepEqual(lateApproval.failure, { _tag: "target_invalidated" });
    }

    const readDenied = yield* withPeer(
      readRemoteWorkspace({
        botId,
        environmentId,
        projectId,
        kind: "git_status",
        path: null,
        port: null,
      }),
    ).pipe(Effect.result);
    assert.equal(readDenied._tag, "Failure");

    yield* sql`
      UPDATE exodus_bot_host_grants
      SET status = 'active', revoked_at = NULL, revision = 3
      WHERE bot_id = ${botId}
    `;
    const read = yield* withPeer(
      readRemoteWorkspace({
        botId,
        environmentId,
        projectId,
        kind: "git_status",
        path: null,
        port: 4317,
      }),
    );
    assert.match(read.text, new RegExp(workspaceRoot.replaceAll("/", "\\/")));
    assert.deepEqual(yield* readDiff, { status: "denied" });

    yield* seedFork;
    const focus = yield* setForkRemoteFocusInTx({
      bindingId: BindingId.make("bind-fork"),
      defaultTargetEnvironmentId: environmentId,
      defaultRemoteProjectId: projectId,
    });
    assert.equal(focus.value.focus?.defaultTargetEnvironmentId, environmentId);
    const [forkSnapshot] = yield* readForkSnapshotBatchInTx(sql, undefined, 1);
    assert(forkSnapshot);
    assert.deepEqual(forkSnapshot?.remoteFocus, focus.value.focus);
    assert.equal(forkSnapshot?.threadId, "thread-fork");
    assert.deepEqual(focus.changes, [
      { kind: "upsert", entity: { entity: "fork", value: forkSnapshot } },
    ]);
    const forkOrigin = {
      ...origin,
      bindingId: BindingId.make("bind-fork"),
      conversationId: ConversationId.make("conv-fork"),
    };
    const explicit = yield* resolveStartPlacement({
      ...payload,
      origin: forkOrigin,
      targetEnvironmentId: "local",
    });
    assert.equal(explicit.targetEnvironmentId, "local");
    const fork = {
      ...caller,
      kind: "bot_fork" as const,
      bindingId: forkOrigin.bindingId,
      conversationId: forkOrigin.conversationId,
      threadId: ThreadId.make("thread-fork"),
    };
    const runId = RunId.make("run-4");
    yield* seedExecutionRun({
      runId,
      caller: fork,
      ordinal: 1,
      cwd: "/fork",
      modelSelection: receivingProfile.modelSelection,
      allowedToolIds: yield* resolveFrozenToolIds({ kind: fork.kind, grantedProjectId: null }),
    }).pipe(withoutPersona);
    const focused = yield* admitRemoteStartWorker({
      actor: { kind: "bot", caller: fork, runId },
      payload: {
        ...payloadUsingHostFocus,
        origin: forkOrigin,
        allowedToolIds: [ToolId.make("read")],
      },
      origin: forkOrigin,
      responsibleBotId: botId,
    });
    if (!("attempt" in focused.value)) return yield* Effect.die("fork focus did not dispatch");
    assert.equal(focused.value.attempt.targetEnvironmentId, environmentId);
    assert.deepEqual(focused.value.attempt.remoteAllowedToolIds, [ToolId.make("read")]);
    assert.equal(focused.value.attempt.completionWake, "origin");
    const cleared = yield* setForkRemoteFocusInTx({
      bindingId: forkOrigin.bindingId,
      defaultTargetEnvironmentId: "local",
      defaultRemoteProjectId: null,
    });
    assert.isNull(cleared.value.focus);
    const [after] = yield* readForkSnapshotBatchInTx(sql, undefined, 1);
    assert(after);
    assert.equal(after?.remoteFocus, undefined);
    assert.equal(after?.version, 3);
    assert.deepEqual(cleared.changes, [
      { kind: "upsert", entity: { entity: "fork", value: after } },
    ]);
    assert.equal(
      (yield* resolveStartPlacement({ ...payloadUsingHostFocus, origin: forkOrigin }))
        .targetEnvironmentId,
      "local",
    );
  }).pipe(
    Effect.provideService(RemoteDispatchCapability, remoteExecution),
    Effect.provide(
      eventStoreLayer.pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" }))),
    ),
  ),
);

it.live.each(["completed", "cancelled"] as const)(
  "reconciles a lost paired MCP accept once and keeps Main asleep when %s",
  (outcome) =>
    Effect.gen(function* () {
      yield* seed;
      // Real pairing and MCP transport, with a controlled executor in place of Pi.
      const starts: string[] = [];
      const stops: string[] = [];
      const receipts = new Map<string, ExecutorReceipt>();
      const executor: RemoteWorkerExecutorShape = {
        accept: (input) =>
          Effect.sync(() => {
            starts.push(input.receiptKey);
            const receipt = runningReceipt(input.receiptKey);
            receipts.set(input.receiptKey, receipt);
            return receipt;
          }),
        read: (key) => Effect.sync(() => receipts.get(key) ?? null),
        stop: (key) =>
          Effect.gen(function* () {
            stops.push(key);
            const current = receipts.get(key);
            if (!current) return yield* Effect.fail("unknown" as const);
            const cancelled: ExecutorReceipt = { ...current, phase: "cancelled" };
            receipts.set(key, cancelled);
            return cancelled;
          }),
      };
      const receiver = yield* servePeer(
        descriptorOf(environmentId, "Worker"),
        toolkitRegistration(RemoteHostToolkit, RemoteHostHandlers.layer).pipe(
          Layer.provide(Layer.mock(ThreadManagementService)({})),
          Layer.provide(SourceAuthorization.layer),
          Layer.provide(Layer.succeed(RemoteWorkerExecutor, executor)),
        ),
      );
      yield* linkTo(yield* PeerLinks, receiver, "full-access");
      const sql = yield* SqlClient.SqlClient;
      assert.notEqual(sql, receiver.sql);
      const [session] = yield* receiver.linkedSessions;
      if (!session) return yield* Effect.die("missing paired session");
      yield* seedReceivingProject.pipe(
        Effect.andThen(
          insertReceivingGrant({
            sessionId: session.sessionId,
            projectId,
          }),
        ),
        Effect.provideService(SqlClient.SqlClient, receiver.sql),
      );
      yield* grantHost(projectId);
      yield* sql`
        INSERT INTO exodus_observation_subscriptions (
          subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
          owner_kind, owner_id, status, version, created_at, updated_at
        ) VALUES (
          'sub-remote', 'webhook', 'hook:remote', 'user:remote', 'all', 'user_private', 'user',
          'active', 1, ${t1}, ${t1}
        )
      `;
      yield* sql`
        INSERT INTO exodus_observation_rules (
          rule_id, subscription_id, executor_kind, responsible_bot_id, creator_kind, action_json,
          status, version, created_at, updated_at
        ) VALUES (
          'rule-remote', 'sub-remote', 'bot_worker', ${botId}, 'user',
          ${JSON.stringify({
            schemaVersion: 1,
            executorKind: "bot_worker",
            subject: "Remote report",
            params: {},
            toolIds: [],
            audience: { kind: "bot_private", botId },
          })},
          'active', 1, ${t1}, ${t1}
        )
      `;
      yield* sql`
        INSERT INTO exodus_observation_deliveries (
          delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
          event_ids_json, source_refs_json, status, created_at, updated_at
        ) VALUES (
          'del-remote', 'sub-remote', 'rule-remote', 1, 'worker_execution', 'del-remote',
          '[]', '[]', 'admitted', ${t1}, ${t1}
        )
      `;
      const deliveryId = ObservationDeliveryId.make("del-remote");
      const automationOrigin = {
        conversationId: null,
        bindingId: null,
        messageId: null,
        initiator: { kind: "automation" as const, deliveryId },
        audience: { kind: "bot_private" as const, botId },
      };
      const admitted = yield* admitRemoteStartWorker({
        actor: { kind: "automation", deliveryId, authorize: () => Effect.die("unused") },
        payload: { ...payload, origin: automationOrigin },
        origin: automationOrigin,
        responsibleBotId: botId,
      });
      if (!("attempt" in admitted.value)) return yield* Effect.die("automation was not admitted");
      assert.equal(admitted.value.attempt.completionWake, "never");
      const { attemptId, dispatchReceiptKey: receiptKey } = admitted.value.attempt;
      if (!receiptKey) return yield* Effect.die("missing receipt");
      const peer = yield* RemoteWorkerPeer;
      let dropped = false;
      // Drop only the first successful response, after the receiver committed its lease.
      yield* driveRemoteAttempt(attemptId).pipe(
        Effect.provideService(RemoteWorkerPeer, {
          ...peer,
          accept: (id, input) =>
            Effect.gen(function* () {
              const response = yield* peer.accept(id, input).pipe(Effect.orDie);
              assert.equal(response.phase, "running");
              dropped = true;
              return yield* Effect.fail("unreachable" as const);
            }),
        }),
      );
      assert.isTrue(dropped);
      assert.deepEqual(starts, [receiptKey]);
      assert.equal((yield* readWorkAttemptInTx(attemptId))?.phase, "dispatch_unknown");
      const checkBudget = enforceUsageBudgetsInTx({
        botId,
        periods: [
          { period: "day", scope: "bot", maxCostUnits: null, maxTokens: 50, enforcement: "hard" },
        ],
        maxCostUnitsPerWindow: null,
        quotaWindowMs: 0,
      });
      assert.deepEqual((yield* checkBudget)?.retry, { kind: "settlement" });
      const leases = yield* receiver.sql<{ readonly completion_wake: string }>`
        SELECT completion_wake FROM exodus_remote_worker_leases WHERE receipt_key = ${receiptKey}
      `;
      assert.deepEqual(
        leases.map((row) => row.completion_wake),
        ["never"],
      );
      assert.isTrue(yield* reconcileRemoteWorkers());
      assert.equal((yield* readWorkAttemptInTx(attemptId))?.phase, "result_pending");
      assert.deepEqual((yield* checkBudget)?.retry, { kind: "settlement" });
      assert.deepEqual(starts, [receiptKey]);
      if (outcome === "cancelled") {
        yield* sql`
          UPDATE exodus_bot_host_grants SET status = 'revoked', revoked_at = ${t1}, revision = 2
          WHERE bot_id = ${botId} AND environment_id = ${environmentId}
        `;
      } else {
        receipts.set(receiptKey, {
          ...runningReceipt(receiptKey),
          phase: "completed",
          resultText: "Quiet conclusion",
          diffRef: "diff:quiet",
          returns: [
            { returnId: "quiet", kind: "question", audience: "bot", prompt: "Which file?" },
            { returnId: "approve", kind: "approval", audience: "bot", prompt: "Allow write?" },
          ],
          usage: { inputTokens: 3, outputTokens: 4, costUnits: null },
        });
      }
      assert.isFalse(yield* reconcileRemoteWorkers());
      assert.isFalse(yield* reconcileRemoteWorkers());
      assert.deepEqual(starts, [receiptKey]);
      assert.deepEqual(stops, outcome === "cancelled" ? [receiptKey] : []);
      const settled = yield* readWorkAttemptInTx(attemptId);
      assert.equal(settled?.terminalOutcome, outcome);
      const returned = yield* sql<{ readonly kind: string; readonly audience: string }>`
        SELECT kind, audience FROM exodus_remote_worker_returns
        WHERE attempt_id = ${attemptId} ORDER BY kind
      `;
      assert.deepEqual(
        returned.map((row) => [row.kind, row.audience]),
        outcome === "cancelled"
          ? []
          : [
              ["approval", "user"],
              ["question", "user"],
            ],
      );
      const [confirmation] = yield* sql<{ readonly attempt_id: string }>`
        SELECT attempt_id FROM exodus_work_origin_confirmations
        WHERE attempt_id = ${attemptId}
      `;
      assert.equal(confirmation, undefined);
      const block = yield* checkBudget;
      if (outcome === "cancelled") {
        assert.equal(block?.kind, "unknown");
        assert.equal(block?.retry?.kind, "settlement");
        assert.isNumber(block?.retry?.atMs);
        return;
      }
      assert.isUndefined(block);
      assert.equal(settled?.remoteRun?.resultText, "Quiet conclusion");
      assert.equal(settled?.remoteRun?.diffRef, "diff:quiet");
      const usage = yield* sql<{
        readonly input_tokens: number | null;
        readonly output_tokens: number | null;
        readonly cost_state: string;
      }>`
        SELECT input_tokens, output_tokens, cost_state FROM exodus_usage_cost_ledger
        WHERE attempt_id = ${attemptId}
      `;
      assert.equal(usage.length, 1);
      assert.equal(usage[0]?.input_tokens, 3);
      assert.equal(usage[0]?.output_tokens, 4);
      assert.equal(usage[0]?.cost_state, "unknown");
    }).pipe(
      Effect.provideService(RemoteDispatchCapability, remoteExecution),
      Effect.provideService(WorkOriginNoticeWrites, {
        deliver: () => Effect.die("quiet worker woke Main"),
      }),
      Effect.provide(layerLinkingEnvironment(descriptorOf("controller", "Controller"))),
      Effect.scoped,
      Effect.provide(NodeHttpServer.layerTest),
    ),
);

it.effect("reports running only after the executor accepts, and cancels only from a receipt", () =>
  Effect.gen(function* () {
    const remoteLayer = receivingDatabase({
      filename: `/tmp/exodus-be13-remote-${process.pid}-handoff.sqlite`,
    });
    yield* seedRemoteProject.pipe(Effect.provide(remoteLayer));
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<ExecutorReceipt>();
    let acceptCalls = 0;
    const receipts = new Map<string, ExecutorReceipt>();
    let stopReceipt: ExecutorReceipt | null = null;
    const executor: RemoteWorkerExecutorShape = {
      accept: (input) =>
        Effect.gen(function* () {
          acceptCalls += 1;
          yield* Deferred.succeed(started, undefined);
          const receipt = yield* Deferred.await(release);
          const stored = { ...receipt, workspacePath: workspaceRoot };
          receipts.set(input.receiptKey, stored);
          return stored;
        }),
      read: (key) => Effect.sync(() => receipts.get(key) ?? null),
      stop: (key) =>
        stopReceipt === null
          ? Effect.fail("unknown" as const)
          : Effect.sync(() => {
              receipts.set(key, stopReceipt!);
              return stopReceipt!;
            }),
    };
    const runRemote = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(RemoteWorkerExecutor, executor),
        Effect.provide(remoteLayer),
      );
    const fiber = yield* Effect.forkChild(
      runRemote(
        acceptRemoteWorkerLease(
          {
            receiptKey: "receipt-handoff",
            delegatedBotId: botId,
            workspaceStrategy: "project_root",
            projectId,
            prompt: "handoff",
            allowedToolIds: [],
            completionWake: "origin",
          },
          t1,
          peerA,
        ),
      ),
    );
    yield* Deferred.await(started);
    const before = yield* runRemote(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const [row] = yield* sql<{ readonly count: number }>`
          SELECT count(*) AS count FROM exodus_remote_worker_leases WHERE phase = 'running'
        `;
        return row?.count ?? 0;
      }),
    );
    assert.equal(before, 0);
    assert.equal(acceptCalls, 1);
    const accepted = runningReceipt("receipt-handoff");
    yield* Deferred.succeed(release, accepted);
    const view = yield* Fiber.join(fiber);
    assert.equal(view.phase, "running");
    assert.equal(view.threadId, accepted.threadId);
    assert.equal(view.workspacePath, workspaceRoot);
    const runningRow = yield* runRemote(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const [row] = yield* sql<{ readonly phase: string; readonly thread_id: string }>`
          SELECT phase, thread_id FROM exodus_remote_worker_leases WHERE receipt_key = 'receipt-handoff'
        `;
        return row;
      }),
    );
    assert.equal(runningRow?.phase, "running");
    assert.equal(runningRow?.thread_id, accepted.threadId);

    const stopped = yield* runRemote(stopRemoteWorkerLease("receipt-handoff", t1, peerA)).pipe(
      Effect.result,
    );
    assert.equal(stopped._tag, "Failure");
    const stillRunning = yield* runRemote(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const [row] = yield* sql<{ readonly phase: string }>`
          SELECT phase FROM exodus_remote_worker_leases WHERE receipt_key = 'receipt-handoff'
        `;
        return row?.phase;
      }),
    );
    assert.equal(stillRunning, "running");

    stopReceipt = { ...accepted, phase: "cancelled" };
    const confirmed = yield* runRemote(stopRemoteWorkerLease("receipt-handoff", t1, peerA));
    assert.equal(confirmed.phase, "cancelled");
  }),
);

it.effect("refuses a read-only peer and keeps paired hosts off each other's leases", () =>
  Effect.gen(function* () {
    const remoteLayer = receivingDatabase({
      filename: `/tmp/exodus-be13-remote-${process.pid}-peers.sqlite`,
    });
    yield* seedRemoteProject.pipe(Effect.provide(remoteLayer));
    const receipts = new Map<string, ExecutorReceipt>();
    let acceptCalls = 0;
    const executor: RemoteWorkerExecutorShape = {
      accept: (input) =>
        Effect.sync(() => {
          acceptCalls += 1;
          const receipt = runningReceipt(input.receiptKey);
          receipts.set(input.receiptKey, receipt);
          return receipt;
        }),
      read: (key) => Effect.sync(() => receipts.get(key) ?? null),
      stop: (key) => {
        const current = receipts.get(key);
        if (current === undefined) return Effect.fail("unknown" as const);
        const cancelled: ExecutorReceipt = { ...current, phase: "cancelled" };
        receipts.set(key, cancelled);
        return Effect.succeed(cancelled);
      },
    };
    const runRemote = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(RemoteWorkerExecutor, executor),
        Effect.provide(remoteLayer),
      );
    const readOnly: RemotePeerCaller = { sessionId: "peer-readonly", access: "read-only" };
    const peerB: RemotePeerCaller = { sessionId: "peer-b", access: "full-access" };
    yield* runRemote(insertReceivingGrant({ sessionId: peerB.sessionId, projectId }));
    const input = {
      receiptKey: "receipt-peer",
      delegatedBotId: botId,
      workspaceStrategy: "project_root" as const,
      projectId,
      prompt: "notes",
      allowedToolIds: [],
      completionWake: "origin" as const,
    };
    const denied = yield* runRemote(acceptRemoteWorkerLease(input, t1, readOnly)).pipe(
      Effect.result,
    );
    assert.equal(denied._tag, "Failure");
    assert.equal(acceptCalls, 0);
    const accepted = yield* runRemote(acceptRemoteWorkerLease(input, t1, peerA));
    assert.equal(accepted.phase, "running");
    const foreign = yield* runRemote(readRemoteWorkerLease(input.receiptKey, peerB)).pipe(
      Effect.result,
    );
    assert.equal(foreign._tag, "Failure");
    const foreignStop = yield* runRemote(stopRemoteWorkerLease(input.receiptKey, t1, peerB)).pipe(
      Effect.result,
    );
    assert.equal(foreignStop._tag, "Failure");
    const readOnlyStop = yield* runRemote(
      stopRemoteWorkerLease(input.receiptKey, t1, readOnly),
    ).pipe(Effect.result);
    assert.equal(readOnlyStop._tag, "Failure");
    const still = yield* runRemote(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const [row] = yield* sql<{ readonly phase: string }>`
          SELECT phase FROM exodus_remote_worker_leases WHERE receipt_key = ${input.receiptKey}
        `;
        return row?.phase;
      }),
    );
    assert.equal(still, "running");

    const reads: string[] = [];
    const files = WorkspaceFileSystem.of({
      readFile: (request) =>
        Effect.sync(() => {
          reads.push(`${request.cwd}:${request.relativePath}`);
          return {
            relativePath: request.relativePath,
            contents: "alpha",
            byteLength: 5,
            truncated: false,
            exists: true,
          };
        }),
      getMetadata: () => Effect.die("unused"),
      openBoundedBytes: () => Effect.die("unused"),
      containWriteTarget: () => Effect.die("unused"),
      writeFile: () => Effect.die("unused"),
    });
    const withFiles = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      runRemote(effect).pipe(Effect.provideService(WorkspaceFileSystem, files));
    const otherProject = yield* withFiles(
      inspectRemoteWorkspace(
        { kind: "file", projectId: "other-project", path: "notes.txt", port: null },
        peerA,
      ),
    ).pipe(Effect.result);
    assert.equal(otherProject._tag, "Failure");
    const escaped = yield* withFiles(
      inspectRemoteWorkspace({ kind: "file", projectId, path: "../secret", port: null }, peerA),
    ).pipe(Effect.result);
    assert.equal(escaped._tag, "Failure");
    const otherHost = yield* withFiles(
      inspectRemoteWorkspace({ kind: "file", projectId, path: "notes.txt", port: null }, peerB),
    ).pipe(Effect.result);
    assert.equal(otherHost._tag, "Failure");
    assert.deepEqual(reads, []);
    const own = yield* withFiles(
      inspectRemoteWorkspace({ kind: "file", projectId, path: "notes.txt", port: null }, peerA),
    );
    assert.equal(own.text, "alpha");
    assert.deepEqual(reads, [`${workspaceRoot}:notes.txt`]);
  }),
);

it.effect("rejects a paired peer that has no grant for that project", () =>
  Effect.gen(function* () {
    const remoteLayer = receivingDatabase({
      filename: `/tmp/exodus-be13-remote-${process.pid}-ungranted.sqlite`,
    });
    yield* seedRemoteProject.pipe(Effect.provide(remoteLayer));
    let acceptCalls = 0;
    const executor: RemoteWorkerExecutorShape = {
      accept: (input) =>
        Effect.sync(() => {
          acceptCalls += 1;
          return runningReceipt(input.receiptKey);
        }),
      read: () => Effect.succeed(null),
      stop: () => Effect.fail("unknown" as const),
    };
    const runRemote = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(RemoteWorkerExecutor, executor),
        Effect.provide(remoteLayer),
      );
    yield* runRemote(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM inbound_peer_worker_grants`;
        yield* sql`
          INSERT INTO exodus_projects (
            project_id, title, workspace_root, scripts_json, created_at, updated_at
          ) VALUES ('other-project', 'Other', '/work/other-project', '[]', ${t1}, ${t1})
        `;
        yield* insertReceivingGrant({
          sessionId: peerA.sessionId,
          projectId: "other-project",
        });
        yield* insertReceivingGrant({
          sessionId: "peer-b",
          projectId,
        });
      }),
    );
    const input = {
      receiptKey: "receipt-ungranted",
      delegatedBotId: botId,
      workspaceStrategy: "project_root" as const,
      projectId,
      prompt: "notes",
      allowedToolIds: [],
      completionWake: "origin" as const,
    };
    const denied = yield* runRemote(acceptRemoteWorkerLease(input, t1, peerA)).pipe(Effect.result);
    assert.equal(denied._tag, "Failure");
    assert.equal(acceptCalls, 0);
    yield* runRemote(
      insertReceivingGrant({
        sessionId: peerA.sessionId,
        projectId,
        access: "read-only",
      }),
    );
    const readOnlyGrant = yield* runRemote(acceptRemoteWorkerLease(input, t1, peerA)).pipe(
      Effect.result,
    );
    assert.equal(readOnlyGrant._tag, "Failure");
    assert.equal(acceptCalls, 0);
    const leases = yield* runRemote(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const [row] = yield* sql<{ readonly count: number }>`
          SELECT count(*) AS count FROM exodus_remote_worker_leases
        `;
        return row?.count ?? 0;
      }),
    );
    assert.equal(leases, 0);
  }),
);

it.effect.each([{ granted: true }, { granted: false }])(
  "does not create a request, item, or attempt for a target that cannot execute (granted=$granted)",
  ({ granted }) =>
    Effect.gen(function* () {
      yield* seed;
      yield* registerHost;
      if (granted) yield* grantHost(projectId);
      const refused = yield* admitRemoteStartWorker({
        actor: { kind: "bot", caller, runId: RunId.make("run-unwired") },
        payload,
        origin,
        responsibleBotId: botId,
      }).pipe(Effect.result);
      assert.equal(refused._tag, "Failure");
      if (refused._tag === "Failure")
        assert.equal(refused.failure._tag, "configuration_unavailable");
      const sql = yield* SqlClient.SqlClient;
      const [attempts] = yield* sql<{ readonly count: number }>`
        SELECT count(*) AS count FROM exodus_work_attempts
      `;
      const [items] = yield* sql<{ readonly count: number }>`
        SELECT count(*) AS count FROM exodus_work_items
      `;
      const [requests] = yield* sql<{ readonly count: number }>`
        SELECT count(*) AS count FROM exodus_host_grant_requests
      `;
      assert.equal(requests?.count, 0);
      assert.equal(attempts?.count, 0);
      assert.equal(items?.count, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("records an unavailable executor as a terminal failure and does not retry it", () =>
  Effect.gen(function* () {
    yield* seed;
    yield* registerHost;
    yield* grantHost(projectId);
    const remoteLayer = receivingDatabase({
      filename: `/tmp/exodus-be13-remote-${process.pid}-unwired.sqlite`,
    });
    yield* seedRemoteProject.pipe(Effect.provide(remoteLayer));
    const unwired = yield* acceptRemoteWorkerLease(
      {
        receiptKey: "receipt-unwired",
        delegatedBotId: botId,
        workspaceStrategy: "project_root",
        projectId,
        prompt: "notes",
        allowedToolIds: [],
        completionWake: "origin",
      },
      t1,
      peerA,
    ).pipe(Effect.provide(remoteLayer), Effect.result);
    assert.equal(unwired._tag, "Failure");
    const admitted = yield* admitRemoteStartWorker({
      actor: { kind: "bot", caller, runId: RunId.make("run-unwired") },
      payload,
      origin,
      responsibleBotId: botId,
    });
    if (!("attempt" in admitted.value)) return yield* Effect.die("remote attempt was not created");
    let acceptCalls = 0;
    const peer: RemoteWorkerPeerShape = {
      accept: () =>
        Effect.sync(() => {
          acceptCalls += 1;
        }).pipe(Effect.flatMap(() => Effect.fail("unavailable" as const))),
      status: () => Effect.fail("unreachable" as const),
      stop: () => Effect.fail("unreachable" as const),
      inspect: () => Effect.fail("unreachable" as const),
    };
    const drive = driveRemoteAttempt(admitted.value.attempt.attemptId).pipe(
      Effect.provideService(RemoteWorkerPeer, peer),
    );
    yield* drive;
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{
      readonly phase: string;
      readonly terminal_outcome: string | null;
      readonly failure_reason: string | null;
      readonly waiting_reason: string | null;
    }>`
      SELECT attempt.phase, attempt.terminal_outcome, attempt.failure_reason, work.waiting_reason
      FROM exodus_work_attempts attempt
      JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
      WHERE attempt.attempt_id = ${admitted.value.attempt.attemptId}
    `;
    assert.equal(row?.phase, "result_committed");
    assert.equal(row?.terminal_outcome, "failed");
    assert.equal(row?.failure_reason, "remote_execution_unavailable");
    assert.equal(row?.waiting_reason, "failed");
    yield* reconcileRemoteWorkers().pipe(Effect.provideService(RemoteWorkerPeer, peer));
    assert.equal(acceptCalls, 1);
    const [leases] = yield* Effect.gen(function* () {
      const remoteSql = yield* SqlClient.SqlClient;
      return yield* remoteSql<{ readonly count: number }>`
        SELECT count(*) AS count FROM exodus_remote_worker_leases
      `;
    }).pipe(Effect.provide(remoteLayer));
    assert.equal(leases?.count, 0);
  }).pipe(
    Effect.provideService(RemoteDispatchCapability, remoteExecution),
    Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
  ),
);

const claimInput = {
  receiptKey: "durable-accept",
  delegatedBotId: botId,
  workspaceStrategy: "project_root" as const,
  projectId,
  prompt: "exact original prompt",
  allowedToolIds: [] as ReadonlyArray<ToolId>,
  completionWake: "origin" as const,
};

const makeAcceptDatabase = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-remote-claim-" });
  const filename = `${dir}/remote.sqlite`;
  yield* seedRemoteProject.pipe(Effect.provide(receivingDatabase({ filename })));
  return filename;
});

const makeClaimExecutor = (
  accept: RemoteWorkerExecutorShape["accept"],
): RemoteWorkerExecutorShape => {
  const receipts = new Map<string, ExecutorReceipt>();
  return {
    accept: (input, scope) =>
      accept(input, scope).pipe(
        Effect.tap((receipt) =>
          Effect.sync(() => {
            receipts.set(input.receiptKey, receipt);
          }),
        ),
      ),
    read: (key) => Effect.succeed(receipts.get(key) ?? null),
    stop: () => Effect.fail("unknown"),
  };
};

it.effect.each(["alias", "project", "session", "legacy project", "legacy host-wide"] as const)(
  "rejects acceptance for a mismatched inbound scope or a legacy grant (%s)",
  (mismatch) =>
    Effect.gen(function* () {
      yield* seedRemoteProject;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO exodus_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at
        ) VALUES ('other-project', 'Other', '/work/other-project', '[]', ${t1}, ${t1})
      `;
      yield* insertReceivingGrant({
        sessionId: "peer-b",
        delegatedAlias: "different-alias",
        projectId,
      });
      if (mismatch === "legacy project" || mismatch === "legacy host-wide") {
        yield* sql`DELETE FROM inbound_peer_worker_grants`;
        yield* sql`
          INSERT INTO exodus_bots (
            bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
          ) VALUES (${botId}, 'Legacy', 'sage', 'active', 1, 1, ${t1}, ${t1})
        `;
        const legacyProject = mismatch === "legacy project" ? projectId : null;
        yield* sql`
          INSERT INTO exodus_bot_host_grants (
            bot_id, environment_id, project_id, project_key, capability_ceiling_json, status,
            revision, revoked_at, created_at, updated_at
          ) VALUES (
            ${botId}, ${peerA.sessionId}, ${legacyProject}, ${legacyProject ?? ""},
            '["read","dispatch"]', 'active', 1, NULL, ${t1}, ${t1}
          )
        `;
      }
      const executor = makeClaimExecutor(() => Effect.die("unauthorized executor call"));
      const result = yield* acceptRemoteWorkerLease(
        {
          ...claimInput,
          delegatedBotId: mismatch === "alias" ? botId.toUpperCase() : botId,
          projectId: mismatch === "project" ? "other-project" : projectId,
        },
        t1,
        mismatch === "session" ? { ...peerA, sessionId: "peer-b" } : peerA,
      ).pipe(Effect.provideService(RemoteWorkerExecutor, executor), Effect.result);
      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure") assert.equal(result.failure, "denied");
      const claims = yield* sql`SELECT receipt_key FROM remote_worker_accept_claims`;
      const leases = yield* sql`SELECT receipt_key FROM exodus_remote_worker_leases`;
      assert.deepEqual(claims, []);
      assert.deepEqual(leases, []);
    }).pipe(Effect.provide(receivingDatabase({ filename: ":memory:" }))),
);

it.effect.each(["read-only", "approval-required", "auto-accept-edits"] as const)(
  "uses the live inbound profile for read and dispatch capabilities (%s)",
  (access) =>
    Effect.gen(function* () {
      yield* seedRemoteProject;
      const executor: RemoteWorkerExecutorShape = {
        ...makeClaimExecutor((input) => Effect.succeed(runningReceipt(input.receiptKey))),
        stop: (key) => Effect.succeed({ ...runningReceipt(key), phase: "cancelled" }),
      };
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const bots = yield* sql`SELECT bot_id FROM exodus_bots`;
        assert.deepEqual(bots, []);
        const accepted = yield* acceptRemoteWorkerLease(claimInput, t1, peerA);
        assert.equal(accepted.phase, "running");
        yield* putInboundPeerWorkerGrant(
          {
            peerSessionId: AuthSessionId.make(peerA.sessionId),
            delegatedAlias: botId,
            projectId,
            expectedRevision: 1,
            profile: { ...receivingProfile, access },
          },
          grantOwner,
        );
        const reader = { ...peerA, access: "read-only" as const };
        // Changing the grant revision fences leases bound to the prior revision.
        const staleRead = yield* readRemoteWorkerLease(claimInput.receiptKey, reader).pipe(
          Effect.result,
        );
        assert.equal(staleRead._tag, "Failure");
        if (staleRead._tag === "Failure") assert.equal(staleRead.failure, "denied");
        const inspected = yield* inspectRemoteWorkspace(
          { kind: "git_status", projectId, path: null, port: null },
          reader,
        );
        assert.equal(inspected.text, `workspace ${workspaceRoot}`);
        const rev2Input = { ...claimInput, receiptKey: `durable-accept-rev2-${access}` };
        const rev2Accept = yield* acceptRemoteWorkerLease(rev2Input, t1, peerA).pipe(Effect.result);
        if (access === "read-only") {
          assert.equal(rev2Accept._tag, "Failure");
          if (rev2Accept._tag === "Failure") assert.equal(rev2Accept.failure, "denied");
          const staleStop = yield* stopRemoteWorkerLease(claimInput.receiptKey, t1, peerA).pipe(
            Effect.result,
          );
          assert.equal(staleStop._tag, "Failure");
          if (staleStop._tag === "Failure") assert.equal(staleStop.failure, "denied");
        } else {
          assert.equal(rev2Accept._tag, "Success");
          assert.equal(
            (yield* readRemoteWorkerLease(rev2Input.receiptKey, reader)).phase,
            "running",
          );
          const readOnlyStop = yield* stopRemoteWorkerLease(rev2Input.receiptKey, t1, reader).pipe(
            Effect.result,
          );
          assert.equal(readOnlyStop._tag, "Failure");
          if (readOnlyStop._tag === "Failure") assert.equal(readOnlyStop.failure, "denied");
          const replay = yield* acceptRemoteWorkerLease(rev2Input, t1, peerA).pipe(Effect.result);
          assert.equal(replay._tag, "Success");
          const stopped = yield* stopRemoteWorkerLease(rev2Input.receiptKey, t1, peerA).pipe(
            Effect.result,
          );
          assert.equal(stopped._tag, "Success");
          if (stopped._tag === "Success") assert.equal(stopped.success.phase, "cancelled");
        }
      }).pipe(Effect.provideService(RemoteWorkerExecutor, executor));
    }).pipe(Effect.provide(receivingDatabase({ filename: ":memory:" }))),
);

it.effect.each(["grant", "session"] as const)(
  "denies all receiver operations after revoking the owning %s",
  (revoked) =>
    Effect.gen(function* () {
      yield* seedRemoteProject;
      let executorCalls = 0;
      const executor: RemoteWorkerExecutorShape = {
        accept: (input) =>
          Effect.sync(() => {
            executorCalls += 1;
            return runningReceipt(input.receiptKey);
          }),
        read: (key) =>
          Effect.sync(() => {
            executorCalls += 1;
            return runningReceipt(key);
          }),
        stop: (key) =>
          Effect.sync(() => {
            executorCalls += 1;
            return { ...runningReceipt(key), phase: "cancelled" as const };
          }),
      };
      yield* Effect.gen(function* () {
        yield* acceptRemoteWorkerLease(claimInput, t1, peerA);
        const key = {
          peerSessionId: AuthSessionId.make(peerA.sessionId),
          delegatedAlias: botId,
          projectId,
        };
        if (revoked === "grant") {
          yield* revokeInboundPeerWorkerGrant({ ...key, expectedRevision: 1 }, grantOwner);
        } else {
          const auth = yield* AuthSessions.AuthSessionRepository;
          yield* auth.revoke({ sessionId: key.peerSessionId, revokedAt: yield* DateTime.now });
        }
        const operations = [
          acceptRemoteWorkerLease(claimInput, t1, peerA).pipe(Effect.asVoid),
          acceptRemoteWorkerLease({ ...claimInput, receiptKey: "new-receipt" }, t1, peerA).pipe(
            Effect.asVoid,
          ),
          readRemoteWorkerLease(claimInput.receiptKey, peerA).pipe(Effect.asVoid),
          stopRemoteWorkerLease(claimInput.receiptKey, t1, peerA).pipe(Effect.asVoid),
          inspectRemoteWorkspace(
            { kind: "git_status", projectId, path: null, port: null },
            peerA,
          ).pipe(Effect.asVoid),
        ];
        for (const operation of operations) {
          const result = yield* operation.pipe(Effect.result);
          assert.equal(result._tag, "Failure");
          if (result._tag === "Failure") assert.equal(result.failure, "denied");
        }
        assert.equal(executorCalls, 1);
        if (revoked === "grant") {
          yield* putInboundPeerWorkerGrant(
            { ...key, expectedRevision: 2, profile: receivingProfile },
            grantOwner,
          );
          // Re-granting at a newer revision must not revive a lease bound to the revoked revision.
          const oldRead = yield* readRemoteWorkerLease(claimInput.receiptKey, peerA).pipe(
            Effect.result,
          );
          assert.equal(oldRead._tag, "Failure");
          if (oldRead._tag === "Failure") assert.equal(oldRead.failure, "denied");
          const oldReplay = yield* acceptRemoteWorkerLease(claimInput, t1, peerA).pipe(
            Effect.result,
          );
          assert.equal(oldReplay._tag, "Failure");
          if (oldReplay._tag === "Failure") assert.equal(oldReplay.failure, "denied");
          const inspection = yield* inspectRemoteWorkspace(
            { kind: "git_status", projectId, path: null, port: null },
            peerA,
          );
          assert.equal(inspection.text, `workspace ${workspaceRoot}`);
          const freshInput = { ...claimInput, receiptKey: "fresh-after-regrant" };
          assert.equal((yield* acceptRemoteWorkerLease(freshInput, t1, peerA)).phase, "running");
          assert.equal(
            (yield* stopRemoteWorkerLease(freshInput.receiptKey, t1, peerA)).phase,
            "cancelled",
          );
          assert.equal(executorCalls, 3);
        }
      }).pipe(Effect.provideService(RemoteWorkerExecutor, executor));
    }).pipe(Effect.provide(receivingDatabase({ filename: ":memory:" }))),
);

it.effect("an unwired receiver rejects without consuming the receipt key before readiness", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const filename = yield* makeAcceptDatabase;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        for (const workspaceStrategy of ["project_root", "worktree", "isolated_scratch"] as const) {
          const refused = yield* acceptRemoteWorkerLease(
            { ...claimInput, workspaceStrategy },
            t1,
            peerA,
          ).pipe(Effect.result);
          assert.equal(refused._tag, "Failure");
          if (refused._tag === "Failure") assert.equal(refused.failure, "unavailable");
        }
        const [claims] = yield* sql<{ readonly count: number }>`
          SELECT count(*) AS count FROM remote_worker_accept_claims
        `;
        const [leases] = yield* sql<{ readonly count: number }>`
          SELECT count(*) AS count FROM exodus_remote_worker_leases
        `;
        assert.equal(claims?.count, 0);
        assert.equal(leases?.count, 0);

        let dispatches = 0;
        const executor = makeClaimExecutor((input, scope) =>
          Effect.gen(function* () {
            yield* scope.assertCurrent;
            dispatches += 1;
            return runningReceipt(input.receiptKey);
          }),
        );
        const receive = acceptRemoteWorkerLease(claimInput, t1, peerA).pipe(
          Effect.provideService(RemoteWorkerExecutor, executor),
        );
        assert.equal((yield* receive).phase, "running");
        assert.equal((yield* receive).reused, true);
        assert.equal(dispatches, 1);
      }).pipe(Effect.provide(receivingDatabase({ filename })));
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("fences concurrent accepts across SQLite connections and rejects changed replays", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const filename = yield* makeAcceptDatabase;
      const firstLayer = receivingDatabase({ filename });
      const secondLayer = receivingDatabase({ filename });
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let calls = 0;
      const executor = makeClaimExecutor((input) =>
        Effect.gen(function* () {
          calls += 1;
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
          return runningReceipt(input.receiptKey);
        }),
      );
      const receive = (input = claimInput, peer = peerA) =>
        acceptRemoteWorkerLease(input, t1, peer).pipe(
          Effect.provideService(RemoteWorkerExecutor, executor),
        );
      const running = yield* Effect.forkChild(receive().pipe(Effect.provide(firstLayer)));
      yield* Deferred.await(started);
      const duplicate = yield* receive().pipe(Effect.provide(secondLayer));
      assert.equal(duplicate.phase, "unknown");
      assert.equal(duplicate.runId, null);
      assert.equal(calls, 1);
      const changed = yield* receive({
        ...claimInput,
        allowedToolIds: [ToolId.make("tool_search")],
      }).pipe(Effect.provide(secondLayer), Effect.result);
      assert.equal(changed._tag, "Failure");
      if (changed._tag === "Failure") assert.equal(changed.failure, "denied");
      yield* insertReceivingGrant({
        sessionId: "other-receiver",
        projectId,
      }).pipe(Effect.provide(secondLayer));
      const other = { ...peerA, sessionId: "other-receiver" };
      const wrongPeer = yield* receive(claimInput, other).pipe(
        Effect.provide(secondLayer),
        Effect.result,
      );
      assert.equal(wrongPeer._tag, "Failure");
      if (wrongPeer._tag === "Failure") assert.equal(wrongPeer.failure, "denied");
      yield* Deferred.succeed(release, undefined);
      const settled = yield* Fiber.join(running);
      const replay = yield* receive().pipe(Effect.provide(secondLayer));
      assert.equal(replay.phase, "running");
      assert.equal(replay.reused, true);
      assert.equal(replay.runId, settled.runId);
      assert.equal(replay.threadId, settled.threadId);
      assert.equal(replay.bindingId, settled.bindingId);
      assert.equal(replay.workspacePath, settled.workspacePath);
      assert.equal(calls, 1);

      const mismatchedRefresh = yield* readRemoteWorkerLease(claimInput.receiptKey, peerA).pipe(
        Effect.provideService(RemoteWorkerExecutor, {
          ...executor,
          read: () =>
            Effect.succeed({ ...runningReceipt(claimInput.receiptKey), runId: "wrong-run" }),
        }),
        Effect.provide(secondLayer),
        Effect.result,
      );
      assert.equal(mismatchedRefresh._tag, "Failure");
      if (mismatchedRefresh._tag === "Failure") assert.equal(mismatchedRefresh.failure, "denied");
      const unchanged = yield* receive().pipe(Effect.provide(secondLayer));
      assert.equal(unchanged.runId, settled.runId);
      assert.equal(calls, 1);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("retains an unknown accept fence across an interrupted session and database reopen", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const filename = yield* makeAcceptDatabase;
      const started = yield* Deferred.make<void>();
      let calls = 0;
      const executor = makeClaimExecutor(() =>
        Effect.gen(function* () {
          calls += 1;
          yield* Deferred.succeed(started, undefined);
          return yield* Effect.never;
        }),
      );
      const receive = acceptRemoteWorkerLease(claimInput, t1, peerA).pipe(
        Effect.provideService(RemoteWorkerExecutor, executor),
      );
      // Close the complete first connection layer before reopening the same on-disk DB.
      yield* Effect.gen(function* () {
        const first = yield* Effect.forkChild(receive);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(first);
      }).pipe(Effect.provide(receivingDatabase({ filename })));

      const restarted = yield* receive.pipe(Effect.provide(receivingDatabase({ filename })));
      assert.equal(restarted.phase, "unknown");
      assert.equal(restarted.threadId, null);
      assert.equal(calls, 1);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("replays a fast terminal receipt after the executor is gone without running again", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const filename = yield* makeAcceptDatabase;
      const database = receivingDatabase({ filename });
      const completed = {
        ...runningReceipt(claimInput.receiptKey),
        phase: "completed" as const,
        resultText: "fast result",
      };
      const accepted = yield* acceptRemoteWorkerLease(claimInput, t1, peerA).pipe(
        Effect.provideService(
          RemoteWorkerExecutor,
          makeClaimExecutor(() => Effect.succeed(completed)),
        ),
        Effect.provide(database),
      );
      assert.equal(accepted.phase, "completed");
      const replayed = yield* Effect.gen(function* () {
        const replay = yield* acceptRemoteWorkerLease(claimInput, t1, peerA);
        const status = yield* readRemoteWorkerLease(claimInput.receiptKey, peerA);
        const stop = yield* stopRemoteWorkerLease(claimInput.receiptKey, t1, peerA);
        return [replay, status, stop];
      }).pipe(Effect.provide(database));
      for (const lease of replayed) {
        assert.equal(lease.phase, "completed");
        assert.equal(lease.resultText, "fast result");
        assert.equal(lease.runId, completed.runId);
        assert.equal(lease.reused, true);
      }
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("tracks a worktree receipt separately from its still-authorized project root", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const filename = yield* makeAcceptDatabase;
      const input = { ...claimInput, workspaceStrategy: "worktree" as const };
      const worktree = `${workspaceRoot}-receiver-worktree`;
      const receipt = {
        ...runningReceipt(input.receiptKey),
        workspacePath: worktree,
        projectRoot: workspaceRoot,
      };
      let acceptCalls = 0;
      let current: ExecutorReceipt = receipt;
      const executor: RemoteWorkerExecutorShape = {
        accept: (_input, scope) =>
          Effect.gen(function* () {
            assert.equal(scope.peerSessionId, peerA.sessionId);
            assert.equal(scope.projectId, projectId);
            assert.equal(scope.projectRoot, workspaceRoot);
            yield* scope.assertCurrent;
            acceptCalls += 1;
            return receipt;
          }),
        read: () => Effect.succeed(current),
        stop: () => Effect.succeed({ ...receipt, phase: "cancelled" }),
      };
      yield* Effect.gen(function* () {
        const accepted = yield* acceptRemoteWorkerLease(input, t1, peerA);
        assert.equal(accepted.workspacePath, worktree);
        assert.equal((yield* acceptRemoteWorkerLease(input, t1, peerA)).reused, true);
        assert.equal(acceptCalls, 1);
        current = { ...receipt, workspacePath: workspaceRoot, phase: "completed" };
        const mismatched = yield* readRemoteWorkerLease(input.receiptKey, peerA).pipe(
          Effect.result,
        );
        assert.equal(mismatched._tag, "Failure");
        current = receipt;
        assert.equal((yield* readRemoteWorkerLease(input.receiptKey, peerA)).phase, "running");
        assert.equal(
          (yield* stopRemoteWorkerLease(input.receiptKey, t1, peerA)).phase,
          "cancelled",
        );
      }).pipe(
        Effect.provideService(RemoteWorkerExecutor, executor),
        Effect.provide(receivingDatabase({ filename })),
      );
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a revoked and reissued grant cannot publish a delayed receipt to the old claim", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const filename = yield* makeAcceptDatabase;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let calls = 0;
      let nativeDispatches = 0;
      const receive = acceptRemoteWorkerLease(claimInput, t1, peerA).pipe(
        Effect.provideService(
          RemoteWorkerExecutor,
          makeClaimExecutor((input, scope) =>
            Effect.gen(function* () {
              calls += 1;
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              yield* scope.assertCurrent;
              nativeDispatches += 1;
              return runningReceipt(input.receiptKey);
            }),
          ),
        ),
      );
      const first = yield* Effect.forkChild(
        receive.pipe(Effect.provide(receivingDatabase({ filename })), Effect.result),
      );
      yield* Deferred.await(started);
      const otherLayer = receivingDatabase({ filename });
      yield* Effect.gen(function* () {
        const grantKey = {
          peerSessionId: AuthSessionId.make(peerA.sessionId),
          delegatedAlias: claimInput.delegatedBotId,
          projectId,
        };
        yield* revokeInboundPeerWorkerGrant({ ...grantKey, expectedRevision: 1 }, grantOwner);
        const hidden = yield* readRemoteWorkerLease(claimInput.receiptKey, peerA).pipe(
          Effect.result,
        );
        assert.equal(hidden._tag, "Failure");
        yield* putInboundPeerWorkerGrant(
          { ...grantKey, expectedRevision: 2, profile: receivingProfile },
          grantOwner,
        );
      }).pipe(Effect.provide(otherLayer));
      yield* Deferred.succeed(release, undefined);
      const old = yield* Fiber.join(first);
      assert.equal(old._tag, "Failure");
      if (old._tag === "Failure") assert.equal(old.failure, "denied");
      const replay = yield* receive.pipe(Effect.provide(otherLayer), Effect.result);
      assert.equal(replay._tag, "Failure");
      if (replay._tag === "Failure") assert.equal(replay.failure, "denied");
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const [lease] = yield* sql`SELECT receipt_key FROM exodus_remote_worker_leases`;
        assert.isUndefined(lease);
      }).pipe(Effect.provide(otherLayer));
      assert.equal(calls, 1);
      assert.equal(nativeDispatches, 0);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("rejects nested acceptance before any effects; known refusal remains durable", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const filename = yield* makeAcceptDatabase;
      let deniedCalls = 0;
      const deniedExecutor = makeClaimExecutor(() =>
        Effect.suspend(() => {
          deniedCalls += 1;
          return Effect.fail("denied");
        }),
      );
      const receiveDenied = acceptRemoteWorkerLease(claimInput, t1, peerA).pipe(
        Effect.provideService(RemoteWorkerExecutor, deniedExecutor),
        Effect.result,
      );
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const nested = yield* sql.withTransaction(receiveDenied);
        assert.equal(nested._tag, "Failure");
        if (nested._tag === "Failure") assert.equal(nested.failure, "denied");
        assert.equal(deniedCalls, 0);
        const first = yield* receiveDenied;
        assert.equal(first._tag, "Failure");
        if (first._tag === "Failure") assert.equal(first.failure, "denied");
      }).pipe(Effect.provide(receivingDatabase({ filename })));
      const laterDenied = yield* receiveDenied.pipe(
        Effect.provide(receivingDatabase({ filename })),
      );
      assert.equal(laterDenied._tag, "Failure");
      if (laterDenied._tag === "Failure") assert.equal(laterDenied.failure, "denied");
      assert.equal(deniedCalls, 1);

      let unavailableCalls = 0;
      const unavailableInput = { ...claimInput, receiptKey: "durable-accept-unavailable" };
      const unavailableExecutor = makeClaimExecutor(() =>
        Effect.suspend(() => {
          unavailableCalls += 1;
          return Effect.fail("unavailable");
        }),
      );
      const receiveUnavailable = acceptRemoteWorkerLease(unavailableInput, t1, peerA).pipe(
        Effect.provideService(RemoteWorkerExecutor, unavailableExecutor),
        Effect.result,
      );
      const firstUnavailable = yield* receiveUnavailable.pipe(
        Effect.provide(receivingDatabase({ filename })),
      );
      assert.equal(firstUnavailable._tag, "Success");
      if (firstUnavailable._tag === "Success")
        assert.equal(firstUnavailable.success.phase, "unknown");
      // Uncertain unavailable outcomes retain the receipt probe instead of blindly redispatching.
      const laterUnavailable = yield* receiveUnavailable.pipe(
        Effect.provide(receivingDatabase({ filename })),
      );
      assert.equal(laterUnavailable._tag, "Success");
      if (laterUnavailable._tag === "Success")
        assert.equal(laterUnavailable.success.phase, "unknown");
      assert.equal(unavailableCalls, 1);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each(["in flight", "unreachable"] as const)(
  "only stops a cancelled remote dispatch after its first accept is %s",
  (timing) =>
    Effect.gen(function* () {
      const { attempt, lease } = yield* admitNoticeWorker;
      const cancel = cancelWorkItemInTx({ workItemId: attempt.workItemId, expectedVersion: null });
      let accepts = 0;
      let stops = 0;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const peer: RemoteWorkerPeerShape = {
        accept: () =>
          Effect.gen(function* () {
            accepts++;
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
            if (timing === "unreachable") return yield* Effect.fail("unreachable" as const);
            return lease;
          }),
        status: () => Effect.die("Cancelled dispatch must stop"),
        stop: () =>
          Effect.gen(function* () {
            stops++;
            if (stops === 1) return yield* Effect.fail("denied" as const);
            return { ...lease, phase: "cancelled" as const };
          }),
        inspect: () => Effect.die("Unexpected inspection"),
      };
      const drive = driveRemoteAttempt(attempt.attemptId).pipe(
        Effect.provideService(RemoteWorkerPeer, peer),
      );
      const first = yield* Effect.forkChild(drive);
      yield* Deferred.await(started);
      if (timing === "in flight") yield* cancel;
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(first);
      if (timing === "unreachable") yield* cancel;
      yield* drive;
      const pending = yield* readWorkAttemptInTx(attempt.attemptId);
      assert.equal(
        pending?.phase,
        timing === "unreachable" ? "dispatch_unknown" : "result_pending",
      );
      assert.isNull(pending?.terminalOutcome);
      yield* drive;
      const settled = yield* readWorkAttemptInTx(attempt.attemptId);
      assert.equal(settled?.terminalOutcome, "cancelled");
      assert.isTrue(settled?.isArchivedLateResult);
      assert.equal(accepts, 1);
      assert.equal(stops, 2);
    }).pipe(
      Effect.provideService(RemoteDispatchCapability, remoteExecution),
      Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
    ),
);
