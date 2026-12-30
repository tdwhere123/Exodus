// @effect-diagnostics nodeBuiltinImport:off -- verify real child exit, temp home removal, and optional bwrap availability.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { RequestId } from "@exodus/contracts/protocol/identity";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { CodeGraphManagedLaunchPort } from "../../../src/access/external-mcp/codeGraph.ts";
import { makeExternalMcpRegistry } from "../../../src/access/external-mcp/registry.ts";
import {
  PhysicalResourceAdmission,
  layer as physicalResourceAdmissionLayer,
} from "../../../src/host/admission/resourceAdmission.ts";
import { HostResources } from "../../../src/host/perception/telemetry/HostResources.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { makeLaunchBroker } from "../../host/admission/resourceAdmission.testkit.ts";
import { makeBookMcpFixture } from "../../testkit/access/externalMcp.testkit.ts";
import {
  at,
  bindingId,
  botId,
  botScope,
  isProcessAlive,
  makeCodeGraphFixture,
  makeCodeGraphHarness,
  makeDirectTestLaunchPort,
  makeLeasedLaunchPort,
  makePreparedLaunchPort,
  projectId,
  req,
  runId,
  seedCodeGraphProject,
  serverId,
  tool,
} from "./codeGraph.testkit.ts";

const testLayer = Layer.merge(Sqlite.layerMemory, NodeServices.layer);

it.live(
  "refuses CodeGraph stdio when CodeGraphManagedLaunchPort is absent while leaving HTTP external MCP unaffected",
  () =>
    Effect.gen(function* () {
      const fixture = yield* makeCodeGraphFixture();
      yield* seedCodeGraphProject(fixture.project);
      const books = makeBookMcpFixture();
      const noPortRegistry = yield* makeExternalMcpRegistry(books.io);

      // Discovery on CodeGraph fails closed without spawning when no managed launch port is wired.
      yield* noPortRegistry.change(
        req(0, { kind: "configureCodeGraph", name: "CodeGraph", projectId }),
      );
      yield* fixture.provideBinary(noPortRegistry.change(req(1, { kind: "check" })));
      assert.equal((yield* noPortRegistry.list()).servers[0]?.state, "unavailable");
      assert.deepEqual(fixture.launches(), []);

      // Seed an active CodeGraph grant via a ported registry; the no-port registry still refuses use.
      const portedRegistry = yield* makeExternalMcpRegistry(books.io).pipe(
        Effect.provideService(CodeGraphManagedLaunchPort, makeDirectTestLaunchPort()),
      );
      yield* fixture.provideBinary(portedRegistry.change(req(2, { kind: "check" })));
      yield* portedRegistry.change(req(3, { kind: "grant", botId, tools: [tool] }));
      const launchesAfterSeed = fixture.launches().length;
      assert.equal(
        yield* fixture
          .provideBinary(
            noPortRegistry.bot.use(
              botScope,
              { serverId, version: 4, tool },
              {
                requestId: "missing-port-call",
                argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.project }),
              },
            ),
          )
          .pipe(Effect.flip),
        "unavailable",
      );
      assert.equal(fixture.launches().length, launchesAfterSeed);
      assert.deepEqual(fixture.calls(), []);

      // HTTP external MCP on the same no-port registry stays unaffected.
      yield* noPortRegistry.change({
        serverId: "books",
        requestId: RequestId.make("books-config"),
        expectedVersion: 0,
        change: {
          kind: "configure",
          name: "Books",
          endpoint: "https://books.example/mcp",
          credential: null,
        },
      });
      yield* noPortRegistry.change({
        serverId: "books",
        requestId: RequestId.make("books-check"),
        expectedVersion: 1,
        change: { kind: "check" },
      });
      yield* noPortRegistry.change({
        serverId: "books",
        requestId: RequestId.make("books-grant"),
        expectedVersion: 2,
        change: { kind: "grant", botId, tools: ["find"] },
      });
      const httpReply = yield* noPortRegistry.bot.use(
        botScope,
        { serverId: "books", version: 3, tool: "find" },
        { requestId: "books-call", argumentsJson: '{"query":"Penguin"}' },
      );
      assert.equal(httpReply.isError, false);
      assert.equal(books.calls, 1);
    }).pipe(Effect.provide(testLayer)),
);

