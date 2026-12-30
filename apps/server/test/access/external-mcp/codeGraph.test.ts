// @effect-diagnostics nodeBuiltinImport:off -- tests spawn a real local Node stdio MCP fixture and verify child process and temp home cleanup.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeProcess from "node:process";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ToolId } from "@exodus/contracts/execution";
import {
  BindingId,
  BotId,
  ConversationId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RequestId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { ExternalMcpChange } from "@exodus/contracts/protocol/mcp";
import { EXODUS_EXTERNAL_MCP_METHODS } from "@exodus/contracts/protocol/rpc";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import {
  CodeGraphManagedLaunchPort,
  type CodeGraphManagedLaunch,
  type PrepareCodeGraphLaunch,
} from "../../../src/access/external-mcp/codeGraph.ts";
import {
  ExternalMcpRegistry,
  makeExternalMcpRegistry,
} from "../../../src/access/external-mcp/registry.ts";
import { ExternalMcpCallName } from "../../../src/access/tool-policy/toolCatalog.ts";
import { ThreadManagementService } from "../../../src/execution/threads/ThreadManagementService.ts";
import {
  PhysicalResourceAdmission,
  layer as physicalResourceAdmissionLayer,
} from "../../../src/host/admission/resourceAdmission.ts";
import { reserveHeavyOperation } from "../../../src/host/admission/resourceReservation.ts";
import { HostResources } from "../../../src/host/perception/telemetry/HostResources.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import * as McpInvocationContext from "../../../src/protocol/command/McpInvocationContext.ts";
import * as McpToolAccess from "../../../src/transport/mcp/access/McpToolAccess.ts";
import {
  ExternalMcpToolkit,
  layerExternalMcpHandlers,
} from "../../../src/transport/mcp/toolkits/environment/externalMcp/tools.ts";
import { makeExternalMcpHandlers } from "../../../src/transport/ws/handlers/externalMcpHandlers.ts";
import { makeLaunchBroker } from "../../host/admission/resourceAdmission.testkit.ts";
import { liveThreadShell } from "../../transport/mcp/access/McpToolAccess.testkit.ts";

const botId = BotId.make("bot-codegraph");
const projectId = ProjectId.make("project:codegraph");
const bindingId = BindingId.make("binding:codegraph");
const conversationId = ConversationId.make("conv:codegraph");
const threadId = ThreadId.make("thread:codegraph");
const runId = RunId.make("run:codegraph");
const serverId = "codegraph";
const tool = "codegraph_explore";
const at = "2026-12-30T10:00:00.000Z";

const req = (
  version: number,
  change: ExternalMcpChange["change"],
  id = `${change.kind}-${version}`,
): ExternalMcpChange => ({
  requestId: RequestId.make(id),
  serverId,
  expectedVersion: version,
  change,
});

const isProcessAlive = (pid: number): boolean => {
  try {
    NodeProcess.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") {
      return false;
    }
    throw error;
  }
};

interface FixtureLaunchRecord {
  readonly pid: number;
  readonly cwd: string;
  readonly argv: ReadonlyArray<string>;
  readonly home: string | undefined;
  readonly tmpdir: string | undefined;
  readonly telemetry: string | undefined;
  readonly noDaemon: string | undefined;
  readonly noUpdate: string | undefined;
}

interface FixtureControl {
  readonly version?: string;
  readonly toolDescription?: string;
  readonly mode?: "ok" | "hold" | "exitEarly";
}

