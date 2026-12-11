import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { MilestoneId, type MilestoneEvent } from "@exodus/contracts/workflow";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { HttpClient, HttpRouter } from "effect/http";

import * as ServerSecretStore from "../../../../src/access/secrets/ServerSecretStore.ts";
import * as EnvironmentAuth from "../../../../src/access/session/EnvironmentAuth.ts";
import * as MilestoneHub from "../../../../src/execution/engine/milestones/MilestoneHub.ts";
import * as ServerEnvironment from "../../../../src/host/connection/endpoints/ServerEnvironment.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import * as McpInvocationContext from "../../../../src/protocol/command/McpInvocationContext.ts";
import * as MilestoneEventsHttp from "../../../../src/transport/http/routes/milestoneEventsHttp.ts";
import * as McpSessionRegistry from "../../../../src/transport/mcp/server/McpSessionRegistry.ts";

const environmentId = EnvironmentId.make("env-milestone-http-test");

const settled = (
  id: string,
  options: { readonly project?: string; readonly at?: string; readonly child?: boolean } = {},
): MilestoneEvent => ({
  id: MilestoneId.make(id),
  type: "thread.run_settled",
  occurredAt: options.at ?? "1970-01-01T00:00:00.000Z",
  projectId: ProjectId.make(options.project ?? "project:a"),
  threadId: ThreadId.make(`thread:${id}`),
  parentThreadId: options.child ? ThreadId.make("thread:parent") : null,
  actor: { type: "agent" },
  isSubagentChild: options.child ?? false,
  runId: RunId.make(`run:${id}`),
  outcome: "completed",
});

