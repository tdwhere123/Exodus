// @effect-diagnostics nodeBuiltinImport:off - validate only the pinned executable path.
import * as NodeFS from "node:fs";
import { assert, it } from "@effect/vitest";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  mcpClientScopes,
} from "@exodus/contracts/access";
import { ToolId } from "@exodus/contracts/execution";
import {
  AuthSessionId,
  BindingId,
  BotId,
  ConversationId,
  ProjectId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { VcsDriverRegistry } from "../../../src/workspace/source-control/git/driver/VcsDriverRegistry.ts";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";
import type { McpProviderSessionConfig } from "@exodus/provider-core/server/mcpSession";

import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import {
  insertBinding,
  insertBot,
  insertConversation,
} from "../../access/session/Authorization.testkit.ts";
import {
  admitRemoteStartWorker,
  driveRemoteAttempt,
  RemoteDispatchCapability,
} from "../../../src/work/remote/remoteWorkerDriver.ts";
import { resolveFrozenToolIds } from "../../../src/execution/context/frozenToolAdmission.ts";
import { SnapshotPersonaVersions } from "../../../src/execution/binding/executionSnapshots.ts";
import { noPersonaVersions } from "../../../src/execution/context/stableContext.ts";
import { seedExecutionRun } from "../access/executionHttpTestkit.ts";
import { readRemoteWorkerDiff } from "../../../src/work/remote/artifacts/remoteWorkerDiffRead.ts";
import { readWorkAttemptProjectionPageInTx } from "../../../src/work/item/workReads.ts";
import {
  putInboundPeerWorkerGrant,
  revokeInboundPeerWorkerGrant,
} from "../../../src/access/project-grants/InboundPeerWorkerGrants.ts";
import * as PeerLinks from "../../../src/host/connection/peer/PeerLinks.ts";
import * as PeerMcpClient from "../../../src/host/connection/peer/PeerMcpClient.ts";
import * as HostResources from "../../../src/host/perception/telemetry/HostResources.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { McpSessionRegistry } from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import {
  RemoteLeaseView,
  RemoteWorkerExecutor,
  type RemoteWorkerAcceptInput,
} from "../../../src/work/remote/remoteLease.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
} from "../../host/connection/peer/PeerLinks.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";
import { makeRemotePiHost, processHasExited, waitUntil } from "./remotePiHost.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const projectId = ProjectId.make("receiver-project");
const owner = verifyHumanOperatePrincipal({
  sessionId: "remote-pi-owner",
  subject: "owner",
  scopes: [AuthAccessWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
})!;

const setupPair = Effect.fn("RemotePiE2E.setupPair")(function* (withDiff = false) {
  const senderPi = yield* makePiTestHarness();
  const pi = yield* makePiTestHarness({
    replies: withDiff
      ? [
          {
            chunks: [
              {
                toolCalls: [
                  {
                    id: "write",
                    name: "write",
                    arguments: {
                      path: "tracked.txt",
                      content: "staged\nprior edit\nworker output\n",
                    },
                  },
                ],
              },
            ],
          },
          { chunks: [{ text: "Updated" }] },
          { chunks: [{ text: "No changes" }] },
        ]
      : [
          { chunks: [{ text: "receiver complete" }] },
          { chunks: [{ text: "empty ceiling complete" }] },
          { chunks: [{ text: "receipt survived" }] },
          {
            chunks: [
              { toolCalls: [{ id: "late-read", name: "read", arguments: { path: "late.txt" } }] },
            ],
            finishDelayMs: 10_000,
          },
          { chunks: [{ text: "fresh revision complete" }] },
        ],
  });
  const host = yield* makeRemotePiHost(pi);
  const sender = yield* Layer.build(
    layerLinkingEnvironment(
      descriptorOf("sender", "Sender"),
      undefined,
      Sqlite.layerFromPath(`${senderPi.home}/sender.sqlite`),
      senderPi.home,
    ),
  );
  const links = Context.get(sender, PeerLinks.PeerLinks);
  const pairing = yield* host.auth.issuePairingCredential({
    scopes: mcpClientScopes("full-access"),
  });
  yield* links.link({ url: host.url, pairingCode: pairing.credential, access: "full-access" });
  const sessions = yield* host.auth.listSessions();
  const peer = sessions.find((session) => session.subject === "mcp-client");
  if (!peer) return yield* Effect.die("Pairing did not produce an inbound peer session");
  const key = {
    peerSessionId: AuthSessionId.make(peer.sessionId),
    delegatedAlias: "sender-worker",
    projectId,
  };
  const sql = Context.get(host.context, SqlClient.SqlClient);
  yield* sql`INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Receiver', ${pi.cwd}, '[]', '2026-12-21', '2026-12-21')`;
  const profile = {
    modelSelection: { instanceId: pi.instanceId, model: pi.model, effort: "off" as const },
    workspaceStrategy: "project_root" as const,
    access: "auto-accept-edits" as const,
    allowedToolIds: withDiff ? [ToolId.make("read"), ToolId.make("write")] : [ToolId.make("read")],
  };
  const grant = yield* putInboundPeerWorkerGrant(
    { ...key, expectedRevision: null, profile },
    owner,
  ).pipe(Effect.provide(host.context));
  const client = Context.get(sender, PeerMcpClient.PeerMcpClient);
  const call = (tool: string, args: Record<string, unknown>) =>
    client.call({
      environmentId: host.descriptor.environmentId,
      tool,
      arguments: args,
      limits: { runtimeMode: "full-access", interactionMode: "default" },
      success: RemoteLeaseView,
    });
  const accept = (receiptKey: string, tools = ["read", "bash"]) => {
    const input: RemoteWorkerAcceptInput = {
      receiptKey,
      delegatedBotId: key.delegatedAlias,
      projectId,
      workspaceStrategy: "project_root",
      prompt: "Complete this delegated task.",
      allowedToolIds: tools.map((id) => ToolId.make(id)),
      completionWake: "never",
    };
    return call("exodus_remote_worker_accept", { ...input });
  };
  const completed = (receiptKey: string) =>
    waitUntil(
      call("exodus_remote_worker_status", { receiptKey }).pipe(
        Effect.map((receipt) => (receipt.phase === "running" ? undefined : receipt)),
      ),
    );
  return { pi, senderPi, host, sender, key, profile, grant, sql, call, accept, completed };
});

const checkCompletionAndReplay = Effect.fn("RemotePiE2E.completionAndReplay")(function* (
  pair: Effect.Success<ReturnType<typeof setupPair>>,
) {
  const { pi, sql, accept, completed } = pair;
  const accepted = yield* accept("normal");
  const receipt = yield* completed("normal");
  assert.equal(receipt.phase, "completed");
  assert.equal(receipt.resultText, "receiver complete");
  assert.deepEqual(receipt.usage, { inputTokens: 10, outputTokens: 5, costUnits: null });
  const [snapshot] = yield* sql<{
    json: string;
  }>`SELECT snapshot_json AS json FROM inbound_peer_worker_runs WHERE run_id = ${accepted.runId}`;
  assert.isDefined(snapshot);
  assert.deepEqual(JSON.parse(snapshot!.json).allowedToolIds, ["read"]);
  yield* accept("empty", []);
  const empty = yield* completed("empty");
  assert.equal(empty.phase, "completed");
  const [emptySnapshot] = yield* sql<{
    json: string;
  }>`SELECT snapshot_json AS json FROM inbound_peer_worker_runs WHERE run_id = ${empty.runId}`;
  assert.isDefined(emptySnapshot);
  assert.deepEqual(JSON.parse(emptySnapshot!.json).allowedToolIds, []);
  const secondRequest = pi.endpoint.requests[1];
  assert.isDefined(secondRequest);
  assert.deepEqual((secondRequest!.body as { tools?: unknown[] }).tools ?? [], []);
  // Receiver commits the acceptance, then the HTTP middleware loses its acknowledgement.
  pair.host.loseNextAcceptResponse();
  const lost = yield* accept("lost-accept").pipe(Effect.result);
  assert.equal(lost._tag, "Failure");
  yield* completed("lost-accept");
  const replay = yield* accept("lost-accept");
  assert.equal(replay.reused, true);
  assert.equal(replay.resultText, "receipt survived");
  assert.equal(pi.endpoint.requests.length, 3);
  const rows = yield* sql<{
    completion_wake: string;
  }>`SELECT completion_wake FROM exodus_remote_worker_leases`;
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row) => row.completion_wake === "never"));
});