it.live(
  "refuses container isolatedExec launches without spawning host CodeGraph and cleans up the lease",
  () =>
    Effect.gen(function* () {
      const { fixture, requests, registry } = yield* makeCodeGraphHarness({
        grant: false,
        isolatedExec: { command: "docker", args: ["exec", "-i", "ctr-1"] },
      });

      yield* registry.change(req(0, { kind: "configureCodeGraph", name: "CodeGraph", projectId }));
      yield* fixture.provideBinary(registry.change(req(1, { kind: "check" })));
      assert.equal((yield* registry.list()).servers[0]?.state, "unavailable");
      assert.deepEqual(fixture.launches(), []);
      assert.deepEqual(
        requests.map(({ action }) => action),
        ["reserve", "launch", "finish"],
      );

      // Even with an existing grant, bot.use rejects isolatedExec and finishes the lease without spawning.
      const portedRegistry = yield* makeExternalMcpRegistry().pipe(
        Effect.provideService(CodeGraphManagedLaunchPort, makeDirectTestLaunchPort()),
      );
      yield* fixture.provideBinary(portedRegistry.change(req(2, { kind: "check" })));
      yield* portedRegistry.change(req(3, { kind: "grant", botId, tools: [tool] }));
      const launchesBeforeUse = fixture.launches().length;
      assert.equal(
        yield* fixture
          .provideBinary(
            registry.bot.use(
              botScope,
              { serverId, version: 4, tool },
              {
                requestId: "isolated-exec-call",
                argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.project }),
              },
            ),
          )
          .pipe(Effect.flip),
        "unavailable",
      );
      assert.equal(fixture.launches().length, launchesBeforeUse);
      assert.deepEqual(fixture.calls(), []);
      assert.deepEqual(
        requests.slice(-3).map(({ action }) => action),
        ["reserve", "launch", "finish"],
      );
    }).pipe(Effect.provide(testLayer)),
);

it.live(
  "discovers, invokes at most once, attributes runId, and cleans up child processes and temp homes",
  () =>
    Effect.gen(function* () {
      const { fixture, requests, registry } = yield* makeCodeGraphHarness();
      const target = { serverId, version: 3, tool };

      assert.deepEqual(yield* registry.bot.tools(botScope), {
        tools: [{ ...target, service: "CodeGraph" }],
        truncated: false,
      });
      const schema = yield* fixture.provideBinary(registry.bot.use(botScope, target));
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
      const result = yield* fixture.provideBinary(registry.bot.use(botScope, target, callInput));
      assert.equal(result.isError, false);
      assert.deepEqual(JSON.parse(result.untrustedData), {
        text: [`matched:starLight@${fixture.project}`],
        omittedNonText: 1,
        structuredContent: null,
      });
      assert.equal(
        yield* fixture
          .provideBinary(registry.bot.use(botScope, target, callInput))
          .pipe(Effect.flip),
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
        assert.isFalse(NodeFS.existsSync(launch.home!));
        assert.isFalse(isProcessAlive(launch.pid));
      }
      assert.equal(fixture.calls().length, 1);
      assert.equal(requests[0]?.runId, `external-mcp:check:${serverId}`);
      assert.equal(requests[4]?.runId, runId);
      assert.equal(requests[8]?.runId, runId);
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
    }).pipe(Effect.provide(testLayer)),
);

