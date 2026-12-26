import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
} from "@exodus/contracts/access";
import { ProviderSetupError } from "@exodus/contracts/execution";
import {
  BackupError,
  ServerProviderUpdateError,
  ServerSettingsError,
  type ServerSettingsPatch,
  type ServerSettings as ServerSettingsValue,
} from "@exodus/contracts/host";
import { RpcClientId } from "@exodus/contracts/protocol/identity";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as SecretResolver from "@exodus/secret-provider-core/server/SecretResolver";
import { withModelThinkingLevel } from "@exodus/shared/model";
import * as FeatureFlags from "@exodus/shared/FeatureFlags";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type { RpcGroup } from "effect/rpc";

import * as EnvironmentAuth from "../../../access/session/EnvironmentAuth.ts";
import { verifyHumanOperatePrincipal } from "../../../access/session/HumanPrincipal.ts";
import { SqliteMigrator } from "../../../platform/sqlite/SqliteMigrationSupport.ts";
import {
  defaultHomeDirectory,
  refuseOnlineRestore,
  verifyBackup,
} from "../../../platform/sqlite/backup/BackupRestore.ts";
import * as PairingGrantStore from "../../../access/session/store/PairingGrantStore.ts";
import * as SessionStore from "../../../access/session/store/SessionStore.ts";
import * as BackgroundPolicy from "../../../host/perception/BackgroundPolicy.ts";
import * as NpmRelease from "../../../host/connection/update/npmRelease.ts";
import * as ServerSelfUpdate from "../../../host/connection/update/selfUpdate.ts";
import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import { remoteSshDeviceHosts } from "../../../workspace/device/hosts/localSshDeviceHost.ts";
import * as ProcessDiagnostics from "../../../host/diagnostics/ProcessDiagnostics.ts";
import { includeLocalPiOwnerDiagnostics } from "./localPiOwnerDiagnostics.ts";
import * as ProcessResourceMonitor from "../../../host/diagnostics/ProcessResourceMonitor.ts";
import * as TraceDiagnostics from "../../../host/diagnostics/TraceDiagnostics.ts";
import * as DirectEndpoints from "../../../host/connection/endpoints/DirectEndpoints.ts";
import * as RemoteOpenTargets from "../../../host/connection/endpoints/RemoteOpenTargets.ts";
import * as ServerEnvironment from "../../../host/connection/endpoints/ServerEnvironment.ts";
import * as EnvironmentTheme from "../../../host/settings/environmentTheme.ts";
import * as Keybindings from "../../../host/settings/keybindings.ts";
import * as EventLoopMonitor from "../../../host/diagnostics/metrics/EventLoopMonitor.ts";
import * as OtlpEndpointCheck from "../../../host/diagnostics/tracing/OtlpEndpointCheck.ts";
import * as DatabaseStorage from "../../../host/diagnostics/maintenancePorts.ts";
import * as ExternalLauncher from "../../../platform/process/externalLauncher.ts";
import * as ManagedProjectFolders from "../../../workspace/project/store/ManagedProjectFolders.ts";
import * as ProjectService from "../../../workspace/project/store/ProjectService.ts";
import * as ProviderAuthService from "../../../execution/provider/credentials/ProviderAuthService.ts";
import * as ProviderInstanceRegistry from "../../../execution/provider/registry/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../../../execution/provider/registry/ProviderRegistry.ts";
import * as HostResources from "../../../host/perception/telemetry/HostResources.ts";
import * as ResourceTelemetry from "../../../host/perception/telemetry/ResourceTelemetry.ts";
import * as SecretCheck from "../../../access/secrets/SecretCheck.ts";
import * as ServerLifecycleEvents from "../../../platform/lifecycle/serverLifecycleEvents.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import { SettingsDriverMetadataRef } from "../../../host/settings/settingsDriverMetadata.ts";
import * as SourceControlDiscovery from "../../../workspace/source-control/forge/SourceControlDiscovery.ts";
import * as StorageCleanup from "../../../host/diagnostics/maintenancePorts.ts";
import * as TextGenerators from "../../../execution/provider/text-generation/TextGenerators.ts";
import * as UsageService from "../../../execution/usage/UsageService.ts";
import { withLateConfigDiscovery } from "../session/environmentDiscovery.ts";
import type { ServerSystemDevicePreviewRpcGroup } from "../session/rpcSessionSetup.ts";
import {
  makeServerConfigLoader,
  refreshServerProviders,
  withoutWorkspaceSnapshots,
} from "../session/serverConfigSnapshot.ts";
import {
  subscribeAuthAccessStream,
  subscribeResourceTelemetryStream,
  subscribeServerConfigStream,
  subscribeServerLifecycleStream,
} from "../streams/serverSubscriptions.ts";
import {
  makeWorkspacePreviewHandlers,
  workspaceConversionHandlers,
  type WorkspacePreviewRpcDependencies,
} from "./workspaceToolHandlers.ts";