const baseDeps = Layer.mergeAll(
  EnvironmentAuth.layer,
  McpSessionRegistry.layer,
  MilestoneHub.layer,
).pipe(
  Layer.provideMerge(
    Layer.mock(ServerEnvironment.ServerEnvironment)({
      getEnvironmentId: Effect.succeed(environmentId),
    }),
  ),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provideMerge(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-milestone-http-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const serveMilestones = (options: { readonly linkedEnvironmentsEnabled?: boolean } = {}) =>
  Effect.gen(function* () {
    yield* HttpRouter.serve(
      MilestoneEventsHttp.layer.pipe(
        Layer.provide(
          ServerSettings.layerTest({
            linkedEnvironmentsEnabled: options.linkedEnvironmentsEnabled ?? false,
          }),
        ),
      ),
      { disableListenLog: true, disableLogger: true },
    ).pipe(Layer.build);
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const hub = yield* MilestoneHub.MilestoneHub;
    const http = yield* HttpClient.HttpClient;
    const registry = yield* McpSessionRegistry.McpSessionRegistry;

    const stream = (path: string, headers: Record<string, string>) =>
      http.get(path, { headers }).pipe(
        Effect.flatMap((response) =>
          response.stream.pipe(
            Stream.decodeText,
            Stream.splitLines,
            Stream.filter((line) => line.startsWith("data: ")),
            Stream.map((line) => JSON.parse(line.slice("data: ".length)) as Record<string, any>),
            Stream.toQueue({ capacity: "unbounded" }),
          ),
        ),
      );

    return { auth, hub, http, registry, stream };
  });

const layerTest = baseDeps.pipe(Layer.provideMerge(NodeHttpServer.layerTest));

it.effect("enforces auth, browser Origin MCP isolation, link settings, and query validation", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { auth, http, registry } = yield* serveMilestones({
        linkedEnvironmentsEnabled: false,
      });
      const mcpClient = yield* auth.issueMcpClientSession({
        label: "Bot",
        access: "read-only",
        peerLink: false,
        client: { deviceType: "bot" },
      });
      const peerLink = yield* auth.issueMcpClientSession({
        label: "Peer",
        access: "read-only",
        peerLink: true,
        client: { deviceType: "bot" },
      });
      const envSession = yield* auth.issueSession({
        subject: "env-reader",
        scopes: [AuthOrchestrationReadScope],
      });
      const limitedSession = yield* auth.issueSession({
        subject: "env-limited",
        scopes: [],
      });
      const threadCred = yield* registry.issue({
        threadId: ThreadId.make("thread-agent"),
        providerInstanceId: ProviderInstanceId.make("codex"),
      });

      expect((yield* http.get(MilestoneEventsHttp.MILESTONES_POLL_ROUTE)).status).toBe(401);
      expect(
        (yield* http.get(MilestoneEventsHttp.MILESTONES_POLL_ROUTE, {
          headers: { authorization: threadCred.config.authorizationHeader },
        })).status,
      ).toBe(401);

      // Browser Origin cannot use an MCP client token, while scoped environment sessions succeed.
      expect(
        (yield* http.get(MilestoneEventsHttp.MILESTONES_POLL_ROUTE, {
          headers: {
            authorization: `Bearer ${mcpClient.token}`,
            origin: "https://evil.example",
          },
        })).status,
      ).toBe(401);

      expect(
        (yield* http.get(MilestoneEventsHttp.MILESTONES_POLL_ROUTE, {
          headers: {
            authorization: `Bearer ${envSession.token}`,
            origin: "https://app.exodus.test",
          },
        })).status,
      ).toBe(200);

      expect(
        (yield* http.get(MilestoneEventsHttp.MILESTONES_POLL_ROUTE, {
          headers: { authorization: `Bearer ${limitedSession.token}` },
        })).status,
      ).toBe(403);

      expect(
        (yield* http.get(MilestoneEventsHttp.MILESTONES_POLL_ROUTE, {
          headers: { authorization: `Bearer ${peerLink.token}` },
        })).status,
      ).toBe(403);

      for (const badQuery of [
        "?maxAgeMs=-1",
        "?limit=0",
        "?includeSubagentChildren=maybe",
        "?type=unknown.milestone",
      ]) {
        expect(
          (yield* http.get(`${MilestoneEventsHttp.MILESTONES_POLL_ROUTE}${badQuery}`, {
            headers: { authorization: `Bearer ${mcpClient.token}` },
          })).status,
        ).toBe(400);
      }
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect(
  "polls filtered milestones and streams SSE replay, live updates, and session revocation",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { auth, hub, http, stream } = yield* serveMilestones({
          linkedEnvironmentsEnabled: true,
        });
        const mcpClient = yield* auth.issueMcpClientSession({
          label: "Bot",
          access: "read-only",
          peerLink: false,
          client: { deviceType: "bot" },
        });
        const peerLink = yield* auth.issueMcpClientSession({
          label: "Peer",
          access: "read-only",
          peerLink: true,
          client: { deviceType: "bot" },
        });
        const authHeaders = { authorization: `Bearer ${mcpClient.token}` };

        const startPoll = yield* http.get(MilestoneEventsHttp.MILESTONES_POLL_ROUTE, {
          headers: authHeaders,
        });
        expect(startPoll.status).toBe(200);
        const startPage = (yield* startPoll.json) as {
          cursor: string;
          events: unknown[];
          truncated: boolean;
          hasMore: boolean;
        };
        expect(startPage.events).toEqual([]);

        yield* hub.publish(settled("a", { project: "project:a" }));
        yield* hub.publish(settled("b", { project: "project:b" }));
        yield* hub.publish(settled("child", { project: "project:a", child: true }));

        const filteredPoll = yield* http.get(
          `${MilestoneEventsHttp.MILESTONES_POLL_ROUTE}?cursor=${encodeURIComponent(startPage.cursor)}&type=thread.run_settled&projectId=project:a`,
          {
            headers: { authorization: `Bearer ${peerLink.token}` },
          },
        );
        expect(filteredPoll.status).toBe(200);
        expect(filteredPoll.headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER]).toBeDefined();
        const filteredPage = (yield* filteredPoll.json) as {
          events: Array<{ event: { id: string } }>;
          hasMore: boolean;
        };
        expect(filteredPage.events.map((entry) => entry.event.id)).toEqual(["a"]);
        expect(filteredPage.hasMore).toBe(false);

        // Stream replays from stale cursor with truncated: true, then streams live milestones and ends on revocation.
        const sse = yield* stream(
          `${MilestoneEventsHttp.MILESTONES_STREAM_ROUTE}?cursor=previous-boot.1&projectId=project:a`,
          authHeaders,
        );
        expect(yield* Queue.take(sse)).toMatchObject({ type: "active", truncated: true });
        expect(yield* Queue.take(sse)).toMatchObject({
          type: "milestone",
          event: { id: "a", projectId: "project:a" },
        });
        expect(yield* Queue.take(sse)).toMatchObject({ type: "position" });

        yield* hub.publish(settled("c", { project: "project:a" }));
        expect(yield* Queue.take(sse)).toMatchObject({
          type: "milestone",
          event: { id: "c", projectId: "project:a" },
        });

        yield* auth.revokeSession(mcpClient.sessionId);
        expect(yield* Queue.take(sse)).toEqual({
          type: "terminated",
          reason: "access_revoked",
        });
      }),
    ).pipe(Effect.provide(layerTest)),
);

it.effect("fails closed with 500 when auth verification returns an internal error", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fault = new EnvironmentAuth.ServerAuthSessionCredentialValidationError({
        cause: new Error("db down"),
      });
      yield* HttpRouter.serve(MilestoneEventsHttp.layer, {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(EnvironmentAuth.EnvironmentAuth)({
              authenticateMcpClient: () => Effect.fail(fault),
              authenticateHttpRequest: () => Effect.fail(fault),
            }),
            MilestoneHub.layer,
            ServerSettings.layerTest(),
          ),
        ),
        Layer.build,
      );
      const http = yield* HttpClient.HttpClient;
      expect(
        (yield* http.get(MilestoneEventsHttp.MILESTONES_POLL_ROUTE, {
          headers: { authorization: "Bearer any" },
        })).status,
      ).toBe(500);
      expect(
        (yield* http.get(MilestoneEventsHttp.MILESTONES_STREAM_ROUTE, {
          headers: { authorization: "Bearer any", origin: "https://app.exodus.test" },
        })).status,
      ).toBe(500);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
