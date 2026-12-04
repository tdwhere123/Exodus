import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host";
import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as ProviderHost from "@exodus/provider-core/server/ProviderHost";
import * as ProviderLatestVersions from "@exodus/provider-core/server/ProviderLatestVersions";
import { PiDriver } from "@exodus/provider-pi/server";
import * as TestProviderHost from "@exodus/provider-testing/TestProviderHost";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import { vi } from "vite-plus/test";

import pins from "../../../../../../pins.json" with { type: "json" };
import * as ModelManifest from "../../../../src/execution/provider/catalog/ModelManifest.ts";
import {
  readProviderStatusCache,
  resolveProviderStatusCachePath,
  writeProviderStatusCache,
} from "../../../../src/execution/provider/catalog/providerStatusCache.ts";
import * as ProviderInstanceRegistry from "../../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import * as ProviderInstanceRegistryMutator from "../../../../src/execution/provider/registry/ProviderInstanceRegistryMutator.ts";
import * as ProviderRegistry from "../../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";

const liveLayer = Layer.mergeAll(
  TestProviderHost.layer({
    settings: { ...DEFAULT_SERVER_SETTINGS, enableProviderUpdateChecks: false },
    runBackgroundWork: false,
  }),
  IdAllocator.layer,
  McpProviderSessions.layer,
  ModelManifest.layerTest,
  ProviderLatestVersions.layer,
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("Unexpected HTTP call")),
  ),
).pipe(Layer.provideMerge(NodeServices.layer));

const decodeXaiCredentialType = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ xai: Schema.optional(Schema.Struct({ type: Schema.String })) }),
  ),
);

