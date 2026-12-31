// @effect-diagnostics-next-line nodeBuiltinImport:off -- Require the pinned Pi artifact.
import * as NodeFS from "node:fs";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import { MainSendCommand, MainSendResult } from "@exodus/contracts/conversation";
import { EXECUTION_WS_METHODS, type ExecutionThreadStreamItem } from "@exodus/contracts/execution";
import { RequestId } from "@exodus/contracts/protocol/identity";
import { OrchestrationRpcGroup } from "@exodus/contracts/protocol/rpc";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { HttpRouter, HttpServer } from "effect/http";
import * as Layer from "effect/Layer";
import { RpcClient, RpcSerialization, RpcServer } from "effect/rpc";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

import {
  applyThreadStreamItem,
  initialThreadStreamState,
} from "../../../../../packages/client-runtime/src/execution/threadStream.ts";
import { PolicyEngine } from "../../../src/access/policy/PolicyEngine.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { subscribeExecutionThread } from "../../../src/transport/ws/streams/threadStreams.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import type { ModelFrameWritten } from "../model/localModelEndpoint.ts";
import { mainToolsPrincipal } from "./piMainTools.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const decodeSend = Schema.decodeUnknownEffect(MainSendResult);
class CadenceFixtureError extends Schema.TaggedError<CadenceFixtureError>()("CadenceFixtureError", {
  message: Schema.String,
}) {}

type ExecutionTag = RpcGroup.Rpcs<typeof OrchestrationRpcGroup>["_tag"];
type SubscribeTag = typeof EXECUTION_WS_METHODS.subscribeThread;
const threadRpcGroup = OrchestrationRpcGroup.omit(
  ...[...OrchestrationRpcGroup.requests.keys()].filter(
    (tag): tag is Exclude<ExecutionTag, SubscribeTag> =>
      tag !== EXECUTION_WS_METHODS.subscribeThread,
  ),
);

// A loopback socket using the production thread RPC schema, read-scope middleware and
// subscription; unrelated WS server services aren't necessary to measure this path.
const connectThreadWs = Effect.fn("PiConversationCadence.connect")(function* () {
  const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
  yield* RpcServer.make(threadRpcGroup).pipe(
    Effect.provideService(RpcServer.Protocol, protocol),
    Effect.provide(
      Layer.merge(
        threadRpcGroup.toLayer({
          [EXECUTION_WS_METHODS.subscribeThread]: (input) =>
            Stream.unwrap(subscribeExecutionThread(input)),
        }),
        PolicyEngine.rpc.layer([AuthOrchestrationReadScope]),
      ),
    ),
    Effect.forkScoped,
  );
  const server = yield* Layer.build(
    HttpRouter.serve(HttpRouter.add("GET", "/ws", httpEffect), {
      disableListenLog: true,
      disableLogger: true,
    }).pipe(Layer.provideMerge(NodeHttpServer.layerTest), Layer.fresh),
  );
  const origin = HttpServer.formatAddress(
    Context.get(server, HttpServer.HttpServer).address,
  ).replace(/^http/, "ws");
  const transport = yield* Layer.build(
    Layer.effect(
      RpcClient.Protocol,
      RpcClient.makeProtocolSocket({ retryTransientErrors: false }),
    ).pipe(
      Layer.provide(
        Socket.layerWebSocket(`${origin}/ws`, { openTimeout: "5 seconds" }).pipe(
          Layer.provide(NodeWS.layerWebSocketConstructor),
        ),
      ),
      Layer.provide(RpcSerialization.layerJson),
    ),
  );
  return yield* RpcClient.make(threadRpcGroup).pipe(Effect.provide(transport));
}, Effect.provide(RpcSerialization.layerJson));

const chunks = [
  { text: "甲" },
  { delayMs: 700, text: "这一段没有换行".repeat(4) },
  ...Array.from({ length: 24 }, (_, index) => ({
    delayMs: 18,
    text: `连续第${index + 1}段内容`,
  })),
  { delayMs: 300, text: "\n```txt\n" + "长内容".repeat(1800) },
  { delayMs: 500, text: "最后的字" },
  { delayMs: 2, text: "。" },
];
const expected = chunks.map(({ text }) => text).join("");
const prefixLengths = chunks.map((_, i) =>
  chunks.slice(0, i + 1).reduce((length, chunk) => length + chunk.text.length, 0),
);
const longIndex = chunks.length - 3;
interface VisibleSample {
  readonly text: string;
  readonly streaming: boolean;
  readonly nativeAt: number;
  readonly at: number;
}
type SourceChunk = Extract<ModelFrameWritten, { kind: "chunk" }>;