const checkRevocationAndRegrant = Effect.fn("RemotePiE2E.revocationAndRegrant")(function* (
  pair: Effect.Success<ReturnType<typeof setupPair>>,
) {
  const { pi, host, sql, key, profile, grant } = pair;
  const accepted = yield* pair.accept("revoked");
  yield* waitUntil(Effect.sync(() => (pi.endpoint.requests.length === 4 ? true : undefined)));
  const credentials = Context.get(host.context, McpSessionRegistry);
  const probe = yield* credentials.issue({
    threadId: ThreadId.make(accepted.threadId!),
    providerInstanceId: pi.instanceId,
    execution: {
      runId: RunId.make(accepted.runId!),
      bindingId: BindingId.make(accepted.bindingId!),
      bindingGeneration: 1,
    },
  });
  yield* checkInboundAssemblies(credentials, probe.config, accepted.runId!);
  const revoked = yield* revokeInboundPeerWorkerGrant(
    { ...key, expectedRevision: grant.revision },
    owner,
  ).pipe(Effect.provide(host.context));
  const executor = Context.get(host.context, RemoteWorkerExecutor);
  assert.equal((yield* executor.read("revoked"))?.phase, "cancelled");
  yield* waitUntil(
    Effect.sync(() =>
      pi.launches.every((launch) => processHasExited(launch.pid)) ? true : undefined,
    ),
  );
  const httpClient = yield* HttpClient.HttpClient;
  const denied = yield* httpClient.execute(
    HttpClientRequest.post(`${probe.config.execution!.barrierEndpoint}/bootstrap`).pipe(
      HttpClientRequest.setHeader(
        "authorization",
        `Bearer ${probe.config.execution!.barrierToken}`,
      ),
    ),
  );
  assert.equal(denied.status, 403);
  assert.equal(pi.endpoint.requests.length, 4);
  yield* putInboundPeerWorkerGrant(
    { ...key, expectedRevision: revoked.revision, profile },
    owner,
  ).pipe(Effect.provide(host.context));
  assert.equal((yield* pair.accept("revoked").pipe(Effect.result))._tag, "Failure");
  yield* pair.accept("new-revision");
  assert.equal((yield* pair.completed("new-revision")).resultText, "fresh revision complete");
  assert.equal(pi.endpoint.requests.length, 5);
  const [bots] = yield* sql<{ count: number }>`SELECT count(*) AS count FROM exodus_bots`;
  assert.equal(bots?.count, 0);
  const [bindings] = yield* sql<{ count: number }>`
    SELECT count(*) AS count FROM exodus_execution_bindings
  `;
  assert.equal(bindings?.count, 0);
  const [receiverThreads] = yield* sql<{ count: number }>`
    SELECT count(*) AS count FROM exodus_threads
  `;
  assert.equal(receiverThreads?.count, 0);
  const [receiverRuns] = yield* sql<{ count: number }>`
    SELECT count(*) AS count FROM exodus_runs
  `;
  assert.equal(receiverRuns?.count, 0);
  const senderSql = Context.get(pair.sender, SqlClient.SqlClient);
  const [runs] = yield* senderSql<{ count: number }>`SELECT count(*) AS count FROM exodus_runs`;
  assert.equal(runs?.count, 0);
  assert.equal(pair.senderPi.launches.length, 0);
  assert.equal(pair.senderPi.endpoint.requests.length, 0);
});

