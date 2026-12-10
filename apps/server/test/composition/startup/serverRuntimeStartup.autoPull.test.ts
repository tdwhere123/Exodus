import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host";
import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { DEFAULT_SIGNAL_EXPORT } from "@exodus/shared/observability";
import * as OtelEnvironment from "@exodus/shared/otelEnvironment";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";

import * as EnvironmentAuth from "../../../src/access/session/EnvironmentAuth.ts";
import * as ServiceLauncherClient from "../../../src/host/connection/service/launcher/serviceLauncherClient.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "../../../src/host/connection/service/launcher/serviceProtocol.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as ServerEnvironment from "../../../src/host/connection/endpoints/ServerEnvironment.ts";
import * as Keybindings from "../../../src/host/settings/keybindings.ts";
import * as EffectWorker from "../../../src/execution/engine/effects/EffectWorker.ts";
import * as Orchestrator from "../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as ProjectStore from "../../../src/workspace/project/store/ProjectStore.ts";
import * as ProviderRuntimeRecovery from "../../../src/execution/engine/reactions/ProviderRuntimeRecoveryService.ts";
import * as ProviderSessionManager from "../../../src/execution/engine/sessions/ProviderSessionManager.ts";
import * as ThreadLaunch from "../../../src/execution/engine/threads/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as ExternalLauncher from "../../../src/platform/process/externalLauncher.ts";
import * as ProjectService from "../../../src/workspace/project/store/ProjectService.ts";
import * as RelayTransportPort from "../../../src/host/connection/relay/RelayTransportPort.ts";
import { ServerActivation } from "../../../src/platform/lifecycle/serverActivation.ts";
import * as ServerLifecycleEvents from "../../../src/platform/lifecycle/serverLifecycleEvents.ts";
import * as ServerRuntimeStartup from "../../../src/composition/startup/serverRuntimeStartup.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import * as ServerSecretStore from "../../../src/access/secrets/ServerSecretStore.ts";
import * as GitVcsDriver from "../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";

it.effect(
  "does not run git fetch / statusDetails during server cold boot even when defaultAutoPull is enabled",
  () =>
    Effect.gen(function* () {
      const activation = yield* Deferred.make<void>();
      const prepared = yield* Deferred.make<void>();
      const commitTrial = yield* Deferred.make<void>();
      let statusCalls = 0;
      let pullCalls = 0;
      const cwd = "/auto-pull-project";
      const updatedAt = "2026-01-01T00:00:00.000Z";
      const snapshot = {
        projects: [
          {
            id: ProjectId.make("auto-pull-project"),
            title: "Auto pull project",
            workspaceRoot: cwd,
            repositoryIdentity: null,
            defaultModelSelection: null,
            scripts: [],
            createdAt: updatedAt,
            updatedAt,
            deletedAt: null,
          },
        ],
        updatedAt,
      };
      const recovery = {
        terminalizedRuns: 0,
        stoppedSessions: 0,
        closedRequests: 0,
        retiredEffects: 0,
        requeuedEffects: 0,
      };
      const dependencies: Layer.Layer<
        Layer.Services<ReturnType<typeof ServerRuntimeStartup.layerWithOptions>>
      > = Layer.mergeAll(
        Layer.mock(ServerConfig.ServerConfig)({
          ...(yield* ServerConfig.deriveServerPaths(cwd, undefined).pipe(
            Effect.provide(Path.layer),
          )),
          baseDir: cwd,
          logLevel: "Error",
          traceMinLevel: "Info",
          traceTimingEnabled: false,
          traceBatchWindowMs: 200,
          traceMaxBytes: 1024,
          traceMaxFiles: 1,
          otlpTracesUrl: undefined,
          otlpMetricsUrl: undefined,
          otlpLogsUrl: undefined,
          otlpTracesExport: DEFAULT_SIGNAL_EXPORT,
          otlpMetricsExport: DEFAULT_SIGNAL_EXPORT,
          otlpLogsExport: DEFAULT_SIGNAL_EXPORT,
          otelEnvironment: OtelEnvironment.none,
          staticDir: undefined,
          devAllowedOrigins: [],
          desktopBootstrapToken: undefined,
          logWebSocketEvents: false,
          tailscaleServeEnabled: false,
          tailscaleServePort: 443,
          mode: "desktop",
          cwd,
          host: "localhost",
          port: 3773,
          devUrl: undefined,
          noBrowser: true,
          startupPresentation: "browser",
          autoBootstrapProjectFromCwd: false,
        }),
        Layer.mock(Keybindings.Keybindings)({ start: Effect.void }),
        Layer.mock(ProviderRuntimeRecovery.ProviderRuntimeRecoveryService)({
          recover: Effect.succeed(recovery),
          prepareForShutdown: Effect.void,
          reconcile: () => Effect.succeed(recovery),
        }),
        Layer.mock(Orchestrator.OrchestratorV2)({ recoverDelegatedTasks: Effect.void }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({ shutdown: Effect.void }),
        RelayTransportPort.layerDisabled,
        Layer.mock(EffectWorker.OrchestrationEffectWorkerV2)({ runOnce: () => Effect.never }),
        Layer.mock(ServerLifecycleEvents.ServerLifecycleEvents)({
          publish: (event) => Effect.succeed({ ...event, sequence: 1 }),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          start: Effect.void,
          getSettings: Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, defaultAutoPull: true }),
        }),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getDescriptor: Effect.succeed({
            environmentId: EnvironmentId.make("auto-pull-environment"),
            label: "Test environment",
            platform: { os: "darwin", arch: "arm64" },
            serverVersion: "0.0.0-test",
            capabilities: { repositoryIdentity: true },
          }),
        }),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          listShells: () => Effect.succeed(snapshot.projects),
        }),
        Layer.mock(ProjectService.ProjectService)({ snapshot: Effect.succeed(snapshot) }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          countThreads: () => Effect.succeed(0),
        }),
        Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
        Layer.mock(ServiceLauncherClient.ServiceLauncherClient)({
          managed: true,
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          prepareTrial: () =>
            Deferred.succeed(prepared, undefined).pipe(
              Effect.andThen(Deferred.await(commitTrial)),
              Effect.as(undefined),
            ),
        }),
        Layer.mock(GitVcsDriver.GitVcsDriver)({
          statusDetails: () =>
            Effect.sync(() => {
              statusCalls += 1;
              return {
                isRepo: true,
                hasUpstream: true,
                isDefaultBranch: true,
                branch: "main",
                behindCount: 0,
                aheadCount: 0,
                hasWorkingTreeChanges: false,
              } as any;
            }),
          pullCurrentBranch: () =>
            Effect.sync(() => {
              pullCalls += 1;
              return { status: "pulled", branch: "main", upstreamBranch: "origin/main" } as any;
            }),
        }),
        FileSystem.layerNoop({}),
        Layer.mock(ServerSecretStore.ServerSecretStore)({ get: () => Effect.succeedNone }),
        NodeCrypto.layer,
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
        Layer.mock(ExternalLauncher.ExternalLauncher)({}),
        Layer.mock(HttpServer.HttpServer)({
          address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 3773),
        }),
        Path.layer,
      );

      yield* Effect.gen(function* () {
        const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
        yield* startup.markHttpListening;

        yield* Deferred.await(prepared);
        expect(yield* Deferred.isDone(activation)).toBe(false);
        expect(statusCalls).toBe(0);
        expect(pullCalls).toBe(0);

        yield* Deferred.succeed(commitTrial, undefined);
        yield* Deferred.await(activation);
        yield* startup.awaitCommandReady;
        yield* Effect.yieldNow;
      }).pipe(
        Effect.provide(
          ServerRuntimeStartup.layerWithOptions({
            activate: Deferred.succeed(activation, undefined).pipe(Effect.asVoid),
            awaitAuxiliaryParked: Effect.void,
          }).pipe(Layer.provide(dependencies)),
        ),
        Effect.provideService(ServerActivation, Deferred.await(activation)),
      );
      expect(statusCalls).toBe(0);
      expect(pullCalls).toBe(0);
    }),
);

