// @effect-diagnostics-next-line nodeBuiltinImport:off -- Require the pinned Pi artifact at registration.
import * as NodeFS from "node:fs";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import { AuthSessionId, RequestId, type ThreadId } from "@exodus/contracts/protocol/identity";
import {
  AuthorizedExodusQueryRpcGroup,
  EXODUS_MATTER_METHODS,
} from "@exodus/contracts/protocol/rpc";
import { StartWorkerResult, type MatterDraft } from "@exodus/contracts/work";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import { HttpRouter, HttpServer } from "effect/http";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import { RpcClient, RpcSerialization, RpcServer } from "effect/rpc";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { PolicyEngine } from "../../../src/access/policy/PolicyEngine.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import { makeExodusQueryHandlers } from "../../../src/transport/ws/handlers/exodusQueryHandlers.ts";
import { readWorkAttemptByChildThreadInTx } from "../../../src/work/item/workStore.ts";
import { changeMatter } from "../../../src/work/matter/matters.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { declaredMainTools, mainToolReply, mainToolResult } from "../model/installedMainTools.ts";
import { mainToolAdapters, mainToolsPrincipal, startMainTools } from "./piMainTools.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const workerTool = "mcp__exodus__exodus_start_worker";
const historyTool = "mcp__exodus__exodus_history_search";
const draft = {
  text: {
    title: "Private cedar matter A",
    goal: "Private goal shared by two matters",
    decisions: "Private restriction: leave the manuscript alone",
    progress: "Private unfinished notes",
    next: "Private next step awaiting review",
    questions: ["Private unresolved question"],
  },
  sources: [],
  documentIds: [],
} satisfies MatterDraft;
const workerArguments = {
  requestId: "matter-worker-start",
  projectId: null,
  goal: "Compute a small sum",
  completionCondition: "Return the sum in a completion report",
  prompt: "Compute 2 + 2 without using tools. Return the result and no artifacts.",
};
const report = [
  "The isolated calculation is complete: 2 + 2 = 4.",
  "```work-result",
  JSON.stringify({ status: "completed", artifacts: [], unfinishedItems: [] }),
  "```",
].join("\n");
const done = { chunks: [{ text: report }] };
const decodeWorker = Schema.decodeEffect(Schema.fromJsonString(StartWorkerResult));
const decodeMessages = Schema.decodeUnknownSync(
  Schema.Struct({
    messages: Schema.Array(
      Schema.Struct({
        role: Schema.String,
        content: Schema.Unknown,
        tool_call_id: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
);

type QueryTag = RpcGroup.Rpcs<typeof AuthorizedExodusQueryRpcGroup>["_tag"];
type MatterTag = (typeof EXODUS_MATTER_METHODS)[keyof typeof EXODUS_MATTER_METHODS];
const matterRpcGroup = AuthorizedExodusQueryRpcGroup.omit(
  ...[...AuthorizedExodusQueryRpcGroup.requests.keys()].filter(
    (tag): tag is Exclude<QueryTag, MatterTag> =>
      tag !== EXODUS_MATTER_METHODS.query && tag !== EXODUS_MATTER_METHODS.change,
  ),
);

// Only the authenticated session is supplied by the fixture. Production RPC scope
// middleware and WS handlers enforce access, capturing the caller's existing SQL/runtime.
// This exercises a real WebSocket, without the unrelated full-host Ws.layer services.
const connectMatterWs = Effect.fn("PiMatterWorkerTest.connectWs")(function* (
  scopes: ReadonlyArray<typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope>,
) {
  const handlers = yield* makeExodusQueryHandlers({
    currentSession: {
      subject: "owner",
      sessionId: AuthSessionId.make("matter-worker-ws-owner"),
      method: "browser-session-cookie",
      scopes: [...scopes],
    },
  });
  const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
  yield* RpcServer.make(matterRpcGroup).pipe(
    Effect.provideService(RpcServer.Protocol, protocol),
    Effect.provide(
      Layer.merge(
        matterRpcGroup.toLayer({
          [EXODUS_MATTER_METHODS.query]: handlers[EXODUS_MATTER_METHODS.query],
          [EXODUS_MATTER_METHODS.change]: handlers[EXODUS_MATTER_METHODS.change],
        }),
        PolicyEngine.rpc.layer(scopes),
      ),
    ),
    Effect.forkScoped,
  );
  // Give each session a separate listener so its routes cannot replace the Pi MCP server.
  const server = yield* Layer.build(
    HttpRouter.serve(HttpRouter.add("GET", "/ws", httpEffect), {
      disableListenLog: true,
      disableLogger: true,
    }).pipe(Layer.provideMerge(NodeHttpServer.layerTest), Layer.fresh),
  );
  const origin = HttpServer.formatAddress(
    Context.get(server, HttpServer.HttpServer).address,
  ).replace(/^http/, "ws");
  const clientProtocol = Layer.effect(
    RpcClient.Protocol,
    RpcClient.makeProtocolSocket({ retryTransientErrors: false }),
  ).pipe(
    Layer.provide(
      Socket.layerWebSocket(`${origin}/ws`, { openTimeout: "5 seconds" }).pipe(
        Layer.provide(NodeWS.layerWebSocketConstructor),
      ),
    ),
    Layer.provide(RpcSerialization.layerJson),
  );
  // The transport must outlive client construction, through the last acknowledgement.
  const transport = yield* Layer.build(clientProtocol);
  return yield* RpcClient.make(matterRpcGroup).pipe(Effect.provide(transport));
}, Effect.provide(RpcSerialization.layerJson));

// Subscribe before reading so a completion between the read and wait cannot be lost.
const waitForResult = Effect.fn("PiMatterWorkerTest.waitForResult")(
  function* (threadId: ThreadId) {
    const { commits } = yield* (yield* OrchestrationEventStore).subscribeExodusCommits;
    while (true) {
      const attempt = yield* readWorkAttemptByChildThreadInTx(threadId);
      if (attempt?.phase === "result_committed") return attempt;
      yield* PubSub.take(commits);
    }
  },
  Effect.scoped,
  Effect.timeout("30 seconds"),
);

it.live(
  "assigns a real Main-dispatched Pi Worker to A and refuses to read or acknowledge its result as B",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({ bundledDefaults: true });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        const { send } = yield* startMainTools(pi);
        const client = yield* connectMatterWs([
          AuthOrchestrationReadScope,
          AuthOrchestrationOperateScope,
        ]);
        const query = client[EXODUS_MATTER_METHODS.query];
        const change = client[EXODUS_MATTER_METHODS.change];
        const { bot } = yield* (yield* BotService).createBot({
          name: "Maple",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const a = yield* changeMatter(mainToolsPrincipal, {
          action: "organize",
          requestId: RequestId.make("pi-worker-organize-a"),
          draft,
        });
        const bDraft = { ...draft, text: { ...draft.text, title: "Private cedar matter B" } };
        const b = yield* changeMatter(mainToolsPrincipal, {
          action: "organize",
          requestId: RequestId.make("pi-worker-organize-b"),
          draft: bDraft,
        });
        // Main's continuation and the child may reach the endpoint in either order.
        // Both receive the same valid final report; the third also permits completion wake.
        pi.endpoint.enqueue(
          mainToolReply("find-worker", "tool_search", { query: "exodus_start_worker" }),
          mainToolReply("start-worker", workerTool, workerArguments),
          done,
          done,
          done,
        );
        // This is the backend envelope used by the owner's requestWork action.
        // No share, SQL seed, forged Run or direct WorkService admission is involved.
        const turn = yield* send("pi-matter-request-work", {
          botId: bot.botId,
          text: "Start one local Worker to compute 2 + 2 and return its report.",
          matterWork: { matterId: a.matterId, expectedVersion: a.version },
        });
        expect(turn.projectId).toBeNull();
        expect(turn.snapshot).toMatchObject({ matterWorkMessageId: turn.messageId });
        expect(turn.snapshot.allowedToolIds).toContain(workerTool);
        expect(turn.snapshot.allowedToolIds).toContain(historyTool);
        expect(declaredMainTools(turn.requests[0]!.body)).toContain(historyTool);
        expect(turn.requests.some(({ body }) => declaredMainTools(body).includes(workerTool))).toBe(
          true,
        );
        const continuation = turn.requests.find(({ body }) =>
          decodeMessages(body).messages.some(
            (message) => message.role === "tool" && message.tool_call_id === "start-worker",
          ),
        );
        if (!continuation) return yield* Effect.die("Main never received the Worker tool receipt");
        const accepted = yield* decodeWorker(mainToolResult(continuation.body, "start-worker"));
        expect(accepted.workItem).toMatchObject({
          responsibleBotId: bot.botId,
          projectId: null,
          origin: {
            bindingId: turn.bindingId,
            conversationId: turn.conversationId,
            messageId: turn.messageId,
            initiator: { kind: "bot", botId: bot.botId },
          },
        });
        expect(accepted.attempt.parentRunId).not.toBeNull();
        expect(accepted.attempt.launchMode).toBe("parent_run_delegation");
        const terminal = yield* waitForResult(accepted.childThreadId);
        expect(terminal).toMatchObject({
          attemptId: accepted.attempt.attemptId,
          workItemId: accepted.workItem.workItemId,
          terminalOutcome: "completed",
          result: { sourceId: expect.any(String), revision: 1 },
        });
        if (!terminal.result) return yield* Effect.die("Worker did not publish a result");
        if (!terminal.runId) return yield* Effect.die("No confirmed Worker run");
        const child = yield* readExecutionSnapshot({ runId: terminal.runId });
        expect(child).toMatchObject({
          snapshotId: terminal.executionSnapshotId,
          bindingId: terminal.bindingId,
        });
        expect(child!.allowedToolIds).not.toContain(historyTool);
        // Only the Worker receives the delegated prompt as user input. Main sees it in tool arguments.
        const childRequests = pi.endpoint.requests.filter(({ body }) =>
          decodeMessages(body).messages.some(
            ({ role, content }) =>
              role === "user" && JSON.stringify(content).includes(workerArguments.prompt),
          ),
        );
        expect(childRequests).toHaveLength(1);
        expect(declaredMainTools(childRequests[0]!.body)).not.toContain(historyTool);
        const result = terminal.result;
        expect(yield* lookupFormalSource(result.sourceId)).toMatchObject({
          publicationStatus: "committed",
          revision: result.revision,
          owner: { kind: "restricted_work", workItemId: accepted.workItem.workItemId },
          author: { kind: "worker", attemptId: accepted.attempt.attemptId },
          locator: { kind: "thread_message", threadId: accepted.childThreadId },
        });
        expect(pi.launches.length).toBeGreaterThanOrEqual(2);

        // A Bot seeing the completion cannot acknowledge it for the owner.
        const sink = yield* EventSinkV2;
        const mainEvents = { bounded: true, threadId: turn.threadId, afterSequence: 0 } as const;
        const { event: wake } = yield* sink
          .stream({ ...mainEvents, eventType: "message.updated" })
          .pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "message.updated" &&
                event.payload.delegatedCompletion?.taskIds.includes(terminal.delegatedTaskId!) ===
                  true,
            ),
            Stream.runHead,
            Effect.timeout("30 seconds"),
            Effect.map(Option.getOrThrow),
          );
        if (wake.type !== "message.updated") return yield* Effect.die("Missing completion wake");
        yield* sink.stream({ ...mainEvents, eventType: "run.updated" }).pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "run.updated" &&
              event.payload.userMessageId === wake.payload.id &&
              event.payload.status === "completed",
          ),
          Stream.runHead,
          Effect.timeout("30 seconds"),
          Effect.map(Option.getOrThrow),
        );

        // Queries and review now cross the WebSocket into production matter handlers.
        // Opening B must not reassign A's work, even though both private goals are identical.
        expect(yield* query({ action: "open", matterId: b.matterId })).toMatchObject({
          kind: "open",
          text: bDraft.text,
          shares: [],
        });
        const pending = yield* query({
          action: "workResults",
          matterId: a.matterId,
        });
        expect(pending).toEqual({
          kind: "workResults",
          items: [
            {
              workItemId: accepted.workItem.workItemId,
              attemptId: accepted.attempt.attemptId,
              responsibleBotId: accepted.workItem.responsibleBotId,
              isCurrentAttempt: true,
              ordinal: 1,
              outcome: "completed",
              archived: false,
              matterVersion: a.version,
              result,
              unavailable: false,
            },
          ],
        });
        expect(yield* query({ action: "workResults", matterId: b.matterId })).toEqual({
          kind: "workResults",
          items: [],
        });
        const read = {
          action: "readWorkResult",
          attemptId: accepted.attempt.attemptId,
          result,
          cursor: null,
        } as const;
        expect(yield* query({ ...read, matterId: a.matterId })).toEqual({
          kind: "readWorkResult",
          page: { kind: "page", source: result, text: report, nextCursor: null },
        });
        expect(yield* query({ ...read, matterId: b.matterId })).toEqual({
          kind: "unavailable",
        });
        const acknowledge = {
          action: "acknowledgeResult",
          attemptId: accepted.attempt.attemptId,
          result,
        } as const;
        expect(
          yield* change({
            ...acknowledge,
            matterId: b.matterId,
            expectedVersion: b.version,
            requestId: RequestId.make("pi-worker-review-as-b"),
          }).pipe(Effect.flip),
        ).toEqual({ _tag: "target_invalidated" });
        // Reading and the rejected B acknowledgement leave A's result unreviewed.
        expect(yield* query({ action: "workResults", matterId: a.matterId })).toEqual(pending);
        const review = {
          ...acknowledge,
          matterId: a.matterId,
          expectedVersion: a.version,
          requestId: RequestId.make("pi-worker-review-as-a"),
        };
        const readOnly = yield* connectMatterWs([AuthOrchestrationReadScope]);
        expect(
          yield* readOnly[EXODUS_MATTER_METHODS.query]({
            action: "workResults",
            matterId: a.matterId,
          }),
        ).toEqual(pending);
        expect(
          yield* readOnly[EXODUS_MATTER_METHODS.change]({
            ...review,
            requestId: RequestId.make("pi-worker-read-only-review"),
          }).pipe(Effect.flip),
        ).toMatchObject({ _tag: "EnvironmentAuthorizationError" });
        expect(yield* query({ action: "workResults", matterId: a.matterId })).toEqual(pending);
        expect(yield* change(review)).toEqual(a);
        expect(yield* change(review)).toEqual(a);
        for (const matter of [a, b]) {
          expect(
            yield* query({
              action: "workResults",
              matterId: matter.matterId,
            }),
          ).toEqual({ kind: "workResults", items: [] });
        }
        expect(yield* query({ action: "open", matterId: a.matterId })).toMatchObject({
          kind: "open",
          text: draft.text,
          shares: [],
        });
        expect(yield* query({ action: "open", matterId: b.matterId })).toMatchObject({
          kind: "open",
          text: bDraft.text,
          shares: [],
        });
        for (const request of pi.endpoint.requests) {
          for (const privateText of [...Object.values(draft.text).flat(), bDraft.text.title]) {
            expect(request.rawBody).not.toContain(privateText);
          }
        }
      }).pipe(Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })));
    }).pipe(Effect.provide(piTestServices)),
);