const makeCodeGraphFixture = Effect.fn("CodeGraphTest.makeFixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "exodus-codegraph-test-" }),
  );
  const project = path.join(base, "project");
  const outside = path.join(base, "outside");
  const binary = path.join(base, "fake-codegraph");
  const controlFile = path.join(base, "control.json");
  const launchesFile = path.join(base, "launches.jsonl");
  const callsFile = path.join(base, "calls.jsonl");
  const holdReadyFile = path.join(base, "hold-ready.json");

  yield* fs.makeDirectory(path.join(project, ".codegraph"), { recursive: true });
  yield* fs.makeDirectory(outside, { recursive: true });
  yield* fs.writeFileString(controlFile, JSON.stringify({}));
  yield* fs.writeFileString(
    binary,
    `#!${NodeProcess.execPath}
const fs = require("node:fs");
const readline = require("node:readline");
const controlFile = ${JSON.stringify(controlFile)};
const launchesFile = ${JSON.stringify(launchesFile)};
const callsFile = ${JSON.stringify(callsFile)};
const holdReadyFile = ${JSON.stringify(holdReadyFile)};

const cfg = JSON.parse(fs.readFileSync(controlFile, "utf8"));
fs.appendFileSync(launchesFile, JSON.stringify({
  pid: process.pid,
  cwd: process.cwd(),
  argv: process.argv.slice(2),
  home: process.env.HOME,
  tmpdir: process.env.TMPDIR,
  telemetry: process.env.CODEGRAPH_TELEMETRY,
  noDaemon: process.env.CODEGRAPH_NO_DAEMON,
  noUpdate: process.env.CODEGRAPH_NO_UPDATE_CHECK,
}) + "\\n");

if (cfg.mode === "exitEarly") {
  process.exit(1);
}

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "codegraph", version: cfg.version ?? "1.6.4" },
      },
    });
    return;
  }
  if (req.method === "notifications/initialized") return;
  if (req.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        tools: [
          {
            name: "codegraph_explore",
            description: cfg.toolDescription ?? "Explore code graph",
            inputSchema: {
              type: "object",
              properties: {
                query: { type: "string" },
                projectPath: { type: "string" },
              },
              required: ["query"],
            },
          },
        ],
      },
    });
    return;
  }
  if (req.method === "tools/call") {
    fs.appendFileSync(callsFile, JSON.stringify({
      pid: process.pid,
      name: req.params.name,
      arguments: req.params.arguments,
    }) + "\\n");
    if (cfg.mode === "hold") {
      fs.writeFileSync(holdReadyFile + ".tmp", JSON.stringify({ pid: process.pid }));
      fs.renameSync(holdReadyFile + ".tmp", holdReadyFile);
      return;
    }
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        isError: false,
        content: [
          {
            type: "text",
            text: "matched:" + req.params.arguments.query + "@" + req.params.arguments.projectPath,
          },
          { type: "image", data: "ignored" },
        ],
      },
    });
  }
});
`,
    { mode: 0o700 },
  );

  const readJsonLines = <A>(file: string): ReadonlyArray<A> => {
    if (!NodeFS.existsSync(file)) return [];
    return NodeFS.readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as A);
  };

  const setControl = (next: FixtureControl) =>
    fs.writeFileString(controlFile, JSON.stringify(next));

  const awaitHoldReady = Effect.callback<{ readonly pid: number }, Error>((resume) => {
    const check = () => {
      void NodeFSP.readFile(holdReadyFile, "utf8").then(
        (raw) => resume(Effect.succeed(JSON.parse(raw) as { readonly pid: number })),
        () => undefined,
      );
    };
    const watcher = NodeFS.watch(base, check);
    watcher.on("error", (error) => resume(Effect.fail(error)));
    check();
    return Effect.sync(() => watcher.close());
  });

  return {
    base,
    project,
    outside,
    binary,
    setControl,
    awaitHoldReady,
    launches: () => readJsonLines<FixtureLaunchRecord>(launchesFile),
    calls: () =>
      readJsonLines<{
        readonly pid: number;
        readonly name: string;
        readonly arguments: Record<string, unknown>;
      }>(callsFile),
  };
});

const seedProjectAndRun = Effect.fn("CodeGraphTest.seed")(function* (projectRoot: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
    VALUES (${botId}, 'Graph Bot', 'sage', 'active', 1, ${at}, ${at})`;
  yield* sql`INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Graph Project', ${projectRoot}, '[]', ${at}, ${at})`;
  yield* sql`INSERT INTO exodus_execution_bindings (
      binding_id, bot_id, kind, conversation_id, thread_id, project_id, cwd, status, generation, version, created_at, updated_at
    ) VALUES (
      ${bindingId}, ${botId}, 'bot_main', ${conversationId}, ${threadId}, ${projectId}, ${projectRoot}, 'valid', 1, 1, ${at}, ${at}
    )`;
  yield* sql`INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json, run_id)
    VALUES (
      'snap:codegraph',
      ${JSON.stringify({
        snapshotId: "snap:codegraph",
        bindingId,
        bindingGeneration: 1,
        t3ThreadId: threadId,
      })},
      ${runId}
    )`;
});

