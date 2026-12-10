// Effect wraps this raw Node HTTP server after its startup and write-error guards attach.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeHttp from "node:http";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@exodus/shared/Net";
import {
  disableTailscaleServe,
  ensureTailscaleServe,
  readTailscaleServeRootHolder,
  readTailscaleServeRoutesTo,
  readTailscaleStatus,
} from "@exodus/tailscale";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServer } from "effect/http";

import { layerLazyDocumentText } from "../runtime/builtInApps/lazyFacades.ts";
import {
  closeNonPrivateNetworkConnections,
  loopbackUrlHostForAddress,
} from "../../host/connection/endpoints/startupAccess.ts";
import * as ServiceLauncherClient from "../../host/connection/service/launcher/serviceLauncherClient.ts";
import type * as ServerOwnership from "../../host/connection/service/serverOwnership.ts";
import { ServerRestart } from "../../host/diagnostics/maintenancePorts.ts";
import { ServerRuntimeStartup } from "../../host/diagnostics/serverRuntimeStartupPort.ts";
import * as EventLoopMonitor from "../../host/diagnostics/metrics/EventLoopMonitor.ts";
import * as Observability from "../../host/diagnostics/tracing/Observability.ts";
import * as DesktopTelemetryReceiver from "../../host/perception/telemetry/DesktopTelemetryReceiver.ts";
import * as ResourceAttribution from "../../host/perception/telemetry/ResourceAttribution.ts";
import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import {
  guardHttpResponseWriteErrors,
  keepIdleConnections,
  rejectRequestsUntilServing,
} from "../../platform/http/httpResponseErrorGuard.ts";
import { makePersistedServerRuntimeState } from "../../platform/lifecycle/serverRuntimeState.ts";
import * as NonBlockingSpawner from "../../platform/process/NonBlockingSpawner.ts";
import * as SpawnWorker from "../../platform/process/SpawnWorker.ts";

// Escaped MCP handoff provenance can exceed find-my-way's 100-character segment default.
export const HTTP_ROUTER_CONFIG = {
  maxParamLength: 512,
} as const;

// Skip Effect's default 20 s grace; WebSocket scope finalizers already close connections gracefully.
const HTTP_PREEMPTIVE_SHUTDOWN_GRACE_MS = 0;

export const layerApplicationObservability = EventLoopMonitor.layer.pipe(
  Layer.provideMerge(Observability.layer),
  Layer.provideMerge(ResourceAttribution.layer),
);

// NodeServices and NodeHttpServer each output Node's own spawner, so each is followed by this one.
export const layerSpawner = SpawnWorker.layerServer.pipe(Layer.provide(NodeServices.layer));

export const layerHttpServer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const runSync = Effect.runSyncWith(yield* Effect.context<never>());
    return NodeHttpServer.layer(
      () => {
        const server = rejectRequestsUntilServing(
          keepIdleConnections(guardHttpResponseWriteErrors(NodeHttp.createServer())),
        );
        if (config.privateNetworkOnly) {
          runSync(closeNonPrivateNetworkConnections(server));
        }
        return server;
      },
      {
        host: config.host ?? "127.0.0.1",
        port: config.port,
        gracefulShutdownTimeout: HTTP_PREEMPTIVE_SHUTDOWN_GRACE_MS,
        // Context takeover stays enabled (ws default) so the compression
        // window is shared across frames — that also makes small frames cheap
        // to compress, so no size threshold is set (ws only honors
        // `threshold` when context takeover is disabled).
        websocket: { perMessageDeflate: true },
      },
    ).pipe(Layer.merge(layerSpawner));
  }),
).pipe(
  // NodeHttpServer.layer also outputs NodeServices, whose spawner would shadow the wrapped one.
  (layer) => NonBlockingSpawner.layer.pipe(Layer.provideMerge(layer)),
);

export const layerPlatformServices = layerLazyDocumentText.pipe(
  Layer.provideMerge(NonBlockingSpawner.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, layerSpawner)),
);

// The desktop app and the background service start the server again after it exits.
export const layerServerRestart = Layer.effect(
  ServerRestart,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const launcher = yield* ServiceLauncherClient.ServiceLauncherClient;
    // As in runServerCommand, only the desktop app passes a bootstrap token; `serve --mode desktop` by hand has no supervisor.
    const desktopLaunched = config.mode === "desktop" && config.desktopBootstrapToken !== undefined;
    if (!desktopLaunched && !launcher.managed) return null;
    // Stop as a SIGTERM would: runMain's listener interrupts the server, so its shutdown path runs.
    return Effect.sync(() => void process.emit("SIGTERM"));
  }),
);

export const layerCommandReadiness = HttpRouter.middleware(
  (httpEffect) =>
    Effect.flatMap(ServerRuntimeStartup, (startup) =>
      startup.awaitCommandReady.pipe(Effect.orDie, Effect.andThen(httpEffect)),
    ),
  { global: true },
);

export const layerHttpListening = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* HttpServer.HttpServer;
    const startup = yield* ServerRuntimeStartup;
    yield* startup.markHttpListening;
  }),
);

export const layerDesktopReadySignal = Layer.effectDiscard(
  Effect.gen(function* () {
    const startup = yield* ServerRuntimeStartup;
    const receiver = yield* DesktopTelemetryReceiver.DesktopTelemetryReceiver;
    yield* startup.awaitCommandReady.pipe(
      Effect.andThen(receiver.announceServerReady),
      Effect.ignore,
      Effect.forkScoped,
    );
  }),
);