const checkInboundAssemblies = Effect.fn("RemotePiE2E.inboundAssemblies")(function* (
  registry: McpSessionRegistry["Service"],
  config: McpProviderSessionConfig,
  runId: string,
) {
  const httpClient = yield* HttpClient.HttpClient;
  const permit = config.execution!;
  const caller = (yield* registry.resolveBarrier!(permit.barrierToken))!.thread;
  const send = (assemblyIds: string[]) =>
    HttpClientRequest.post(permit.barrierEndpoint).pipe(
      HttpClientRequest.setHeader("authorization", `Bearer ${permit.barrierToken}`),
      HttpClientRequest.bodyJsonUnsafe({ phase: "send", assemblyIds }),
      (req) => httpClient.execute(req),
    );
  const deterministic = `inbound-peer-worker:${runId}`;
  const delivery = yield* permit.armContext!("receiver-owned context", deterministic);
  yield* registry.acknowledgeExecutionContext!(caller, delivery!);
  assert.equal((yield* send([])).status, 204);
  const extra = "12345678-1234-4234-8234-123456789abc";
  yield* permit.registerSteerContext!(delivery!, extra);
  assert.equal((yield* send([extra])).status, 403);
  const mismatch = yield* permit.armContext!("receiver-owned context", "unrelated-assembly");
  yield* registry.acknowledgeExecutionContext!(caller, mismatch!);
  assert.equal((yield* send([])).status, 403);
});

