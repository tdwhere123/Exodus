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
import * as AgentAwarenessRelay from "../../../src/host/connection/relay/AgentAwarenessRelay.ts";
import { ServerActivation } from "../../../src/platform/lifecycle/serverActivation.ts";
import * as ServerLifecycleEvents from "../../../src/platform/lifecycle/serverLifecycleEvents.ts";
import * as ServerRuntimeStartup from "../../../src/composition/startup/serverRuntimeStartup.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import * as ServerSecretStore from "../../../src/access/secrets/ServerSecretStore.ts";
import * as GitVcsDriver from "../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";

it.effect("parks automatic pull until activation without delaying command readiness", () =>
  Effect.gen(function* () {
    const activation = yield* Deferred.make<void>();
    const prepared = yield* Deferred.make<void>();
    const commitTrial = yield* Deferred.make<void>();
    const statusCalled = yield* Deferred.make<string>();
    const statusInterrupted = yield* Deferred.make<void>();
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
        ...(yield* ServerConfig.deriveServerPaths(cwd, undefined).pipe(Effect.provide(Path.layer))),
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
      Layer.mock(AgentAwarenessRelay.AgentAwarenessRelay)({ start: () => Effect.void }),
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
        statusDetails: (root) =>
          Deferred.succeed(statusCalled, root).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(statusInterrupted, undefined)),
          ),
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

      yield* Effect.raceFirst(Deferred.await(prepared), Deferred.await(statusCalled));
      expect(yield* Deferred.isDone(activation)).toBe(false);
      expect(yield* Deferred.isDone(statusCalled)).toBe(false);
      expect(yield* Deferred.isDone(prepared)).toBe(true);

      yield* Deferred.succeed(commitTrial, undefined);
      yield* Deferred.await(activation);
      expect(yield* Deferred.await(statusCalled)).toBe(cwd);
      yield* startup.awaitCommandReady;
    }).pipe(
      Effect.provide(
        ServerRuntimeStartup.layerWithOptions({
          activate: Deferred.succeed(activation, undefined).pipe(Effect.asVoid),
          awaitAuxiliaryParked: Effect.void,
        }).pipe(Layer.provide(dependencies)),
      ),
      Effect.provideService(ServerActivation, Deferred.await(activation)),
    );
    expect(yield* Deferred.isDone(statusInterrupted)).toBe(true);
  }),
);