const requireConfirmedHuman = (session: EnvironmentAuth.AuthenticatedSession) => {
  const human = verifyHumanOperatePrincipal(session);
  return human === undefined
    ? Effect.fail(
        new EnvironmentAuthorizationError({
          message: "Backup and restore require a confirmed human session.",
          requiredScope: AuthOrchestrationOperateScope,
        }),
      )
    : Effect.void;
};

export const readBackupMigrationHead = Effect.fn("ws.backup.readMigrationHead")(function* () {
  const migrator = yield* SqliteMigrator;
  if (migrator === undefined) {
    return yield* new BackupError({
      code: "RESTORE_FAILED",
      detail: "The database migration registry is unavailable. Nothing was changed.",
    });
  }
  return migrator.buildMigrationHead;
});

const prepareSettingsPatch = Effect.fn("ws.settings.preparePatch")(function* (
  patch: ServerSettingsPatch,
  providerRegistry: ProviderRegistry.ProviderRegistry["Service"],
) {
  const deviceHosts = patch.deviceHosts
    ? yield* remoteSshDeviceHosts(patch.deviceHosts)
    : undefined;
  const nextPatch = { ...patch, ...(deviceHosts ? { deviceHosts } : {}) };
  // Resolve the exact instance and slug reported by the Host, not just a
  // driver's name. An options-only update could race a model switch.
  for (const field of ["textGenerationModelSelection", "fallbackModelSelection"] as const) {
    const target = patch[field];
    const levels = target?.options?.filter(
      (o) => o.id === "thinking" || o.id === "reasoningEffort",
    );
    if (!target || !levels?.length) continue;
    const error = new ServerSettingsError({ operation: "normalize", settingsPath: field });
    const level = levels[0]?.value;
    if (!target.instanceId || !target.model || levels.length !== 1 || typeof level !== "string")
      return yield* error;
    const provider = (yield* providerRegistry.getProviders).find(
      (p) => p.instanceId === target.instanceId,
    );
    const model = provider?.models.find((m) => m.slug === target.model);
    if (!provider?.enabled || !model || model.supportsTextGeneration === false) return yield* error;
    const next = withModelThinkingLevel(
      {
        instanceId: target.instanceId,
        model: target.model,
        options: target.options ?? [],
      },
      model.capabilities,
      level,
    );
    if (!next) return yield* error;
    nextPatch[field] = next;
  }
  return nextPatch;
});

type SystemDevicePreviewHandlers = RpcGroup.HandlersFrom<
  RpcGroup.Rpcs<typeof ServerSystemDevicePreviewRpcGroup>
>;

interface SystemDevicePreviewRpcDependencies extends WorkspacePreviewRpcDependencies {
  readonly settingsClient: { readonly secretReferences: boolean };
}