it.live("publishes and persists real Pi models when xAI device sign-in commits credentials", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;
    const root = host.paths.baseDir;
    const home = path.join(root, "home");
    const agentDir = path.join(root, "pi-agent");
    yield* fs.makeDirectory(home);
    const serverReady = yield* Deferred.make<void>();
    const confirmDevice = Promise.withResolvers<void>();
    const expires = (yield* Clock.currentTimeMillis) + 3_600_000;
    const createModelRuntime = ModelRuntime.create.bind(ModelRuntime);
    const createSpy = vi.spyOn(ModelRuntime, "create").mockImplementation(async (options) => {
      const runtime = await createModelRuntime(options);
      vi.spyOn(runtime, "login").mockImplementation(async (provider, type, interaction) => {
        assert.equal(provider, "xai");
        assert.equal(type, "oauth");
        const method = await interaction.prompt({
          type: "select",
          message: "Select an OAuth method",
          options: [
            { id: "browser", label: "Browser" },
            { id: "device_code", label: "Device code" },
          ],
        });
        assert.equal(method, "device_code");
        interaction.notify({
          type: "device_code",
          verificationUri: "https://example.test/device",
          userCode: "WXYZ-9876",
        });
        await confirmDevice.promise;
        const credential = {
          type: "oauth",
          access: "local-fixture-access",
          refresh: "local-fixture-refresh",
          expires,
        } as const;
        assert.isDefined(options?.credentials);
        await options!.credentials!.modify(provider, async () => credential);
        return credential;
      });
      return runtime;
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        createSpy.mockRestore();
      }),
    );

    const instanceId = ProviderInstanceId.make("pi-oauth");
    const instance = yield* PiDriver.create({
      instanceId,
      displayName: undefined,
      accentColor: undefined,
      enabled: true,
      config: PiDriver.defaultConfig(),
      environment: [{ name: "PI_CODING_AGENT_DIR", value: agentDir, sensitive: false }],
    }).pipe(
      Effect.provideService(ProviderHost.ProviderHost, {
        ...host,
        awaitServerReady: Deferred.await(serverReady),
      }),
      Effect.provideService(HostProcess.Environment, { HOME: home, USERPROFILE: home, PATH: "" }),
    );
    const auth = instance.auth!;
    const config = yield* ServerConfig.ServerConfig;
    const filePath = yield* resolveProviderStatusCachePath({
      cacheDir: config.providerStatusCacheDir,
      instanceId,
    });
    const placeholder = yield* instance.snapshot.getSnapshot;
    const stale = {
      ...placeholder,
      status: "ready",
      auth: { status: "authenticated" },
      version: "0.84.3",
      models: [
        { slug: "xai/grok-obsolete", name: "Obsolete model", isCustom: false, capabilities: null },
      ],
    } as const;
    yield* writeProviderStatusCache({ filePath, provider: stale });

    const instanceChanges = yield* PubSub.unbounded<void>();
    const registryServices = yield* Layer.build(
      ProviderRegistry.layer.pipe(
        Layer.provide(
          Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
            getInstance: (id) => Effect.succeed(id === instanceId ? instance : undefined),
            listInstances: Effect.succeed([instance]),
            listUnavailable: Effect.succeed([]),
            streamChanges: Stream.fromPubSub(instanceChanges),
            subscribeChanges: PubSub.subscribe(instanceChanges),
          }),
        ),
        Layer.provide(
          Layer.mock(ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator)({}),
        ),
      ),
    );
    const registry = yield* ProviderRegistry.ProviderRegistry.pipe(
      Effect.provide(registryServices),
    );
    const awaitProvider = (status: "authenticated" | "unauthenticated") =>
      registry.streamChanges.pipe(
        Stream.map((providers) => providers.find((provider) => provider.instanceId === instanceId)),
        Stream.filter((provider) => provider?.auth.status === status),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
        Effect.timeout("15 seconds"),
        Effect.forkChild({ startImmediately: true }),
      );
    const [boot] = yield* registry.getProviders;
    assert.isNull(boot?.version);
    assert.equal(boot?.auth.status, "unknown");
    assert.isFalse(boot?.models.some((model) => model.slug === "xai/grok-obsolete"));

    const firstCheck = yield* awaitProvider("unauthenticated");
    yield* Deferred.succeed(serverReady, undefined);
    const before = yield* Fiber.join(firstCheck);
    assert.equal(before?.version, pins.pi.version);

    const owner = "device-login-owner";
    const signedIn = yield* auth.subscribe(owner).pipe(
      Stream.filter(
        (state) =>
          state.phase === "succeeded" || state.phase === "failed" || state.phase === "cancelled",
      ),
      Stream.runHead,
      Effect.timeout("15 seconds"),
      Effect.forkChild({ startImmediately: true }),
    );
    const started = yield* auth.start(owner, Effect.void, "oauth:xai");
    assert.equal(started.phase, "waiting");
    assert.equal(started.interaction?.type, "deviceCode");
    const authFile = path.join(agentDir, "auth.json");
    assert.isUndefined(decodeXaiCredentialType(yield* fs.readFileString(authFile)).xai);

    const afterOAuth = yield* awaitProvider("authenticated");
    confirmDevice.resolve();
    const settled = Option.getOrThrow(yield* Fiber.join(signedIn));
    assert.equal(settled.phase, "succeeded", settled.message ?? undefined);
    assert.equal(decodeXaiCredentialType(yield* fs.readFileString(authFile)).xai?.type, "oauth");
    const after = yield* Fiber.join(afterOAuth);
    assert.equal(after?.status, "ready");
    assert.equal(after?.version, pins.pi.version);
    assert.isTrue(after?.models.some((model) => model.slug.startsWith("xai/grok-")));
    assert.isFalse(after?.models.some((model) => model.slug === "xai/grok-obsolete"));
    const cached = yield* readProviderStatusCache(filePath);
    assert.equal(cached?.auth.status, "authenticated");
    assert.equal(cached?.version, pins.pi.version);
    assert.deepStrictEqual(cached?.models, after?.models);

    const afterLogout = yield* awaitProvider("unauthenticated");
    yield* auth.logout(Effect.void);
    assert.isFalse(
      (yield* Fiber.join(afterLogout))?.models.some((model) => model.subProvider === "xai"),
    );
    assert.equal((yield* readProviderStatusCache(filePath))?.auth.status, "unauthenticated");
  }).pipe(
    Effect.scoped,
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "exodus-pi-oauth-" }).pipe(
        Layer.provideMerge(liveLayer),
      ),
    ),
  ),
);
