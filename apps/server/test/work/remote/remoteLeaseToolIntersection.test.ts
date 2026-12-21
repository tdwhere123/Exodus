import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import { ToolId } from "@exodus/contracts/execution";
import { AuthSessionId, ProjectId, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import {
  InboundPeerWorkerRevocation,
  putInboundPeerWorkerGrant,
  revokeInboundPeerWorkerGrant,
} from "../../../src/access/project-grants/InboundPeerWorkerGrants.ts";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import * as AuthSessions from "../../../src/access/session/store/AuthSessions.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import {
  acceptRemoteWorkerLease,
  readRemoteWorkerLease,
  RemoteWorkerExecutor,
  type ExecutorReceipt,
  type RemotePeerCaller,
  type RemoteWorkerAcceptInput,
  type RemoteWorkerExecutorShape,
} from "../../../src/work/remote/remoteLease.ts";
import {
  reconcileRevokedRemoteWorkerLeases,
  remoteWorkerRevocationHook,
} from "../../../src/work/remote/remoteLeaseRevocation.ts";

const peer: RemotePeerCaller = { sessionId: "intersection-peer", access: "full-access" };
const projectId = ProjectId.make("intersection-project");
const root = "/intersection/project";
const owner = verifyHumanOperatePrincipal({
  sessionId: "intersection-owner",
  subject: "owner",
  scopes: [AuthAccessWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
})!;
const tool = (id: string) => ToolId.make(id);
const profile = {
  modelSelection: {
    instanceId: ProviderInstanceId.make("pi-local"),
    model: "local/scripted",
    effort: "off" as const,
  },
  workspaceStrategy: "project_root" as const,
  access: "auto-accept-edits" as const,
  allowedToolIds: ["read", "bash", "tool_search"].map(tool),
};
const baseInput: RemoteWorkerAcceptInput = {
  receiptKey: "intersection-receipt",
  delegatedBotId: "sender-alias",
  workspaceStrategy: "project_root",
  projectId,
  prompt: "inspect the project",
  allowedToolIds: ["read", "write", "bash", "tool_search"].map(tool),
  completionWake: "origin",
};
const receipt = (key: string): ExecutorReceipt => ({
  phase: "running",
  threadId: `thread-${key}`,
  bindingId: `binding-${key}`,
  runId: `run-${key}`,
  workspacePath: root,
  resultText: null,
  diffRef: null,
  commitRef: null,
  usage: null,
  returns: [],
});

const database = NodeSqliteClient.layer({ filename: ":memory:" });
const layer = AuthSessions.layer.pipe(Layer.provideMerge(database));

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_projects (
      project_id, title, workspace_root, scripts_json, created_at, updated_at
    ) VALUES (${projectId}, 'Intersection', ${root}, '[]', '2026-01-01', '2026-01-01')
  `;
  const auth = yield* AuthSessions.AuthSessionRepository;
  const now = yield* DateTime.now;
  yield* auth.create({
    sessionId: AuthSessionId.make(peer.sessionId),
    subject: "mcp-client",
    method: "bearer-access-token",
    scopes: [],
    client: {
      label: "intersection peer",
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
      peerSessionId: AuthSessionId.make(peer.sessionId),
      delegatedAlias: baseInput.delegatedBotId,
      projectId,
      expectedRevision: null,
      profile,
    },
    owner,
  );
});

const run = <A, E>(
  effect: Effect.Effect<A, E, SqlClient.SqlClient | AuthSessions.AuthSessionRepository>,
) => effect.pipe(Effect.provide(layer));

const executorFor = (calls: Array<{ input: RemoteWorkerAcceptInput; tools: readonly string[] }>) =>
  ({
    accept: (input, scope) =>
      Effect.sync(() => {
        calls.push({ input, tools: scope.allowedToolIds });
        return receipt(input.receiptKey);
      }),
    read: () => Effect.succeed(null),
    stop: () => Effect.fail("unknown" as const),
  }) satisfies RemoteWorkerExecutorShape;

it.effect("intersects sender, receiver, and supported inbound tool ceilings", () =>
  Effect.gen(function* () {
    yield* seed;
    const calls: Array<{ input: RemoteWorkerAcceptInput; tools: readonly string[] }> = [];
    const accepted = yield* acceptRemoteWorkerLease(baseInput, "2026-01-01", peer).pipe(
      Effect.provideService(RemoteWorkerExecutor, executorFor(calls)),
      run,
    );
    assert.equal(accepted.phase, "running");
    assert.deepEqual(calls[0]?.tools, ["read", "bash"]);
    assert.deepEqual(calls[0]?.input.allowedToolIds, ["read", "bash"].map(tool));
    assert.equal(calls.length, 1);

    const replay = yield* acceptRemoteWorkerLease(baseInput, "2026-01-01", peer).pipe(
      Effect.provideService(RemoteWorkerExecutor, executorFor(calls)),
      run,
    );
    assert.isTrue(replay.reused);
    assert.equal(calls.length, 1);

    const changed = yield* acceptRemoteWorkerLease(
      { ...baseInput, allowedToolIds: ["read", "write"].map(tool) },
      "2026-01-01",
      peer,
    ).pipe(Effect.provideService(RemoteWorkerExecutor, executorFor(calls)), run, Effect.result);
    assert.equal(changed._tag, "Failure");
    assert.equal(calls.length, 1);
  }).pipe(Effect.provide(layer)),
);

it.effect("accepts an empty intersection and rejects missing sender ceilings before claims", () =>
  Effect.gen(function* () {
    yield* seed;
    const calls: Array<{ input: RemoteWorkerAcceptInput; tools: readonly string[] }> = [];
    const empty = yield* acceptRemoteWorkerLease(
      { ...baseInput, receiptKey: "empty-intersection", allowedToolIds: [tool("tool_search")] },
      "2026-01-01",
      peer,
    ).pipe(Effect.provideService(RemoteWorkerExecutor, executorFor(calls)), run);
    assert.equal(empty.phase, "running");
    assert.deepEqual(calls[0]?.tools, []);

    const missing = yield* acceptRemoteWorkerLease(
      { ...baseInput, receiptKey: "missing-sender", allowedToolIds: undefined as never },
      "2026-01-01",
      peer,
    ).pipe(Effect.provideService(RemoteWorkerExecutor, executorFor(calls)), run, Effect.result);
    assert.equal(missing._tag, "Failure");
    assert.equal(calls.length, 1);
    const sql = yield* SqlClient.SqlClient;
    const claims =
      yield* sql`SELECT receipt_key FROM remote_worker_accept_claims WHERE receipt_key = 'missing-sender'`;
    assert.deepEqual(claims, []);
  }).pipe(Effect.provide(layer)),
);

it.effect("fences a revoked receiver grant before executor or claim admission", () =>
  Effect.gen(function* () {
    yield* seed;
    const calls: Array<{ input: RemoteWorkerAcceptInput; tools: readonly string[] }> = [];
    const first = yield* acceptRemoteWorkerLease(baseInput, "2026-01-01", peer).pipe(
      Effect.provideService(RemoteWorkerExecutor, executorFor(calls)),
      run,
    );
    assert.equal(first.phase, "running");
    yield* revokeInboundPeerWorkerGrant(
      {
        peerSessionId: AuthSessionId.make(peer.sessionId),
        delegatedAlias: baseInput.delegatedBotId,
        projectId,
        expectedRevision: 1,
      },
      owner,
    ).pipe(run);
    const denied = yield* acceptRemoteWorkerLease(
      { ...baseInput, receiptKey: "revoked-receipt" },
      "2026-01-01",
      peer,
    ).pipe(Effect.provideService(RemoteWorkerExecutor, executorFor(calls)), run, Effect.result);
    assert.equal(denied._tag, "Failure");
    assert.equal(calls.length, 1);
    const sql = yield* SqlClient.SqlClient;
    const claims =
      yield* sql`SELECT receipt_key FROM remote_worker_accept_claims WHERE receipt_key = 'revoked-receipt'`;
    assert.deepEqual(claims, []);
  }).pipe(Effect.provide(layer)),
);

const grantKey = {
  peerSessionId: AuthSessionId.make(peer.sessionId),
  delegatedAlias: baseInput.delegatedBotId,
  projectId,
};
const revoke = () => revokeInboundPeerWorkerGrant({ ...grantKey, expectedRevision: 1 }, owner);

it.effect(
  "recovers a native receipt after a crash before lease commit without dispatching twice",
  () =>
    Effect.gen(function* () {
      yield* seed;
      const nativeReceipts = new Map<string, ExecutorReceipt>();
      let starts = 0;
      const crashedExecutor: RemoteWorkerExecutorShape = {
        accept: (input) =>
          Effect.sync(() => {
            starts++;
            nativeReceipts.set(input.receiptKey, receipt(input.receiptKey));
          }).pipe(Effect.andThen(Effect.die("crash before lease commit"))),
        read: (key) => Effect.succeed(nativeReceipts.get(key) ?? null),
        stop: () => Effect.fail("unknown" as const),
      };
      const crashed = yield* acceptRemoteWorkerLease(baseInput, "2026-01-01", peer).pipe(
        Effect.provideService(RemoteWorkerExecutor, crashedExecutor),
        Effect.exit,
      );
      assert.equal(crashed._tag, "Failure");
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`SELECT * FROM exodus_remote_worker_leases`, []);
      const restartedExecutor: RemoteWorkerExecutorShape = {
        ...crashedExecutor,
        accept: () => Effect.die("recovery must never re-dispatch"),
      };
      const recovered = yield* readRemoteWorkerLease(baseInput.receiptKey, peer).pipe(
        Effect.provideService(RemoteWorkerExecutor, restartedExecutor),
      );
      assert.equal(recovered.runId, receipt(baseInput.receiptKey).runId);
      assert.equal(recovered.phase, "running");
      assert.deepEqual(recovered.returns, []);
      const replay = yield* acceptRemoteWorkerLease(baseInput, "2026-01-01", peer).pipe(
        Effect.provideService(RemoteWorkerExecutor, restartedExecutor),
      );
      assert.isTrue(replay.reused);
      assert.equal(starts, 1);
    }).pipe(Effect.provide(layer)),
);

it.effect("probes pending acceptance on retry and keeps an absent receipt unknown", () =>
  Effect.gen(function* () {
    yield* seed;
    let probes = 0;
    let starts = 0;
    let available = false;
    const executor: RemoteWorkerExecutorShape = {
      accept: () =>
        Effect.sync(() => {
          starts++;
        }).pipe(Effect.andThen(Effect.fail("unavailable" as const))),
      read: (key) =>
        Effect.sync(() => {
          probes++;
          return available ? receipt(key) : null;
        }),
      stop: () => Effect.fail("unknown" as const),
    };
    const accept = () =>
      acceptRemoteWorkerLease(baseInput, "2026-01-01", peer).pipe(
        Effect.provideService(RemoteWorkerExecutor, executor),
      );
    assert.equal((yield* accept().pipe(Effect.result))._tag, "Failure");
    assert.equal((yield* accept()).phase, "unknown");
    available = true;
    assert.equal((yield* accept()).phase, "running");
    assert.equal(starts, 1);
    assert.equal(probes, 2);
  }).pipe(Effect.provide(layer)),
);

it.effect("revocation stops running inbound work and re-grant cannot revive its old receipt", () =>
  Effect.gen(function* () {
    yield* seed;
    const stopped: string[] = [];
    const calls: Array<{ input: RemoteWorkerAcceptInput; tools: readonly string[] }> = [];
    const executor: RemoteWorkerExecutorShape = {
      ...executorFor(calls),
      stop: (key) =>
        Effect.sync(() => {
          stopped.push(key);
          return { ...receipt(key), phase: "cancelled" as const };
        }),
    };
    const accept = (input = baseInput) =>
      acceptRemoteWorkerLease(input, "2026-01-01", peer).pipe(
        Effect.provideService(RemoteWorkerExecutor, executor),
      );
    yield* accept();
    yield* revoke().pipe(
      Effect.provideService(InboundPeerWorkerRevocation, remoteWorkerRevocationHook(executor)),
    );
    assert.deepEqual(stopped, [baseInput.receiptKey]);
    const sql = yield* SqlClient.SqlClient;
    const [cancelled] = yield* sql<{
      phase: string;
    }>`SELECT phase FROM exodus_remote_worker_leases`;
    assert.equal(cancelled?.phase, "cancelled");
    assert.equal((yield* accept().pipe(Effect.result))._tag, "Failure");
    yield* putInboundPeerWorkerGrant({ ...grantKey, expectedRevision: 2, profile }, owner);
    assert.equal((yield* accept().pipe(Effect.result))._tag, "Failure");
    const oldStatus = yield* readRemoteWorkerLease(baseInput.receiptKey, peer).pipe(Effect.result);
    assert.equal(oldStatus._tag, "Failure");
    const fresh = yield* accept({ ...baseInput, receiptKey: "fresh-after-regrant" });
    assert.equal(fresh.phase, "running");
    assert.equal(calls.length, 2);
  }).pipe(Effect.provide(layer)),
);

it.effect("revocation fences in-flight native acceptance and stops its late receipt", () =>
  Effect.gen(function* () {
    yield* seed;
    const sql = yield* SqlClient.SqlClient;
    let nativeStarted = false;
    let stops = 0;
    const executor: RemoteWorkerExecutorShape = {
      accept: (_input, scope) =>
        Effect.gen(function* () {
          const revoked = yield* revoke().pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.provideService(
              InboundPeerWorkerRevocation,
              remoteWorkerRevocationHook(executor),
            ),
            Effect.result,
          );
          assert.equal(revoked._tag, "Failure"); // Stop has no receipt yet; authority still commits.
          assert.equal((yield* scope.assertCurrent.pipe(Effect.result))._tag, "Failure");
          nativeStarted = true; // Simulate native dispatch already in flight when revocation committed.
          return receipt(baseInput.receiptKey);
        }),
      read: () => Effect.succeed(null),
      stop: (key) =>
        Effect.suspend(() => {
          stops++;
          return nativeStarted
            ? Effect.succeed({ ...receipt(key), phase: "cancelled" as const })
            : Effect.fail("unknown" as const);
        }),
    };
    const accepted = yield* acceptRemoteWorkerLease(baseInput, "2026-01-01", peer).pipe(
      Effect.provideService(RemoteWorkerExecutor, executor),
      Effect.result,
    );
    assert.equal(accepted._tag, "Failure");
    assert.equal(stops, 2);
    assert.deepEqual(yield* sql`SELECT * FROM exodus_remote_worker_leases`, []);
    const [grant] = yield* sql<{ status: string }>`SELECT status FROM inbound_peer_worker_grants`;
    assert.equal(grant?.status, "revoked");
    yield* reconcileRevokedRemoteWorkerLeases(executor);
    const [cancelled] = yield* sql<{
      phase: string;
    }>`SELECT phase FROM exodus_remote_worker_leases`;
    assert.equal(cancelled?.phase, "cancelled");
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "retries receiver-owned cancellation after an unavailable stop without restoring authority",
  () =>
    Effect.gen(function* () {
      yield* seed;
      const calls: Array<{ input: RemoteWorkerAcceptInput; tools: readonly string[] }> = [];
      const executor = executorFor(calls);
      yield* acceptRemoteWorkerLease(baseInput, "2026-01-01", peer).pipe(
        Effect.provideService(RemoteWorkerExecutor, executor),
      );
      const failed = yield* revoke().pipe(
        Effect.provideService(InboundPeerWorkerRevocation, remoteWorkerRevocationHook(executor)),
        Effect.result,
      );
      assert.equal(failed._tag, "Failure");
      if (failed._tag === "Failure" && failed.failure._tag === "InboundPeerWorkerGrantError") {
        assert.equal(failed.failure.code, "cancellation_pending");
      } else {
        assert.fail("expected cancellation_pending grant error");
      }
      yield* reconcileRevokedRemoteWorkerLeases({
        ...executor,
        stop: (key) => Effect.succeed({ ...receipt(key), phase: "cancelled" as const }),
      });
      const sql = yield* SqlClient.SqlClient;
      const [stored] = yield* sql<{ phase: string }>`SELECT phase FROM exodus_remote_worker_leases`;
      assert.equal(stored?.phase, "cancelled");
      const denied = yield* readRemoteWorkerLease(baseInput.receiptKey, peer).pipe(Effect.result);
      assert.equal(denied._tag, "Failure");
    }).pipe(Effect.provide(layer)),
);

it.effect("revocation wins over an in-flight terminal status receipt", () =>
  Effect.gen(function* () {
    yield* seed;
    const sql = yield* SqlClient.SqlClient;
    const calls: Array<{ input: RemoteWorkerAcceptInput; tools: readonly string[] }> = [];
    const executor: RemoteWorkerExecutorShape = {
      ...executorFor(calls),
      stop: (key) => Effect.succeed({ ...receipt(key), phase: "cancelled" as const }),
      read: (key) =>
        Effect.gen(function* () {
          yield* revoke().pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.provideService(
              InboundPeerWorkerRevocation,
              remoteWorkerRevocationHook(executor),
            ),
            Effect.orDie,
          );
          return { ...receipt(key), phase: "completed" as const, resultText: "late result" };
        }),
    };
    yield* acceptRemoteWorkerLease(baseInput, "2026-01-01", peer).pipe(
      Effect.provideService(RemoteWorkerExecutor, executor),
    );
    const late = yield* readRemoteWorkerLease(baseInput.receiptKey, peer).pipe(
      Effect.provideService(RemoteWorkerExecutor, executor),
      Effect.result,
    );
    assert.equal(late._tag, "Failure");
    const [stored] = yield* sql<{ phase: string; result_text: string | null }>`
      SELECT phase, result_text FROM exodus_remote_worker_leases
    `;
    assert.equal(stored?.phase, "cancelled");
    assert.isNull(stored?.result_text);
  }).pipe(Effect.provide(layer)),
);
