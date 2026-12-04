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

import { PiOAuthFlowError, runPiModelRuntimeOAuth } from "../../../src/server/auth/oauthFlow.ts";
import { PiDriver } from "../../../src/server/driver.ts";
import { resolvePiLaunchCommand } from "../../../src/server/protocol/transportGuard.ts";

const decodeUnknownJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const ambientPath = HostProcess.Environment.defaultValue().PATH;

const liveIntegrationLayer = Layer.mergeAll(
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
  it.live("persists API key & custom endpoint in isolated agentDir across PiDriver restarts", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "pi-auth-live-" });
        const isolatedHome = path.join(root, "home");
        const agentDir = path.join(root, "pi-agent");
        const sessionDir = path.join(root, "pi-sessions");
        const probeCwd = path.join(root, "probe");
        yield* fs.makeDirectory(isolatedHome, { recursive: true });
        yield* fs.makeDirectory(probeCwd, { recursive: true });

        const server = yield* startLoopbackOpenAiServer();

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

        const firstInstance = yield* runWithHostEnv(createInstance("first"));
        assert.isDefined(firstInstance.auth);
        yield* firstInstance.snapshot.refresh;
        const initialSnapshot = yield* firstInstance.snapshot.getSnapshot;
        assert.deepStrictEqual(initialSnapshot.setup, {
          canAuthenticate: true,
          canInstall: false,
        });
        assert.strictEqual(initialSnapshot.auth.status, "unauthenticated");
        assert.isUndefined(initialSnapshot.auth.canLogout);

        const preAuthCheck = yield* runWithHostEnv(
          runPiAuthCheckCli(agentDir, isolatedHome, "openai"),
        );
        const preAuthJson = decodeUnknownJson(preAuthCheck.stdout) as { reason?: string };
        assert.strictEqual(preAuthJson.reason, "credentials_not_configured");

        // Save an OpenAI API key via ProviderAuthController -> verify real `pi` CLI & snapshot pick it up.
        const openaiFlow = yield* firstInstance.auth!.start(
          "owner-live",
          Effect.void,
          "api-key:openai",
        );
        assert.strictEqual(openaiFlow.phase, "waiting");
        assert.strictEqual(openaiFlow.interaction?.type, "credentials");

        const openaiDone = yield* firstInstance.auth!.respond!("owner-live", {
          instanceId: ProviderInstanceId.make("pi-live-first"),
          flowId: openaiFlow.flowId!,
          interactionId: openaiFlow.interaction!.id,
          response: { type: "credentials", values: { apiKey: "sk-live-isolated-test-key" } },
        });
        assert.strictEqual(openaiDone.phase, "succeeded");
        assert.isNull(openaiDone.flowId);

        const afterKeySnapshot = yield* firstInstance.snapshot.getSnapshot;
        assert.strictEqual(afterKeySnapshot.auth.status, "authenticated");
        assert.isTrue(afterKeySnapshot.auth.canLogout);
        assert.isTrue(afterKeySnapshot.models.some((model) => model.subProvider === "openai"));

        const postKeyCheck = yield* runWithHostEnv(
          runPiAuthCheckCli(agentDir, isolatedHome, "openai"),
        );
        assert.strictEqual(postKeyCheck.code, 0);
        const postKeyJson = decodeUnknownJson(postKeyCheck.stdout) as {
          status?: string;
          authType?: string;
        };
        assert.strictEqual(postKeyJson.status, "ready");
        assert.strictEqual(postKeyJson.authType, "api_key");

        // Configure custom OpenAI-compatible endpoint pointing to our local loopback server.
        const customFlow = yield* firstInstance.auth!.start(
          "owner-live",
          Effect.void,
          "custom-endpoint",
        );
        const customDone = yield* firstInstance.auth!.respond!("owner-live", {
          instanceId: ProviderInstanceId.make("pi-live-first"),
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

        const afterCustomSnapshot = yield* firstInstance.snapshot.getSnapshot;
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

        // Recreate PiDriver instance (simulating server restart) against the same isolated agentDir.
        const restartedInstance = yield* runWithHostEnv(createInstance("second"));
        yield* restartedInstance.snapshot.refresh;
        const restartedSnapshot = yield* restartedInstance.snapshot.getSnapshot;
        assert.strictEqual(restartedSnapshot.auth.status, "authenticated");
        assert.strictEqual(restartedSnapshot.auth.endpoint, server.origin);
        assert.isTrue(
          restartedSnapshot.models.some((model) => model.slug === "local-loopback/mock-chat"),
        );

        // Remove custom endpoint and verify OpenAI remains, then log out completely.
        yield* restartedInstance.auth!.removeMethod!("custom-endpoint:local-loopback");
        const afterRemoveSnapshot = yield* restartedInstance.snapshot.getSnapshot;
        assert.isFalse(
          afterRemoveSnapshot.models.some((model) => model.slug === "local-loopback/mock-chat"),
        );
        assert.strictEqual(afterRemoveSnapshot.auth.status, "authenticated");

        yield* restartedInstance.auth!.logout(Effect.void);
        const loggedOutSnapshot = yield* restartedInstance.snapshot.getSnapshot;
        assert.strictEqual(loggedOutSnapshot.auth.status, "unauthenticated");
        assert.isUndefined(loggedOutSnapshot.auth.canLogout);

        const afterLogoutCheck = yield* runWithHostEnv(
          runPiAuthCheckCli(agentDir, isolatedHome, "openai"),
        );
        const afterLogoutJson = decodeUnknownJson(afterLogoutCheck.stdout) as { reason?: string };
        assert.strictEqual(afterLogoutJson.reason, "credentials_not_configured");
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