it.live(
  "refuses invalid paths, revoked project grants, cwd drift, unindexed roots, and signature drift",
  () =>
    Effect.gen(function* () {
      const { fixture, requests, registry } = yield* makeCodeGraphHarness();
      const sql = yield* SqlClient.SqlClient;
      const target = { serverId, version: 3, tool };
      const launchesAfterCheck = fixture.launches().length;
      const requestsAfterCheck = requests.length;

      assert.equal(
        yield* fixture
          .provideBinary(
            registry.bot.use(botScope, target, {
              requestId: "outside-path",
              argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.outside }),
            }),
          )
          .pipe(Effect.flip),
        "invalid_request",
      );

      yield* sql`INSERT INTO exodus_bot_project_grants (
          bot_id, project_id, status, access, revision, created_at, updated_at
        ) VALUES (${botId}, ${projectId}, 'revoked', 'read', 2, ${at}, ${at})`;
      assert.equal(
        yield* fixture
          .provideBinary(
            registry.bot.use(botScope, target, {
              requestId: "revoked-project",
              argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.project }),
            }),
          )
          .pipe(Effect.flip),
        "not_granted",
      );
      yield* sql`DELETE FROM exodus_bot_project_grants WHERE bot_id = ${botId} AND project_id = ${projectId}`;

      yield* sql`UPDATE exodus_execution_bindings SET cwd = ${fixture.outside} WHERE binding_id = ${bindingId}`;
      assert.equal(
        yield* fixture
          .provideBinary(
            registry.bot.use(botScope, target, {
              requestId: "cwd-drift",
              argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.project }),
            }),
          )
          .pipe(Effect.flip),
        "not_granted",
      );
      yield* sql`UPDATE exodus_execution_bindings SET cwd = ${fixture.project} WHERE binding_id = ${bindingId}`;

      assert.equal(fixture.launches().length, launchesAfterCheck);
      assert.equal(requests.length, requestsAfterCheck);

      yield* fixture.setControl({ toolDescription: "Changed contract" });
      assert.equal(
        yield* fixture
          .provideBinary(
            registry.bot.use(botScope, target, {
              requestId: "drifted-signature",
              argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.project }),
            }),
          )
          .pipe(Effect.flip),
        "unavailable",
      );
      assert.deepEqual(fixture.calls(), []);
      assert.deepEqual((yield* registry.list()).servers[0]?.grants, []);

      const requestsBeforeUnindexed = requests.length;
      const launchesBeforeUnindexed = fixture.launches().length;
      yield* Effect.promise(() =>
        NodeFSP.rm(`${fixture.project}/.codegraph`, { recursive: true, force: true }),
      );
      yield* fixture.provideBinary(registry.change(req(4, { kind: "check" })));
      assert.equal((yield* registry.list()).servers[0]?.state, "unavailable");
      assert.equal(requests.length, requestsBeforeUnindexed);
      assert.equal(fixture.launches().length, launchesBeforeUnindexed);
    }).pipe(Effect.provide(testLayer)),
);

it.live(
  "stops a revoked call during confirmation without claiming dispatch and fails promptly on early exit",
  () =>
    Effect.gen(function* () {
      const confirmEntered = yield* Deferred.make<void>();
      const confirmRelease = yield* Deferred.make<void>();
      let holdConfirm = false;
      const { fixture, broker, requests, registry } = yield* makeCodeGraphHarness({
        onConfirm: () =>
          holdConfirm
            ? Deferred.succeed(confirmEntered, undefined).pipe(
                Effect.andThen(Deferred.await(confirmRelease)),
              )
            : Effect.void,
      });

      holdConfirm = true;
      const pending = yield* fixture
        .provideBinary(
          registry.bot.use(
            botScope,
            { serverId, version: 3, tool },
            {
              requestId: "revoked-midflight",
              argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.project }),
            },
          ),
        )
        .pipe(Effect.result, Effect.forkChild);
      yield* Deferred.await(confirmEntered);
      yield* registry.change(req(3, { kind: "grant", botId, tools: [] }));
      yield* Deferred.succeed(confirmRelease, undefined);
      const outcome = yield* Fiber.join(pending);
      assert.equal(outcome._tag, "Failure");
      if (outcome._tag === "Failure") assert.equal(outcome.failure, "not_granted");
      assert.deepEqual(fixture.calls(), []);
      const revokedLaunch = fixture.launches().at(-1)!;
      assert.isFalse(isProcessAlive(revokedLaunch.pid));
      assert.isFalse(NodeFS.existsSync(revokedLaunch.home!));
      assert.equal(requests.at(-1)?.action, "finish");

      yield* fixture.setControl({ mode: "exitEarly" });
      const blockedRegistry = yield* makeExternalMcpRegistry().pipe(
        Effect.provideService(
          CodeGraphManagedLaunchPort,
          makeLeasedLaunchPort(broker, { onConfirm: () => Effect.never }),
        ),
      );
      yield* fixture.provideBinary(blockedRegistry.change(req(4, { kind: "check" })));
      assert.equal((yield* blockedRegistry.list()).servers[0]?.state, "unavailable");
      assert.equal(requests.at(-1)?.action, "finish");
    }).pipe(Effect.provide(testLayer)),
);

