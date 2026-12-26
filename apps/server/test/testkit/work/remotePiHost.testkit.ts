// @effect-diagnostics nodeBuiltinImport:off - inspect only subprocesses spawned by this fixture.
import * as NodeProcess from "node:process";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { EnvironmentHttpApi } from "@exodus/contracts/host";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as EnvironmentAuth from "../../../src/access/session/EnvironmentAuth.ts";
import * as AuthSessions from "../../../src/access/session/store/AuthSessions.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import * as ServerSecretStore from "../../../src/access/secrets/ServerSecretStore.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import * as ServerEnvironment from "../../../src/host/connection/endpoints/ServerEnvironment.ts";
import { ServerEnvironmentIdentity } from "../../../src/platform/identity/ServerEnvironmentTag.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import * as RelayTransportPort from "../../../src/host/connection/relay/RelayTransportPort.ts";
import * as PeerClientPairing from "../../../src/host/connection/peer/PeerClientPairing.ts";
import * as ModelManifest from "../../../src/execution/provider/catalog/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import * as ProviderAdapterRegistry from "../../../src/execution/sessions/ProviderAdapterRegistry.ts";
import { ThreadManagementService } from "../../../src/execution/threads/ThreadManagementService.ts";
import { GitWorkflowService } from "../../../src/workspace/source-control/git/workflows/GitWorkflowService.ts";
import * as VcsDriverRegistry from "../../../src/workspace/source-control/git/driver/VcsDriverRegistry.ts";
import * as VcsProcess from "../../../src/workspace/source-control/git/driver/VcsProcess.ts";
import * as AuthHttp from "../../../src/transport/http/auth/authHttp.ts";
import * as McpOAuth from "../../../src/transport/http/auth/McpOAuth.ts";
import * as McpOAuthHttp from "../../../src/transport/http/auth/mcpOAuthHttp.ts";
import * as PeerHttp from "../../../src/transport/http/peer/peerHttp.ts";
import * as ServerHttp from "../../../src/transport/http/routes/http.ts";
import * as ExecutionPermitHttp from "../../../src/transport/http/auth/ExecutionPermitHttp.ts";
import * as McpHttpServer from "../../../src/transport/mcp/server/McpHttpServer.ts";
import * as McpSessionRegistry from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import * as RemoteHostHandlers from "../../../src/transport/mcp/toolkits/environment/remoteHost/handlers.ts";
import { RemoteHostToolkit } from "../../../src/transport/mcp/toolkits/environment/remoteHost/tools.ts";
import { layerProductionRemoteWorkerExecutor } from "../../../src/work/remote/remotePiExecutor.ts";
import { layerRemoteWorkerRevocation } from "../../../src/work/remote/remoteLeaseRevocation.ts";
import { descriptorOf } from "../../host/connection/peer/PeerLinks.testkit.ts";
import type { makePiTestHarness } from "../pi/piTestHarness.ts";

class RemotePeerApi extends HttpApi.make("environment")
  .add(EnvironmentHttpApi.groups.metadata)
  .add(EnvironmentHttpApi.groups.mcpOAuth)
  .add(EnvironmentHttpApi.groups.peerLink) {}

const makeLostAcceptResponse = () => {
  let loseAcceptResponse = false;
  const loseResponse = HttpRouter.middleware(
    (http) =>
      Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
        (loseAcceptResponse && request.url === "/mcp" && request.method === "POST"
          ? request.json.pipe(Effect.orElseSucceed(() => null))
          : Effect.succeed(null)
        ).pipe(
          Effect.flatMap((body) => {
            const acceptedCall = body as { method?: string; params?: { name?: string } } | null;
            if (
              !loseAcceptResponse ||
              acceptedCall?.method !== "tools/call" ||
              acceptedCall.params?.name !== "exodus_remote_worker_accept"
            ) {
              return http;
            }
            return HttpEffect.appendPreResponseHandler((_request, response) => {
              loseAcceptResponse = false;
              const drain =
                response.body._tag === "Stream"
                  ? Stream.runDrain(Stream.catchCause(response.body.stream, () => Stream.empty))
                  : Effect.void;
              // Commit and native dispatch already happened. Lose only their transport acknowledgement.
              return drain.pipe(Effect.as(HttpServerResponse.empty({ status: 503 })));
            }).pipe(Effect.andThen(http));
          }),
        ),
      ),
    { global: true },
  );
  return {
    layer: loseResponse,
    drop: () => {
      loseAcceptResponse = true;
    },
  };
};