it.live("rejects the model's Worker dispatch when the owner pauses A before admission", () =>
  Effect.gen(function* () {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    yield* Effect.addFinalizer(() => Effect.sync(release.resolve));
    const pi = yield* makePiTestHarness({ bundledDefaults: true });
    yield* pi.instance.snapshot.refresh;
    yield* Effect.gen(function* () {
      const { send } = yield* startMainTools(pi);
      const client = yield* connectMatterWs([
        AuthOrchestrationReadScope,
        AuthOrchestrationOperateScope,
      ]);
      const query = client[EXODUS_MATTER_METHODS.query];
      const change = client[EXODUS_MATTER_METHODS.change];
      const { bot } = yield* (yield* BotService).createBot({
        name: "Maple",
        identityColor: "sage",
        defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
      });
      const matter = yield* changeMatter(mainToolsPrincipal, {
        action: "organize",
        requestId: RequestId.make("pi-worker-pause-organize"),
        draft,
      });
      pi.endpoint.enqueue(
        mainToolReply("find-worker", "tool_search", { query: "exodus_start_worker" }),
        {
          ...mainToolReply("paused-worker", workerTool, workerArguments),
          beforeReply: () => {
            entered.resolve();
            return release.promise;
          },
        },
        { chunks: [{ text: "The Worker was not admitted." }] },
      );
      const sending = yield* send("pi-worker-pause-main", {
        botId: bot.botId,
        text: "Start one local Worker to compute 2 + 2.",
        matterWork: { matterId: matter.matterId, expectedVersion: matter.version },
      }).pipe(Effect.forkScoped);
      yield* Effect.promise(() => entered.promise).pipe(Effect.timeout("30 seconds"));
      yield* change({
        action: "status",
        matterId: matter.matterId,
        expectedVersion: matter.version,
        requestId: RequestId.make("pi-worker-pause-a"),
        status: "paused",
      });
      release.resolve();
      const turn = yield* Fiber.join(sending);
      expect(turn.requests).toHaveLength(3);
      expect(mainToolResult(turn.requests[2]!.body, "paused-worker")).toContain(
        "Worker admission rejected (target_invalidated).",
      );
      expect(yield* query({ action: "open", matterId: matter.matterId })).toMatchObject({
        kind: "open",
        card: { status: "paused" },
        canRequestWork: false,
        workControl: { kind: "workControl", items: [] },
      });
      expect(
        yield* query({
          action: "workResults",
          matterId: matter.matterId,
        }),
      ).toEqual({ kind: "workResults", items: [] });
      const sql = yield* SqlClient.SqlClient;
      expect(yield* sql`SELECT work_item_id FROM exodus_work_items`).toEqual([]);
      expect(yield* sql`SELECT attempt_id FROM exodus_work_attempts`).toEqual([]);
      expect(pi.launches).toHaveLength(1);
    }).pipe(Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })));
  }).pipe(Effect.provide(piTestServices)),
);