it.live(
  "refuses success on cleanup_unknown without replaying the claimed call, and kills hanging calls on cancel",
  () =>
    Effect.gen(function* () {
      let failFinish = false;
      const { fixture, requests, registry } = yield* makeCodeGraphHarness({
        finish: () =>
          Effect.succeed(
            failFinish
              ? { status: 409, reason: "cleanup_unknown" }
              : { status: 200, reason: "terminal" },
          ),
      });

      failFinish = true;
      const claimedCall = {
        requestId: "claimed-before-drain",
        argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.project }),
      };
      assert.equal(
        yield* fixture
          .provideBinary(registry.bot.use(botScope, { serverId, version: 3, tool }, claimedCall))
          .pipe(Effect.flip),
        "unavailable",
      );
      assert.equal((yield* registry.list()).servers[0]?.state, "unavailable");
      assert.equal(fixture.calls().length, 1);

      failFinish = false;
      yield* fixture.provideBinary(registry.change(req(4, { kind: "check" })));
      yield* registry.change(req(5, { kind: "grant", botId, tools: [tool] }));
      assert.equal(
        yield* fixture
          .provideBinary(registry.bot.use(botScope, { serverId, version: 6, tool }, claimedCall))
          .pipe(Effect.flip),
        "already_requested",
      );
      assert.equal(fixture.calls().length, 1);

      yield* fixture.setControl({ mode: "hold" });
      const hanging = yield* fixture
        .provideBinary(
          registry.bot.use(
            botScope,
            { serverId, version: 6, tool },
            {
              requestId: "cancel-hanging",
              argumentsJson: JSON.stringify({ query: "hang", projectPath: fixture.project }),
            },
          ),
        )
        .pipe(Effect.forkChild);
      const { pid } = yield* fixture.awaitHoldReady;
      assert.isTrue(isProcessAlive(pid));
      yield* Fiber.interrupt(hanging);
      assert.isFalse(isProcessAlive(pid));
      assert.isFalse(NodeFS.existsSync(fixture.launches().at(-1)!.home!));
      assert.equal(requests.at(-1)?.action, "finish");
    }).pipe(Effect.provide(testLayer)),
);

