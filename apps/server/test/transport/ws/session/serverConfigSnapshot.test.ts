import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import { ServerConfig, type ServerProvider } from "@exodus/contracts/host";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host/settings";
import * as SecretResolver from "@exodus/secret-provider-core/server/SecretResolver";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as HostProcess from "@exodus/shared/HostProcess";
import { BundledApps } from "../../../../src/host/settings/bundledApps.ts";
import {
  makeServerConfigLoader,
  refreshServerProviders,
  withoutWorkspaceSnapshots,
} from "../../../../src/transport/ws/session/serverConfigSnapshot.ts";

const decodeConfig = Schema.decodeUnknownSync(ServerConfig);
const encodeConfig = Schema.encodeSync(ServerConfig);

const providerFixture = (overrides: Partial<ServerProvider> = {}): ServerProvider => ({
  instanceId: ProviderInstanceId.make("pi"),
  driver: ProviderDriverKind.make("pi"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-01T00:00:00.000Z",
  models: [],
  slashCommands: [{ name: "review", description: "Review code" }],
  skills: [
    {
      name: "ship",
      description: "Ship changes",
      shortDescription: "Ship",
      path: "/skills/ship",
      enabled: true,
    },
  ],
  workspaceSnapshots: [
    {
      cwd: "/repo/a",
      checkedAt: "2026-11-01T00:00:00.000Z",
      slashCommands: [{ name: "local-cmd" }],
      skills: [],
    },
  ],
  ...overrides,
});

it.effect("withoutWorkspaceSnapshots strips snapshots and summarizes machine catalogs", () =>
  Effect.sync(() => {
    const provider = providerFixture();
    const withNames = withoutWorkspaceSnapshots(
      [provider],
      new Set([provider.instanceId]),
      false,
    )[0];
    assert.equal(withNames?.workspaceSnapshots, undefined);
    assert.deepEqual(withNames?.slashCommands, [{ name: "review" }]);
    assert.deepEqual(withNames?.skills, [{ name: "ship", path: "/skills/ship", enabled: true }]);

    const withDigest = withoutWorkspaceSnapshots(
      [provider],
      new Set([provider.instanceId]),
      true,
    )[0];
    assert.deepEqual(withDigest?.slashCommands, []);
    assert.deepEqual(withDigest?.skills, []);
    assert.isString(withDigest?.catalogDigest);
    assert.equal(withDigest?.catalogDigest?.length, 16);
  }),
);

it.effect(
  "makeServerConfigLoader defers network discovery on request and includes observability and scratch fields",
  () =>
    Effect.gen(function* () {
      let fullResolveCalls = 0;
      let targetResolveCalls = 0;
      const loadServerConfig = makeServerConfigLoader({
        config: {
          cwd: "/repo",
          dbPath: "/cfg/state.sqlite",
          keybindingsConfigPath: "/cfg/keybindings.json",
          logsDir: "/cfg/logs",
          otlpTracesUrl: "http://localhost:4318/v1/traces",
          otlpTracesSource: "environment",
          otlpTracesVariable: "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
          otlpMetricsUrl: undefined,
          otlpLogsUrl: undefined,
        },
        keybindings: {
          loadConfigState: Effect.succeed({ keybindings: [], issues: [] }),
        },
        providerRegistry: {
          getProviders: Effect.succeed([providerFixture()]),
        },
        serverSettings: {
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        },
        settingsClient: { secretReferences: false },
        serverEnvironment: {
          getDescriptor: Effect.succeed({
            environmentId: EnvironmentId.make("env-1"),
            label: "Local",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "1.0.0",
            capabilities: { repositoryIdentity: true },
          }),
        },
        serverAuth: {
          getDescriptor: () =>
            Effect.succeed({
              policy: "loopback-browser",
              bootstrapMethods: [],
              sessionMethods: ["browser-session-cookie"],
              sessionCookieName: "t3-session",
            }),
        },
        managedFolders: {
          scratchRoot: Effect.succeedSome("/scratch"),
          namedProjectsRoot: "/projects",
        },
        eventLoopMonitor: {
          latestNoticeableStall: Effect.succeed({
            detectedAt: "2026-11-01T00:00:00.000Z",
            durationMs: 250,
            cpuCount: 4,
          }),
        },
        externalLauncher: {
          resolveAvailableEditors: () => Effect.succeed(["file-manager"]),
          resolveFileManagerRevealKind: () => Effect.succeed("finder"),
        },
        remoteOpenTargets: {
          resolveTargets: () =>
            Effect.sync(() => {
              targetResolveCalls += 1;
              return [{ kind: "mdns" as const, host: "local.test" }];
            }),
        },
        directEndpoints: {
          resolveAvailable: () => Effect.succeed([]),
          resolve: () =>
            Effect.sync(() => {
              fullResolveCalls += 1;
              return [{ kind: "lan" as const, httpBaseUrl: "http://127.0.0.1:3773/" }];
            }),
        },
        featureFlags: { secretProviders: true },
      });

      const deferred = yield* loadServerConfig({
        usageLimitsCommand: false,
        workspaceSnapshotsOnDemand: true,
        deferNetworkDiscovery: true,
        catalogsPerCwd: new Set(["pi"]),
        catalogDigests: true,
      }).pipe(
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.Architecture, "arm64"),
      );
      assert.equal(deferred.managedSkillsSupported, true);
      assert.equal(deferred.managedPiPackagesSupported, false);
      assert.isFalse("bundledApps" in deferred);
      assert.equal(targetResolveCalls, 0);
      assert.equal(fullResolveCalls, 0);
      assert.equal(deferred.scratchWorkspaceRoot, "/scratch");
      assert.equal(deferred.observability.otlpTracesEnabled, true);
      assert.equal(deferred.observability.otlpMetricsEnabled, false);
      assert.equal(deferred.shellRevealInFileManagerKind, "finder");
      assert.isString(deferred.providers[0]?.catalogDigest);

      const bundledApps = [
        { id: "documents", description: "Document text", access: ["attachments"] },
      ] as const;
      const full = yield* loadServerConfig({
        usageLimitsCommand: false,
        workspaceSnapshotsOnDemand: false,
        deferNetworkDiscovery: false,
      }).pipe(
        Effect.provideService(BundledApps, bundledApps),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.Architecture, "x64"),
      );
      const decoded = decodeConfig(encodeConfig(full));
      assert.deepEqual(decoded.bundledApps, bundledApps);
      assert.equal(decoded.managedSkillsSupported, true);
      assert.equal(decoded.managedPiPackagesSupported, true);
      assert.equal(decoded.environment.serverVersion, "1.0.0");
      assert.equal(targetResolveCalls, 1);
      assert.equal(fullResolveCalls, 1);
      assert.equal(full.databasePath, "/cfg/state.sqlite");
      assert.equal(full.remoteOpenTargets?.length, 1);
      assert.equal(full.directEndpoints?.length, 1);
    }),
);