const providerAndAuthHandlersFor = (deps: {
  readonly currentSessionId: EnvironmentAuth.AuthenticatedSession["sessionId"];
  readonly providerRegistry: ProviderRegistry.ProviderRegistry["Service"];
  readonly providerInstances: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"];
  readonly providerAuth: ProviderAuthService.ProviderAuthService["Service"];
  readonly projectService: ProjectService.ProjectService["Service"];
  readonly secretResolver: SecretResolver.SecretResolver["Service"];
  readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
}) =>
  ({
    [WS_METHODS.serverRefreshProviders]: (input) =>
      refreshServerProviders(input, {
        providerRegistry: deps.providerRegistry,
        providerInstances: deps.providerInstances,
        projectService: deps.projectService,
        secretResolver: deps.secretResolver,
        serverSettings: deps.serverSettings,
      }),
    [WS_METHODS.serverUpdateProvider]: ({ provider }) =>
      Effect.fail(
        new ServerProviderUpdateError({
          provider,
          reason: "In-app provider updates are disabled; Exodus uses the pinned runtime.",
        }),
      ),
    [WS_METHODS.providerConsumeResetCredit]:
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(function* (input) {
        const instance = yield* deps.providerInstances.getInstance(input.instanceId);
        if (instance === undefined || !instance.enabled) {
          return yield* new ProviderSetupError({
            instanceId: input.instanceId,
            operation: "consume-reset-credit",
            detail: instance ? "This provider is disabled." : "Provider instance not found.",
          });
        }
        if (instance.consumeResetCredit === undefined) {
          return yield* new ProviderSetupError({
            instanceId: input.instanceId,
            operation: "consume-reset-credit",
            detail: "This provider does not bank reset credits.",
          });
        }
        const outcome = yield* instance.consumeResetCredit(input.creditId).pipe(
          Effect.mapError(
            (error) =>
              new ProviderSetupError({
                instanceId: input.instanceId,
                operation: "consume-reset-credit",
                detail: error.detail,
                cause: error,
              }),
          ),
        );
        return { outcome };
      }),
    [WS_METHODS.providerAuthStart]: (input) =>
      deps.providerAuth.start(input, deps.currentSessionId),
    [WS_METHODS.providerAuthRespond]: (input) =>
      Effect.annotateCurrentSpan({ instanceId: input.instanceId }).pipe(
        Effect.andThen(deps.providerAuth.respond(input, deps.currentSessionId)),
      ),
    [WS_METHODS.providerAuthComplete]: (input) =>
      deps.providerAuth.complete(input, deps.currentSessionId),
    [WS_METHODS.providerAuthCancel]: (input) =>
      deps.providerAuth.cancel(input, deps.currentSessionId),
    [WS_METHODS.providerAuthRemoveMethod]: (input) => deps.providerAuth.removeMethod(input),
    [WS_METHODS.providerAuthLogout]: (input) => deps.providerAuth.logout(input),
    [WS_METHODS.providerAuthSubscribe]: (input) =>
      deps.providerAuth.subscribe(input, deps.currentSessionId),
  }) satisfies Pick<
    SystemDevicePreviewHandlers,
    | typeof WS_METHODS.serverRefreshProviders
    | typeof WS_METHODS.serverUpdateProvider
    | typeof WS_METHODS.providerConsumeResetCredit
    | typeof WS_METHODS.providerAuthStart
    | typeof WS_METHODS.providerAuthRespond
    | typeof WS_METHODS.providerAuthComplete
    | typeof WS_METHODS.providerAuthCancel
    | typeof WS_METHODS.providerAuthRemoveMethod
    | typeof WS_METHODS.providerAuthLogout
    | typeof WS_METHODS.providerAuthSubscribe
  >;