export const makeRemotePiHost = Effect.fn("RemotePiHost.make")(function* (
  pi: Effect.Success<ReturnType<typeof makePiTestHarness>>,
) {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "remote-pi-host-" });
  const descriptor = descriptorOf("receiver", "Receiver");
  const lostResponse = makeLostAcceptResponse();
  const base = EnvironmentAuth.layer.pipe(
    Layer.provideMerge(AuthSessions.layer),
    Layer.provideMerge(ServerSettings.layerTest({ linkedEnvironmentsEnabled: true })),
    Layer.provideMerge(Sqlite.layerFromPath(`${root}/state.sqlite`)),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(
      Layer.merge(
        Layer.succeed(ServerEnvironment.ServerEnvironment, {
          getEnvironmentId: Effect.succeed(descriptor.environmentId),
          getDescriptor: Effect.succeed(descriptor),
        }),
        Layer.succeed(ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(descriptor.environmentId),
        }),
      ),
    ),
    Layer.provideMerge(ServerConfig.layerTest(root, { prefix: "remote-pi-host-" })),
    Layer.provideMerge(Layer.merge(NodeCrypto.layer, NodeHttpServer.layerTest)),
  );
  const registry = ProviderAdapterRegistry.layerFromProviderInstanceRegistry.pipe(
    Layer.provide(ModelManifest.layerTest),
    Layer.provide(
      Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
        getInstance: () => Effect.succeed(pi.instance),
        listInstances: Effect.succeed([pi.instance]),
      }),
    ),
  );
  const core = Layer.mergeAll(SourceAuthorization.layer, McpSessionRegistry.layer, registry).pipe(
    Layer.provideMerge(base),
  );
  const services = layerRemoteWorkerRevocation.pipe(
    Layer.provideMerge(
      layerProductionRemoteWorkerExecutor.pipe(
        Layer.provideMerge(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer))),
        Layer.provide(McpSessionRegistry.layerProviderMcpCredentialPort),
        Layer.provideMerge(core),
        // These project-root tests must never prepare a worktree or enter local Bot orchestration.
        Layer.provide(Layer.mock(GitWorkflowService)({})),
      ),
    ),
  );
  const routes = Layer.mergeAll(
    lostResponse.layer,
    HttpApiBuilder.layer(RemotePeerApi).pipe(
      Layer.provide(
        McpOAuthHttp.layer.pipe(
          Layer.provide(McpOAuth.layer),
          Layer.provide(RelayTransportPort.layerDisabled),
        ),
      ),
      Layer.provide(PeerHttp.layer.pipe(Layer.provide(PeerClientPairing.layerIssuer))),
      Layer.provide(ServerHttp.layerServerEnvironmentHttpApi),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
    ),
    McpHttpServer.layerMcpTransport(
      McpHttpServer.toolkitRegistration(RemoteHostToolkit, RemoteHostHandlers.layer),
    ).pipe(
      Layer.provide(McpOAuth.layerMcpClientAuthenticator),
      Layer.provide(Layer.mock(ThreadManagementService)({})),
    ),
    ExecutionPermitHttp.layer,
  );
  const context = yield* Layer.build(
    HttpRouter.serve(routes, {
      disableListenLog: true,
      disableLogger: true,
    }).pipe(Layer.provideMerge(services), Layer.fresh),
  );
  const address = Context.get(context, HttpServer.HttpServer).address;
  if (address._tag === "UnixPathAddress") return yield* Effect.die("Expected TCP test server");
  return {
    context,
    root,
    descriptor,
    url: `http://127.0.0.1:${address.port}`,
    auth: Context.get(context, EnvironmentAuth.EnvironmentAuth),
    loseNextAcceptResponse: lostResponse.drop,
  };
});

export const waitUntil = Effect.fn("RemotePiHost.waitUntil")(function* <A, E, R>(
  check: Effect.Effect<A | undefined, E, R>,
) {
  return yield* check.pipe(
    Effect.filterOrFail(
      (value): value is A => value !== undefined,
      () => "pending" as const,
    ),
    Effect.retry({
      while: (error) => error === "pending",
      schedule: Schedule.spaced("20 millis"),
    }),
  );
}, Effect.timeout("20 seconds"));

export const processHasExited = (pid: number) => {
  try {
    NodeProcess.kill(pid, 0);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
    throw error;
  }
};
