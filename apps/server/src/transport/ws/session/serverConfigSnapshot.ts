// @effect-diagnostics-next-line nodeBuiltinImport:off -- A synchronous digest inside the pure provider mapping.
import * as NodeCrypto from "node:crypto";

import { ProviderSetupError } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import type { WsServerRefreshProvidersRpc } from "@exodus/contracts/protocol/rpc";
import type * as SecretResolver from "@exodus/secret-provider-core/server/SecretResolver";
import type * as FeatureFlags from "@exodus/shared/FeatureFlags";
import * as HostProcess from "@exodus/shared/HostProcess";
import { withUsageLimitsCommands } from "@exodus/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as EnvironmentAuth from "../../../access/session/EnvironmentAuth.ts";
import type * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import type * as DirectEndpoints from "../../../host/connection/endpoints/DirectEndpoints.ts";
import type * as RemoteOpenTargets from "../../../host/connection/endpoints/RemoteOpenTargets.ts";
import type * as ServerEnvironment from "../../../host/connection/endpoints/ServerEnvironment.ts";
import {
  managedPiPackagesSupported,
  managedSkillsSupported,
} from "../../../host/settings/managedSkillPackages.ts";
import { BundledApps } from "../../../host/settings/bundledApps.ts";
import type * as Keybindings from "../../../host/settings/keybindings.ts";
import type * as EventLoopMonitor from "../../../host/diagnostics/metrics/EventLoopMonitor.ts";
import type * as ManagedProjectFolders from "../../../workspace/project/store/ManagedProjectFolders.ts";
import type * as ProjectService from "../../../workspace/project/store/ProjectService.ts";
import type * as ProviderInstanceRegistry from "../../../execution/provider/registry/ProviderInstanceRegistry.ts";
import type * as ProviderRegistry from "../../../execution/provider/registry/ProviderRegistry.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import { SettingsDriverMetadataRef } from "../../../host/settings/settingsDriverMetadata.ts";
import { invalidateSettingsSecrets } from "../../../workspace/source-control/forge/sourceControlHostSecrets.ts";
import { type EditorDiscovery, resolveOpenDiscoveryForConfig } from "./environmentDiscovery.ts";

// A failed scan leaves no cwd snapshot, so a client without the machine catalog gets it
// as a pending snapshot, which it shows while it retries the scan.
function workspaceSnapshotOrCatalog(
  provider: ServerProvider,
  cwd: string,
  catalogOnDemand: boolean,
) {
  const snapshots = (provider.workspaceSnapshots ?? []).filter((snapshot) => snapshot.cwd === cwd);
  if (snapshots.length > 0 || !catalogOnDemand) return snapshots;
  return [
    {
      cwd,
      checkedAt: provider.checkedAt,
      slashCommands: provider.slashCommands,
      slashCommandsPending: true,
      skills: provider.skills,
    },
  ];
}

// What an on-demand catalog client keeps of the machine catalog: full entries come from the
// cwd snapshot it fetches, and skill names and labels keep skill links working without one.
function machineCatalogNames(provider: Pick<ServerProvider, "slashCommands" | "skills">) {
  return {
    slashCommands: provider.slashCommands.map(({ name }) => ({ name })),
    skills: provider.skills.map(({ description: _d, shortDescription: _s, ...skill }) => skill),
  };
}

// Stable across restarts, so a client's cached lists stay current until the catalog changes.
// It covers the full entries: a changed description or input hint must reach the client too.
const machineCatalogDigest = (provider: Pick<ServerProvider, "slashCommands" | "skills">) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([provider.slashCommands, provider.skills]))
    .digest("hex")
    .slice(0, 16);

// Names, or the digest that stands for them, still change the config when the machine catalog
// does, so the client refetches its cwd snapshot.
export function withoutWorkspaceSnapshots(
  providers: ReadonlyArray<ServerProvider>,
  catalogsPerCwd: ReadonlySet<string> = new Set(),
  catalogDigests = false,
): ServerProvider[] {
  return providers.map(({ workspaceSnapshots: _workspaceSnapshots, ...provider }) => {
    if (!catalogsPerCwd.has(provider.instanceId)) return provider;
    return catalogDigests
      ? {
          ...provider,
          slashCommands: [],
          skills: [],
          catalogDigest: machineCatalogDigest(provider),
        }
      : { ...provider, ...machineCatalogNames(provider) };
  });
}