const serverManagementHandlersFor = (deps: {
  readonly serverSelfUpdate: ServerSelfUpdate.ServerSelfUpdate["Service"];
  readonly npmRelease: NpmRelease.NpmRelease["Service"];
  readonly keybindings: Keybindings.Keybindings["Service"];
  readonly storageCleanup: StorageCleanup.StorageCleanup["Service"];
  readonly databaseStorage: DatabaseStorage.DatabaseStorage["Service"];
  readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
  readonly providerRegistry: ProviderRegistry.ProviderRegistry["Service"];
  readonly deviceHostContext: Context.Context<
    Effect.Services<ReturnType<typeof remoteSshDeviceHosts>>
  >;
  readonly redactSettings: (settings: ServerSettingsValue) => ServerSettingsValue;
}) =>
  ({
    [WS_METHODS.serverUpdateServer]: (input) => deps.serverSelfUpdate.update(input),
    [WS_METHODS.serverGetNpmRelease]: (input) => deps.npmRelease.get(input),
    [WS_METHODS.serverUpdateServerWithProgress]: (input) =>
      ServerSelfUpdate.updateProgressStream(deps.serverSelfUpdate, input),
    [WS_METHODS.serverCommitDesktopUpdate]: (input) =>
      deps.serverSelfUpdate.commitDesktopUpdate(input.requestId),
    [WS_METHODS.serverUpsertKeybinding]:
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(function* (rule) {
        return yield* deps.keybindings.upsertKeybindingRule(rule);
      }),
    [WS_METHODS.serverRemoveKeybinding]:
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(function* (rule) {
        return yield* deps.keybindings.removeKeybindingRule(rule);
      }),
    [WS_METHODS.serverRunStorageCleanup]: () => deps.storageCleanup.runNow,
    [WS_METHODS.serverGetStorageCleanupReport]: () => deps.storageCleanup.reports,
    [WS_METHODS.serverGetDatabaseStorage]: () => deps.databaseStorage.status,
    [WS_METHODS.serverReclaimDatabaseSpace]: () => deps.databaseStorage.requestReclaim,
    [WS_METHODS.serverGetSettings]: () =>
      Effect.map(deps.serverSettings.getSettings, deps.redactSettings),
    [WS_METHODS.serverUpdateSettings]:
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(function* ({ patch, providerInstanceMutation }) {
        const nextPatch = yield* prepareSettingsPatch(patch, deps.providerRegistry).pipe(
          Effect.provide(deps.deviceHostContext),
        );
        const settings = yield* providerInstanceMutation === undefined
          ? deps.serverSettings.updateSettings(nextPatch)
          : deps.serverSettings.updateProviderInstance(providerInstanceMutation, nextPatch);
        return deps.redactSettings(settings);
      }),
  }) satisfies Pick<
    SystemDevicePreviewHandlers,
    | typeof WS_METHODS.serverUpdateServer
    | typeof WS_METHODS.serverGetNpmRelease
    | typeof WS_METHODS.serverUpdateServerWithProgress
    | typeof WS_METHODS.serverCommitDesktopUpdate
    | typeof WS_METHODS.serverUpsertKeybinding
    | typeof WS_METHODS.serverRemoveKeybinding
    | typeof WS_METHODS.serverRunStorageCleanup
    | typeof WS_METHODS.serverGetStorageCleanupReport
    | typeof WS_METHODS.serverGetDatabaseStorage
    | typeof WS_METHODS.serverReclaimDatabaseSpace
    | typeof WS_METHODS.serverGetSettings
    | typeof WS_METHODS.serverUpdateSettings
  >;