it.live.each(["win32", "darwin"] as const)(
  "refuses uncontained CodeGraph discovery and invocation on %s through PhysicalResourceAdmission",
  (platform) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixture = yield* makeCodeGraphFixture();
      yield* seedCodeGraphProject(fixture.project);
      const admission = yield* PhysicalResourceAdmission.pipe(
        Effect.provide(
          physicalResourceAdmissionLayer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(HostProcess.Platform, platform),
                Layer.mock(HostResources)({}),
                NodeServices.layer,
              ),
            ),
          ),
        ),
      );
      const registry = yield* makeExternalMcpRegistry().pipe(
        Effect.provideService(
          CodeGraphManagedLaunchPort,
          makePreparedLaunchPort(admission, fs, path),
        ),
      );

      yield* registry.change(req(0, { kind: "configureCodeGraph", name: "CodeGraph", projectId }));
      yield* fixture.provideBinary(registry.change(req(1, { kind: "check" })));
      assert.equal((yield* registry.list()).servers[0]?.state, "unavailable");
      assert.deepEqual(fixture.launches(), []);

      // Seed an available grant via a test port, then verify the admission-backed registry refuses use.
      const seedRegistry = yield* makeExternalMcpRegistry().pipe(
        Effect.provideService(CodeGraphManagedLaunchPort, makeDirectTestLaunchPort()),
      );
      yield* fixture.provideBinary(seedRegistry.change(req(2, { kind: "check" })));
      yield* seedRegistry.change(req(3, { kind: "grant", botId, tools: [tool] }));
      const launchesBeforeUse = fixture.launches().length;
      assert.equal(
        yield* fixture
          .provideBinary(
            registry.bot.use(
              botScope,
              { serverId, version: 4, tool },
              {
                requestId: "uncontained-call",
                argumentsJson: JSON.stringify({ query: "starLight", projectPath: fixture.project }),
              },
            ),
          )
          .pipe(Effect.flip),
        "unavailable",
      );
      assert.equal(fixture.launches().length, launchesBeforeUse);
      assert.deepEqual(fixture.calls(), []);
      assert.equal((yield* registry.list()).servers[0]?.state, "unavailable");
    }).pipe(Effect.provide(testLayer)),
);

describe.runIf(HostProcess.Platform.defaultValue() === "linux")(
  "Linux managed launch bootstrap for CodeGraph",
  () => {
    const runBootstrapCheck = Effect.fn("CodeGraphTest.runBootstrapCheck")(function* (
      allow: boolean,
    ) {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixture = yield* makeCodeGraphFixture();
      yield* seedCodeGraphProject(fixture.project);
      const cgroupDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-codegraph-cgroup-" });
      const membership = path.join(cgroupDir, "cgroup.procs");
      const { broker, requests } = yield* makeLaunchBroker({
        launch: () => Effect.succeed({ status: 200, directory: cgroupDir, reason: "launching" }),
        confirm: (request) =>
          Effect.gen(function* () {
            const recordedPid = yield* fs.readFileString(membership);
            assert.equal(Number(recordedPid), request.pid);
            assert.deepEqual(fixture.launches(), []);
            return allow
              ? { status: 200, reason: "running" }
              : { status: 409, reason: "membership_unverified" };
          }).pipe(Effect.orDie),
      });
      const registry = yield* makeExternalMcpRegistry().pipe(
        Effect.provideService(CodeGraphManagedLaunchPort, makePreparedLaunchPort(broker, fs, path)),
      );
      yield* registry.change(req(0, { kind: "configureCodeGraph", name: "CodeGraph", projectId }));
      yield* fixture.provideBinary(registry.change(req(1, { kind: "check" })));
      const [server] = (yield* registry.list()).servers;
      assert.deepEqual(
        requests.map(({ action }) => action),
        ["reserve", "launch", "confirm", "finish"],
      );
      assert.equal(requests[0]?.runId, `external-mcp:check:${serverId}`);
      return { fixture, server };
    });

    it.live("blocks the CodeGraph payload when Linux bootstrap membership confirmation fails", () =>
      Effect.gen(function* () {
        const { fixture, server } = yield* runBootstrapCheck(false);
        assert.equal(server?.state, "unavailable");
        assert.deepEqual(fixture.launches(), []);
      }).pipe(Effect.provide(testLayer)),
    );

    // Real bwrap launch requires /usr/bin/bwrap on the Linux host.
    it.live.skipIf(!NodeFS.existsSync("/usr/bin/bwrap"))(
      "discovers the stdio tool through the real Linux bwrap bootstrap",
      () =>
        Effect.gen(function* () {
          const { fixture, server } = yield* runBootstrapCheck(true);
          assert.equal(server?.state, "available");
          assert.deepEqual(server?.tools, [tool]);
          assert.equal(fixture.launches().length, 1);
          assert.isFalse(NodeFS.existsSync(fixture.launches()[0]!.home!));
        }).pipe(Effect.provide(testLayer)),
    );
  },
);
