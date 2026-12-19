import {
  DEFAULT_SERVER_SETTINGS,
  SecretProviderKind,
  SettingsSecretValue,
  type ServerProvider,
  type ServerSettings,
} from "@exodus/contracts/host";
import {
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import { SecretProviderId } from "@exodus/contracts/access";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import { ResourceTrackerPort } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import * as ProviderLatestVersions from "@exodus/provider-core/server/ProviderLatestVersions";
import type { ProviderDriver, ProviderInstance } from "@exodus/provider-core/server/driver";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@exodus/provider-core/server/snapshotProbe";
import { defineSecretProviderDriver } from "@exodus/secret-provider-core/server/driver";
import { it as effectIt } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vite-plus/test";

import "../../../../src/composition/drivers/providerBuiltInDrivers.ts";
import * as SecretResolver from "../../../../src/access/secrets/SecretResolver.ts";
import * as ServerSecretStore from "../../../../src/access/secrets/ServerSecretStore.ts";
import * as BackgroundPolicy from "../../../../src/host/perception/BackgroundPolicy.ts";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as PortScanner from "../../../../src/workspace/preview/session/PortScanner.ts";
import { ServerSettingsService } from "../../../../src/host/settings/serverSettings.ts";
import {
  deriveProviderInstanceConfigMap,
  layer as hydrationLayer,
  layerSettingsWatcher,
  providerHostLayer,
} from "../../../../src/execution/provider/registry/ProviderInstanceRegistryHydration.ts";
import { ProviderDriversRef } from "../../../../src/execution/provider/registry/ProviderDrivers.ts";
import { ProviderInstanceRegistry } from "../../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import * as ProviderHostLive from "../../../../src/execution/provider/host/ProviderHostLive.ts";
import { ProviderInstanceRegistryMutator } from "../../../../src/execution/provider/registry/ProviderInstanceRegistryMutator.ts";

const projectId = ProjectId.make("project-a");
const instanceId = ProviderInstanceId.make("pi_work");

function settingsWith(overrides: Partial<ServerSettings>): ServerSettings {
  return { ...DEFAULT_SERVER_SETTINGS, ...overrides };
}

describe("deriveProviderInstanceConfigMap", () => {
  it("turns a machine-disabled instance on when a project enables it", () => {
    const settings = settingsWith({
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("pi"), enabled: false },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: true } } },
      },
    });

    const merged = deriveProviderInstanceConfigMap(settings);

    expect(merged[instanceId]).toEqual({ driver: ProviderDriverKind.make("pi"), enabled: true });
  });

  it("clears a nested config.enabled:false flag when a project enables the instance", () => {
    const settings = settingsWith({
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("pi"),
          config: { enabled: false },
        },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: true } } },
      },
    });

    const merged = deriveProviderInstanceConfigMap(settings);

    expect(merged[instanceId]).toEqual({
      driver: ProviderDriverKind.make("pi"),
      enabled: true,
      config: { enabled: true },
    });
  });

  it("does not revive an instance a project override references but settings no longer configure", () => {
    const settings = settingsWith({
      providerInstances: {},
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: true } } },
      },
    });

    const merged = deriveProviderInstanceConfigMap(settings);

    expect(merged[instanceId]).toBeUndefined();
  });

  it("ignores a project override that disables an instance, leaving the machine's config in charge", () => {
    const settings = settingsWith({
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("pi"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    });

    const merged = deriveProviderInstanceConfigMap(settings);

    expect(merged[instanceId]).toBe(settings.providerInstances[instanceId]);
  });
});