/** Runs the real reserve -> launch -> confirm -> renew -> finish lease machine around a direct stdio spawn. */
const makeLeasedLaunchPort = (
  broker: PhysicalResourceAdmission["Service"],
  options?: {
    readonly onConfirm?: (pid: number | undefined) => Effect.Effect<void>;
  },
): PrepareCodeGraphLaunch =>
  Effect.fn("CodeGraphTest.prepareLease")(function* (input) {
    const reservation = yield* reserveHeavyOperation(broker, input);
    const launched = yield* reservation.send("launch");
    if (launched.status !== 200) return yield* Effect.fail(launched.reason);
    const managed: CodeGraphManagedLaunch = {
      command: (executable, args) => [executable, ...args],
      confirm: Effect.fn("CodeGraphTest.confirm")(function* (expectedPid) {
        if (options?.onConfirm) yield* options.onConfirm(expectedPid);
        const confirmed = yield* reservation.send("confirm", expectedPid);
        if (confirmed.status !== 200) return yield* Effect.fail(confirmed.reason);
      }),
      supervise: (work) => reservation.supervise(work),
    };
    return managed;
  });

const botScope = {
  botId,
  runId,
  live: Effect.succeed(true),
} as const;

it.live(
  "discovers, authorizes, invokes at most once, attributes runId, and cleans up child processes and temp homes through the resource lease",
  () =>
    Effect.gen(function* () {
      const fixture = yield* makeCodeGraphFixture();
      yield* seedProjectAndRun(fixture.project);
      const { broker, requests } = yield* makeLaunchBroker({
        confirm: () => Effect.succeed({ status: 200, reason: "running" }),
      });
      const leasePort = makeLeasedLaunchPort(broker);
      const registry = yield* makeExternalMcpRegistry();
      const handlers = yield* makeExternalMcpHandlers().pipe(
        Effect.provideService(ExternalMcpRegistry, registry),
      );
      const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(CodeGraphManagedLaunchPort, leasePort),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({ EXODUS_CODEGRAPH_BINARY: fixture.binary }),
          ),
        );

      yield* provide(
        handlers[EXODUS_EXTERNAL_MCP_METHODS.change](
          req(0, { kind: "configureCodeGraph", name: "CodeGraph", projectId }),
        ),
      );
      assert.deepEqual(fixture.launches(), []);
      yield* provide(handlers[EXODUS_EXTERNAL_MCP_METHODS.change](req(1, { kind: "check" })));
      const [discovered] = (yield* handlers[EXODUS_EXTERNAL_MCP_METHODS.list]()).servers;
      assert.equal(discovered?.state, "available");
      assert.equal(discovered?.endpoint, "stdio:codegraph@1.6.4");
      assert.equal(discovered?.localProjectId, projectId);
      assert.deepEqual(discovered?.tools, [tool]);

      yield* provide(
        handlers[EXODUS_EXTERNAL_MCP_METHODS.change](
          req(2, { kind: "grant", botId, tools: [tool] }),
        ),
      );
      assert.deepEqual(yield* registry.bot.tools(botScope), {
        tools: [{ serverId, version: 3, tool, service: "CodeGraph" }],
        truncated: false,
      });

      const target = { serverId, version: 3, tool };
      const schema = yield* provide(registry.bot.use(botScope, target));
      assert.deepEqual(JSON.parse(schema.untrustedData), {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
        additionalProperties: false,
      });
      assert.deepEqual(fixture.calls(), []);

      const callInput = {
        requestId: "explore-1",
        argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.project }),
      };
      const result = yield* provide(registry.bot.use(botScope, target, callInput));
      assert.equal(result.isError, false);
      assert.deepEqual(JSON.parse(result.untrustedData), {
        text: [`matched:starLight@${fixture.project}`],
        omittedNonText: 1,
        structuredContent: null,
      });
      assert.equal(
        yield* provide(registry.bot.use(botScope, target, callInput)).pipe(Effect.flip),
        "already_requested",
      );

      const launches = fixture.launches();
      assert.equal(launches.length, 3);
      for (const launch of launches) {
        assert.equal(launch.cwd, fixture.project);
        assert.deepEqual(launch.argv, [
          "serve",
          "--mcp",
          "--no-watch",
          "--no-telemetry",
          "--path",
          fixture.project,
        ]);
        assert.equal(launch.telemetry, "0");
        assert.equal(launch.noDaemon, "1");
        assert.equal(launch.noUpdate, "1");
        assert.equal(launch.home, launch.tmpdir);
        assert.isDefined(launch.home);
        assert.isFalse(NodeFS.existsSync(launch.home!));
        assert.isFalse(isProcessAlive(launch.pid));
      }
      assert.equal(fixture.calls().length, 1);
      assert.deepEqual(
        requests.map(({ action }) => action),
        [
          "reserve",
          "launch",
          "confirm",
          "finish",
          "reserve",
          "launch",
          "confirm",
          "finish",
          "reserve",
          "launch",
          "confirm",
          "finish",
        ],
      );
      assert.equal(requests[0]?.runId, `external-mcp:check:${serverId}`);
      assert.equal(requests[4]?.runId, runId);
      assert.equal(requests[8]?.runId, runId);
      assert.equal(requests[2]?.pid, launches[0]?.pid);
      assert.equal(requests[6]?.pid, launches[1]?.pid);
      assert.equal(requests[10]?.pid, launches[2]?.pid);
    }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
);

