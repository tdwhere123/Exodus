// @effect-diagnostics globalFetchInEffect:off - exercise authenticated MCP HTTP and durable SQLite receipts.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId, RunId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { layerRichContentSources } from "../../../src/composition/runtime/runtimePorts.ts";
import { RichContentService } from "../../../src/content/rich/richContentService.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import * as ThreadManagement from "../../../src/execution/threads/ThreadManagementService.ts";
import * as McpHttpServer from "../../../src/transport/mcp/server/McpHttpServer.ts";
import {
  grantProject,
  mainCaller,
  projectA,
  revokeProject,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";
import { liveThreadShell } from "../../transport/mcp/access/McpToolAccess.testkit.ts";
import { layer as personaRuntimeLayer } from "../persona/personaRuntime.testkit.ts";
import {
  initializeMcp,
  makeExecutionHttp,
  mcpRequest,
  seedExecutionRun,
} from "./executionHttpTestkit.ts";

const instanceId = ProviderInstanceId.make("local-pi");
const modelSelection = { instanceId, model: "local/fixture", effort: "high" } as const;
const runId = RunId.make("rich-recovery-run");
const argumentsForView = {
  title: "Recovered view",
  nodes: [["text", { id: "body", text: "Committed once" }]],
};
const runtimeLayer = RichContentService.layer.pipe(
  Layer.provide(layerRichContentSources),
  Layer.provideMerge(personaRuntimeLayer),
);
const toolkits = McpHttpServer.layerExodusToolkit.pipe(
  Layer.provide(NodeCrypto.layer),
  Layer.provide(Layer.mock(BotService)({})),
  Layer.provide(
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (id) =>
        Effect.succeed({
          ...liveThreadShell(id),
          projectId: projectA,
          providerInstanceId: instanceId,
          modelSelection,
        }),
    }),
  ),
);
const parseResult = (body: string) => {
  for (const line of body.split("\n")) {
    const json = line.startsWith("data:") ? line.slice(5).trim() : line.trim();
    if (json.startsWith("{"))
      return (
        JSON.parse(json) as {
          result: {
            isError?: boolean;
            structuredContent?: { viewId: string };
            content?: unknown;
          };
        }
      ).result;
  }
  throw new Error("Missing MCP result");
};
const open = Effect.fn("RichInvocationFixture.open")(function* () {
  yield* seedMainBot();
  yield* grantProject("grant-rich-recovery");
  yield* seedExecutionRun({
    runId,
    ordinal: 1,
    cwd: "/workspace",
    modelSelection,
    allowedToolIds: ["mcp__exodus__exodus_ui"],
  });
  const http = yield* makeExecutionHttp(toolkits);
  const issue = Effect.fn("RichInvocationFixture.issue")(function* () {
    const { config } = yield* http.issue(runId, instanceId);
    const session = yield* initializeMcp(config);
    const request = (
      id: string | undefined,
      args: object = argumentsForView,
      sessionId = session,
    ) =>
      mcpRequest(
        config,
        "tools/call",
        { name: "exodus_ui", arguments: args },
        sessionId,
        undefined,
        id,
      );
    const invoke = (id: string | undefined, args: object = argumentsForView) =>
      request(id, args).pipe(
        Effect.flatMap((response) => Effect.promise(() => response.text())),
        Effect.map(parseResult),
      );
    return { invoke, request, reconnect: () => initializeMcp(config) };
  });
  return { issue };
});

it.live(
  "recovers one committed result across retry, credential renewal and SQLite reopen, while rejecting changed arguments",
  () =>
    Effect.gen(function* () {
      const fixture = yield* open();
      const first = yield* fixture.issue();
      // Ignore the original result to model a caller that lost its committed response.
      const original = yield* first.invoke("call-original");
      expect(original.isError).not.toBe(true);
      expect(original.structuredContent?.viewId).toEqual(expect.any(String));
      expect(yield* first.invoke("call-original")).toEqual(original);
      const renewed = yield* fixture.issue();
      expect(yield* renewed.invoke("call-original")).toEqual(original);
      const conflict = yield* renewed.invoke("call-original", {
        ...argumentsForView,
        title: "Changed",
      });
      expect(conflict.isError).toBe(true);
      expect(JSON.stringify(conflict)).toContain("different structured view arguments");
      const independent = yield* renewed.invoke("call-independent");
      expect(independent.isError).not.toBe(true);
      expect(independent.structuredContent?.viewId).not.toBe(original.structuredContent?.viewId);
      const rich = yield* RichContentService;
      expect(yield* rich.listConversationViews(mainCaller.conversationId)).toHaveLength(2);
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const reopenedServices = Layer.mergeAll(
        RichContentService.layer.pipe(Layer.provide(layerRichContentSources)),
        admissionLayer,
      ).pipe(
        Layer.provideMerge(
          NodeSqliteClient.layer({ filename: path.join(config.stateDir, "state.sqlite") }),
        ),
      );
      const recovered = yield* Effect.gen(function* () {
        const http = yield* makeExecutionHttp(toolkits);
        const issued = yield* http.issue(runId, instanceId);
        const session = yield* initializeMcp(issued.config);
        const response = yield* mcpRequest(
          issued.config,
          "tools/call",
          {
            name: "exodus_ui",
            arguments: argumentsForView,
          },
          session,
          undefined,
          "call-original",
        );
        return parseResult(yield* Effect.promise(() => response.text()));
      }).pipe(Effect.provide(reopenedServices));
      expect(recovered).toEqual(original);
      expect(yield* rich.listConversationViews(mainCaller.conversationId)).toHaveLength(2);
    }).pipe(Effect.provide(runtimeLayer)),
);