it.live(
  "paired independent hosts execute Pi once, fence revocation, and admit a fresh grant revision",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const pair = yield* setupPair();
        assert.notEqual(pair.pi.home, pair.senderPi.home);
        assert.notEqual(pair.host.root, pair.senderPi.home);
        assert.equal(pair.pi.version, "1.12.0");
        yield* checkCompletionAndReplay(pair);
        yield* checkRevocationAndRegrant(pair);
        yield* waitUntil(
          Effect.sync(() =>
            pair.pi.launches.every((launch) => processHasExited(launch.pid)) ? true : undefined,
          ),
        );
        assert.equal(pair.pi.launches.length, 5);
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          piTestServices,
          FetchHttpClient.layer,
          HostResources.layer.pipe(Layer.provide(piTestServices)),
        ),
      ),
      Effect.timeout("90 seconds"),
    ),
);

const startControllerWorker = Effect.fn("RemotePiE2E.startControllerWorker")(function* (
  pair: Effect.Success<ReturnType<typeof setupPair>>,
) {
  const sql = yield* SqlClient.SqlClient;
  const botId = BotId.make(pair.key.delegatedAlias);
  const environmentId = pair.host.descriptor.environmentId;
  const conversationId = ConversationId.make("sender-main");
  const bindingId = BindingId.make("sender-binding");
  const senderRunId = RunId.make("sender-run");
  const caller = {
    bindingId,
    conversationId,
    botId,
    kind: "bot_main" as const,
    generation: 1,
    projectId: null,
    threadId: ThreadId.make("sender-thread"),
  };
  const origin = {
    bindingId,
    conversationId,
    messageId: null,
    initiator: { kind: "bot" as const, botId },
    audience: { kind: "bot_private" as const, botId },
  };
  yield* insertBot(botId);
  yield* insertConversation(conversationId, "main", botId, null);
  yield* insertBinding(caller);
  const parentTools = yield* resolveFrozenToolIds({
    kind: "bot_main",
    grantedProjectId: null,
    botId,
  });
  yield* seedExecutionRun({
    runId: senderRunId,
    caller,
    ordinal: 1,
    cwd: pair.senderPi.cwd,
    modelSelection: {
      instanceId: pair.senderPi.instanceId,
      model: pair.senderPi.model,
      effort: "off",
    },
    allowedToolIds: parentTools,
  }).pipe(
    Effect.provideService(SnapshotPersonaVersions, {
      resolveVersionRefs: () => Effect.succeed(noPersonaVersions),
    }),
  );
  yield* sql`INSERT INTO exodus_bot_host_grants
    (bot_id, environment_id, project_id, project_key, capability_ceiling_json, status,
      revision, revoked_at, created_at, updated_at)
    VALUES (${botId}, ${environmentId}, ${projectId}, ${projectId}, '["read","dispatch"]',
      'active', 1, NULL, '2026-12-21', '2026-12-21')`;
  const admitted = yield* admitRemoteStartWorker({
    actor: { kind: "bot", caller, runId: senderRunId },
    responsibleBotId: botId,
    origin,
    payload: {
      responsibleBotId: botId,
      origin,
      projectId: null,
      goal: "Update the remote file",
      prompt: "Update tracked.txt",
      completionCondition: "File updated",
      targetEnvironmentId: environmentId,
      remoteProjectId: projectId,
      workspaceStrategy: "project_root",
    },
  }).pipe(
    Effect.provideService(RemoteDispatchCapability, { allows: (id) => id === environmentId }),
  );
  if (!("attempt" in admitted.value)) return yield* Effect.die("Missing remote attempt");
  const { attemptId, dispatchReceiptKey } = admitted.value.attempt;
  if (!dispatchReceiptKey) return yield* Effect.die("Missing remote receipt");
  yield* driveRemoteAttempt(attemptId);
  return { attemptId, dispatchReceiptKey };
});