it.live(
  "refuses invalid paths, revoked project grants, binding cwd drift, unindexed roots, and signature drift without unauthorized calls",
  () =>
    Effect.gen(function* () {
      const fixture = yield* makeCodeGraphFixture();
      yield* seedProjectAndRun(fixture.project);
      const sql = yield* SqlClient.SqlClient;
      const { broker, requests } = yield* makeLaunchBroker({
        confirm: () => Effect.succeed({ status: 200, reason: "running" }),
      });
      const leasePort = makeLeasedLaunchPort(broker);
      const registry = yield* makeExternalMcpRegistry();
      const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(CodeGraphManagedLaunchPort, leasePort),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({ EXODUS_CODEGRAPH_BINARY: fixture.binary }),
          ),
        );

      yield* provide(
        registry.change(req(0, { kind: "configureCodeGraph", name: "CodeGraph", projectId })),
      );
      yield* provide(registry.change(req(1, { kind: "check" })));
      yield* provide(registry.change(req(2, { kind: "grant", botId, tools: [tool] })));

      const launchesAfterCheck = fixture.launches().length;
      const requestsAfterCheck = requests.length;
      const target = { serverId, version: 3, tool };

      // projectPath outside bound root fails before reserving a lease or spawning.
      assert.equal(
        yield* provide(
          registry.bot.use(botScope, target, {
            requestId: "outside-path",
            argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.outside }),
          }),
        ).pipe(Effect.flip),
        "invalid_request",
      );

      // Explicit project grant revocation blocks before reserving a lease or spawning.
      yield* sql`INSERT INTO exodus_bot_project_grants (
          bot_id, project_id, status, access, revision, created_at, updated_at
        ) VALUES (${botId}, ${projectId}, 'revoked', 'read', 2, ${at}, ${at})`;
      assert.equal(
        yield* provide(
          registry.bot.use(botScope, target, {
            requestId: "revoked-project",
            argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.project }),
          }),
        ).pipe(Effect.flip),
        "not_granted",
      );
      yield* sql`DELETE FROM exodus_bot_project_grants WHERE bot_id = ${botId} AND project_id = ${projectId}`;

      // Binding cwd drift blocks before reserving a lease or spawning.
      yield* sql`UPDATE exodus_execution_bindings SET cwd = ${fixture.outside} WHERE binding_id = ${bindingId}`;
      assert.equal(
        yield* provide(
          registry.bot.use(botScope, target, {
            requestId: "cwd-drift",
            argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.project }),
          }),
        ).pipe(Effect.flip),
        "not_granted",
      );
      yield* sql`UPDATE exodus_execution_bindings SET cwd = ${fixture.project} WHERE binding_id = ${bindingId}`;

      assert.equal(fixture.launches().length, launchesAfterCheck);
      assert.equal(requests.length, requestsAfterCheck);

      // Signature drift rejects before tools/call and invalidates server grants.
      yield* fixture.setControl({ toolDescription: "Changed contract" });
      assert.equal(
        yield* provide(
          registry.bot.use(botScope, target, {
            requestId: "drifted-signature",
            argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.project }),
          }),
        ).pipe(Effect.flip),
        "unavailable",
      );
      assert.deepEqual(fixture.calls(), []);
      const [invalidated] = (yield* registry.list()).servers;
      assert.equal(invalidated?.state, "unavailable");
      assert.deepEqual(invalidated?.grants, []);

      // Unindexed project root (.codegraph removed) fails check before reserving a lease.
      const requestsBeforeUnindexed = requests.length;
      const launchesBeforeUnindexed = fixture.launches().length;
      yield* Effect.promise(() =>
        NodeFSP.rm(`${fixture.project}/.codegraph`, { recursive: true, force: true }),
      );
      yield* provide(registry.change(req(4, { kind: "check" })));
      assert.equal((yield* registry.list()).servers[0]?.state, "unavailable");
      assert.equal(requests.length, requestsBeforeUnindexed);
      assert.equal(fixture.launches().length, launchesBeforeUnindexed);
    }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
);

