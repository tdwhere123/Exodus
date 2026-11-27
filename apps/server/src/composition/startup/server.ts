import * as FeatureFlags from "@exodus/shared/FeatureFlags";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient, HttpRouter } from "effect/http";

import * as ConnectReachability from "../../host/connection/service/preflight/ConnectReachability.ts";
import * as ServiceLauncherClient from "../../host/connection/service/launcher/serviceLauncherClient.ts";
import * as ServerOwnership from "../../host/connection/service/serverOwnership.ts";
import * as CloudLink from "../../host/connection/relay/CloudLink.ts";
import { makeCloudDesiredLinkReconcileLayer } from "../../host/connection/relay/cloudLinkCoordination.ts";
import * as RelayTracing from "../../host/connection/relay/relayTracing.ts";
import * as HeapSnapshot from "../../host/diagnostics/metrics/HeapSnapshot.ts";
import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import { resolveLauncherPath } from "../../platform/lifecycle/pinnedRuntime.ts";
import * as ServerActivation from "../../platform/lifecycle/serverActivation.ts";
import * as AgentScopeLive from "../../platform/process/agentScope.ts";
import * as NonBlockingSpawner from "../../platform/process/NonBlockingSpawner.ts";
import { fixPath } from "../../platform/process/os-jank.ts";
import * as ProcessRunner from "../../platform/process/processRunner.ts";
import * as ServerHttp from "../../transport/http/routes/http.ts";
import * as McpSessionRegistry from "../../transport/mcp/server/McpSessionRegistry.ts";
import * as VcsProcess from "../../workspace/source-control/git/driver/VcsProcess.ts";
import * as LegacyLayers from "../legacy/legacyLayers.ts";
import * as LegacyRoutes from "../legacy/legacyRoutes.ts";
import * as LegacyTransportHandlers from "../legacy/legacyTransportHandlers.ts";
import * as ServerDependencies from "./serverDependencies.ts";
import * as ServerRuntimeOrchestration from "./serverRuntimeOrchestration.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";

const layerMakeServer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    // Before anything opens the database: one server per T3 home.
    const ownership = yield* ServerOwnership.acquireServerOwnership(config.serverRuntimeStatePath);
    const activation = yield* Deferred.make<void>();
    const awaitActivation = Deferred.await(activation);
    const layerActivation = Layer.succeed(ServerActivation.ServerActivation, awaitActivation);
    const runtimeStateParked = yield* Deferred.make<void>();
    const tailscaleParked = yield* Deferred.make<void>();
    const cloudLinkParked = yield* Deferred.make<void>();
    const routesReady = yield* Deferred.make<void>();
    const layerLauncher = ServiceLauncherClient.layer;

    // fixPath rewrites PATH, so pin the launcher the shell chose before it does.
    const invokedAs = (yield* resolveLauncherPath) ?? (yield* HostProcess.InvokedAs);
    yield* fixPath({ shellEnvironmentPrepared: config.shellEnvironmentPrepared });

    const layerRuntimeDependencies = ServerDependencies.makeRuntimeDependencies({
      layerProduction: LegacyLayers.layerProductionWithLegacy,
      layerPullRequestWatchReactor: LegacyLayers.layerPullRequestWatchReactor,
    });

    const layerRuntimeServices = ServerRuntimeStartup.layerProduction({
      activate: Deferred.succeed(activation, undefined).pipe(Effect.asVoid),
      abort: (error) => Deferred.die(activation, error).pipe(Effect.asVoid),
      awaitAuxiliaryParked: Effect.all(
        [
          Deferred.await(runtimeStateParked),
          Deferred.await(cloudLinkParked),
          Deferred.await(routesReady),
          ...(config.tailscaleServeEnabled ? [Deferred.await(tailscaleParked)] : []),
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.asVoid),
    }).pipe(Layer.provideMerge(layerRuntimeDependencies), Layer.provide(layerLauncher));

    const layerMakeRoutes = ServerDependencies.makeServerRoutes({
      layerWebhookApiGroup: LegacyRoutes.layerWebhookApiGroup,
    });

    const layerRoutes = HttpRouter.serve(
      layerMakeRoutes.pipe(
        Layer.provide(
          LegacyTransportHandlers.layerLegacyTransportHandlers.pipe(
            Layer.provide(ServerDependencies.layerPullRequestService),
          ),
        ),
        Layer.provide(layerLauncher),
      ),
      {
        disableLogger: !config.logWebSocketEvents,
        routerConfig: ServerRuntimeOrchestration.HTTP_ROUTER_CONFIG,
      },
    ).pipe(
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
      makeCloudDesiredLinkReconcileLayer(cloudLinkParked),
      HeapSnapshot.layer,
    );

    return layerServerApplication.pipe(
      Layer.provide(CloudLink.layer.pipe(Layer.provideMerge(ConnectReachability.layer))),
      Layer.provideMerge(layerRuntimeServices),
      Layer.provideMerge(
        McpSessionRegistry.layer.pipe(
          Layer.provide(ServerDependencies.layerServerEnvironment),
          Layer.provide(ServerDependencies.layerPersistence),
        ),
      ),
      Layer.provide(layerActivation),
      Layer.provideMerge(RelayTracing.layerServerRelayBroker),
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
