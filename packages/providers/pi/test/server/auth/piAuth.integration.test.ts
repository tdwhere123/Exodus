// @effect-diagnostics nodeBuiltinImport:off - loopback OpenAI-compatible mock endpoint for isolated auth testing.
import * as NodeHttp from "node:http";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host";
import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as ProviderLatestVersions from "@exodus/provider-core/server/ProviderLatestVersions";
import * as TestProviderHost from "@exodus/provider-testing/TestProviderHost";
import * as HostProcess from "@exodus/shared/HostProcess";
import { resolveSpawnCommand } from "@exodus/shared/shell";
import { spawnAndCollect } from "@exodus/shared/spawnAndCollect";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcess from "effect/process/ChildProcess";

import { savePiApiKey, upsertPiCustomEndpoint } from "../../../src/server/auth/authStorage.ts";
import { PiOAuthFlowError, runPiModelRuntimeOAuth } from "../../../src/server/auth/oauthFlow.ts";
import { PiDriver } from "../../../src/server/driver.ts";
import { runtimePortsLayer } from "../runtimePorts.testkit.ts";
import { resolvePiLaunchCommand } from "../../../src/server/protocol/transportGuard.ts";

const decodeUnknownJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const ambientPath = HostProcess.Environment.defaultValue().PATH;

const liveIntegrationLayer = Layer.mergeAll(
  runtimePortsLayer,
  TestProviderHost.layer({
    settings: { ...DEFAULT_SERVER_SETTINGS, enableProviderUpdateChecks: false },
    runBackgroundWork: false,
  }),
  IdAllocator.layer,
  McpProviderSessions.layer,
  ProviderLatestVersions.layer,
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("Unexpected HTTP call")),
  ),
).pipe(Layer.provideMerge(NodeServices.layer));

const startLoopbackOpenAiServer = Effect.fn("piAuth.integration.loopbackServer")(function* () {
  return yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        new Promise<{ readonly origin: string; readonly close: () => Promise<void> }>(
          (resolve, reject) => {
            const server = NodeHttp.createServer((req, res) => {
              if (req.url?.startsWith("/v1/models")) {
                res.writeHead(200, { "content-type": "application/json" });
                res.end(
                  JSON.stringify({
                    object: "list",
                    data: [{ id: "mock-chat", object: "model" }],
                  }),
                );
                return;
              }
              res.writeHead(404, { "content-type": "application/json" });
              res.end(JSON.stringify({ error: { message: "Not found" } }));
            });
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
              const addr = server.address();
              if (!addr || typeof addr === "string") {
                reject(new Error("Loopback server address missing"));
                return;
              }
              resolve({
                origin: `http://127.0.0.1:${addr.port}`,
                close: () =>
                  new Promise<void>((done) => {
                    server.closeAllConnections?.();
                    server.close(() => done());
                  }),
              });
            });
          },
        ),
      catch: (cause) =>
        new PiOAuthFlowError({
          detail: cause instanceof Error ? cause.message : String(cause),
          cancelled: false,
        }),
    }).pipe(Effect.orDie),
    ({ close }) => Effect.promise(close).pipe(Effect.ignore),
  );
});

const runPiAuthCheckCli = Effect.fn("piAuth.integration.runPiAuthCheckCli")(function* (
  agentDir: string,
  isolatedHome: string,
  providerId: string,
) {
  const path = yield* Path.Path;
  const launch = yield* resolvePiLaunchCommand("pi", {
    args: ["auth", "check", "--provider", providerId, "--json", "--no-refresh"],
    env: {
      ...(ambientPath === undefined ? {} : { PATH: ambientPath }),
      HOME: isolatedHome,
      XDG_CONFIG_HOME: path.join(isolatedHome, ".config"),
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: path.join(agentDir, "sessions"),
      MISE_OFFLINE: "1",
    },
  });
  const spawnCommand = yield* resolveSpawnCommand(launch.command, launch.args, { env: launch.env });
  const result = yield* spawnAndCollect(
    launch.command,
    ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      env: launch.env,
      extendEnv: false,
      shell: spawnCommand.shell,
    }),
  );
  return {
    code: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
  };
});