it.live(
  "stops a revoked call during confirmation without claiming dispatch and fails promptly on early child exit",
  () =>
    Effect.gen(function* () {
      const fixture = yield* makeCodeGraphFixture();
      yield* seedProjectAndRun(fixture.project);
      const confirmEntered = yield* Deferred.make<void>();
      const confirmRelease = yield* Deferred.make<void>();
      let holdConfirm = false;
      const { broker, requests } = yield* makeLaunchBroker({
        confirm: () => Effect.succeed({ status: 200, reason: "running" }),
      });
      const leasePort = makeLeasedLaunchPort(broker, {
        onConfirm: () =>
          holdConfirm
            ? Deferred.succeed(confirmEntered, undefined).pipe(
                Effect.andThen(Deferred.await(confirmRelease)),
              )
            : Effect.void,
      });
      const registry = yield* makeExternalMcpRegistry();
      const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(CodeGraphManagedLaunchPort, leasePort),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({ EXODUS_CODEGRAPH_BINARY: fixture.binary }),
          ),
        );

      yield* provide(
        registry.change(req(0, { kind: "configureCodeGraph", name: "CodeGraph", projectId })),
      );
      yield* provide(registry.change(req(1, { kind: "check" })));
      yield* provide(registry.change(req(2, { kind: "grant", botId, tools: [tool] })));

      // Revoke while confirm is paused: no dispatch claim, no tools/call, child exits and lease finishes.
      holdConfirm = true;
      const pending = yield* provide(
        registry.bot.use(
          botScope,
          { serverId, version: 3, tool },
          {
            requestId: "revoked-midflight",
            argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.project }),
          },
        ),
      ).pipe(Effect.result, Effect.forkChild);
      yield* Deferred.await(confirmEntered);
      yield* provide(registry.change(req(3, { kind: "grant", botId, tools: [] })));
      yield* Deferred.succeed(confirmRelease, undefined);
      const outcome = yield* Fiber.join(pending);
      assert.equal(outcome._tag, "Failure");
      if (outcome._tag === "Failure") assert.equal(outcome.failure, "not_granted");
      assert.deepEqual(fixture.calls(), []);
      const revokedLaunch = fixture.launches().at(-1);
      assert.isDefined(revokedLaunch);
      assert.isFalse(isProcessAlive(revokedLaunch!.pid));
      assert.isFalse(NodeFS.existsSync(revokedLaunch!.home!));
      assert.equal(requests.at(-1)?.action, "finish");

      // Early exit before confirm finishes must fail immediately and still release the lease.
      holdConfirm = false;
      yield* fixture.setControl({ mode: "exitEarly" });
      const confirmBlocked = makeLeasedLaunchPort(broker, {
        onConfirm: () => Effect.never,
      });
      yield* registry.change(req(4, { kind: "check" })).pipe(
        Effect.provideService(CodeGraphManagedLaunchPort, confirmBlocked),
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ EXODUS_CODEGRAPH_BINARY: fixture.binary }),
        ),
      );
      assert.equal((yield* registry.list()).servers[0]?.state, "unavailable");
      assert.equal(requests.at(-1)?.action, "finish");
    }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
);