it.effect(
  "runs deduplicated on-demand auto-pull on first project activation while honoring defaultAutoPull",
  () =>
    Effect.gen(function* () {
      const pulled: string[] = [];
      const checked: Array<{ root: string; awaitedFetch: boolean }> = [];
      const projectRows = new Map([
        [
          "/enabled-root",
          {
            projectId: ProjectId.make("enabled-project"),
            title: "Enabled",
            workspaceRoot: "/enabled-root",
            autoPull: true,
            repositoryIdentity: null,
            defaultModelSelection: null,
            scripts: [],
            trackedFolders: [],
            defaultThreadEnvMode: "local" as const,
            hasCustomTitle: false,
            faviconPath: null,
            projectIcon: null,
            pinnedAt: null,
            archivedAt: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            deletedAt: null,
          },
        ],
        [
          "/opted-out-root",
          {
            projectId: ProjectId.make("opted-out-project"),
            title: "Opted out",
            workspaceRoot: "/opted-out-root",
            autoPull: false,
            repositoryIdentity: null,
            defaultModelSelection: null,
            scripts: [],
            trackedFolders: [],
            defaultThreadEnvMode: "local" as const,
            hasCustomTitle: false,
            faviconPath: null,
            projectIcon: null,
            pinnedAt: null,
            archivedAt: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            deletedAt: null,
          },
        ],
      ]);

      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        defaultAutoPull: true,
        projectSettingsOverrides: {
          "opted-out-project": { defaultAutoPull: false },
        },
      };

      const pullOnDemand = yield* ServerRuntimeStartup.makeOnDemandProjectAutoPull().pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ProjectStore.ProjectStoreV2)({
              findActiveByWorkspaceRoot: (cwd) =>
                Effect.succeed(
                  projectRows.has(cwd) ? Option.some(projectRows.get(cwd)!) : Option.none(),
                ),
            }),
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed(settings as any),
            }),
            Layer.mock(GitVcsDriver.GitVcsDriver)({
              statusDetails: (cwd) =>
                Effect.gen(function* () {
                  const awaitedFetch = yield* GitVcsDriver.AwaitStatusFetch;
                  checked.push({ root: cwd, awaitedFetch });
                  return {
                    isRepo: true,
                    hasUpstream: true,
                    isDefaultBranch: true,
                    branch: "main",
                    behindCount: 2,
                    aheadCount: 0,
                    hasWorkingTreeChanges: false,
                  } as any;
                }),
              pullCurrentBranch: (cwd) =>
                Effect.sync(() => {
                  pulled.push(cwd);
                  return {
                    status: "pulled",
                    branch: "main",
                    upstreamBranch: "origin/main",
                  } as any;
                }),
            }),
          ),
        ),
      );

      yield* pullOnDemand("/unregistered-root");
      yield* pullOnDemand("/opted-out-root");
      expect(checked).toEqual([]);
      expect(pulled).toEqual([]);

      // First activation triggers once; repeated opens deduplicate.
      yield* pullOnDemand("/enabled-root");
      yield* pullOnDemand("/enabled-root");
      yield* pullOnDemand("/enabled-root");

      expect(checked).toEqual([{ root: "/enabled-root", awaitedFetch: true }]);
      expect(pulled).toEqual(["/enabled-root"]);
    }),
);