export interface ServerConfigLoaderDeps {
  readonly config: Pick<
    ServerConfig.ServerConfig["Service"],
    | "cwd"
    | "dbPath"
    | "keybindingsConfigPath"
    | "logsDir"
    | "otlpTracesUrl"
    | "otlpTracesSource"
    | "otlpTracesVariable"
    | "otlpMetricsUrl"
    | "otlpMetricsSource"
    | "otlpMetricsVariable"
    | "otlpLogsUrl"
    | "otlpLogsSource"
    | "otlpLogsVariable"
  >;
  readonly keybindings: Pick<Keybindings.Keybindings["Service"], "loadConfigState">;
  readonly providerRegistry: Pick<ProviderRegistry.ProviderRegistry["Service"], "getProviders">;
  readonly serverSettings: Pick<ServerSettings.ServerSettingsService["Service"], "getSettings">;
  readonly settingsClient: { readonly secretReferences: boolean };
  readonly serverEnvironment: Pick<ServerEnvironment.ServerEnvironment["Service"], "getDescriptor">;
  readonly serverAuth: Pick<EnvironmentAuth.EnvironmentAuth["Service"], "getDescriptor">;
  readonly managedFolders: Pick<
    ManagedProjectFolders.ManagedProjectFolders["Service"],
    "scratchRoot" | "namedProjectsRoot"
  >;
  readonly eventLoopMonitor: Pick<
    Effect.Success<typeof EventLoopMonitor.EventLoopMonitor>,
    "latestNoticeableStall"
  >;
  readonly externalLauncher: EditorDiscovery;
  readonly remoteOpenTargets: Pick<
    RemoteOpenTargets.RemoteOpenTargets["Service"],
    "resolveTargets"
  >;
  readonly directEndpoints: Pick<
    DirectEndpoints.DirectEndpoints["Service"],
    "resolve" | "resolveAvailable"
  >;
  readonly featureFlags: Pick<FeatureFlags.FeatureFlags["Service"], "secretProviders">;
}

export interface LoadServerConfigOptions {
  readonly usageLimitsCommand: boolean;
  readonly workspaceSnapshotsOnDemand: boolean;
  readonly deferNetworkDiscovery: boolean;
  readonly catalogsPerCwd?: ReadonlySet<string>;
  readonly catalogDigests?: boolean;
}

function buildObservabilityConfig(config: ServerConfigLoaderDeps["config"]) {
  return {
    logsDirectoryPath: config.logsDir,
    localTracingEnabled: true,
    ...(config.otlpTracesUrl !== undefined
      ? {
          otlpTracesUrl: config.otlpTracesUrl,
          otlpTracesSource: config.otlpTracesSource,
          otlpTracesVariable: config.otlpTracesVariable,
        }
      : {}),
    otlpTracesEnabled: config.otlpTracesUrl !== undefined,
    ...(config.otlpMetricsUrl !== undefined
      ? {
          otlpMetricsUrl: config.otlpMetricsUrl,
          otlpMetricsSource: config.otlpMetricsSource,
          otlpMetricsVariable: config.otlpMetricsVariable,
        }
      : {}),
    otlpMetricsEnabled: config.otlpMetricsUrl !== undefined,
    ...(config.otlpLogsUrl !== undefined
      ? {
          otlpLogsUrl: config.otlpLogsUrl,
          otlpLogsSource: config.otlpLogsSource,
          otlpLogsVariable: config.otlpLogsVariable,
        }
      : {}),
    otlpLogsEnabled: config.otlpLogsUrl !== undefined,
  };
}

