import {
  nodeProcessRuntimeAttributes,
  processServiceInstanceId,
} from "@exodus/shared/observability";
import * as RelayTracing from "@exodus/shared/relayTracing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import { resolveRelayClientTracingConfig } from "./config/publicConfig.ts";

const relayClientTracingConfig = resolveRelayClientTracingConfig();

export const relayLayer = (
  resource: Omit<RelayTracing.RelayClientTracingResource, "serviceInstanceId">,
  tracingConfig = relayClientTracingConfig,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return RelayTracing.layer(tracingConfig, {
        ...resource,
        serviceInstanceId: processServiceInstanceId(config.otelEnvironment.resourceAttributes),
      });
    }),
  );

export const layerHeadlessRelayClient = relayLayer({
  serviceName: "t3code-server",
  runtime: "node",
  attributes: nodeProcessRuntimeAttributes(),
  client: "headless-cli",
});

export const layerServerRelayBroker = relayLayer({
  serviceName: "t3code-server",
  runtime: "node",
  attributes: nodeProcessRuntimeAttributes(),
  client: "environment-server",
  component: "relay-broker",
});