it.live(
  "refuses success on cleanup_unknown without replaying the claimed call, and terminates a hanging child on cancellation",
  () =>
    Effect.gen(function* () {
      const fixture = yield* makeCodeGraphFixture();
      yield* seedProjectAndRun(fixture.project);
      let failFinish = false;
      const { broker, requests } = yield* makeLaunchBroker({
        confirm: () => Effect.succeed({ status: 200, reason: "running" }),
        finish: () =>
          Effect.succeed(
            failFinish
              ? { status: 409, reason: "cleanup_unknown" }
              : { status: 200, reason: "terminal" },
          ),
      });
      const leasePort = makeLeasedLaunchPort(broker);
      const registry = yield* makeExternalMcpRegistry();
      const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(CodeGraphManagedLaunchPort, leasePort),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({ EXODUS_CODEGRAPH_BINARY: fixture.binary }),
          ),
        );

      yield* provide(
        registry.change(req(0, { kind: "configureCodeGraph", name: "CodeGraph", projectId })),
      );
      yield* provide(registry.change(req(1, { kind: "check" })));
      yield* provide(registry.change(req(2, { kind: "grant", botId, tools: [tool] })));

      // Unverified drain turns a completed tool call into unavailable, clears grants, and keeps the dispatch claim.
      failFinish = true;
      const claimedCall = {
        requestId: "claimed-before-drain",
        argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.project }),
      };
      assert.equal(
        yield* provide(
          registry.bot.use(botScope, { serverId, version: 3, tool }, claimedCall),
        ).pipe(Effect.flip),
        "unavailable",
      );
      assert.equal((yield* registry.list()).servers[0]?.state, "unavailable");
      assert.deepEqual((yield* registry.list()).servers[0]?.grants, []);
      assert.equal(fixture.calls().length, 1);

      // Re-check and re-grant must not replay the already-claimed requestId.
      failFinish = false;
      yield* provide(registry.change(req(4, { kind: "check" })));
      yield* provide(registry.change(req(5, { kind: "grant", botId, tools: [tool] })));
      assert.equal(
        yield* provide(
          registry.bot.use(botScope, { serverId, version: 6, tool }, claimedCall),
        ).pipe(Effect.flip),
        "already_requested",
      );
      assert.equal(fixture.calls().length, 1);

      // Interrupting a hanging tools/call terminates the subprocess, removes temp home, and finishes the lease.
      yield* fixture.setControl({ mode: "hold" });
      const hanging = yield* provide(
        registry.bot.use(
          botScope,
          { serverId, version: 6, tool },
          {
            requestId: "cancel-hanging",
            argumentsJson: JSON.stringify({ query: "hang", projectPath: fixture.project }),
          },
        ),
      ).pipe(Effect.forkChild);
      const { pid } = yield* fixture.awaitHoldReady;
      assert.isTrue(isProcessAlive(pid));
      yield* Fiber.interrupt(hanging);
      assert.isFalse(isProcessAlive(pid));
      const cancelledLaunch = fixture.launches().at(-1);
      assert.isDefined(cancelledLaunch);
      assert.isFalse(NodeFS.existsSync(cancelledLaunch!.home!));
      assert.equal(requests.at(-1)?.action, "finish");
    }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
);

