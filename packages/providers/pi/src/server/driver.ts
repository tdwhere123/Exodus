import { ProviderDriverKind } from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import { PiSettings } from "../settings.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProviderLatestVersions from "@exodus/provider-core/server/ProviderLatestVersions";
import * as ProviderHost from "@exodus/provider-core/server/ProviderHost";
import {
  piUsageReader,
  resolvePiAgentDirectories,
  resolvePiInstanceEnvironment,
} from "./execution/usage.ts";
import { buildPiSubProviders, sanitizeEndpointOrigin } from "./auth/authCatalog.ts";
import { readPiAuthMetadata, readPiModelsSummary } from "./auth/authStorage.ts";
import { makePiAuthController } from "./auth/piAuthController.ts";
import { makePiTextGeneration } from "./session/textGeneration.ts";
import { usesPinnedPiRuntime } from "./protocol/transportGuard.ts";
import { PiAdapterV2Driver, type PiAdapterV2DriverEnv } from "./adapter.ts";
import { ProviderDriverError } from "@exodus/provider-core/server/errors";
import {
  buildInitialPiProviderSnapshot,
  checkPiProviderStatus,
  discoverPiCommandsForCwd,
  enrichPiSnapshot,
} from "./session/status.ts";
import { makeManagedServerProvider } from "@exodus/provider-core/server/managedProvider";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@exodus/provider-core/server/driver";
import type { ServerProviderDraft } from "@exodus/provider-core/server/snapshotProbe";
import {
  makeCachedProviderMaintenanceResolution,
  makeManualOnlyProviderMaintenanceCapabilities,
  makePackageManagedProviderMaintenanceResolver,
  resolveProviderMaintenanceCapabilitiesEffect,
} from "@exodus/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@exodus/provider-core/server/snapshotSettings";

const decodePiSettings = Schema.decodeSync(PiSettings);

const DRIVER_KIND = ProviderDriverKind.make("pi");
const PINNED_MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DRIVER_KIND,
  packageName: null,
});
const UPDATE = makePackageManagedProviderMaintenanceResolver({
  provider: DRIVER_KIND,
  npmPackageName: "@earendil-works/pi-coding-agent",
  mise: { tool: "pi" },
  nativeUpdate: { args: ["update", "--self"] },
});

export type PiDriverEnv =
  | PiAdapterV2DriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions
  | Path.Path;

const withInstanceIdentity =
  (input: {
    readonly instanceId: ProviderInstance["instanceId"];
    readonly displayName: string | undefined;
    readonly accentColor: string | undefined;
    readonly continuationGroupKey: string;
  }) =>
  (snapshot: ServerProviderDraft): ServerProvider => ({
    ...snapshot,
    instanceId: input.instanceId,
    driver: DRIVER_KIND,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    continuation: { groupKey: input.continuationGroupKey },
  });

const makePiMaintenanceResolver = (
  binaryPath: string,
  processEnv: NodeJS.ProcessEnv,
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  fileSystem: FileSystem.FileSystem,
  pathService: Path.Path,
) =>
  usesPinnedPiRuntime(binaryPath)
    ? Effect.succeed(() => Effect.succeed(PINNED_MAINTENANCE))
    : makeCachedProviderMaintenanceResolution(
        resolveProviderMaintenanceCapabilitiesEffect(UPDATE, {
          binaryPath,
          env: processEnv,
        }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, pathService),
        ),
      );

function formatConfiguredAuthLabel(labels: ReadonlyArray<string>): string | undefined {
  let result = "";
  for (const label of labels) {
    const next = result.length === 0 ? label : `${result}, ${label}`;
    if (next.length > 64) {
      return result.length > 0 ? result : label.slice(0, 64);
    }
    result = next;
  }
  return result.length > 0 ? result : undefined;
}

const enrichPiSnapshotWithAuthFiles = Effect.fn("PiDriver.enrichSnapshotAuth")(function* (
  snapshot: ServerProvider,
  agentDir: string,
) {
  if (!snapshot.enabled) return snapshot;
  const [storedCredentials, customProviders] = yield* Effect.all([
    readPiAuthMetadata(agentDir),
    readPiModelsSummary(agentDir),
  ]);
  const unavailableActive = snapshot.subProviders?.find(
    (entry) => entry.unavailableReason !== undefined,
  )?.name;
  const subProviders = buildPiSubProviders({
    discoveredModels: snapshot.auth.status === "authenticated" ? snapshot.models : [],
    storedCredentials,
    customProviders,
    ...(unavailableActive === undefined ? {} : { unavailableActiveProvider: unavailableActive }),
  });
  const endpoint =
    customProviders.length === 1 ? sanitizeEndpointOrigin(customProviders[0]?.baseUrl) : undefined;
  const configuredLabels = Array.from(
    new Set([
      ...storedCredentials.map((entry) => entry.providerId),
      ...customProviders.map((entry) => entry.providerId),
    ]),
  );
  const label = formatConfiguredAuthLabel(configuredLabels);
  return {
    ...snapshot,
    auth: {
      ...snapshot.auth,
      ...(storedCredentials.length > 0 ? { canLogout: true } : {}),
      ...(endpoint === undefined ? {} : { endpoint }),
      ...(label === undefined || snapshot.auth.label !== undefined ? {} : { label }),
    },
    ...(subProviders === undefined ? {} : { subProviders }),
  } satisfies ServerProvider;
});

