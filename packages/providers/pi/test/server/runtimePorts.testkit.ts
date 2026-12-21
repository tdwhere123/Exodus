import {
  McpEndpointPort,
  ResourceTrackerPort,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import {
  executionPermitPortDefaultLayer,
  modelAuthPortDefaultLayer,
} from "@exodus/provider-core/server/runtimePortLayers";

import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export const runtimePortsLayer = Layer.mergeAll(
  executionPermitPortDefaultLayer,
  modelAuthPortDefaultLayer,
  Layer.succeed(ResourceTrackerPort, {
    trackAgent: () => () => {},
    trackLocalPiRoot: () => Effect.succeed(Effect.void),
  }),
  Layer.effect(
    McpEndpointPort,
    Effect.gen(function* () {
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      return {
        readActive: sessions.read,
      };
    }),
  ).pipe(Layer.provide(McpProviderSessions.layer)),
);
