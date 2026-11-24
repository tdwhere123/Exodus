import {
  ProviderSetupError,
  ProviderUploadFeedbackError,
  RpcClientId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as RelayClient from "@t3tools/shared/relayClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type { Rpc, RpcGroup } from "effect/rpc";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as PairingGrantStore from "../../auth/PairingGrantStore.ts";
import { requiredScopeForDeviceList } from "../../auth/RpcAuthorization.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as NpmRelease from "../../cloud/npmRelease.ts";
import * as ServerSelfUpdate from "../../cloud/selfUpdate.ts";
import * as ServerConfig from "../../config.ts";
import * as DeviceService from "../../device/DeviceService.ts";
import { remoteSshDeviceHosts } from "../../device/localSshDeviceHost.ts";
import * as ProcessDiagnostics from "../../diagnostics/ProcessDiagnostics.ts";
import * as ProcessResourceMonitor from "../../diagnostics/ProcessResourceMonitor.ts";
import * as TraceDiagnostics from "../../diagnostics/TraceDiagnostics.ts";
import * as DirectEndpoints from "../../environment/DirectEndpoints.ts";
import * as RemoteOpenTargets from "../../environment/RemoteOpenTargets.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as EnvironmentTheme from "../../settings/environmentTheme.ts";
import * as Keybindings from "../../settings/keybindings.ts";
import * as McpSignIn from "../../mcpApps/McpSignIn.ts";
import * as EventLoopMonitor from "../../observability/EventLoopMonitor.ts";
import * as OtlpEndpointCheck from "../../observability/OtlpEndpointCheck.ts";
import * as ProviderSessionManager from "../../orchestration-v2/sessions/ProviderSessionManager.ts";
import * as ThreadManagementService from "../../orchestration-v2/threads/ThreadManagementService.ts";
import * as DatabaseStorage from "../../persistence/DatabaseStorage.ts";
import * as PreviewManager from "../../preview/Manager.ts";
import * as PortScanner from "../../preview/PortScanner.ts";
import type * as ServerBrowser from "../../preview/ServerBrowser.ts";
import * as ExternalLauncher from "../../process/externalLauncher.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import { threadWorkspaceRoot } from "../../project/threadWorkspaceRoot.ts";
import * as ProviderAuthService from "../../provider/credentials/ProviderAuthService.ts";
import * as ProviderInstanceRegistry from "../../provider/registry/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../../provider/registry/ProviderRegistry.ts";
import * as ProviderInstallation from "../../provider/installation/providerInstallation.ts";
import * as ProviderMaintenanceRunner from "../../provider/installation/providerMaintenanceRunner.ts";
import * as HostResources from "../../resourceTelemetry/HostResources.ts";
import * as ResourceTelemetry from "../../resourceTelemetry/ResourceTelemetry.ts";
import * as SecretCheck from "../../secrets/SecretCheck.ts";
import * as ServerLifecycleEvents from "../../host/startup/serverLifecycleEvents.ts";
import * as ServerSettings from "../../settings/serverSettings.ts";
import * as SourceControlDiscovery from "../../sourceControl/SourceControlDiscovery.ts";
import * as StorageCleanup from "../../persistence/maintenance/storageCleanup.ts";
import * as TextGenerators from "../../textGeneration/TextGenerators.ts";
import * as UsageService from "../../usage/UsageService.ts";
import { withLateConfigDiscovery } from "../environmentDiscovery.ts";
import {
  authorizeScopedEffect,
  type CoreWsRpcGroup,
  makeLazyMcpAppRequests,
} from "../rpcSessionSetup.ts";
import {
  makeServerConfigLoader,
  refreshServerProviders,
  withoutWorkspaceSnapshots,
} from "../serverConfigSnapshot.ts";
import {
  subscribeAuthAccessStream,
  subscribeResourceTelemetryStream,
  subscribeServerConfigStream,
  subscribeServerLifecycleStream,
} from "../serverSubscriptions.ts";
import {
  streamRelayClientInstall,
  subscribeDiscoveredLocalServersStream,
} from "../subscriptionBridges.ts";

type CoreWsRpc = RpcGroup.Rpcs<typeof CoreWsRpcGroup>;
type SystemDevicePreviewRpcTag = Extract<
  CoreWsRpc["_tag"],
  | `server.${string}`
  | `mcpApps.${string}`
  | `provider.${string}`
  | `cloud.${string}`
  | `preview.${string}`
  | typeof WS_METHODS.subscribePreviewEvents
  | typeof WS_METHODS.subscribeDiscoveredLocalServers
  | `device.${string}`
  | typeof WS_METHODS.subscribeDeviceState
  | typeof WS_METHODS.subscribeServerConfig
  | typeof WS_METHODS.subscribeServerLifecycle
  | typeof WS_METHODS.subscribeAuthAccess
  | typeof WS_METHODS.subscribeResourceTelemetry
>;

const isProviderUploadFeedbackError = Schema.is(ProviderUploadFeedbackError);

export const makeSystemDevicePreviewHandlers = Effect.fn("ws.handlers.systemDevicePreview")(
  function* (deps: {
    readonly currentSession: EnvironmentAuth.AuthenticatedSession;
    readonly serverBrowser: ServerBrowser.ServerBrowser["Service"];
    readonly reportProfiles: ServerBrowser.ProfileReporter;
    readonly settingsClient: { readonly secretReferences: boolean };
  }) {
    const currentSessionId = deps.currentSession.sessionId;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const projectService = yield* ProjectService.ProjectService;
    const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const eventLoopMonitor = yield* EventLoopMonitor.EventLoopMonitor;
    const providerSessionsV2 = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const mcpSignIn = yield* McpSignIn.McpSignIn;
    const deviceService = yield* DeviceService.DeviceService;
    const deviceHostContext =
      yield* Effect.context<Effect.Services<ReturnType<typeof remoteSshDeviceHosts>>>();
    const mcpAppRequests = yield* makeLazyMcpAppRequests();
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
    const providerInstallation = yield* ProviderInstallation.ProviderInstallation;
    const serverSelfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
    const npmRelease = yield* NpmRelease.NpmRelease;
    const config = yield* ServerConfig.ServerConfig;
    const lifecycleEvents = yield* ServerLifecycleEvents.ServerLifecycleEvents;
    const storageCleanup = yield* StorageCleanup.StorageCleanup;
    const databaseStorage = yield* DatabaseStorage.DatabaseStorage;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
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
      [WS_METHODS.mcpAppsCallTool]: (input) =>
        Effect.flatMap(mcpAppRequests, (service) => service.callTool(input)),
      [WS_METHODS.mcpAppsToolInfo]: (input) =>
        Effect.flatMap(mcpAppRequests, (service) => service.toolInfo(input)),
      [WS_METHODS.mcpAppsUpdateModelContext]: (input) =>
        Effect.flatMap(mcpAppRequests, (service) => service.updateModelContext(input)),
      [WS_METHODS.mcpAppsReadResource]: (input) =>
        Effect.flatMap(mcpAppRequests, (service) => service.readResource(input)),
      [WS_METHODS.providerMcpSignInStart]: (input) => mcpSignIn.start(input),
      [WS_METHODS.providerMcpSignInComplete]: (input) => mcpSignIn.complete(input),
      [WS_METHODS.providerUploadFeedback]:
        /* Request instrumentation already owns the span; keep this helper in that context. */
        Effect.fnUntraced(
          function* (input) {
            const projection = yield* threadManagement.getThreadRecords(input.threadId, [
              "providerThreads",
            ]);
            const providerThread =
              projection.providerThreads.find(
                (candidate) => candidate.id === projection.thread.activeProviderThreadId,
              ) ?? projection.providerThreads.at(-1);
            const providerSessionId = providerThread?.providerSessionId ?? null;
            if (providerThread === undefined || providerSessionId === null) {
              return yield* new ProviderUploadFeedbackError({
                threadId: input.threadId,
                cause: "No provider session has run in this thread yet.",
              });
            }
            const runtime = Option.getOrNull(yield* providerSessionsV2.get(providerSessionId));
            if (runtime === null) {
              return yield* new ProviderUploadFeedbackError({
                threadId: input.threadId,
                cause: "The provider session is no longer running. Send a message first.",
              });
            }
            if (runtime.uploadFeedback === undefined) {
              return yield* new ProviderUploadFeedbackError({
                threadId: input.threadId,
                cause: `Provider '${runtime.driver}' does not support feedback uploads.`,
              });
            }
            return yield* runtime.uploadFeedback({
              providerThread,
              ...(input.reason === undefined ? {} : { reason: input.reason }),
            });
          },
          (effect, input) =>
            effect.pipe(
              Effect.mapError((cause) =>
                isProviderUploadFeedbackError(cause)
                  ? cause
                  : new ProviderUploadFeedbackError({
                      threadId: input.threadId,
                      cause,
                    }),
              ),
            ),
        ),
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
      [WS_METHODS.providerInstallStart]: (input) => providerInstallation.start(input),
      [WS_METHODS.providerInstallCancel]: (input) => providerInstallation.cancel(input),
      [WS_METHODS.providerInstallSubscribe]: (input) => providerInstallation.subscribe(input),
      [WS_METHODS.providerInstallRemove]: (input) => providerInstallation.remove(input),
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
      [WS_METHODS.serverGetSettings]: (_input) =>
        Effect.map(serverSettings.getSettings, (settings) =>
          ServerSettings.redactServerSettingsForClient(settings, deps.settingsClient),
        ),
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
          return ServerSettings.redactServerSettingsForClient(settings, deps.settingsClient);
        }),
      [WS_METHODS.serverDiscoverSourceControl]: (_input) => sourceControlDiscovery.discover,
      [WS_METHODS.serverCheckSecretSource]: (input) => secretCheck.check(input.source),
      [WS_METHODS.serverGetTraceDiagnostics]: (_input) =>
        TraceDiagnostics.readTraceDiagnostics({
          traceFilePath: config.serverTracePath,
          maxFiles: config.traceMaxFiles,
        }),
      [WS_METHODS.serverGetProcessDiagnostics]: (_input) => processDiagnostics.read,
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
    } satisfies RpcGroup.HandlersFrom<Rpc.ExtractTag<CoreWsRpc, SystemDevicePreviewRpcTag>>;

    return handlers;
  },
);
