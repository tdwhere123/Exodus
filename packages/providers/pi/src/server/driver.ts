import { ProviderDriverKind, type ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import { makeLegacyProviderAdapterBridge } from "@exodus/provider-core/server/LegacyProviderAdapterBridge";
import * as ProviderHost from "@exodus/provider-core/server/ProviderHost";
import { ProviderDriverError } from "@exodus/provider-core/server/errors";
import { makeManagedSnapshot } from "@exodus/provider-core/server/snapshot";
import {
  makeManualOnlyProviderMaintenanceCapabilities,
  type ServerProviderDraft,
} from "@exodus/provider-core/server/snapshotProbe";
import type { ProviderDriver, ProviderInstance } from "@exodus/provider-core/server/driver";
import { defaultProviderContinuationIdentity } from "@exodus/provider-core/server/driver";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { PiSettings } from "../settings.ts";
import { buildPiSubProviders, sanitizeEndpointOrigin } from "./auth/authCatalog.ts";
import { readPiAuthMetadata, readPiModelsSummary } from "./auth/authStorage.ts";
import { makePiAuthController } from "./auth/piAuthController.ts";
import {
  piUsageReader,
  resolvePiAgentDirectories,
  resolvePiInstanceEnvironment,
} from "./execution/usage.ts";
import { makePiRuntimeDriver } from "./piRuntime.ts";
import {
  buildInitialPiProviderSnapshot,
  checkPiProviderStatus,
  discoverPiCommandsForCwd,
} from "./session/status.ts";
import { makePiTextGeneration } from "./session/textGeneration.ts";

const decodePiSettings = Schema.decodeSync(PiSettings);
const DRIVER_KIND = ProviderDriverKind.make("pi");
const PINNED_MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DRIVER_KIND,
  packageName: null,
});

export type PiDriverEnv =
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions;

const withInstanceIdentity =
  (input: {
    readonly instanceId: ProviderInstanceId;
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

function formatConfiguredAuthLabel(labels: ReadonlyArray<string>): string | undefined {
  let result = "";
  for (const label of labels) {
    const next = result.length === 0 ? label : `${result}, ${label}`;
    if (next.length > 64) return result.length > 0 ? result : label.slice(0, 64);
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
  const label = formatConfiguredAuthLabel(
    Array.from(
      new Set([
        ...storedCredentials.map((e) => e.providerId),
        ...customProviders.map((e) => e.providerId),
      ]),
    ),
  );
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

const createPiInstance = Effect.fn("PiDriver.create")(function* ({
  instanceId,
  displayName,
  accentColor,
  environment,
  enabled,
  config,
}: Parameters<ProviderDriver<PiSettings, PiDriverEnv, Path.Path>["create"]>[0]) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const host = yield* ProviderHost.ProviderHost;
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
  const textGeneration = yield* makePiTextGeneration(
    effectiveConfig,
    processEnv,
    host.compatibility,
  );

  const checkProvider = fileSystem.makeDirectory(probeCwd, { recursive: true }).pipe(
    Effect.ignore,
    Effect.andThen(
      checkPiProviderStatus(effectiveConfig, processEnv, probeCwd, host.compatibility),
    ),
    Effect.map(stampIdentity),
    Effect.flatMap((built) =>
      enrichPiSnapshotWithAuthFiles(built, agentDir).pipe(
        Effect.orElseSucceed(
          () =>
            ({
              ...built,
              status: "error",
              auth: { status: "unknown" },
              message: "Could not read Pi authentication configuration.",
            }) satisfies ServerProvider,
        ),
      ),
    ),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(Path.Path, pathService),
  );

  const snapshot = yield* makeManagedSnapshot({
    resolveMaintenance: () => Effect.succeed(PINNED_MAINTENANCE),
    initialSnapshot: buildInitialPiProviderSnapshot(effectiveConfig).pipe(
      Effect.map(stampIdentity),
    ),
    checkProvider,
    hydrateCachedStatus: false,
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
  const auth = yield* makePiAuthController({ instanceId, agentDir, probeCwd, snapshot });
  const provideDriverServices = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, pathService),
    );
  const baseRuntimeDriver = makePiRuntimeDriver({
    instanceId,
    settings: effectiveConfig,
    processEnv,
    host,
    listCatalogSnapshot: snapshot.getSnapshot,
    completeText: (req) =>
      textGeneration
        .completeText(req)
        .pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)),
    auth,
  });
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const runtimeDriver = {
    ...baseRuntimeDriver,
    openSession: (openInput: Parameters<typeof baseRuntimeDriver.openSession>[0]) =>
      provideDriverServices(baseRuntimeDriver.openSession(openInput)),
    listCatalog: (catalogInput?: Parameters<typeof baseRuntimeDriver.listCatalog>[0]) =>
      provideDriverServices(baseRuntimeDriver.listCatalog(catalogInput)),
    completeText: (req: Parameters<typeof baseRuntimeDriver.completeText>[0]) =>
      provideDriverServices(baseRuntimeDriver.completeText(req)),
  };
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
    runtimeDriver,
    orchestrationAdapter: makeLegacyProviderAdapterBridge({
      driver: DRIVER_KIND,
      instanceId,
      runtimeDriver,
      idAllocator,
    }),
    textGeneration,
    auth,
  } satisfies ProviderInstance;
});

export const PiDriver: ProviderDriver<PiSettings, PiDriverEnv, Path.Path> = {
  driverKind: DRIVER_KIND,
  metadata: { displayName: "Pi", supportsMultipleInstances: true },
  usage: piUsageReader,
  configSchema: PiSettings,
  defaultConfig: (): PiSettings => decodePiSettings({}),
  create: createPiInstance,
};