describe("layerSettingsWatcher", () => {
  const provider = (label: string) => ({
    [SecretProviderId.make("personal")]: {
      kind: SecretProviderKind.make("one_password"),
      label,
      config: { account: "my" },
    },
  });

  const watch = (initial: ServerSettings | undefined) =>
    Effect.gen(function* () {
      const changes = yield* Queue.unbounded<ServerSettings>();
      const reconciled = yield* Queue.unbounded<void>();
      let reloads = 0;
      const mutator = Layer.succeed(ProviderInstanceRegistryMutator, {
        reconcile: () => Queue.offer(reconciled, undefined),
        reloadSecrets: () => Effect.sync(() => void reloads++),
        rebuild: () => Effect.void,
        applySecret: () => Effect.succeed([]),
      });
      yield* Layer.build(
        layerSettingsWatcher(Stream.fromQueue(changes), initial).pipe(Layer.provide(mutator)),
      );
      return {
        reloads: () => reloads,
        // Changes run one at a time, so the repeat's reconcile means the first one's reload decision is done.
        change: (settings: ServerSettings) =>
          Queue.offerAll(changes, [settings, settings]).pipe(
            Effect.andThen(Queue.take(reconciled)),
            Effect.andThen(Queue.take(reconciled)),
          ),
      };
    });

  effectIt.effect(
    "retries unreadable secrets when a secret provider changes, not when it is renamed",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const { reloads, change } = yield* watch(yield* settings.getSettings);

        yield* change(yield* settings.updateSettings({ secretProviders: provider("Personal") }));
        expect(reloads()).toBe(1);

        // A label is not read by any vault, so renaming a provider retries nothing.
        yield* change(yield* settings.updateSettings({ secretProviders: provider("Renamed") }));
        expect(reloads()).toBe(1);
      }).pipe(Effect.scoped, Effect.provide(ServerSettingsService.layerTest())),
  );

  effectIt.effect(
    "compares a change queued during startup with the settings the registry started from",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const started = yield* settings.getSettings;
        const saved = yield* settings.updateSettings({ secretProviders: provider("Personal") });
        const { reloads, change } = yield* watch(started);

        yield* change(saved);

        expect(reloads()).toBe(1);
      }).pipe(Effect.scoped, Effect.provide(ServerSettingsService.layerTest())),
  );
});

describe("providerHostLayer", () => {
  const layerHostDeps = ServerConfig.layerTest(process.cwd(), {
    prefix: "provider-host-hydration-test",
  }).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provideMerge(Layer.mock(ServerSecretStore.ServerSecretStore)({})),
    Layer.provideMerge(Layer.mock(BackgroundPolicy.BackgroundPolicy)({})),
    Layer.provideMerge(ServerSettingsService.layerTest()),
    Layer.provideMerge(McpProviderSessions.layer),
  );

  effectIt.effect(
    "gives drivers fresh resource tracking when ports without PortDiscovery were built first",
    () =>
      Effect.gen(function* () {
        const seen = new Map<string, ResourceTrackerPort["Service"]>();
        let activeAgents = 0;
        const capture = (label: string) =>
          Layer.effectDiscard(
            Effect.map(ResourceTrackerPort, (tracker) => {
              seen.set(label, tracker);
            }),
          );
        // Like server.ts: the ACP registry builds host ports before PortDiscovery exists.
        const early = capture("early").pipe(
          Layer.provide(ProviderHostLive.layerHostPorts),
          Layer.provide(layerHostDeps),
        );
        const hydrated = capture("hydrated").pipe(
          Layer.provide(providerHostLayer),
          Layer.provide(
            Layer.mock(PortScanner.PortDiscovery)({
              trackAgent: () => {
                activeAgents++;
                return () => {
                  activeAgents--;
                };
              },
            }),
          ),
          Layer.provide(layerHostDeps),
        );
        // Build on one memo map so reusing the early ports fails the tracking check.
        const memoMap = yield* Layer.makeMemoMap;
        const scope = yield* Effect.scope;
        yield* Layer.buildWithMemoMap(early, memoMap, scope);
        yield* Layer.buildWithMemoMap(hydrated, memoMap, scope);
        expect(seen.size).toBe(2);
        const releaseEarly = seen.get("early")!.trackAgent();
        expect(activeAgents).toBe(0);
        const releaseHydrated = seen.get("hydrated")!.trackAgent();
        expect(activeAgents).toBe(1);
        releaseHydrated();
        releaseEarly();
        expect(activeAgents).toBe(0);
      }),
  );
});

