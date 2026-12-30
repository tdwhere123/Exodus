import * as FeatureFlags from "@exodus/shared/FeatureFlags";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient, HttpRouter } from "effect/http";

import * as ServiceLauncherClient from "../../host/connection/service/launcher/serviceLauncherClient.ts";
import * as ServerOwnership from "../../host/connection/service/serverOwnership.ts";
import * as RelayTransportPort from "../../host/connection/relay/RelayTransportPort.ts";
import * as HeapSnapshot from "../../host/diagnostics/metrics/HeapSnapshot.ts";
import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import { resolveLauncherPath } from "../../platform/lifecycle/pinnedRuntime.ts";
import * as ServerActivation from "../../platform/lifecycle/serverActivation.ts";
import * as AgentScopeLive from "../../platform/process/scope/agentScope.ts";
import * as NonBlockingSpawner from "../../platform/process/NonBlockingSpawner.ts";
import { fixPath } from "../../platform/process/os-jank.ts";
import * as ProcessRunner from "../../platform/process/processRunner.ts";
import { recoverInterruptedRestore } from "../../platform/sqlite/backup/restoreInstall.ts";
import * as ServerHttp from "../../transport/http/routes/http.ts";
import * as McpSessionRegistry from "../../transport/mcp/server/McpSessionRegistry.ts";
import * as VcsProcess from "../../workspace/source-control/git/driver/VcsProcess.ts";
import * as RuntimeLayer from "../runtime/runtimeLayer.ts";
import * as ServerDependencies from "./serverDependencies.ts";
import * as ServerRuntimeOrchestration from "./serverRuntimeOrchestration.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";

class RestoreRecoveryError extends Schema.TaggedError<RestoreRecoveryError>()(
  "RestoreRecoveryError",
  { cause: Schema.Defect() },
) {
  override readonly message = "Cannot recover an interrupted Exodus restore.";
}

const layerMakeServer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    // Recovery replaces database files, so it must hold ownership before any layer opens SQLite.
    const ownership = yield* ServerOwnership.acquireServerOwnership(config.serverRuntimeStatePath);
    const platform = yield* HostProcess.Platform;
    yield* Effect.tryPromise({
      try: () => recoverInterruptedRestore(config.baseDir, platform),
      catch: (cause) => new RestoreRecoveryError({ cause }),
    });
    const activation = yield* Deferred.make<void>();
    const awaitActivation = Deferred.await(activation);
    const layerActivation = Layer.succeed(ServerActivation.ServerActivation, awaitActivation);
    const runtimeStateParked = yield* Deferred.make<void>();
    const tailscaleParked = yield* Deferred.make<void>();
    const routesReady = yield* Deferred.make<void>();
    const layerLauncher = ServiceLauncherClient.layer;

    // fixPath rewrites PATH, so pin the launcher the shell chose before it does.
    const invokedAs = (yield* resolveLauncherPath) ?? (yield* HostProcess.InvokedAs);
    yield* fixPath({ shellEnvironmentPrepared: config.shellEnvironmentPrepared });

    const layerRuntimeDependencies = ServerDependencies.makeRuntimeDependencies({
      layerProduction: RuntimeLayer.layerProduction,
    });

    const layerRuntimeServices = ServerRuntimeStartup.layerProduction({
      activate: Deferred.succeed(activation, undefined).pipe(Effect.asVoid),
      abort: (error) => Deferred.die(activation, error).pipe(Effect.asVoid),
      awaitAuxiliaryParked: Effect.all(
        [
          Deferred.await(runtimeStateParked),
          Deferred.await(routesReady),
          ...(config.tailscaleServeEnabled ? [Deferred.await(tailscaleParked)] : []),
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.asVoid),
    }).pipe(Layer.provideMerge(layerRuntimeDependencies), Layer.provide(layerLauncher));

    const layerMakeRoutes = ServerDependencies.makeServerRoutes();

    const layerRoutes = HttpRouter.serve(layerMakeRoutes.pipe(Layer.provide(layerLauncher)), {
      disableLogger: !config.logWebSocketEvents,
      routerConfig: ServerRuntimeOrchestration.HTTP_ROUTER_CONFIG,
    }).pipe(
      ServerHttp.withUntracedRequests,
      ServerHttp.withRootRequestSpans,
      Layer.tap(() => Deferred.succeed(routesReady, undefined).pipe(Effect.orDie)),
    );

    const layerServerApplication = Layer.mergeAll(
      layerRoutes,
      ServerRuntimeOrchestration.layerHttpListening,
      ServerRuntimeOrchestration.layerDesktopReadySignal,
      ServerRuntimeOrchestration.makeRuntimeStateLayer({
        awaitActivation,
        config,
        ownership,
        runtimeStateParked,
      }).pipe(Layer.provide(layerLauncher)),
      ServerRuntimeOrchestration.makeTailscaleServeLayer({
        awaitActivation,
        config,
        tailscaleParked,
      }),
      HeapSnapshot.layer,
    );

    return layerServerApplication.pipe(
      Layer.provide(RelayTransportPort.layerDisabled),
      Layer.provideMerge(layerRuntimeServices),
      Layer.provideMerge(
        McpSessionRegistry.layer.pipe(
          Layer.provide(ServerDependencies.layerServerEnvironment),
          Layer.provide(ServerDependencies.layerPersistence),
        ),
      ),
      Layer.provide(layerActivation),
      Layer.provideMerge(ServerRuntimeOrchestration.layerHttpServer),
      Layer.provide(ServerRuntimeOrchestration.layerApplicationObservability),
      Layer.provideMerge(FetchHttpClient.layer),
      Layer.provide(VcsProcess.layer),
      Layer.provideMerge(AgentScopeLive.layer),
      Layer.provideMerge(ServerRuntimeOrchestration.layerPlatformServices),
      Layer.provideMerge(FeatureFlags.layer),
      Layer.provide(Layer.succeed(HostProcess.InvokedAs, invokedAs)),
    );
  }),
).pipe(Layer.provide(ProcessRunner.layer));

export const runServer = Layer.launch(
  // For the layers above whose spawner requirement is not met by one of them.
  layerMakeServer.pipe(
    Layer.provide(
      NonBlockingSpawner.layer.pipe(Layer.provide(ServerRuntimeOrchestration.layerSpawner)),
    ),
  ),
);