const diagnosticsAndTelemetryHandlersFor = (deps: {
  readonly currentSession: EnvironmentAuth.AuthenticatedSession;
  readonly config: ServerConfig.ServerConfig["Service"];
  readonly sourceControlDiscovery: SourceControlDiscovery.SourceControlDiscovery["Service"];
  readonly secretCheck: SecretCheck.SecretCheck["Service"];
  readonly processDiagnostics: ProcessDiagnostics.ProcessDiagnostics["Service"];
  readonly hostResources: HostResources.HostResources["Service"];
  readonly processResourceMonitor: ProcessResourceMonitor.ProcessResourceMonitor["Service"];
  readonly resourceTelemetry: ResourceTelemetry.ResourceTelemetry["Service"];
  readonly providerInstances: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"];
  readonly usage: UsageService.UsageService["Service"];
  readonly otlpEndpointCheck: OtlpEndpointCheck.OtlpEndpointCheck["Service"];
  readonly textGenerators: TextGenerators.TextGenerators["Service"];
  readonly rpcClientIds: Ref.Ref<Set<RpcClientId>>;
  readonly backgroundPolicy: BackgroundPolicy.BackgroundPolicy["Service"];
}) =>
  ({
    [WS_METHODS.serverDiscoverSourceControl]: (_input) => deps.sourceControlDiscovery.discover,
    [WS_METHODS.serverCheckSecretSource]: (input) => deps.secretCheck.check(input.source),
    [WS_METHODS.serverGetTraceDiagnostics]: (_input) =>
      TraceDiagnostics.readTraceDiagnostics({
        traceFilePath: deps.config.serverTracePath,
        maxFiles: deps.config.traceMaxFiles,
      }),
    [WS_METHODS.serverGetProcessDiagnostics]: (_input) =>
      includeLocalPiOwnerDiagnostics(deps.config, deps.currentSession, deps.processDiagnostics),
    [WS_METHODS.serverGetHostResources]: (_input) => deps.hostResources.read,
    [WS_METHODS.serverGetProcessResourceHistory]: (input) =>
      deps.processResourceMonitor.readHistory(input),
    [WS_METHODS.serverGetResourceTelemetryHistory]: (input) =>
      deps.resourceTelemetry.readHistory(input),
    [WS_METHODS.serverGetProviderQuotas]: () =>
      ProviderInstanceRegistry.readProviderQuotas(deps.providerInstances),
    [WS_METHODS.serverGetUsageSummary]: (input) => deps.usage.readSummary(input),
    [WS_METHODS.serverRefreshUsageRates]: (_input) => deps.usage.refreshRates,
    [WS_METHODS.serverRetryResourceTelemetry]: (_input) => deps.resourceTelemetry.retry,
    [WS_METHODS.serverCheckOtlpEndpoint]: (input) => deps.otlpEndpointCheck.check(input),
    [WS_METHODS.serverListTextGeneratorModels]: (input) => deps.textGenerators.listModels(input),
    [WS_METHODS.serverSignalProcess]: (input) => deps.processDiagnostics.signal(input),
    [WS_METHODS.serverReportClientActivity]: (input, metadata) =>
      Ref.update(deps.rpcClientIds, (clientIds) => {
        const next = new Set(clientIds);
        next.add(RpcClientId.make(metadata.client.id));
        return next;
      }).pipe(
        Effect.andThen(
          deps.backgroundPolicy.reportClientActivity(
            deps.currentSession.sessionId,
            RpcClientId.make(metadata.client.id),
            input,
          ),
        ),
      ),
  }) satisfies Pick<
    SystemDevicePreviewHandlers,
    | typeof WS_METHODS.serverDiscoverSourceControl
    | typeof WS_METHODS.serverCheckSecretSource
    | typeof WS_METHODS.serverGetTraceDiagnostics
    | typeof WS_METHODS.serverGetProcessDiagnostics
    | typeof WS_METHODS.serverGetHostResources
    | typeof WS_METHODS.serverGetProcessResourceHistory
    | typeof WS_METHODS.serverGetResourceTelemetryHistory
    | typeof WS_METHODS.serverGetProviderQuotas
    | typeof WS_METHODS.serverGetUsageSummary
    | typeof WS_METHODS.serverRefreshUsageRates
    | typeof WS_METHODS.serverRetryResourceTelemetry
    | typeof WS_METHODS.serverCheckOtlpEndpoint
    | typeof WS_METHODS.serverListTextGeneratorModels
    | typeof WS_METHODS.serverSignalProcess
    | typeof WS_METHODS.serverReportClientActivity
  >;