it.live.each(["win32", "darwin"] as const)(
  "refuses uncontained stdio discovery and MCP tool execution on %s via PhysicalResourceAdmission",
  (platform) =>
    Effect.gen(function* () {
      const fixture = yield* makeCodeGraphFixture();
      yield* seedProjectAndRun(fixture.project);
      const admissionLayer = physicalResourceAdmissionLayer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, platform),
            Layer.mock(HostResources)({}),
            NodeServices.layer,
          ),
        ),
      );
      const registry = yield* makeExternalMcpRegistry();
      const handlers = yield* makeExternalMcpHandlers().pipe(
        Effect.provideService(ExternalMcpRegistry, registry),
        Effect.provide(admissionLayer),
      );

      yield* handlers[EXODUS_EXTERNAL_MCP_METHODS.change](
        req(0, { kind: "configureCodeGraph", name: "CodeGraph", projectId }),
      );
      // Discovery through WS handler sees PhysicalResourceAdmission -> containment_unavailable, 0 spawns.
      yield* handlers[EXODUS_EXTERNAL_MCP_METHODS.change](req(1, { kind: "check" })).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ EXODUS_CODEGRAPH_BINARY: fixture.binary }),
        ),
      );
      const [uncontained] = (yield* handlers[EXODUS_EXTERNAL_MCP_METHODS.list]()).servers;
      assert.equal(uncontained?.state, "unavailable");
      assert.deepEqual(fixture.launches(), []);

      // Seed an available grant directly so we can exercise the MCP toolkit handler boundary too.
      yield* registry.change(req(2, { kind: "check" })).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ EXODUS_CODEGRAPH_BINARY: fixture.binary }),
        ),
      );
      yield* registry.change(req(3, { kind: "grant", botId, tools: [tool] }));
      const launchesBeforeToolkit = fixture.launches().length;

      const toolId = ToolId.make(`mcp__exodus__${ExternalMcpCallName}`);
      const invocationScope = {
        environmentId: EnvironmentId.make("env:codegraph"),
        requestNamespace: "provider:codegraph",
        thread: {
          threadId,
          providerInstanceId: ProviderInstanceId.make("pi"),
          providerSessionId: "provider:codegraph",
          execution: { runId, bindingId, bindingGeneration: 1 },
        },
        executionKind: "bot_main",
        executionToolIds: new Set([toolId]),
        capabilities: new Set(["orchestration" as const]),
        client: undefined,
        issuedAt: 0,
      } satisfies McpInvocationContext.McpInvocationScope;

      const toolkitDeps = Layer.mergeAll(
        admissionLayer,
        Layer.succeed(ExternalMcpRegistry, registry),
        Layer.mock(ThreadManagementService)({
          getThreadShell: () => Effect.succeed(liveThreadShell(threadId, { activeRunId: runId })),
        }),
        Layer.mock(SourceAuthorization)({
          readAuthorizedToolIds: () => Effect.succeed([toolId]),
          readLiveCallerByThread: () =>
            Effect.succeed({
              kind: "bot_main",
              botId,
              bindingId,
              generation: 1,
              threadId,
              projectId,
              conversationId,
            }),
        }),
      );

      const reply = yield* Effect.gen(function* () {
        const toolkit = yield* ExternalMcpToolkit;
        return yield* toolkit
          .handle(ExternalMcpCallName, {
            serverId,
            version: 4,
            tool,
            requestId: "toolkit-uncontained",
            argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.project }),
          })
          .pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.map((results) => results.at(-1)?.result),
            Effect.provideService(McpInvocationContext.McpInvocationContext, invocationScope),
          );
      }).pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(layerExternalMcpHandlers).pipe(
            Layer.provideMerge(toolkitDeps),
          ),
        ),
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ EXODUS_CODEGRAPH_BINARY: fixture.binary }),
        ),
      );

      assert.include(JSON.stringify(reply), "orchestration_error");
      assert.equal(fixture.launches().length, launchesBeforeToolkit);
      assert.deepEqual(fixture.calls(), []);
      const [afterToolkit] = (yield* registry.list()).servers;
      assert.equal(afterToolkit?.state, "unavailable");
      assert.deepEqual(afterToolkit?.grants, []);
    }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
);