export function makeServerConfigLoader(deps: ServerConfigLoaderDeps) {
  return Effect.fn("ws.loadServerConfig")(function* (options: LoadServerConfigOptions) {
    const keybindingsConfig = yield* deps.keybindings.loadConfigState;
    const currentProviders = yield* deps.providerRegistry.getProviders;
    const commandProviders = options.usageLimitsCommand
      ? withUsageLimitsCommands(currentProviders)
      : currentProviders;
    const providers = options.workspaceSnapshotsOnDemand
      ? withoutWorkspaceSnapshots(commandProviders, options.catalogsPerCwd, options.catalogDigests)
      : commandProviders;
    const driverMetadata = yield* SettingsDriverMetadataRef;
    const settings = ServerSettings.redactServerSettingsForClient(
      yield* deps.serverSettings.getSettings,
      deps.settingsClient,
      driverMetadata,
    );
    const environment = yield* deps.serverEnvironment.getDescriptor;
    const bundledApps = yield* BundledApps;
    const auth = yield* deps.serverAuth.getDescriptor();
    const scratchWorkspaceRoot = yield* deps.managedFolders.scratchRoot;
    const lastEventLoopStall = yield* deps.eventLoopMonitor.latestNoticeableStall;
    const discovery = yield* resolveOpenDiscoveryForConfig({
      editors: deps.externalLauncher.resolveAvailableEditors(),
      fileManagerRevealKind: deps.externalLauncher.resolveFileManagerRevealKind(),
      remoteOpenTargets: options.deferNetworkDiscovery
        ? Effect.succeed([])
        : deps.remoteOpenTargets.resolveTargets(),
      directEndpoints: options.deferNetworkDiscovery
        ? deps.directEndpoints.resolveAvailable()
        : deps.directEndpoints.resolve(),
    });

    return {
      environment,
      ...(bundledApps === undefined ? {} : { bundledApps }),
      managedSkillsSupported: yield* managedSkillsSupported,
      managedPiPackagesSupported: yield* managedPiPackagesSupported,
      auth,
      cwd: deps.config.cwd,
      databasePath: deps.config.dbPath,
      hostname: yield* HostProcess.Hostname,
      keybindingsConfigPath: deps.config.keybindingsConfigPath,
      keybindings: keybindingsConfig.keybindings,
      issues: keybindingsConfig.issues,
      providers,
      ...discovery,
      observability: buildObservabilityConfig(deps.config),
      settings,
      shellResumeCompletionMarker: true,
      shellThreadFamilies: true,
      threadLinkMetadata: true,
      shellOlderSettled: true,
      threadResumeCompletionMarker: true,
      threadSnapshotPagination: true,
      threadFind: true,
      threadFindProgressive: true,
      secretProviderSettings: true,
      secretReferences: true,
      secretRequestReferences: true,
      featureFlags: {
        secretProviders: deps.featureFlags.secretProviders,
      },
      ...Option.match(scratchWorkspaceRoot, {
        onNone: () => ({}),
        onSome: (root) => ({ scratchWorkspaceRoot: root }),
      }),
      newProjectsRoot: deps.managedFolders.namedProjectsRoot,
      ...(lastEventLoopStall === undefined ? {} : { lastEventLoopStall }),
      serverTime: DateTime.formatIso(yield* DateTime.now),
    };
  });
}

export type RefreshServerProvidersInput = typeof WsServerRefreshProvidersRpc.payloadSchema.Type;

export interface ServerProviderRefreshDeps {
  readonly providerRegistry: Pick<
    ProviderRegistry.ProviderRegistry["Service"],
    | "refreshModelCatalog"
    | "invalidateModelCaches"
    | "refreshWorkspaceSnapshot"
    | "reloadSecretsAndRefresh"
    | "refreshInstance"
    | "refresh"
  >;
  readonly providerInstances: Pick<
    ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
    "listInstances" | "getInstance"
  >;
  readonly projectService: Pick<ProjectService.ProjectService["Service"], "workspaceScanDirectory">;
  readonly secretResolver: SecretResolver.SecretResolver["Service"];
  readonly serverSettings: Pick<ServerSettings.ServerSettingsService["Service"], "getSettings">;
}

