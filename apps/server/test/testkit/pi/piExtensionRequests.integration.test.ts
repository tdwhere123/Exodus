// @effect-diagnostics-next-line nodeBuiltinImport:off -- Check the pinned Pi executable at registration.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import { MainSendCommand, MainSendResult } from "@exodus/contracts/conversation";
import type { ExtensionAssistantInput } from "@exodus/contracts/observation";
import { AuthSessionId, RequestId } from "@exodus/contracts/protocol/identity";
import {
  EXODUS_OBSERVATION_QUERY_METHODS,
  ExodusQueryRpcGroup,
  RpcScopeAuthorization,
} from "@exodus/contracts/protocol/rpc";
import { buildDocumentPackage } from "@exodus/observation-core/documentPackage";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { PolicyEngine } from "../../../src/access/policy/PolicyEngine.ts";
import { ExtensionAssistantToolName } from "../../../src/access/tool-policy/toolCatalog.ts";
import * as Timeline from "../../../src/conversation/timeline/timelineQuery.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { TurnItemId, ConversationId } from "@exodus/contracts/protocol/identity";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { ObservationQuery } from "../../../src/observation/awareness/observationQuery.ts";
import {
  bundledDocuments,
  documentPackageDigest,
} from "../../../src/observation/documentRegistry.ts";
import { referenceId } from "../../../src/observation/documentReference.ts";
import { makeObservationQueryHandlers } from "../../../src/transport/ws/handlers/queries/observationQueryHandlers.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const decodeMainSend = Schema.decodeUnknownEffect(MainSendResult);

const method = EXODUS_OBSERVATION_QUERY_METHODS.documentExtensions;
type Tag = RpcGroup.Rpcs<typeof ExodusQueryRpcGroup>["_tag"];
const group = ExodusQueryRpcGroup.omit(
  ...[...ExodusQueryRpcGroup.requests.keys()].filter(
    (tag): tag is Exclude<Tag, typeof method> => tag !== method,
  ),
).middleware(RpcScopeAuthorization);
const human = {
  subject: "owner",
  sessionId: AuthSessionId.make("extension-owner"),
  method: "browser-session-cookie",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
} as const;

const connect = Effect.fn("ExtensionRequestTest.connect")(function* (withSettings: boolean) {
  const scopes = withSettings ? [...human.scopes, AuthSettingsWriteScope] : human.scopes;
  const handlers = yield* makeObservationQueryHandlers(
    { _tag: "internal_fault" },
    Effect.succeed({ ...human, scopes }),
  ).pipe(Effect.provide(Layer.mock(ObservationQuery)({})));
  const client = yield* RpcTest.makeClient(group).pipe(
    Effect.provide(
      Layer.merge(group.toLayer({ [method]: handlers[method] }), PolicyEngine.rpc.layer(scopes)),
    ),
  );
  return client[method];
});

const toolName = "mcp__exodus__" + ExtensionAssistantToolName;
const invoke = (id: string, input: ExtensionAssistantInput) => ({
  chunks: [{ toolCalls: [{ id, name: toolName, arguments: { input } }] }],
});

