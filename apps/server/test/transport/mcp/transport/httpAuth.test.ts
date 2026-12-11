import { NodeHttpServer } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { ToolId } from "@exodus/contracts/execution";
import {
  BindingId,
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Cache from "effect/Cache";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpRouter, HttpServerResponse } from "effect/http";

import * as SourceAuthorization from "../../../../src/access/disclosure/SourceAuthorization.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as McpInvocationContext from "../../../../src/protocol/command/McpInvocationContext.ts";
import * as McpSessionRegistry from "../../../../src/transport/mcp/server/McpSessionRegistry.ts";
import {
  layerMcpAuthMiddleware,
  makeForgeCapabilityCache,
} from "../../../../src/transport/mcp/transport/httpAuth.ts";

it.effect("retries a failed forge lookup and caches confirmed absence", () =>
  Effect.gen(function* () {
    let reads = 0;
    const cache = yield* makeForgeCapabilityCache(() =>
      Effect.suspend(() => (++reads === 1 ? Effect.fail("lookup failed") : Effect.succeed(false))),
    );
    const get = Cache.get(cache, ThreadId.make("thread-test"));
    expect(yield* Effect.flip(get)).toBe("lookup failed");
    expect(yield* get).toBe(false);
    expect(yield* get).toBe(false);
    expect(reads).toBe(2);
  }),
);

it.effect(
  "returns HTTP 403 when execution caller lacks SourceAuthorization or has an invalid frozen tool ceiling",
  () =>
    Effect.gen(function* () {
      const scope: McpInvocationContext.McpThreadInvocationScope = {
        environmentId: EnvironmentId.make("env-http-auth-test"),
        requestNamespace: "run:test",
        thread: {
          threadId: ThreadId.make("thread-exec"),
          providerSessionId: "provider-session-exec",
          providerInstanceId: ProviderInstanceId.make("pi"),
          execution: {
            runId: RunId.make("run-exec"),
            bindingId: BindingId.make("binding-exec"),
            bindingGeneration: 1,
          },
        },
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };

      const runCheck = (
        sourceAuthLayer: Layer.Layer<SourceAuthorization.SourceAuthorization> | undefined,
      ) =>
        Effect.scoped(
          Effect.gen(function* () {
            const base = HttpRouter.add(
              "POST",
              "/mcp",
              Effect.gen(function* () {
                const ctx = yield* McpInvocationContext.McpInvocationContext;
                return HttpServerResponse.jsonUnsafe({
                  tools: [...(ctx.executionToolIds ?? [])],
                });
              }),
            ).pipe(
              Layer.provide(layerMcpAuthMiddleware),
              Layer.provide(ServerSettings.layerTest()),
              Layer.provide(
                Layer.mock(McpSessionRegistry.McpSessionRegistry)({
                  resolve: (token) => Effect.succeed(token === "run-token" ? scope : undefined),
                }),
              ),
            );
            const layer =
              sourceAuthLayer === undefined ? base : base.pipe(Layer.provide(sourceAuthLayer));
            yield* HttpRouter.serve(layer, { disableListenLog: true, disableLogger: true }).pipe(
              Layer.build,
            );
            const client = yield* HttpClient.HttpClient;
            return yield* client.post("/mcp", {
              headers: { authorization: "Bearer run-token" },
            });
          }),
        ).pipe(Effect.provide(NodeHttpServer.layerTest));

      expect((yield* runCheck(undefined)).status).toBe(403);

      const invalidCeiling = Layer.mock(SourceAuthorization.SourceAuthorization)({
        readLiveCallerByThread: () => Effect.undefined,
        readAuthorizedToolIds: () => Effect.succeed([ToolId.make("mcp__*")]),
      });
      expect((yield* runCheck(invalidCeiling)).status).toBe(403);

      const validCeiling = Layer.mock(SourceAuthorization.SourceAuthorization)({
        readLiveCallerByThread: () => Effect.undefined,
        readAuthorizedToolIds: () => Effect.succeed([ToolId.make("read")]),
      });
      const ok = yield* runCheck(validCeiling);
      expect(ok.status).toBe(200);
      expect(yield* ok.json).toEqual({ tools: ["read"] });
    }),
);
