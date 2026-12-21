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
  putInboundPeerWorkerGrant,
  revokeInboundPeerWorkerGrant,
} from "../../../src/access/project-grants/InboundPeerWorkerGrants.ts";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import * as AuthSessions from "../../../src/access/session/store/AuthSessions.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import {
  acceptRemoteWorkerLease,
  RemoteWorkerExecutor,
  type ExecutorReceipt,
  type RemotePeerCaller,
  type RemoteWorkerAcceptInput,
  type RemoteWorkerExecutorShape,
} from "../../../src/work/remote/remoteLease.ts";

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