it.live(
  "finds extensions on demand in a projectless Main and leaves installation to a settings-authorized user",
  () =>
    Effect.gen(function* () {
      const id = "personal.capitals";
      const json = buildDocumentPackage({
        manifest: {
          apiVersion: 1,
          id,
          version: "1.0.0",
          provides: { name: id, major: 1 },
          input: "document",
        },
        title: "Capital letters",
        permissions: ["selection"],
        program: { apiVersion: 1, steps: [{ op: "uppercase" }] },
        tests: [{ input: "abc", expected: "ABC" }],
      });
      const digest = documentPackageDigest(json);
      const bundled = bundledDocuments[0]!.release.digest;
      const request = { action: "request", id: referenceId, digest: bundled } as const;
      const pi = yield* makePiTestHarness({
        replies: [
          {
            chunks: [
              {
                toolCalls: [
                  {
                    id: "find",
                    name: "tool_search",
                    arguments: { query: ExtensionAssistantToolName },
                  },
                ],
              },
            ],
          },
          invoke("catalog", { action: "search", query: "Markdown" }),
          invoke("ask", request),
          invoke("repeat", request),
          invoke("missing", { action: "search", query: id }),
          invoke("draft", { action: "draft", json }),
          { chunks: [{ text: "Both requests await your review." }] },
        ],
      });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        const { bot } = yield* (yield* BotService).createBot({
          name: "Author",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const dispatch = yield* makeCommandDispatch(verifyHumanOperatePrincipal(human));
        const { outcome } = yield* dispatch({
          command: MainSendCommand,
          requestId: RequestId.make("extension-proposals"),
          expectedVersion: null,
          payload: {
            botId: bot.botId,
            text: "Find Markdown and capital letters extensions. Draft a missing one and request installation.",
          },
        });
        if (outcome.kind === "error") return yield* Effect.fail(outcome.error);
        const { conversationId, bindingId, threadId, messageId, projectId } = yield* decodeMainSend(
          outcome.value,
        );
        expect(projectId).toBeNull();
        const result = yield* (yield* EventSinkV2)
          .stream({ bounded: true, threadId, afterSequence: 0 })
          .pipe(
            Stream.filter(
              ({ event }) =>
                (event.type === "run.created" || event.type === "run.updated") &&
                event.payload.userMessageId === messageId &&
                ["completed", "failed", "interrupted", "cancelled"].includes(event.payload.status),
            ),
            Stream.runHead,
            Effect.timeout("30 seconds"),
          );
        const { event } = Option.getOrThrow(result);
        if (event.type !== "run.created" && event.type !== "run.updated")
          throw new Error("Missing Run");
        expect(event.payload.status).toBe("completed");
        const requests = pi.endpoint.requests;
        expect(requests).toHaveLength(7);
        const toolNames = (index: number) =>
          (requests[index]!.body as { tools: { function: { name: string } }[] }).tools.map(
            (tool) => tool.function.name,
          );
        expect(toolNames(0)).toContain("tool_search");
        expect(toolNames(0)).not.toContain(toolName);
        expect(toolNames(1)).toContain(toolName);
        expect(requests[2]!.rawBody).toContain(bundled);
        expect(requests[6]!.rawBody).toContain(digest);

        const manage = yield* connect(true);
        const proposals = yield* manage({ action: "requests", conversationId });
        if (proposals.kind !== "requests") throw new Error("Missing extension requests");
        expect(proposals.items).toHaveLength(2);
        for (const item of proposals.items) {
          expect(item).toMatchObject({
            botId: bot.botId,
            runId: event.payload.id,
            conversationId,
            status: "pending",
          });
          expect(item.tests).toBeGreaterThan(0);
          expect(item.workUnits).toBeGreaterThan(0);
          expect(requests[6]!.rawBody).toContain(item.requestId);
        }
        const official = proposals.items.find((item) => item.digest === bundled)!;
        const draft = proposals.items.find((item) => item.digest === digest)!;
        const sql = yield* SqlClient.SqlClient;
        const [first] = yield* sql<{
          id: string;
        }>`SELECT turn_item_id AS id FROM exodus_timeline_items WHERE run_id=${event.payload.id} AND type='dynamic_tool' ORDER BY ordinal LIMIT 1`;
        const window = yield* Effect.gen(function* () {
          return yield* (yield* Timeline.TimelineQuery).windowAround({
            conversationId,
            bindingId,
            turnItemId: TurnItemId.make(first!.id),
            afterCount: 50,
          });
        }).pipe(Effect.provide(Timeline.layer));
        const calls = window.items.flatMap(({ item, runId }) =>
          item.type === "dynamic_tool"
            ? [
                {
                  runId,
                  toolName: item.toolName,
                  output: item.output,
                  outputOmitted: item.outputOmitted,
                },
              ]
            : [],
        );
        const card = (requestId: string) => ({
          runId: event.payload.id,
          toolName,
          output: { requestId },
          outputOmitted: true,
        });
        expect(
          calls.filter((call) => call.toolName === toolName && call.output !== undefined),
        ).toEqual([card(official.requestId), card(official.requestId), card(draft.requestId)]);
        const lookup = {
          action: "requests",
          conversationId,
          runId: event.payload.id,
          requestId: draft.requestId,
        } as const;
        expect(yield* manage(lookup)).toEqual({ kind: "requests", items: [draft], more: false });
        expect(yield* manage({ ...lookup, conversationId: ConversationId.make("wrong") })).toEqual({
          kind: "requests",
          items: [],
          more: false,
        });
        expect(draft).toMatchObject({ id, json, permissions: ["selection"], tests: 1 });
        const before = yield* manage({ action: "list" });
        if (before.kind !== "catalog") throw new Error("Missing catalog");
        expect(before.extensions.some((entry) => entry.installedDigest !== null)).toBe(false);
        const accept = {
          action: "decide",
          requestId: draft.requestId,
          digest,
          decision: "approve",
        } as const;
        const restricted = yield* connect(false);
        const pending = { action: "requests", pendingOnly: true } as const;
        expect((yield* restricted(pending).pipe(Effect.flip))._tag).toBe(
          "EnvironmentAuthorizationError",
        );
        const inbox = yield* manage(pending);
        if (inbox.kind !== "pendingRequests") throw new Error("Expected pending requests");
        expect(inbox.items.map((entry) => entry.requestId)).toEqual(
          proposals.items.map((entry) => entry.requestId),
        );
        expect(inbox.items[0]).not.toHaveProperty("json");
        expect((yield* restricted(accept).pipe(Effect.flip))._tag).toBe(
          "EnvironmentAuthorizationError",
        );
        expect(yield* manage({ ...accept, digest: bundled })).toMatchObject({ kind: "rejected" });
        expect(
          yield* manage({
            ...accept,
            requestId: official.requestId,
            digest: bundled,
            decision: "reject",
          }),
        ).toMatchObject({ kind: "decision", status: "rejected" });
        const receipt = yield* manage(accept);
        expect(receipt).toMatchObject({ kind: "decision", status: "approved" });
        const reconnected = yield* connect(true);
        expect(yield* reconnected(accept)).toEqual(receipt);
        expect(yield* reconnected(pending)).toEqual({ kind: "pendingRequests", items: [] });
        const after = yield* reconnected({ action: "list" });
        if (after.kind !== "catalog") throw new Error("Missing updated catalog");
        expect(
          after.extensions.find((entry) => entry.id === referenceId)?.installedDigest,
        ).toBeNull();
        expect(after.extensions.find((entry) => entry.id === id)).toMatchObject({
          installedDigest: digest,
          enabled: false,
          botIds: [],
        });
        expect(pi.endpoint.requestCount).toBe(7);
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);