// Request instrumentation already owns the span; keep these helpers in that context.
const refreshInstanceModels = Effect.fnUntraced(function* (
  input: Pick<RefreshServerProvidersInput, "instanceId">,
  initialProviders: ReadonlyArray<ServerProvider>,
  deps: Pick<ServerProviderRefreshDeps, "providerInstances" | "providerRegistry">,
) {
  let providers = initialProviders;
  const instances = yield* deps.providerInstances.listInstances;
  for (const instance of instances) {
    if (
      !instance.refreshModels ||
      (input.instanceId !== undefined && input.instanceId !== instance.instanceId) ||
      !providers.some(
        (provider) =>
          provider.instanceId === instance.instanceId && provider.enabled && provider.installed,
      )
    )
      continue;
    yield* instance.refreshModels().pipe(
      Effect.mapError(
        (error) =>
          new ProviderSetupError({
            instanceId: instance.instanceId,
            operation: "refresh-models",
            detail: error.detail,
          }),
      ),
    );
    providers = yield* deps.providerRegistry.refreshInstance(instance.instanceId);
  }
  return providers;
});

const shapeOnDemandProviders = Effect.fnUntraced(function* (
  input: RefreshServerProvidersInput,
  providers: ReadonlyArray<ServerProvider>,
  providerInstances: Pick<
    ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
    "getInstance"
  >,
) {
  const { instanceId, cwd } = input;
  const commandProviders =
    input.usageLimitsCommand === true ? withUsageLimitsCommands(providers) : providers;
  if (instanceId === undefined || cwd === undefined) {
    return { providers: withoutWorkspaceSnapshots(commandProviders) };
  }
  const catalogOnDemand =
    input.providerCatalogsOnDemand === true &&
    (yield* providerInstances.getInstance(instanceId))?.snapshotForCwd !== undefined;
  return {
    providers: commandProviders
      .filter((provider) => provider.instanceId === instanceId)
      .map((provider) => {
        const catalog =
          catalogOnDemand && input.machineCatalog === true
            ? machineCatalogNames(provider)
            : undefined;
        return {
          ...provider,
          // Callers read only the cwd snapshot; the config stream carries the rest.
          models: [],
          slashCommands: catalog?.slashCommands ?? [],
          skills: catalog?.skills ?? [],
          ...(catalog === undefined ? {} : { catalogDigest: machineCatalogDigest(provider) }),
          workspaceSnapshots: workspaceSnapshotOrCatalog(provider, cwd, catalogOnDemand),
        };
      }),
  };
});

// Request instrumentation already owns the span; keep this helper in that context.
export const refreshServerProviders = Effect.fnUntraced(function* (
  input: RefreshServerProvidersInput,
  deps: ServerProviderRefreshDeps,
) {
  if (input.modelCatalogOnly === true) {
    yield* deps.providerRegistry.refreshModelCatalog;
    return { providers: [] };
  }
  if (input.refreshModels) {
    yield* deps.providerRegistry.invalidateModelCaches({
      instanceId: input.instanceId,
      cwd: input.cwd,
      fresh: input.fresh,
    });
  }
  if (input.reloadSecrets === true && input.instanceId === undefined) {
    yield* invalidateSettingsSecrets(deps.secretResolver, deps.serverSettings.getSettings);
  }
  let providers = yield* input.cwd !== undefined && input.instanceId !== undefined
    ? deps.providerRegistry.refreshWorkspaceSnapshot({
        instanceId: input.instanceId,
        cwd: input.cwd,
        scanCwd: yield* deps.projectService.workspaceScanDirectory(input.cwd),
        fresh: input.fresh === true,
      })
    : input.reloadSecrets === true
      ? deps.providerRegistry.reloadSecretsAndRefresh(input.instanceId)
      : input.instanceId !== undefined
        ? deps.providerRegistry.refreshInstance(input.instanceId)
        : deps.providerRegistry.refresh();
  if (input.refreshModels) {
    providers = yield* refreshInstanceModels(input, providers, deps);
  }
  const { instanceId, cwd } = input;
  if (input.omitProviders === true && (instanceId === undefined || cwd === undefined)) {
    return { providers: [] };
  }
  if (input.workspaceSnapshotsOnDemand !== true) return { providers };
  return yield* shapeOnDemandProviders(input, providers, deps.providerInstances);
});