const backupHandlersFor = (
  currentSession: EnvironmentAuth.AuthenticatedSession,
  storageCleanup: StorageCleanup.StorageCleanup["Service"],
  config: ServerConfig.ServerConfig["Service"],
) =>
  ({
    [WS_METHODS.backupCreate]: (input) =>
      requireConfirmedHuman(currentSession).pipe(
        Effect.andThen(storageCleanup.createBackup(input)),
      ),
    [WS_METHODS.backupManage]: (input) =>
      requireConfirmedHuman(currentSession).pipe(
        Effect.andThen(storageCleanup.manageBackup(input)),
      ),
    [WS_METHODS.backupVerify]: (input) =>
      requireConfirmedHuman(currentSession).pipe(
        Effect.andThen(
          Effect.flatMap(readBackupMigrationHead(), (buildMigrationHead) =>
            verifyBackup({
              archivePath: input.archivePath,
              homeDir: defaultHomeDirectory(),
              buildMigrationHead,
              ...(input.passphrase === undefined ? {} : { passphrase: input.passphrase }),
              ...(input.restorePreview === undefined
                ? {}
                : { restorePreview: input.restorePreview, protectedBaseDir: config.baseDir }),
            }),
          ),
        ),
      ),
    [WS_METHODS.backupRestore]: (_input) =>
      requireConfirmedHuman(currentSession).pipe(Effect.andThen(refuseOnlineRestore)),
  }) satisfies Pick<
    SystemDevicePreviewHandlers,
    | typeof WS_METHODS.backupCreate
    | typeof WS_METHODS.backupManage
    | typeof WS_METHODS.backupVerify
    | typeof WS_METHODS.backupRestore
  >;

// Service acquisition runs inside the ws.handlers.systemDevicePreview span.
const acquireSystemDevicePreviewServices = Effect.fnUntraced(function* (
  deps: SystemDevicePreviewRpcDependencies,
) {
  const currentSessionId = deps.currentSession.sessionId;
  const projectService = yield* ProjectService.ProjectService;
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const eventLoopMonitor = yield* EventLoopMonitor.EventLoopMonitor;
  const deviceHostContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof remoteSshDeviceHosts>>>();
  const usage = yield* UsageService.UsageService;
  const keybindings = yield* Keybindings.Keybindings;
  const featureFlags = yield* FeatureFlags.FeatureFlags;
  const environmentTheme = yield* EnvironmentTheme.EnvironmentThemeService;
  const externalLauncher = yield* ExternalLauncher.ExternalLauncher;
  const remoteOpenTargets = yield* RemoteOpenTargets.RemoteOpenTargets;
  const directEndpoints = yield* DirectEndpoints.DirectEndpoints;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const providerAuth = yield* ProviderAuthService.ProviderAuthService;
  const serverSelfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
  const npmRelease = yield* NpmRelease.NpmRelease;
  const config = yield* ServerConfig.ServerConfig;
  const lifecycleEvents = yield* ServerLifecycleEvents.ServerLifecycleEvents;
  const storageCleanup = yield* StorageCleanup.StorageCleanup;
  const databaseStorage = yield* DatabaseStorage.DatabaseStorage;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const driverMetadata = yield* SettingsDriverMetadataRef;
  const secretResolver = yield* SecretResolver.SecretResolver;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const rpcClientIds = yield* Ref.make(new Set<RpcClientId>());
  yield* Effect.addFinalizer(() =>
    Ref.get(rpcClientIds).pipe(
      Effect.flatMap((clientIds) =>
        Effect.forEach(
          clientIds,
          (clientId) => backgroundPolicy.removeRpcClient(currentSessionId, clientId),
          { discard: true },
        ),
      ),
      Effect.ignore,
    ),
  );
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const sourceControlDiscovery = yield* SourceControlDiscovery.SourceControlDiscovery;
  const secretCheck = yield* SecretCheck.SecretCheck;
  const otlpEndpointCheck = yield* OtlpEndpointCheck.OtlpEndpointCheck;
  const textGenerators = yield* TextGenerators.TextGenerators;
  const bootstrapCredentials = yield* PairingGrantStore.PairingGrantStore;
  const sessions = yield* SessionStore.SessionStore;
  const processDiagnostics = yield* ProcessDiagnostics.ProcessDiagnostics;
  const hostResources = yield* HostResources.HostResources;
  const processResourceMonitor = yield* ProcessResourceMonitor.ProcessResourceMonitor;
  const resourceTelemetry = yield* ResourceTelemetry.ResourceTelemetry;
  const loadServerConfig = makeServerConfigLoader({
    config,
    keybindings,
    providerRegistry,
    serverSettings,
    settingsClient: deps.settingsClient,
    serverEnvironment,
    serverAuth,
    managedFolders,
    eventLoopMonitor,
    externalLauncher,
    remoteOpenTargets,
    directEndpoints,
    featureFlags,
  });
  return {
    currentSessionId,
    projectService,
    deviceHostContext,
    usage,
    keybindings,
    environmentTheme,
    externalLauncher,
    remoteOpenTargets,
    directEndpoints,
    providerRegistry,
    providerInstances,
    providerAuth,
    serverSelfUpdate,
    npmRelease,
    config,
    lifecycleEvents,
    storageCleanup,
    databaseStorage,
    serverSettings,
    redactSettings: (settings: ServerSettingsValue) =>
      ServerSettings.redactServerSettingsForClient(settings, deps.settingsClient, driverMetadata),
    secretResolver,
    backgroundPolicy,
    rpcClientIds,
    serverAuth,
    sourceControlDiscovery,
    secretCheck,
    otlpEndpointCheck,
    textGenerators,
    bootstrapCredentials,
    sessions,
    processDiagnostics,
    hostResources,
    processResourceMonitor,
    resourceTelemetry,
    loadServerConfig,
  };
});

