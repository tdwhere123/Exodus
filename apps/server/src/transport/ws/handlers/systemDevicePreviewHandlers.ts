import { AuthOrchestrationOperateScope, EnvironmentAuthorizationError } from "@exodus/contracts/access";
import { FormatConversionError, type FormatConversionRequest } from "@exodus/contracts/content";
import { ProviderSetupError } from "@exodus/contracts/execution";
import { BackupError, type ServerSettings as ServerSettingsValue } from "@exodus/contracts/host";
import { RpcClientId } from "@exodus/contracts/protocol/identity";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as SecretResolver from "@exodus/secret-provider-core/server/SecretResolver";
import * as FeatureFlags from "@exodus/shared/FeatureFlags";
import * as RelayClient from "@exodus/shared/relayClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Ref from "effect/Ref";
import type { RpcGroup } from "effect/rpc";

import * as EnvironmentAuth from "../../../access/session/EnvironmentAuth.ts";
import { verifyHumanOperatePrincipal } from "../../../access/session/HumanPrincipal.ts";
import { SqliteMigrator } from "../../../platform/sqlite/SqliteMigrationSupport.ts";
import { authorizedProjectRoots } from "../../../content/conversion/pathAccess.ts";
import { convertAuthorized, probeConverters } from "../../../content/conversion/FormatConversion.ts";
import {
  createBackup,
  defaultHomeDirectory,
  refuseOnlineRestore,
  verifyBackup,
} from "../../../platform/sqlite/backup/BackupRestore.ts";
import * as PairingGrantStore from "../../../access/session/store/PairingGrantStore.ts";
import { requiredScopeForDeviceList } from "../../../access/session/RpcAuthorization.ts";
import * as SessionStore from "../../../access/session/store/SessionStore.ts";
import * as BackgroundPolicy from "../../../host/perception/BackgroundPolicy.ts";
import * as NpmRelease from "../../../host/connection/update/npmRelease.ts";
import * as ServerSelfUpdate from "../../../host/connection/update/selfUpdate.ts";
import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import * as DeviceService from "../../../workspace/device/service/DeviceService.ts";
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
import * as PreviewManager from "../../../workspace/preview/session/Manager.ts";
import * as PortScanner from "../../../workspace/preview/session/PortScanner.ts";
import type * as ServerBrowser from "../../../workspace/preview/browser/ServerBrowser.ts";
import * as ExternalLauncher from "../../../platform/process/externalLauncher.ts";
import * as ManagedProjectFolders from "../../../workspace/project/store/ManagedProjectFolders.ts";
import * as ProjectService from "../../../workspace/project/store/ProjectService.ts";
import * as WorkspaceFileSystem from "../../../workspace/files/fs/WorkspaceFileSystem.ts";
import { threadWorkspaceRoot } from "../../../workspace/project/worktrees/threadWorkspaceRoot.ts";
import * as ProviderAuthService from "../../../execution/provider/credentials/ProviderAuthService.ts";
import * as ProviderInstanceRegistry from "../../../execution/provider/registry/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../../../execution/provider/registry/ProviderRegistry.ts";
import * as ProviderMaintenanceRunner from "../../../execution/provider/installation/providerMaintenanceRunner.ts";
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
import { authorizeScopedEffect, type ServerSystemDevicePreviewRpcGroup } from "../session/rpcSessionSetup.ts";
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
  streamRelayClientInstall,
  subscribeDiscoveredLocalServersStream,
} from "../streams/subscriptionBridges.ts";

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