export const makeRuntimeStateLayer = (input: {
  readonly awaitActivation: Effect.Effect<void>;
  readonly config: ServerConfig.ServerConfig["Service"];
  readonly ownership: ServerOwnership.ServerOwnershipLease;
  readonly runtimeStateParked: Deferred.Deferred<void>;
}) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      yield* Deferred.succeed(input.runtimeStateParked, undefined).pipe(Effect.orDie);
      yield* input.awaitActivation;
      const server = yield* HttpServer.HttpServer;
      const address = server.address;
      if (typeof address === "string" || !("port" in address)) {
        return;
      }

      const launcher = yield* ServiceLauncherClient.ServiceLauncherClient;
      const state = yield* makePersistedServerRuntimeState({
        config: input.config,
        port: address.port,
        serviceManaged: launcher.managed,
      });
      yield* input.ownership
        .publish(state)
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Failed to persist server runtime state", { cause }),
          ),
        );
    }),
  );

export const makeTailscaleServeLayer = (input: {
  readonly awaitActivation: Effect.Effect<void>;
  readonly config: ServerConfig.ServerConfig["Service"];
  readonly tailscaleParked: Deferred.Deferred<void>;
}) => {
  if (!input.config.tailscaleServeEnabled) {
    return Layer.empty;
  }
  const tailscaleServeRootHolder = (target: { readonly host: string; readonly port: number }) =>
    readTailscaleServeRootHolder(input.config.tailscaleServePort, target);

  return Layer.effectDiscard(
    Effect.acquireRelease(
      Effect.gen(function* () {
        yield* Deferred.succeed(input.tailscaleParked, undefined).pipe(Effect.orDie);
        yield* input.awaitActivation;
        const server = yield* HttpServer.HttpServer;
        const address = server.address;
        if (typeof address === "string" || !("port" in address)) {
          return null;
        }

        const localPort = address.port;
        const localHost = loopbackUrlHostForAddress(address);
        const route = {
          localPort,
          urlHost: localHost,
          localHost: localHost.replace(/^\[|\]$/gu, ""),
          servePort: input.config.tailscaleServePort,
        };
        const holder = yield* tailscaleServeRootHolder({
          host: route.localHost,
          port: localPort,
        }).pipe(Effect.orElseSucceed(() => "unreadable" as const));
        if (holder === "other" || holder === "unreadable") {
          yield* Effect.logWarning(
            holder === "other"
              ? "Tailscale Serve left off; its port already serves another server or app"
              : "Tailscale Serve left off; its current routes could not be read",
            { localPort, servePort: input.config.tailscaleServePort },
          );
          return route;
        }
        return yield* ensureTailscaleServe({
          localPort,
          servePort: input.config.tailscaleServePort,
          localHost,
        }).pipe(
          Effect.as(route),
          Effect.tap(() =>
            Effect.logInfo("Tailscale Serve configured", {
              localPort,
              servePort: input.config.tailscaleServePort,
            }),
          ),
          Effect.catch((cause) =>
            Effect.logWarning(
              cause._tag === "TailscaleCommandExitError" &&
                cause.stderrDiagnostic === "unsupported-target"
                ? `Tailscale Serve left off; this Tailscale install can only proxy to localhost, not ${localHost}. Bind --host 127.0.0.1 or 0.0.0.0 instead`
                : "Failed to configure Tailscale Serve",
              { cause, localPort, servePort: input.config.tailscaleServePort },
            ).pipe(Effect.as(null)),
          ),
        );
      }),
      (configured) =>
        configured
          ? Effect.all(
              [
                readTailscaleServeRoutesTo({
                  host: configured.localHost,
                  port: configured.localPort,
                }),
                readTailscaleStatus,
              ],
              { concurrency: 2 },
            ).pipe(
              // Another service may hold the root route by now, or it may sit under a
              // former name, where `off` would act on the current one; only ours goes.
              Effect.map(([routes, status]) =>
                routes.some(
                  (route) =>
                    route.servePort === configured.servePort &&
                    route.mount === "/" &&
                    route.owner === undefined &&
                    route.ambiguous === undefined &&
                    route.host?.toLowerCase() === status.magicDnsName?.toLowerCase(),
                ),
              ),
              Effect.orElseSucceed(() => false),
              Effect.flatMap((ours) =>
                ours
                  ? disableTailscaleServe({ servePort: configured.servePort }).pipe(
                      Effect.tap(() =>
                        Effect.logInfo("Tailscale Serve disabled", {
                          servePort: configured.servePort,
                        }),
                      ),
                    )
                  : Effect.logInfo(
                      "Tailscale Serve left on; its root route is not known to be ours",
                      {
                        servePort: configured.servePort,
                      },
                    ),
              ),
              Effect.catch((cause) =>
                Effect.logWarning("Failed to disable Tailscale Serve", {
                  cause,
                  servePort: configured.servePort,
                }),
              ),
            )
          : Effect.void,
    ).pipe(
      // Startup is not the only time the route can go stale, so whoever finds it on a dead
      // port takes it back.
      Effect.tap((configured) =>
        configured === null
          ? Effect.void
          : Effect.sleep("30 seconds").pipe(
              Effect.andThen(
                tailscaleServeRootHolder({
                  host: configured.localHost,
                  port: configured.localPort,
                }),
              ),
              Effect.flatMap((holder) =>
                holder === "dead"
                  ? ensureTailscaleServe({
                      localPort: configured.localPort,
                      servePort: configured.servePort,
                      localHost: configured.urlHost,
                    }).pipe(
                      Effect.andThen(
                        Effect.logInfo("Tailscale Serve repaired", {
                          localPort: configured.localPort,
                          servePort: configured.servePort,
                        }),
                      ),
                    )
                  : Effect.void,
              ),
              Effect.ignore,
              Effect.forever,
              Effect.forkScoped,
            ),
      ),
    ),
  ).pipe(Layer.provide(NetService.layer));
};
