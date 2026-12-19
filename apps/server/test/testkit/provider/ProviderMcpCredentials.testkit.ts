import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import { layerHostPorts } from "../../../src/execution/provider/host/ProviderHostLive.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import { HttpServer } from "effect/http";
import * as Layer from "effect/Layer";
import * as NetAddress from "effect/net/NetAddress";

import * as ServerEnvironment from "../../../src/host/connection/endpoints/ServerEnvironment.ts";
import * as McpSessionRegistry from "../../../src/transport/mcp/server/McpSessionRegistry.ts";

export const layerRegistry = McpSessionRegistry.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      NodeCrypto.layer,
      Layer.mock(HttpServer.HttpServer)({
        address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
      }),
      Layer.mock(ServerEnvironment.ServerEnvironment)({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-test")),
      }),
    ),
  ),
);

export const layer = McpSessionRegistry.layerProviderMcpCredentialPort.pipe(
  Layer.provideMerge(layerRegistry),
);

export const runtimePorts = layerHostPorts.pipe(Layer.provideMerge(McpProviderSessions.layer));