export const makeSystemDevicePreviewHandlers = Effect.fn("ws.handlers.systemDevicePreview")(
  function* (deps: {
    readonly currentSession: EnvironmentAuth.AuthenticatedSession;
    readonly serverBrowser: ServerBrowser.ServerBrowser["Service"];
    readonly reportProfiles: ServerBrowser.ProfileReporter;
    readonly settingsClient: { readonly secretReferences: boolean };
  }) {
    const currentSessionId = deps.currentSession.sessionId;
    const projectService = yield* ProjectService.ProjectService;
    const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const eventLoopMonitor = yield* EventLoopMonitor.EventLoopMonitor;
    const deviceService = yield* DeviceService.DeviceService;
    const deviceHostContext =
      yield* Effect.context<Effect.Services<ReturnType<typeof remoteSshDeviceHosts>>>();
    const usage = yield* UsageService.UsageService;
    const keybindings = yield* Keybindings.Keybindings;
    const featureFlags = yield* FeatureFlags.FeatureFlags;
    const environmentTheme = yield* EnvironmentTheme.EnvironmentThemeService;
    const externalLauncher = yield* ExternalLauncher.ExternalLauncher;
    const remoteOpenTargets = yield* RemoteOpenTargets.RemoteOpenTargets;
    const directEndpoints = yield* DirectEndpoints.DirectEndpoints;
    const previewManager = yield* PreviewManager.PreviewManager;
    const portDiscovery = yield* PortScanner.PortDiscovery;
    const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
    const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const providerMaintenanceRunner = yield* ProviderMaintenanceRunner.ProviderMaintenanceRunner;
    const providerAuth = yield* ProviderAuthService.ProviderAuthService;
    const serverSelfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
    const npmRelease = yield* NpmRelease.NpmRelease;
    const config = yield* ServerConfig.ServerConfig;
    const lifecycleEvents = yield* ServerLifecycleEvents.ServerLifecycleEvents;
    const storageCleanup = yield* StorageCleanup.StorageCleanup;
    const databaseStorage = yield* DatabaseStorage.DatabaseStorage;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const driverMetadata = yield* SettingsDriverMetadataRef;
    const redactSettings = (settings: ServerSettingsValue) =>
      ServerSettings.redactServerSettingsForClient(settings, deps.settingsClient, driverMetadata);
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
            {
              discard: true,
            },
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
    const relayClient = yield* RelayClient.RelayClient;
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

    const handlers = {
      [WS_METHODS.serverProbe]: (_input) =>
        Effect.map(DateTime.now, (now) => ({ serverTime: DateTime.formatIso(now) })),
      [WS_METHODS.serverGetConfig]: (_input) =>
        loadServerConfig({
          usageLimitsCommand: false,
          workspaceSnapshotsOnDemand: false,
          deferNetworkDiscovery: false,
        }),
      [WS_METHODS.serverRefreshProviders]: (input) =>
        refreshServerProviders(input, {
          providerRegistry,
          providerInstances,
          projectService,
          secretResolver,
          serverSettings,
        }),
      [WS_METHODS.serverUpdateProvider]: (input) => providerMaintenanceRunner.updateProvider(input),
      [WS_METHODS.providerConsumeResetCredit]:
        /* Request instrumentation already owns the span; keep this helper in that context. */
        Effect.fnUntraced(function* (input) {
          const instance = yield* providerInstances.getInstance(input.instanceId);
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
      [WS_METHODS.providerAuthStart]: (input) => providerAuth.start(input, currentSessionId),
      [WS_METHODS.providerAuthRespond]: (input) =>
        Effect.annotateCurrentSpan({ instanceId: input.instanceId }).pipe(
          Effect.andThen(providerAuth.respond(input, currentSessionId)),
        ),
      [WS_METHODS.providerAuthComplete]: (input) => providerAuth.complete(input, currentSessionId),
      [WS_METHODS.providerAuthCancel]: (input) => providerAuth.cancel(input, currentSessionId),
      [WS_METHODS.providerAuthRemoveMethod]: (input) => providerAuth.removeMethod(input),
      [WS_METHODS.providerAuthLogout]: (input) => providerAuth.logout(input),
      [WS_METHODS.providerAuthSubscribe]: (input) =>
        providerAuth.subscribe(input, currentSessionId),
      [WS_METHODS.serverUpdateServer]: (input) => serverSelfUpdate.update(input),
      [WS_METHODS.serverGetNpmRelease]: (input) => npmRelease.get(input),
      [WS_METHODS.serverUpdateServerWithProgress]: (input) =>
        ServerSelfUpdate.updateProgressStream(serverSelfUpdate, input),
      [WS_METHODS.serverCommitDesktopUpdate]: (input) =>
        serverSelfUpdate.commitDesktopUpdate(input.requestId),
      [WS_METHODS.serverUpsertKeybinding]:
        /* Request instrumentation already owns the span; keep this helper in that context. */
        Effect.fnUntraced(function* (rule) {
          return yield* keybindings.upsertKeybindingRule(rule);
        }),
      [WS_METHODS.serverRemoveKeybinding]:
        /* Request instrumentation already owns the span; keep this helper in that context. */
        Effect.fnUntraced(function* (rule) {
          return yield* keybindings.removeKeybindingRule(rule);
        }),
      [WS_METHODS.serverRunStorageCleanup]: () => storageCleanup.runNow,
      [WS_METHODS.serverGetStorageCleanupReport]: () => storageCleanup.reports,
      [WS_METHODS.serverGetDatabaseStorage]: () => databaseStorage.status,
      [WS_METHODS.serverReclaimDatabaseSpace]: () => databaseStorage.requestReclaim,
      [WS_METHODS.serverGetSettings]: () => Effect.map(serverSettings.getSettings, redactSettings),
      [WS_METHODS.serverUpdateSettings]:
        /* Request instrumentation already owns the span; keep this helper in that context. */
        Effect.fnUntraced(function* ({ patch, providerInstanceMutation }) {
          const deviceHosts = patch.deviceHosts
            ? yield* remoteSshDeviceHosts(patch.deviceHosts).pipe(Effect.provide(deviceHostContext))
            : undefined;
          const nextPatch = { ...patch, ...(deviceHosts ? { deviceHosts } : {}) };
          const settings = yield* providerInstanceMutation === undefined
            ? serverSettings.updateSettings(nextPatch)
            : serverSettings.updateProviderInstance(providerInstanceMutation, nextPatch);
          return redactSettings(settings);
        }),
      [WS_METHODS.serverDiscoverSourceControl]: (_input) => sourceControlDiscovery.discover,
      [WS_METHODS.serverCheckSecretSource]: (input) => secretCheck.check(input.source),
      [WS_METHODS.serverGetTraceDiagnostics]: (_input) =>
        TraceDiagnostics.readTraceDiagnostics({
          traceFilePath: config.serverTracePath,
          maxFiles: config.traceMaxFiles,
        }),
      [WS_METHODS.serverGetProcessDiagnostics]: (_input) =>
        includeLocalPiOwnerDiagnostics(config, deps.currentSession, processDiagnostics),
      [WS_METHODS.serverGetHostResources]: (_input) => hostResources.read,
      [WS_METHODS.serverGetProcessResourceHistory]: (input) =>
        processResourceMonitor.readHistory(input),
      [WS_METHODS.serverGetResourceTelemetryHistory]: (input) =>
        resourceTelemetry.readHistory(input),
      [WS_METHODS.serverGetUsageSummary]: (input) => usage.readSummary(input),
      [WS_METHODS.serverRefreshUsageRates]: (_input) => usage.refreshRates,
      [WS_METHODS.serverRetryResourceTelemetry]: (_input) => resourceTelemetry.retry,
      [WS_METHODS.serverCheckOtlpEndpoint]: (input) => otlpEndpointCheck.check(input),
      [WS_METHODS.serverListTextGeneratorModels]: (input) => textGenerators.listModels(input),
      [WS_METHODS.serverSignalProcess]: (input) => processDiagnostics.signal(input),
      [WS_METHODS.serverReportClientActivity]: (input, metadata) =>
        Ref.update(rpcClientIds, (clientIds) => {
          const next = new Set(clientIds);
          next.add(RpcClientId.make(metadata.client.id));
          return next;
        }).pipe(
          Effect.andThen(
            backgroundPolicy.reportClientActivity(
              currentSessionId,
              RpcClientId.make(metadata.client.id),
              input,
            ),
          ),
        ),
      [WS_METHODS.cloudGetRelayClientStatus]: (_input) => relayClient.resolve,
      [WS_METHODS.cloudInstallRelayClient]: (_input) => streamRelayClientInstall(relayClient),
      [WS_METHODS.previewOpen]: (input) => previewManager.open(input),
      [WS_METHODS.previewResize]: (input) => previewManager.resize(input),
      [WS_METHODS.previewAdjust]: (input) => previewManager.adjust(input),
      [WS_METHODS.previewClose]: (input) => previewManager.close(input),
      [WS_METHODS.previewList]: (input) => previewManager.list(input),
      [WS_METHODS.previewClearProfile]: (input) => deps.serverBrowser.clearProfile(input.profileId),
      [WS_METHODS.previewReportProfiles]: (input) => deps.reportProfiles(input),
      [WS_METHODS.previewReportStatus]: (input) => previewManager.reportStatus(input),
      [WS_METHODS.subscribePreviewEvents]: (_input) => previewManager.events,
      [WS_METHODS.deviceConfigure]: (input) => deviceService.configure(input),
      [WS_METHODS.deviceTestHost]: (input) => deviceService.testHost(input),
      [WS_METHODS.deviceEasAccount]: (input) => deviceService.easAccount(input),
      [WS_METHODS.deviceSimlockIdentity]: (input) => deviceService.simlockIdentity(input),
      [WS_METHODS.deviceList]: (input) =>
        input.inspectOnly && !input.updateTool
          ? deviceService.inspect
          : authorizeScopedEffect(
              deps.currentSession.scopes,
              requiredScopeForDeviceList(input),
              input.updateTool
                ? deviceService.updateTool(input.updateTool)
                : input.retryHostId
                  ? deviceService.retryHost(input.retryHostId)
                  : deviceService.list,
            ),
      [WS_METHODS.deviceOpen]: (input) =>
        threadWorkspaceRoot(input.threadId).pipe(
          Effect.flatMap((workspaceRoot) => deviceService.open(input, { workspaceRoot })),
        ),
      [WS_METHODS.deviceClose]: (input) => deviceService.close(input),
      [WS_METHODS.deviceShutdown]: (input) => deviceService.shutdown(input),
      [WS_METHODS.deviceDetail]: (input) => deviceService.detail(input),
      [WS_METHODS.deviceAction]: (input) => deviceService.action(input),
      [WS_METHODS.subscribeDeviceState]: (_input) => DeviceService.stateStream(deviceService),
      [WS_METHODS.previewStopLocalServer]: (input) => portDiscovery.stopServer(input),
      [WS_METHODS.subscribeDiscoveredLocalServers]: (input) =>
        subscribeDiscoveredLocalServersStream(input, portDiscovery),
      [WS_METHODS.subscribeServerConfig]: (input) =>
        subscribeServerConfigStream(input, {
          providerInstances,
          keybindings,
          serverSettings,
          remoteOpenTargets,
          directEndpoints,
          providerRegistry,
          environmentTheme,
          externalLauncher,
          settingsClient: deps.settingsClient,
          loadServerConfig,
          withLateConfigDiscovery,
          withoutWorkspaceSnapshots,
        }),
      [WS_METHODS.subscribeServerLifecycle]: (_input) =>
        subscribeServerLifecycleStream(lifecycleEvents),
      [WS_METHODS.subscribeAuthAccess]: (_input) =>
        subscribeAuthAccessStream({
          serverAuth,
          bootstrapCredentials,
          sessions,
          currentSessionId,
        }),
      [WS_METHODS.subscribeResourceTelemetry]: (_input) =>
        subscribeResourceTelemetryStream(resourceTelemetry),
      [WS_METHODS.contentConvert]: Effect.fn("ws.content.convert")(function* (input: FormatConversionRequest) {
        const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const projects = yield* projectService.listShells().pipe(
          Effect.mapError(
            () =>
              new FormatConversionError({
                code: "CONVERSION_FAILED",
                detail: "Authorized projects could not be read.",
              }),
          ),
        );
        return yield* convertAuthorized({
          claimedRoot: input.workspaceRoot,
          authorizedRoots: authorizedProjectRoots(projects),
          homeDir: defaultHomeDirectory(),
          sourceRelativePath: input.sourceRelativePath,
          outputRelativePath: input.outputRelativePath,
          from: input.from,
          to: input.to,
          inline: input.inline,
          open: (workspaceRoot, relativePath) => {
            const denied = () =>
              new FormatConversionError({
                code: "PATH_DENIED",
                detail: "The path is not inside an authorized project.",
              });
            const isTooLarge = Schema.is(WorkspaceFileSystem.WorkspaceFileTooLargeError);
            const alreadyExists = Schema.is(WorkspaceFileSystem.WorkspaceFileAlreadyExistsError);
            return files.openBoundedBytes({ cwd: workspaceRoot, relativePath }).pipe(
              Effect.mapError(() => denied()),
              Effect.map((handle) => ({
                read: (maxBytes: number) =>
                  handle.read(maxBytes).pipe(
                    Effect.mapError((cause) =>
                      isTooLarge(cause)
                        ? new FormatConversionError({
                            code: "TOO_LARGE",
                            detail: `The source is larger than ${cause.maxBytes} bytes.`,
                          })
                        : denied(),
                    ),
                  ),
                create: (body: Uint8Array) =>
                  handle.create(body).pipe(
                    Effect.mapError((cause) =>
                      alreadyExists(cause)
                        ? new FormatConversionError({
                            code: "CONVERSION_FAILED",
                            detail: "The output file already exists.",
                          })
                        : new FormatConversionError({
                            code: "CONVERSION_FAILED",
                            detail: "The converted file could not be written.",
                          }),
                    ),
                  ),
              })),
            );
          },
        });
      }),
      [WS_METHODS.contentProbeConverters]: (_input) => probeConverters(),
      [WS_METHODS.backupCreate]: (input) =>
        requireConfirmedHuman(deps.currentSession).pipe(
          Effect.andThen(
            Effect.flatMap(readBackupMigrationHead(), (buildMigrationHead) =>
              createBackup({
                baseDir: config.baseDir,
                outputPath: input.outputPath,
                homeDir: defaultHomeDirectory(),
                buildMigrationHead,
                purpose: "export",
                ...(input.includePiAgent === undefined ? {} : { includePiAgent: input.includePiAgent }),
                ...(input.includeSecrets === undefined ? {} : { includeSecrets: input.includeSecrets }),
                ...(input.passphrase === undefined ? {} : { passphrase: input.passphrase }),
              }),
            ),
          ),
        ),
      [WS_METHODS.backupVerify]: (input) =>
        requireConfirmedHuman(deps.currentSession).pipe(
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
        requireConfirmedHuman(deps.currentSession).pipe(Effect.andThen(refuseOnlineRestore)),
    } satisfies RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ServerSystemDevicePreviewRpcGroup>>;

    return handlers;
  },
);