it.effect(
  "refreshServerProviders supports catalog-only refreshes, pending cwd snapshots, and model refresh failures",
  () =>
    Effect.gen(function* () {
      const events: Array<string> = [];
      const provider = providerFixture({ workspaceSnapshots: [] });
      const baseDeps = {
        providerRegistry: {
          refreshModelCatalog: Effect.sync(() => void events.push("modelCatalogOnly")),
          invalidateModelCaches: () => Effect.sync(() => void events.push("invalidateModelCaches")),
          refreshWorkspaceSnapshot: ({ scanCwd }: { readonly scanCwd?: string }) =>
            Effect.sync(() => {
              events.push(`refreshWorkspaceSnapshot:${scanCwd}`);
              return [provider];
            }),
          reloadSecretsAndRefresh: () =>
            Effect.sync(() => {
              events.push("reloadSecretsAndRefresh");
              return [provider];
            }),
          refreshInstance: (instanceId: ProviderInstanceId) =>
            Effect.sync(() => {
              events.push(`refreshInstance:${instanceId}`);
              return [provider];
            }),
          refresh: () =>
            Effect.sync(() => {
              events.push("refresh");
              return [provider];
            }),
        },
        providerInstances: {
          listInstances: Effect.succeed([]),
          getInstance: () =>
            Effect.succeed({
              instanceId: provider.instanceId,
              snapshotForCwd: () => Effect.die("unused"),
            } as never),
        },
        projectService: {
          workspaceScanDirectory: (cwd: string) => Effect.succeed(`${cwd}/scan`),
        },
        secretResolver: {} as SecretResolver.SecretResolver["Service"],
        serverSettings: {
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        },
      };

      assert.deepEqual(yield* refreshServerProviders({ modelCatalogOnly: true }, baseDeps), {
        providers: [],
      });

      const onDemand = yield* refreshServerProviders(
        {
          instanceId: provider.instanceId,
          cwd: "/repo/missing",
          workspaceSnapshotsOnDemand: true,
          providerCatalogsOnDemand: true,
          machineCatalog: true,
        },
        baseDeps,
      );
      assert.equal(onDemand.providers.length, 1);
      assert.isString(onDemand.providers[0]?.catalogDigest);
      assert.equal(onDemand.providers[0]?.workspaceSnapshots?.[0]?.slashCommandsPending, true);

      const failing = yield* Effect.flip(
        refreshServerProviders(
          { instanceId: provider.instanceId, refreshModels: true },
          {
            ...baseDeps,
            providerInstances: {
              ...baseDeps.providerInstances,
              listInstances: Effect.succeed([
                {
                  instanceId: provider.instanceId,
                  refreshModels: () => Effect.fail({ detail: "auth expired" }),
                } as never,
              ]),
            },
          },
        ),
      );
      assert.equal(failing._tag, "ProviderSetupError");
      assert.equal(failing.operation, "refresh-models");
      assert.equal(failing.detail, "auth expired");
      assert.deepEqual(events, [
        "modelCatalogOnly",
        "refreshWorkspaceSnapshot:/repo/missing/scan",
        "invalidateModelCaches",
        "refreshInstance:pi",
      ]);
    }),
);
