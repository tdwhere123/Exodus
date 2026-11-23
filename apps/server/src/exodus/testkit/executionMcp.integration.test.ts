// @effect-diagnostics globalFetchInEffect:off - exercise the actual HTTP response and session headers.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId, RunId } from "@t3tools/contracts";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../../orchestration-v2/ThreadSearch.ts";
import * as ScheduledTasks from "../../scheduledTasks/ScheduledTaskService.ts";
import {
  grantProject,
  layer as authorizationLayer,
  otherThreadId,
  projectA,
  projectB,
  revokeProject,
  seedMainBot,
  seedOtherBot,
  threadId,
} from "../authorization/Authorization.testkit.ts";
import { makeExecutionHttp, seedExecutionRun } from "./executionHttpTestkit.ts";

const instanceId = ProviderInstanceId.make("local-pi");
const modelSelection = { instanceId, model: "local/fixture", effort: "high" } as const;

const mcpRequest = Effect.fn("ExecutionMcpTest.request")(function* (
  config: McpProviderSessionConfig,
  method: string,
  params: object,
  sessionId?: string,
) {
  return yield* Effect.promise(() =>
    fetch(config.endpoint, {
      method: "POST",
      headers: {
        authorization: config.authorizationHeader,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": "2025-06-18",
        ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
});

const initialize = Effect.fn("ExecutionMcpTest.initialize")(function* (
  config: McpProviderSessionConfig,
) {
  const response = yield* mcpRequest(config, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  yield* Effect.promise(() => response.text());
  expect(response.status).toBe(200);
  const sessionId = response.headers.get("mcp-session-id");
  expect(sessionId).not.toBeNull();
  return sessionId!;
});

it.live("rejects ungranted search and stale MCP credentials while the new Run can search", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOtherBot();
    yield* grantProject("grant-search");
    let searches = 0;
    const http = yield* makeExecutionHttp(
      McpHttpServer.layerThreadToolkit.pipe(
        Layer.provide(
          Layer.mergeAll(
            NodeCrypto.layer,
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: () =>
                Effect.succeed({ ...liveThreadShell(threadId), projectId: projectA }),
            }),
            Layer.mock(ScheduledTasks.ScheduledTaskService)({}),
            Layer.mock(ThreadSearch.ThreadSearch)({
              searchThreads: () => {
                searches++;
                return Effect.succeed({
                  matches: [
                    {
                      threadId,
                      projectId: projectA,
                      title: "Visible thread",
                      source: "title" as const,
                    },
                    {
                      threadId: otherThreadId,
                      projectId: projectA,
                      title: "Private peer",
                      source: "title" as const,
                    },
                  ],
                });
              },
            }),
          ),
        ),
      ),
    );
    const first = RunId.make("search-first");
    yield* seedExecutionRun({ runId: first, ordinal: 1, cwd: "/workspace", modelSelection });
    const { config: firstConfig } = yield* http.issue(first, instanceId);
    const firstSession = yield* initialize(firstConfig);
    const invokeSearch = (
      config: McpProviderSessionConfig,
      sessionId: string,
      projectId: typeof projectA,
    ) =>
      mcpRequest(
        config,
        "tools/call",
        {
          name: "t3_thread_search",
          arguments: { query: "thread", projectId },
        },
        sessionId,
      );
    const denied = yield* invokeSearch(firstConfig, firstSession, projectB);
    expect(yield* Effect.promise(() => denied.text())).toContain("project_grant_missing");
    expect(searches).toBe(0);

    const second = RunId.make("search-second");
    yield* seedExecutionRun({ runId: second, ordinal: 2, cwd: "/workspace", modelSelection });
    const { config: secondConfig } = yield* http.issue(second, instanceId);
    const secondSession = yield* initialize(secondConfig);
    expect((yield* invokeSearch(firstConfig, firstSession, projectA)).status).toBe(403);
    expect((yield* invokeSearch(secondConfig, firstSession, projectA)).status).toBe(403);
    const allowed = yield* invokeSearch(secondConfig, secondSession, projectA);
    const payload = yield* Effect.promise(() => allowed.text());
    expect(allowed.status).toBe(200);
    expect(payload).toContain("Visible thread");
    expect(payload).not.toContain("Private peer");
    expect(searches).toBe(1);

    yield* revokeProject("revoke-search");
    expect((yield* invokeSearch(secondConfig, secondSession, projectA)).status).toBe(403);
    expect(searches).toBe(1);
  }).pipe(Effect.provide(authorizationLayer)),
);