it.live(
  "reconciles a committed call after MCP reconnection and rejects both replay and new writes from a stale binding",
  () =>
    Effect.gen(function* () {
      const fixture = yield* open();
      const client = yield* fixture.issue();
      const sql = yield* SqlClient.SqlClient;
      const rich = yield* RichContentService;
      const callId = "call-reconnect";
      const original = yield* client.invoke(callId);
      expect(original.structuredContent?.viewId).toEqual(expect.any(String));

      // The protected session owner check runs before MCP transport dispatch.
      const missing = yield* client.request(callId, argumentsForView, "missing-session");
      expect(missing.status).toBe(403);
      expect(yield* Effect.promise(() => missing.text())).toBe("");
      const session = yield* client.reconnect();
      const recovered = yield* client.request(callId, argumentsForView, session);
      expect(recovered.status).toBe(200);
      expect(parseResult(yield* Effect.promise(() => recovered.text()))).toEqual(original);

      yield* sql`UPDATE exodus_execution_bindings SET generation = generation + 1
        WHERE binding_id = ${mainCaller.bindingId}`;
      for (const id of [callId, "call-after-rebind"]) {
        const stale = yield* client.request(id, argumentsForView, session);
        expect(stale.status).toBe(403);
        expect(yield* Effect.promise(() => stale.text())).toBe("");
      }
      expect(yield* rich.listConversationViews(mainCaller.conversationId)).toHaveLength(1);
      const receipts =
        yield* sql`SELECT 1 FROM exodus_command_receipts WHERE command = 'rich_view.create'`;
      expect(receipts).toHaveLength(1);
    }).pipe(Effect.provide(runtimeLayer)),
);

it.live(
  "reauthorizes receipt replay inside its transaction and denies revoked project access",
  () =>
    Effect.gen(function* () {
      const rich = yield* RichContentService;
      const sql = yield* SqlClient.SqlClient;
      const authorizationTransactions: boolean[] = [];
      const observed = Layer.succeed(RichContentService, {
        ...rich,
        authorizeCreateView: (credential) =>
          Effect.gen(function* () {
            authorizationTransactions.push(
              Option.isSome(yield* Effect.serviceOption(sql.transactionService)),
            );
            return yield* rich.authorizeCreateView(credential);
          }),
      });
      const fixture = yield* open().pipe(Effect.provide(observed));
      const client = yield* fixture.issue();
      const original = yield* client.invoke("call-revoked");
      expect(original.isError).not.toBe(true);
      expect(yield* client.invoke("call-revoked")).toEqual(original);
      yield* revokeProject("revoke-rich-recovery");
      const denied = yield* client.request("call-revoked");
      expect(denied.status).toBe(403);
      expect(yield* Effect.promise(() => denied.text())).toBe("");
      expect(authorizationTransactions).toEqual([true, true]);
      expect(yield* rich.listConversationViews(mainCaller.conversationId)).toHaveLength(1);
    }).pipe(Effect.provide(runtimeLayer)),
);

it.live(
  "rolls back the view when receipt persistence fails and retries the same invocation successfully",
  () =>
    Effect.gen(function* () {
      const fixture = yield* open();
      const client = yield* fixture.issue();
      const sql = yield* SqlClient.SqlClient;
      const rich = yield* RichContentService;
      yield* sql`CREATE TRIGGER reject_rich_receipt BEFORE INSERT ON exodus_command_receipts
      WHEN NEW.command = 'rich_view.create'
      BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END`;
      expect((yield* client.invoke("call-retry")).isError).toBe(true);
      expect(yield* rich.listConversationViews(mainCaller.conversationId)).toHaveLength(0);
      yield* sql`DROP TRIGGER reject_rich_receipt`;
      const recovered = yield* client.invoke("call-retry");
      expect(recovered.isError).not.toBe(true);
      expect(yield* client.invoke("call-retry")).toEqual(recovered);
      expect(yield* rich.listConversationViews(mainCaller.conversationId)).toHaveLength(1);
    }).pipe(Effect.provide(runtimeLayer)),
);

it.live(
  "converges concurrent copies of one invocation and keeps no-identity calls independent",
  () =>
    Effect.gen(function* () {
      const fixture = yield* open();
      const client = yield* fixture.issue();
      const copies = yield* Effect.all(
        [client.invoke("call-concurrent"), client.invoke("call-concurrent")],
        { concurrency: "unbounded" },
      );
      expect(copies[0]?.isError).not.toBe(true);
      expect(copies[1]).toEqual(copies[0]);
      const first = yield* client.invoke(undefined);
      const second = yield* client.invoke(undefined);
      expect(first.isError).not.toBe(true);
      expect(second.isError).not.toBe(true);
      expect(first.structuredContent?.viewId).not.toBe(second.structuredContent?.viewId);
      const rich = yield* RichContentService;
      expect(yield* rich.listConversationViews(mainCaller.conversationId)).toHaveLength(3);
    }).pipe(Effect.provide(runtimeLayer)),
);