function assistantEvent(item: ExecutionThreadStreamItem) {
  return item.kind === "event" &&
    item.event.type === "turn-item.updated" &&
    item.event.payload.type === "assistant_message"
    ? item.event
    : null;
}

function metrics(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? 0;
  return { p50: percentile(0.5), p95: percentile(0.95), max: sorted.at(-1) ?? 0 };
}

function firstCover(samples: readonly VisibleSample[], length: number) {
  const covered = samples.find((sample) => sample.text.length >= length);
  if (!covered) throw new Error(`No authoritative snapshot covers source length ${length}`);
  return covered;
}

function coverage(samples: readonly VisibleSample[]) {
  let previousCount = 0;
  let previousLength = 0;
  let maxMergedChunks = 0;
  let maxAppendedChars = 0;
  for (const sample of samples) {
    const count = prefixLengths.filter((length) => length <= sample.text.length).length;
    maxMergedChunks = Math.max(maxMergedChunks, count - previousCount);
    maxAppendedChars = Math.max(maxAppendedChars, sample.text.length - previousLength);
    previousCount = count;
    previousLength = sample.text.length;
  }
  return { snapshots: samples.length, maxMergedChunks, maxAppendedChars };
}

function verifyCadence(
  frames: readonly ModelFrameWritten[],
  host: readonly VisibleSample[],
  web: readonly VisibleSample[],
) {
  const source = frames.filter((frame): frame is SourceChunk => frame.kind === "chunk");
  const finish = frames.find((frame) => frame.kind === "finished")!;
  expect(source).toHaveLength(chunks.length);
  expect(finish).toBeDefined();
  const firstShown = firstCover(web, prefixLengths[0]!);
  expect(firstShown.streaming).toBe(true);
  // The second HTTP delta comes before paragraph mode's 800ms idle deadline.
  expect(firstShown.at).toBeLessThan(source[1]!.at);
  expect(
    web.some(
      (sample) =>
        sample.streaming &&
        sample.text.length > prefixLengths[1]! &&
        sample.text.length < prefixLengths[longIndex - 1]! &&
        sample.at < source[longIndex]!.at,
    ),
  ).toBe(true);
  expect(firstCover(web, prefixLengths[longIndex]!).at).toBeLessThan(source[longIndex + 1]!.at);
  for (const samples of [host, web]) {
    expect(samples.at(-1)).toMatchObject({ text: expected, streaming: false });
    expect(samples.every((sample) => expected.startsWith(sample.text))).toBe(true);
    expect(samples.at(-1)!.at - finish.at).toBeLessThan(1000);
  }
  const perChunk = (select: (host: VisibleSample, web: VisibleSample) => number) =>
    metrics(
      source.map(
        (frame, index) =>
          select(firstCover(host, prefixLengths[index]!), firstCover(web, prefixLengths[index]!)) -
          frame.at,
      ),
    );
  // Native timestamp belongs to the covering snapshot, not every hidden delta.
  return {
    rawChunks: source.length,
    sourceToCoveringNativeMs: perChunk((sample) => sample.nativeAt),
    sourceToHostObservedMs: perChunk((sample) => sample.at),
    sourceToRpcProjectionMs: perChunk((_host, sample) => sample.at),
    nativeToHostObservedMs: metrics(host.map((sample) => sample.at - sample.nativeAt)),
    nativeToRpcProjectionMs: metrics(web.map((sample) => sample.at - sample.nativeAt)),
    finalSourceToProjectionMs: web.at(-1)!.at - finish.at,
    host: coverage(host),
    rpcProjection: coverage(web),
  };
}