describe.runIf(HostProcess.Platform.defaultValue() === "linux")(
  "Linux managed launch bootstrap through ExternalMcp handlers",
  () => {
    it.live(
      "runs the real Linux bootstrap and blocks the CodeGraph payload when membership confirmation fails",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const fixture = yield* makeCodeGraphFixture();
          yield* seedProjectAndRun(fixture.project);
          const cgroupDir = yield* fs.makeTempDirectoryScoped({
            prefix: "exodus-codegraph-cgroup-",
          });
          const membership = path.join(cgroupDir, "cgroup.procs");
          const { broker, requests } = yield* makeLaunchBroker({
            launch: () =>
              Effect.succeed({ status: 200, directory: cgroupDir, reason: "launching" }),
            confirm: (request) =>
              Effect.gen(function* () {
                const recordedPid = yield* fs.readFileString(membership);
                assert.equal(Number(recordedPid), request.pid);
                assert.deepEqual(fixture.launches(), []);
                return { status: 409, reason: "membership_unverified" };
              }).pipe(Effect.orDie),
          });
          const registry = yield* makeExternalMcpRegistry();
          const handlers = yield* makeExternalMcpHandlers().pipe(
            Effect.provideService(ExternalMcpRegistry, registry),
            Effect.provideService(PhysicalResourceAdmission, broker),
          );

          yield* handlers[EXODUS_EXTERNAL_MCP_METHODS.change](
            req(0, { kind: "configureCodeGraph", name: "CodeGraph", projectId }),
          );
          yield* handlers[EXODUS_EXTERNAL_MCP_METHODS.change](req(1, { kind: "check" })).pipe(
            Effect.provideService(
              ConfigProvider.ConfigProvider,
              ConfigProvider.fromUnknown({ EXODUS_CODEGRAPH_BINARY: fixture.binary }),
            ),
          );

          const [deniedServer] = (yield* handlers[EXODUS_EXTERNAL_MCP_METHODS.list]()).servers;
          assert.equal(deniedServer?.state, "unavailable");
          assert.deepEqual(fixture.launches(), []);
          assert.deepEqual(
            requests.map(({ action }) => action),
            ["reserve", "launch", "confirm", "finish"],
          );
          assert.equal(requests[0]?.runId, `external-mcp:check:${serverId}`);
        }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
    );

    // Real bwrap launch requires /usr/bin/bwrap on the Linux host.
    it.live.skipIf(!NodeFS.existsSync("/usr/bin/bwrap"))(
      "runs the real Linux bwrap bootstrap through WS handlers and discovers the stdio tool",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const fixture = yield* makeCodeGraphFixture();
          yield* seedProjectAndRun(fixture.project);
          const cgroupDir = yield* fs.makeTempDirectoryScoped({
            prefix: "exodus-codegraph-cgroup-",
          });
          const membership = path.join(cgroupDir, "cgroup.procs");
          const { broker, requests } = yield* makeLaunchBroker({
            launch: () =>
              Effect.succeed({ status: 200, directory: cgroupDir, reason: "launching" }),
            confirm: (request) =>
              Effect.gen(function* () {
                const recordedPid = yield* fs.readFileString(membership);
                assert.equal(Number(recordedPid), request.pid);
                assert.deepEqual(fixture.launches(), []);
                return { status: 200, reason: "running" };
              }).pipe(Effect.orDie),
          });
          const registry = yield* makeExternalMcpRegistry();
          const handlers = yield* makeExternalMcpHandlers().pipe(
            Effect.provideService(ExternalMcpRegistry, registry),
            Effect.provideService(PhysicalResourceAdmission, broker),
          );

          yield* handlers[EXODUS_EXTERNAL_MCP_METHODS.change](
            req(0, { kind: "configureCodeGraph", name: "CodeGraph", projectId }),
          );
          yield* handlers[EXODUS_EXTERNAL_MCP_METHODS.change](req(1, { kind: "check" })).pipe(
            Effect.provideService(
              ConfigProvider.ConfigProvider,
              ConfigProvider.fromUnknown({ EXODUS_CODEGRAPH_BINARY: fixture.binary }),
            ),
          );

          const [server] = (yield* handlers[EXODUS_EXTERNAL_MCP_METHODS.list]()).servers;
          assert.equal(server?.state, "available");
          assert.deepEqual(server?.tools, [tool]);
          assert.equal(fixture.launches().length, 1);
          assert.isFalse(NodeFS.existsSync(fixture.launches()[0]!.home!));
          assert.deepEqual(
            requests.map(({ action }) => action),
            ["reserve", "launch", "confirm", "finish"],
          );
        }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
    );
  },
);