it.live(
  "paired Pi returns only this attempt's frozen worktree changes and fences revoked reads",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const pair = yield* setupPair(true);
        const { pi, sender, host, accept, completed, key, grant, profile } = pair;
        const fs = yield* FileSystem.FileSystem;
        const git = yield* Context.get(host.context, VcsDriverRegistry).get("git");
        const run = (cwd: string, ...args: string[]) =>
          git.execute({ operation: "RemotePiE2E.git", cwd, args });
        const repo = yield* fs.makeTempDirectoryScoped({ prefix: "remote-worker-repo-" });
        yield* run(repo, "init");
        yield* fs.writeFileString(`${repo}/tracked.txt`, "base\n");
        yield* run(repo, "add", "tracked.txt");
        yield* run(
          repo,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.invalid",
          "commit",
          "-m",
          "base",
        );
        yield* run(repo, "worktree", "add", "--detach", pi.cwd, "HEAD");
        yield* fs.writeFileString(`${pi.cwd}/tracked.txt`, "staged\n");
        yield* run(pi.cwd, "add", "tracked.txt");
        yield* fs.writeFileString(`${pi.cwd}/tracked.txt`, "staged\nprior edit\n");
        yield* fs.writeFileString(`${pi.cwd}/untracked.txt`, "pre-existing\n");
        const client = Context.get(sender, PeerMcpClient.PeerMcpClient);
        const inspect = (path: string | null) =>
          client.call({
            environmentId: host.descriptor.environmentId,
            tool: "exodus_remote_workspace_inspect",
            arguments: { kind: "diff", projectId, path, port: null },
            limits: { runtimeMode: "full-access", interactionMode: "default" },
            success: Schema.Struct({ text: Schema.String }),
          });
        // A lost native write must not publish a terminal reference whose bytes are absent.
        yield* pair.sql`CREATE TRIGGER defer_patch BEFORE UPDATE ON inbound_peer_worker_runs
          WHEN NEW.status = 'completed' BEGIN SELECT RAISE(IGNORE); END`;
        const { attemptId, dispatchReceiptKey } = yield* startControllerWorker(pair).pipe(
          Effect.provide(sender),
        );
        const executor = Context.get(host.context, RemoteWorkerExecutor);
        yield* waitUntil(
          executor.read(dispatchReceiptKey).pipe(
            Effect.result,
            Effect.map((result) => (result._tag === "Failure" ? result.failure : undefined)),
          ),
        );
        const [pending] = yield* pair.sql<{ phase: string; diff_ref: string | null }>`
          SELECT phase, diff_ref FROM exodus_remote_worker_leases WHERE receipt_key = ${dispatchReceiptKey}
        `;
        assert.equal(pending?.phase, "running");
        assert.isNull(pending?.diff_ref);
        yield* pair.sql`DROP TRIGGER defer_patch`;
        const changed = yield* completed(dispatchReceiptKey);
        assert.equal(changed.phase, "completed");
        assert.isNotNull(changed.diffRef);
        assert.notProperty(changed, "diff");
        const [admittedSnapshot] = yield* pair.sql<{ json: string }>`
          SELECT snapshot_json AS json FROM inbound_peer_worker_runs WHERE run_id = ${changed.runId}
        `;
        assert.isDefined(admittedSnapshot);
        assert.deepEqual(JSON.parse(admittedSnapshot!.json).allowedToolIds, ["read", "write"]);
        const { text } = yield* inspect(changed.diffRef);
        const settle = driveRemoteAttempt(attemptId).pipe(Effect.provide(sender));
        yield* settle;
        const senderSql = Context.get(sender, SqlClient.SqlClient);
        const [projection] = yield* readWorkAttemptProjectionPageInTx(senderSql, undefined, 10);
        assert.equal(projection?.remoteDiff, "changed");
        assert.notProperty(projection!, "remoteRun");
        const read = readRemoteWorkerDiff(attemptId, owner).pipe(Effect.provide(sender));
        assert.deepEqual(yield* read, { status: "ready", text });
        assert.include(text, "+worker output");
        assert.notInclude(text, "staged");
        assert.notInclude(text, "prior edit");
        assert.notInclude(text, "untracked.txt");
        assert.equal((yield* run(pi.cwd, "show", ":tracked.txt")).stdout, "staged\n");
        yield* fs.writeFileString(`${pi.cwd}/tracked.txt`, "later edit\n");
        yield* accept("unchanged", ["read"]);
        const unchanged = yield* completed("unchanged");
        assert.equal(unchanged.phase, "completed");
        assert.isNotNull(unchanged.diffRef);
        assert.equal((yield* inspect(unchanged.diffRef)).text, "");
        assert.equal((yield* inspect(changed.diffRef)).text, text);
        yield* settle;
        assert.deepEqual(yield* read, { status: "ready", text });
        const costs =
          yield* senderSql`SELECT run_id FROM exodus_usage_cost_ledger WHERE attempt_id = ${attemptId}`;
        assert.equal(costs.length, 1);
        assert.equal(pi.endpoint.requests.length, 3);
        assert.equal((yield* inspect("tracked.txt").pipe(Effect.result))._tag, "Failure");
        const revoked = yield* revokeInboundPeerWorkerGrant(
          { ...key, expectedRevision: grant.revision },
          owner,
        ).pipe(Effect.provide(host.context));
        assert.deepEqual(yield* read, { status: "denied" });
        assert.equal((yield* inspect(changed.diffRef).pipe(Effect.result))._tag, "Failure");
        yield* putInboundPeerWorkerGrant(
          { ...key, expectedRevision: revoked.revision, profile },
          owner,
        ).pipe(Effect.provide(host.context));
        assert.equal((yield* inspect(changed.diffRef).pipe(Effect.result))._tag, "Failure");
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          piTestServices,
          FetchHttpClient.layer,
          HostResources.layer.pipe(Layer.provide(piTestServices)),
        ),
      ),
      Effect.timeout("90 seconds"),
    ),
);