it.live(
  "publishes continuous Pi text before Markdown boundaries through a real thread RPC socket",
  () =>
    Effect.gen(function* () {
      const gate = Promise.withResolvers<void>();
      const frames: ModelFrameWritten[] = [];
      const pi = yield* makePiTestHarness({
        replies: [
          {
            chunks,
            beforeReply: () => gate.promise,
            onFrameWritten: (frame) => frames.push(frame),
          },
        ],
        bundledDefaults: true,
      });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        const { bot } = yield* (yield* BotService).createBot({
          name: "Cadence fixture",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const dispatch = yield* makeCommandDispatch(mainToolsPrincipal);
        const receipt = yield* dispatch({
          requestId: RequestId.make("pi-cadence"),
          command: MainSendCommand,
          expectedVersion: null,
          payload: { botId: bot.botId, text: "Stream the fixture response." },
        });
        if (receipt.outcome.kind !== "success")
          return yield* new CadenceFixtureError({ message: "Could not admit fixture Main run" });
        const sent = yield* decodeSend(receipt.outcome.value);

        const host: VisibleSample[] = [];
        const web: VisibleSample[] = [];
        const hostReady = yield* Deferred.make<void>();
        const hostSettled = yield* Deferred.make<void>();
        const socketReady = yield* Deferred.make<void>();
        const socketSettled = yield* Deferred.make<void>();
        const sink = yield* EventSinkV2;
        const hostReader = yield* sink.stream({ threadId: sent.threadId, afterSequence: 0 }).pipe(
          Stream.runForEach(({ event }) =>
            Effect.gen(function* () {
              if (event.type === "thread.created") yield* Deferred.succeed(hostReady, undefined);
              if (
                event.type === "turn-item.updated" &&
                event.payload.type === "assistant_message"
              ) {
                host.push({
                  text: event.payload.text,
                  streaming: event.payload.streaming,
                  nativeAt: DateTime.toEpochMillis(event.occurredAt),
                  at: yield* Clock.currentTimeMillis,
                });
                if (!event.payload.streaming) yield* Deferred.succeed(hostSettled, undefined);
              }
            }),
          ),
          Effect.tapCause((cause) => Effect.logError("cadence host reader", cause)),
          Effect.forkScoped,
        );
        yield* Deferred.await(hostReady).pipe(
          Effect.timeout("10 seconds"),
          Effect.mapError(() => new CadenceFixtureError({ message: "Host ready timeout" })),
        );
        const client = yield* connectThreadWs();
        let state = initialThreadStreamState;
        const socketReader = yield* client[EXECUTION_WS_METHODS.subscribeThread]({
          threadId: sent.threadId,
        }).pipe(
          Stream.runForEachArray((items) =>
            Effect.gen(function* () {
              state = items.reduce(applyThreadStreamItem, state);
              if (items.some((item) => item.kind === "synchronized"))
                yield* Deferred.succeed(socketReady, undefined);
              const event = items.map(assistantEvent).findLast((item) => item !== null);
              const row = state.projection?.visibleTurnItems.findLast(
                ({ item }) => item.type === "assistant_message",
              )?.item;
              if (event && row?.type === "assistant_message") {
                if (web.at(-1)?.text !== row.text || web.at(-1)?.streaming !== row.streaming)
                  web.push({
                    text: row.text,
                    streaming: row.streaming,
                    nativeAt: DateTime.toEpochMillis(event.occurredAt),
                    at: yield* Clock.currentTimeMillis,
                  });
              }
              const run = state.projection?.runs.find(
                (run) => run.userMessageId === sent.messageId,
              );
              if (run?.status === "completed") yield* Deferred.succeed(socketSettled, undefined);
            }),
          ),
          Effect.tapCause((cause) => Effect.logError("cadence socket reader", cause)),
          Effect.forkScoped,
        );

        yield* Deferred.await(socketReady).pipe(
          Effect.timeout("10 seconds"),
          Effect.mapError(() => new CadenceFixtureError({ message: "Thread RPC ready timeout" })),
        );
        gate.resolve();
        yield* Deferred.await(hostSettled).pipe(
          Effect.timeout("20 seconds"),
          Effect.mapError(() => new CadenceFixtureError({ message: "Host settle timeout" })),
        );
        yield* Deferred.await(socketSettled).pipe(
          Effect.timeout("20 seconds"),
          Effect.mapError(() => new CadenceFixtureError({ message: "Thread RPC settle timeout" })),
        );
        yield* Fiber.interrupt(hostReader);
        yield* Fiber.interrupt(socketReader);
        yield* Effect.logInfo(
          "pi-conversation-cadence",
          JSON.stringify(verifyCadence(frames, host, web)),
        );
        expect(pi.endpoint.requestCount).toBe(1);
      }).pipe(
        Effect.provide(productionPiLayer(pi)),
        Effect.ensuring(Effect.sync(() => gate.resolve())),
      );
    }).pipe(Effect.provide(piTestServices)),
);
