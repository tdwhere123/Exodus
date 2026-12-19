import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@exodus/contracts/protocol/identity";
import { McpEndpointPort } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import type { McpProviderSessionConfig } from "@exodus/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { layerMcpEndpointPort } from "../../../../src/execution/provider/host/ProviderHostLive.ts";

describe("McpEndpointPort active session ownership", () => {
  it.effect("observes host activation and revocation without issuing credentials", () =>
    Effect.gen(function* () {
      const config: McpProviderSessionConfig = {
        environmentId: EnvironmentId.make("test"),
        threadId: ThreadId.make("thread"),
        providerInstanceId: ProviderInstanceId.make("pi"),
        providerSessionId: "session",
        endpoint: "http://127.0.0.1:4100/mcp",
        authorizationHeader: "Bearer test-only",
        browserToolsAvailable: false,
      };
      yield* Effect.gen(function* () {
        const endpoint = yield* McpEndpointPort;
        const sessions = yield* McpProviderSessions.McpProviderSessions;
        expect(yield* endpoint.readActive(config.threadId)).toBeUndefined();
        yield* sessions.set(config);
        expect(yield* sessions.read(config.threadId)).toBe(config);
        expect(yield* endpoint.readActive(config.threadId)).toBe(config);
        yield* sessions.clear(config.threadId);
        expect(yield* endpoint.readActive(config.threadId)).toBeUndefined();
      }).pipe(
        Effect.provide(layerMcpEndpointPort.pipe(Layer.provideMerge(McpProviderSessions.layer))),
      );
    }),
  );
});