effectIt.live("hydrates and reloads a provider with a credential from a configured vault", () => {
  const vaultId = SecretProviderId.make("local");
  const vaultKind = SecretProviderKind.make("local");
  const driverKind = ProviderDriverKind.make("pi");
  const reference = "local://model-token";
  const vaultConfig = (account: string): ServerSettings["secretProviders"] => ({
    [vaultId]: { kind: vaultKind, label: "Local vault", config: { account } },
  });
  const layerSettings = ServerSettingsService.layerTest({
    providerInstances: {
      [instanceId]: { driver: driverKind, config: { token: { provider: vaultId, reference } } },
    },
    secretProviders: vaultConfig("first"),
  });
  const layerVaultSettings = Layer.effect(
    SecretResolver.SecretProviderSettingsRef,
    Effect.map(ServerSettingsService, (service) =>
      service.getSettings.pipe(
        Effect.map((settings) => settings.secretProviders),
        Effect.orElseSucceed(() => ({})),
      ),
    ),
  );

  return Effect.gen(function* () {
    const unlock = yield* Deferred.make<void>();
    const localVault = new Map([
      ["first", "initial-token"],
      ["second", "rotated-token"],
    ]);
    const vaultDriver = defineSecretProviderDriver({
      kind: vaultKind,
      definition: {
        kind: vaultKind,
        label: "Local vault",
        configSchema: Schema.Struct({ account: Schema.String }),
        isReference: (value) => value === reference,
        referencePlaceholder: reference,
        invalidReferenceMessage: "Unknown local vault entry.",
      },
      read: ({ account }, references) =>
        Deferred.await(unlock).pipe(Effect.as(references.map(() => localVault.get(account)))),
    });
    const seenTokens: Array<SettingsSecretValue> = [];
    const driver: ProviderDriver<{ readonly token: SettingsSecretValue }> = {
      driverKind,
      metadata: { displayName: "Pi", hasDefaultInstance: false },
      configSchema: Schema.Struct({ token: SettingsSecretValue }),
      defaultConfig: () => ({ token: "" }),
      create: (input) =>
        Effect.sync(() => {
          seenTokens.push(input.config.token);
          const snapshot = Effect.succeed<ServerProvider>({
            instanceId: input.instanceId,
            driver: driverKind,
            status: "ready",
            enabled: input.enabled,
            installed: true,
            auth: { status: "authenticated" },
            checkedAt: "1970-01-01T00:00:00.000Z",
            version: "1.0.0",
            models: [],
            slashCommands: [],
            skills: [],
          });
          return {
            instanceId: input.instanceId,
            driverKind,
            continuationIdentity: { driverKind, continuationKey: input.instanceId },
            displayName: input.displayName,
            enabled: input.enabled,
            snapshot: {
              getSnapshot: snapshot,
              refresh: snapshot,
              streamChanges: Stream.empty,
              resolveMaintenance: () =>
                Effect.succeed(
                  makeManualOnlyProviderMaintenanceCapabilities({
                    provider: driverKind,
                    packageName: null,
                  }),
                ),
              applyUsageLimits: () => Effect.void,
            },
            runtimeDriver: {} as ProviderInstance["runtimeDriver"],
            textGeneration: {} as ProviderInstance["textGeneration"],
          };
        }),
    };
    const layerResolver = SecretResolver.layer.pipe(
      Layer.provide(Layer.succeed(SecretResolver.SecretProviderDriversRef, [vaultDriver])),
      Layer.provide(layerVaultSettings),
    );
    const layerRegistry = hydrationLayer.pipe(
      Layer.provide(Layer.succeed(ProviderDriversRef, [driver])),
      Layer.provide(layerResolver),
      Layer.provideMerge(layerSettings),
      Layer.provide(
        Layer.mergeAll(
          ServerConfig.layerTest(process.cwd(), { prefix: "provider-vault-hydration-" }),
          Layer.mock(ServerSecretStore.ServerSecretStore)({}),
          Layer.mock(BackgroundPolicy.BackgroundPolicy)({}),
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make(() => Effect.die("Unexpected HTTP request")),
          ),
          ProviderLatestVersions.layer,
          McpProviderSessions.layer,
        ),
      ),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    const services = yield* Layer.build(layerRegistry);
    yield* Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const registry = yield* ProviderInstanceRegistry;
      const mutator = yield* ProviderInstanceRegistryMutator;
      const changes = yield* registry.subscribeChanges;
      yield* Deferred.succeed(unlock, undefined);
      yield* PubSub.take(changes).pipe(Effect.timeout("3 seconds"));

      const cold = yield* registry.getInstance(instanceId);
      expect(yield* cold!.snapshot.getSnapshot).toMatchObject({ status: "ready" });
      expect(seenTokens).toEqual(["initial-token"]);

      yield* settings.updateSettings({ secretProviders: vaultConfig("second") });
      yield* mutator.reloadSecrets(instanceId);

      const refreshed = yield* registry.getInstance(instanceId);
      expect(yield* refreshed!.snapshot.getSnapshot).toMatchObject({ status: "ready" });
      expect(yield* registry.listUnavailable).toEqual([]);
      expect(seenTokens).toEqual(["initial-token", "rotated-token"]);
    }).pipe(Effect.provide(services));
  }).pipe(Effect.scoped);
});