const makePiCheckProvider = (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly pathService: Path.Path;
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly probeCwd: string;
  readonly agentDir: string;
  readonly config: PiSettings;
  readonly processEnv: NodeJS.ProcessEnv;
  readonly compatibility: ProviderHost.ProviderHost["Service"]["compatibility"];
  readonly stampIdentity: (snapshot: ServerProviderDraft) => ServerProvider;
}) =>
  input.fileSystem.makeDirectory(input.probeCwd, { recursive: true }).pipe(
    Effect.ignore,
    Effect.andThen(
      checkPiProviderStatus(input.config, input.processEnv, input.probeCwd, input.compatibility),
    ),
    Effect.map(input.stampIdentity),
    Effect.flatMap((snapshot) =>
      enrichPiSnapshotWithAuthFiles(snapshot, input.agentDir).pipe(
        Effect.orElseSucceed(
          () =>
            ({
              ...snapshot,
              status: "error",
              auth: { status: "unknown" },
              message: "Could not read Pi authentication configuration.",
            }) satisfies ServerProvider,
        ),
      ),
    ),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, input.spawner),
    Effect.provideService(FileSystem.FileSystem, input.fileSystem),
    Effect.provideService(Path.Path, input.pathService),
  );

const makePiSnapshotEnricher =
  (input: {
    readonly resolveMaintenance: Effect.Success<ReturnType<typeof makePiMaintenanceResolver>>;
    readonly httpClient: HttpClient.HttpClient;
    readonly latestVersions: ProviderLatestVersions.ProviderLatestVersions["Service"];
  }) =>
  ({
    settings,
    snapshot,
    publishSnapshot,
  }: {
    readonly settings: ProviderSnapshotSettings<PiSettings>;
    readonly snapshot: ServerProvider;
    readonly publishSnapshot: (snapshot: ServerProvider) => Effect.Effect<void>;
  }) =>
    input.resolveMaintenance().pipe(
      Effect.flatMap((maintenanceCapabilities) =>
        enrichPiSnapshot({
          snapshot,
          maintenanceCapabilities,
          enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
          publishSnapshot,
        }),
      ),
      Effect.provideService(HttpClient.HttpClient, input.httpClient),
      Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, input.latestVersions),
    );

export const PiDriver: ProviderDriver<PiSettings, PiDriverEnv, Path.Path> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Pi",
    supportsMultipleInstances: true,
  },
  usage: piUsageReader,
  configSchema: PiSettings,
  defaultConfig: (): PiSettings => decodePiSettings({}),
  create: Effect.fn("PiDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const httpClient = yield* HttpClient.HttpClient;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const host = yield* ProviderHost.ProviderHost;
    // Pi runs extensions' session_start in its cwd; the server's cwd is $HOME on packaged desktop.
    const probeCwd = pathService.join(host.paths.providerStatusCacheDir, "pi-status-probe");
    const processEnv = yield* resolvePiInstanceEnvironment(
      environment,
      host.paths.baseDir,
      pathService,
    );
    const { agentDir } = resolvePiAgentDirectories(processEnv, host.paths.baseDir, pathService);
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const effectiveConfig = { ...config, enabled } satisfies PiSettings;
    const resolveMaintenance = yield* makePiMaintenanceResolver(
      effectiveConfig.binaryPath,
      processEnv,
      spawner,
      fileSystem,
      pathService,
    );

    const orchestrationAdapter = yield* PiAdapterV2Driver.create({
      instanceId,
      displayName,
      accentColor,
      environment,
      enabled,
      config,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build Pi orchestration adapter.",
            cause,
          }),
      ),
    );
    const textGeneration = yield* makePiTextGeneration(
      effectiveConfig,
      processEnv,
      host.compatibility,
    );

    const checkProvider = makePiCheckProvider({
      fileSystem,
      pathService,
      spawner,
      probeCwd,
      agentDir,
      config: effectiveConfig,
      processEnv,
      compatibility: host.compatibility,
      stampIdentity,
    });

    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<PiSettings>>({
      resolveMaintenance,
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        buildInitialPiProviderSnapshot(settings.provider).pipe(Effect.map(stampIdentity)),
      checkProvider,
      enrichSnapshot: makePiSnapshotEnricher({ resolveMaintenance, httpClient, latestVersions }),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build Pi snapshot.",
            cause,
          }),
      ),
    );
    const auth = yield* makePiAuthController({
      instanceId,
      agentDir,
      probeCwd,
      snapshot,
    });

    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot: { ...snapshot, hydrateCachedStatus: false },
      snapshotForCwd: (workspaceCwd) =>
        !effectiveConfig.enabled
          ? snapshot.getSnapshot
          : Effect.all([
              snapshot.getSnapshot,
              discoverPiCommandsForCwd(effectiveConfig, processEnv, workspaceCwd).pipe(
                Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
                Effect.mapError(
                  (cause) =>
                    new ProviderDriverError({
                      driver: DRIVER_KIND,
                      instanceId,
                      detail: "Failed to discover Pi workspace commands.",
                      cause,
                    }),
                ),
              ),
            ]).pipe(
              Effect.map(([machineSnapshot, commands]) => ({
                ...machineSnapshot,
                ...commands,
                slashCommandsPending: false,
              })),
            ),
      orchestrationAdapter,
      textGeneration,
      auth,
    } satisfies ProviderInstance;
  }),
};