export const makeSystemDevicePreviewHandlers = Effect.fn("ws.handlers.systemDevicePreview")(
  function* (deps: SystemDevicePreviewRpcDependencies) {
    const services = yield* acquireSystemDevicePreviewServices(deps);
    const workspacePreviewHandlers = yield* makeWorkspacePreviewHandlers(deps);
    return {
      [WS_METHODS.serverProbe]: (_input) =>
        Effect.map(DateTime.now, (now) => ({ serverTime: DateTime.formatIso(now) })),
      [WS_METHODS.serverGetConfig]: (_input) =>
        services.loadServerConfig({
          usageLimitsCommand: false,
          workspaceSnapshotsOnDemand: false,
          deferNetworkDiscovery: false,
        }),
      ...providerAndAuthHandlersFor(services),
      ...serverManagementHandlersFor(services),
      ...diagnosticsAndTelemetryHandlersFor({ ...services, currentSession: deps.currentSession }),
      ...workspacePreviewHandlers,
      [WS_METHODS.subscribeServerConfig]: (input) =>
        subscribeServerConfigStream(input, {
          ...services,
          settingsClient: deps.settingsClient,
          withLateConfigDiscovery,
          withoutWorkspaceSnapshots,
        }),
      [WS_METHODS.subscribeServerLifecycle]: (_input) =>
        subscribeServerLifecycleStream(services.lifecycleEvents),
      [WS_METHODS.subscribeAuthAccess]: (_input) => subscribeAuthAccessStream(services),
      [WS_METHODS.subscribeResourceTelemetry]: (_input) =>
        subscribeResourceTelemetryStream(services.resourceTelemetry),
      ...(yield* workspaceConversionHandlers(services.projectService)),
      ...backupHandlersFor(deps.currentSession, services.storageCleanup, services.config),
    } satisfies SystemDevicePreviewHandlers;
  },
);