describe("Pi provider auth & custom endpoints real boundary", () => {
  it.live("persists OpenAI API key in isolated agentDir across PiDriver restarts", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "pi-auth-persist-" });
        const isolatedHome = path.join(root, "home");
        const agentDir = path.join(root, "pi-agent");
        const sessionDir = path.join(root, "pi-sessions");
        yield* fs.makeDirectory(isolatedHome, { recursive: true });

        const isolatedEnv = [
          { name: "PI_CODING_AGENT_DIR", value: agentDir, sensitive: false },
          { name: "PI_CODING_AGENT_SESSION_DIR", value: sessionDir, sensitive: false },
        ] as const;

        const createInstance = Effect.fn("piAuth.integration.createInstance")(function* (
          idSuffix: string,
        ) {
          return yield* PiDriver.create({
            instanceId: ProviderInstanceId.make(`pi-live-${idSuffix}`),
            displayName: "Pi Live",
            accentColor: undefined,
            environment: [...isolatedEnv],
            enabled: true,
            config: PiDriver.defaultConfig(),
          });
        });

        const hostEnv: NodeJS.ProcessEnv = {
          ...(ambientPath === undefined ? {} : { PATH: ambientPath }),
          HOME: isolatedHome,
          XDG_CONFIG_HOME: path.join(isolatedHome, ".config"),
        };
        const runWithHostEnv = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          effect.pipe(
            Effect.provideService(HostProcess.Environment, hostEnv),
            Effect.provideService(HostProcess.Platform, HostProcess.Platform.defaultValue()),
          );

        yield* runWithHostEnv(savePiApiKey(agentDir, "openai", "sk-live-isolated-test-key"));

        const restartedInstance = yield* runWithHostEnv(createInstance("second"));
        yield* restartedInstance.snapshot.refresh;
        const restartedSnapshot = yield* restartedInstance.snapshot.getSnapshot;
        assert.strictEqual(restartedSnapshot.auth.status, "authenticated");
        assert.isTrue(restartedSnapshot.auth.canLogout);
        assert.isTrue(restartedSnapshot.models.some((model) => model.subProvider === "openai"));
      }).pipe(Effect.provide(liveIntegrationLayer)),
    ),
  );

  it.live("configures and removes a custom OpenAI-compatible loopback endpoint", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "pi-auth-custom-" });
        const isolatedHome = path.join(root, "home");
        const agentDir = path.join(root, "pi-agent");
        const sessionDir = path.join(root, "pi-sessions");
        yield* fs.makeDirectory(isolatedHome, { recursive: true });

        const server = yield* startLoopbackOpenAiServer();
        const hostEnv: NodeJS.ProcessEnv = {
          ...(ambientPath === undefined ? {} : { PATH: ambientPath }),
          HOME: isolatedHome,
          XDG_CONFIG_HOME: path.join(isolatedHome, ".config"),
        };
        const runWithHostEnv = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          effect.pipe(
            Effect.provideService(HostProcess.Environment, hostEnv),
            Effect.provideService(HostProcess.Platform, HostProcess.Platform.defaultValue()),
          );

        const instance = yield* runWithHostEnv(
          PiDriver.create({
            instanceId: ProviderInstanceId.make("pi-live-custom"),
            displayName: "Pi Live",
            accentColor: undefined,
            environment: [
              { name: "PI_CODING_AGENT_DIR", value: agentDir, sensitive: false },
              { name: "PI_CODING_AGENT_SESSION_DIR", value: sessionDir, sensitive: false },
            ],
            enabled: true,
            config: PiDriver.defaultConfig(),
          }),
        );

        const customFlow = yield* instance.auth!.start(
          "owner-live",
          Effect.void,
          "custom-endpoint",
        );
        const customDone = yield* instance.auth!.respond!("owner-live", {
          instanceId: ProviderInstanceId.make("pi-live-custom"),
          flowId: customFlow.flowId!,
          interactionId: customFlow.interaction!.id,
          response: {
            type: "credentials",
            values: {
              providerId: "local-loopback",
              baseUrl: `${server.origin}/v1`,
              apiKey: "",
              modelId: "mock-chat",
              modelName: "Mock Chat",
            },
          },
        });
        assert.strictEqual(customDone.phase, "succeeded");

        const afterCustomSnapshot = yield* instance.snapshot.getSnapshot;
        assert.strictEqual(afterCustomSnapshot.auth.endpoint, server.origin);
        assert.isTrue(
          afterCustomSnapshot.models.some(
            (model) =>
              model.slug === "local-loopback/mock-chat" && model.subProvider === "local-loopback",
          ),
        );
        assert.isTrue(
          (afterCustomSnapshot.subProviders ?? []).some(
            (sub) => sub.name === "local-loopback" && sub.unavailableReason === undefined,
          ),
        );
      }).pipe(Effect.provide(liveIntegrationLayer)),
    ),
  );

  it.live("removes a persisted custom OpenAI-compatible endpoint", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "pi-auth-remove-" });
        const isolatedHome = path.join(root, "home");
        const agentDir = path.join(root, "pi-agent");
        const sessionDir = path.join(root, "pi-sessions");
        yield* fs.makeDirectory(isolatedHome, { recursive: true });

        const server = yield* startLoopbackOpenAiServer();
        const runWithHostEnv = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          effect.pipe(
            Effect.provideService(HostProcess.Environment, {
              ...(ambientPath === undefined ? {} : { PATH: ambientPath }),
              HOME: isolatedHome,
              XDG_CONFIG_HOME: path.join(isolatedHome, ".config"),
            }),
            Effect.provideService(HostProcess.Platform, HostProcess.Platform.defaultValue()),
          );

        yield* runWithHostEnv(savePiApiKey(agentDir, "openai", "sk-live-isolated-test-key"));
        yield* runWithHostEnv(
          upsertPiCustomEndpoint(agentDir, {
            providerId: "local-loopback",
            baseUrl: `${server.origin}/v1`,
            model: { id: "mock-chat", name: "Mock Chat" },
          }),
        );
        const instance = yield* runWithHostEnv(
          PiDriver.create({
            instanceId: ProviderInstanceId.make("pi-live-remove"),
            displayName: "Pi Live",
            accentColor: undefined,
            environment: [
              { name: "PI_CODING_AGENT_DIR", value: agentDir, sensitive: false },
              { name: "PI_CODING_AGENT_SESSION_DIR", value: sessionDir, sensitive: false },
            ],
            enabled: true,
            config: PiDriver.defaultConfig(),
          }),
        );

        yield* instance.auth!.removeMethod!("custom-endpoint:local-loopback");
        const afterRemoveSnapshot = yield* instance.snapshot.getSnapshot;
        assert.isFalse(
          afterRemoveSnapshot.models.some((model) => model.slug === "local-loopback/mock-chat"),
        );
        assert.strictEqual(afterRemoveSnapshot.auth.status, "authenticated");
      }).pipe(Effect.provide(liveIntegrationLayer)),
    ),
  );

  it.live("verifies Pi CLI auth check transitions across API key storage", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "pi-auth-cli-" });
        const isolatedHome = path.join(root, "home");
        const agentDir = path.join(root, "pi-agent");
        yield* fs.makeDirectory(isolatedHome, { recursive: true });

        const hostEnv: NodeJS.ProcessEnv = {
          ...(ambientPath === undefined ? {} : { PATH: ambientPath }),
          HOME: isolatedHome,
          XDG_CONFIG_HOME: path.join(isolatedHome, ".config"),
        };
        const runWithHostEnv = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          effect.pipe(
            Effect.provideService(HostProcess.Environment, hostEnv),
            Effect.provideService(HostProcess.Platform, HostProcess.Platform.defaultValue()),
          );

        const preAuthCheck = yield* runWithHostEnv(
          runPiAuthCheckCli(agentDir, isolatedHome, "openai"),
        );
        assert.strictEqual(
          (decodeUnknownJson(preAuthCheck.stdout) as { reason?: string }).reason,
          "credentials_not_configured",
        );

        yield* runWithHostEnv(savePiApiKey(agentDir, "openai", "sk-live-isolated-test-key"));
        const postKeyCheck = yield* runWithHostEnv(
          runPiAuthCheckCli(agentDir, isolatedHome, "openai"),
        );
        assert.strictEqual(postKeyCheck.code, 0);
        assert.strictEqual(
          (decodeUnknownJson(postKeyCheck.stdout) as { status?: string }).status,
          "ready",
        );
      }).pipe(Effect.provide(liveIntegrationLayer)),
    ),
  );

  it.live("logs out and clears credentials from isolated agentDir", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "pi-auth-logout-" });
        const isolatedHome = path.join(root, "home");
        const agentDir = path.join(root, "pi-agent");
        const sessionDir = path.join(root, "pi-sessions");
        yield* fs.makeDirectory(isolatedHome, { recursive: true });

        const runWithHostEnv = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          effect.pipe(
            Effect.provideService(HostProcess.Environment, {
              ...(ambientPath === undefined ? {} : { PATH: ambientPath }),
              HOME: isolatedHome,
              XDG_CONFIG_HOME: path.join(isolatedHome, ".config"),
            }),
            Effect.provideService(HostProcess.Platform, HostProcess.Platform.defaultValue()),
          );

        yield* runWithHostEnv(savePiApiKey(agentDir, "openai", "sk-live-isolated-test-key"));
        const instance = yield* runWithHostEnv(
          PiDriver.create({
            instanceId: ProviderInstanceId.make("pi-live-logout"),
            displayName: "Pi Live",
            accentColor: undefined,
            environment: [
              { name: "PI_CODING_AGENT_DIR", value: agentDir, sensitive: false },
              { name: "PI_CODING_AGENT_SESSION_DIR", value: sessionDir, sensitive: false },
            ],
            enabled: true,
            config: PiDriver.defaultConfig(),
          }),
        );

        yield* instance.auth!.logout(Effect.void);
        const loggedOutSnapshot = yield* instance.snapshot.getSnapshot;
        assert.strictEqual(loggedOutSnapshot.auth.status, "unauthenticated");
        assert.isUndefined(loggedOutSnapshot.auth.canLogout);
      }).pipe(Effect.provide(liveIntegrationLayer)),
    ),
  );

  it.live(
    "runs ModelRuntime OAuth boundary cleanly against isolated agentDir and rejects non-OAuth provider",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "pi-model-runtime-oauth-" });
          const agentDir = path.join(root, "agent");
          const probeCwd = path.join(root, "probe");
          yield* fs.makeDirectory(probeCwd, { recursive: true });

          const error = yield* Effect.flip(
            runPiModelRuntimeOAuth({
              agentDir,
              probeCwd,
              providerId: "deepseek",
              variant: "browser",
              onEvent: () => {},
              onBeforeCommit: Effect.void,
            }),
          );
          assert.include(error.detail, "does not support OAuth sign-in");
          assert.isFalse(error.cancelled);
          assert.isFalse(yield* fs.exists(path.join(agentDir, "auth.json")));
          const dirStat = yield* fs.stat(agentDir);
          if (dirStat.mode !== undefined) {
            assert.strictEqual(dirStat.mode & 0o777, 0o700);
          }
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              Layer.succeed(HostProcess.Platform, HostProcess.Platform.defaultValue()),
            ),
          ),
        ),
      ),
  );
});
