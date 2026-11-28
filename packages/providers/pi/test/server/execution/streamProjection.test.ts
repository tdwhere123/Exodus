import { assert, describe, it } from "@effect/vitest";
import {
  NodeId,
  ProviderDriverKind,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ProviderTurn } from "@exodus/contracts/execution";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import type { ProviderAdapterV2Event } from "@exodus/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import {
  aggregatePiTurnUsage,
  baseItemFields,
  completeOpenStreamItems,
  contentText,
  emitItemNode,
  extractPiAssistantMessageMetadata,
  itemOrdinal,
  nonNegativeInteger,
  piMessageTokenUsage,
  projectPiAssistantMessageDelta,
  providerRef,
  reportLiveUsage,
  settledPiMessageUsage,
  STREAM_FLUSH_MS,
  streamItemId,
  tokenUsageFromStats,
  type PiStreamProjectionContext,
  type PiStreamTurnState,
  type PiTurnProjectionContext,
} from "../../../src/server/execution/streamProjection.ts";

const PI_DRIVER = ProviderDriverKind.make("pi");
const THREAD_ID = ThreadId.make("thread-stream-proj-test");
const RUN_ID = RunId.make("run-stream-proj-test");
const ROOT_NODE_ID = NodeId.make("node-root-stream-proj-test");
const PROVIDER_THREAD_ID = ProviderThreadId.make("provider-thread-stream-proj-test");
const PROVIDER_TURN_ID = ProviderTurnId.make("provider-turn-stream-proj-test");
const RUN_ATTEMPT_ID = RunAttemptId.make("attempt-stream-proj-test");
const STARTED_AT = DateTime.makeUnsafe(1_700_000_000_000);

it("attributes final message counters without treating Pi's unreported defaults as zero", () => {
  const collect = (...messages: unknown[]) =>
    aggregatePiTurnUsage(messages.map(settledPiMessageUsage), false, false);
  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
  assert.isUndefined(collect({}));
  assert.isUndefined(collect({ stopReason: "stop", usage: zero }));
  assert.isUndefined(collect({ stopReason: "error", usage: { ...zero, reasoning: 0 } }));
  assert.deepInclude(collect({ stopReason: "stop", usage: { ...zero, reasoning: 0 } }), {
    usageStatus: "complete",
    inputTokens: 0,
    outputTokens: 0,
  });
  const first = { usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } };
  assert.deepInclude(collect(first, { usage: { input: 5, output: 6 } }), {
    usageStatus: "complete",
    inputTokens: 13,
    outputTokens: 8,
    cachedInputTokens: 3,
    cacheCreationTokens: 4,
  });
  assert.deepInclude(collect(first, {}), {
    usageStatus: "partial",
    inputTokens: 8,
    outputTokens: 2,
  });
});

function makeTurnState(): PiStreamTurnState {
  const providerTurn: OrchestrationV2ProviderTurn = {
    id: PROVIDER_TURN_ID,
    providerThreadId: PROVIDER_THREAD_ID,
    nodeId: ROOT_NODE_ID,
    runAttemptId: RUN_ATTEMPT_ID,
    nativeTurnRef: providerRef("native-turn-1", "weak"),
    ordinal: 1,
    status: "running",
    startedAt: STARTED_AT,
    completedAt: null,
  };
  return {
    turnInput: {
      threadId: THREAD_ID,
      runId: RUN_ID,
      rootNodeId: ROOT_NODE_ID,
      providerThread: { id: PROVIDER_THREAD_ID },
    },
    providerTurn,
    itemOrdinals: new Map(),
    nextItemOrdinal: 101,
    messageOrdinal: 1,
    streamItems: new Map(),
    lastLiveUsedTokens: null,
    lastMessageUsage: undefined,
  };
}

describe("Pi streamProjection", () => {
  it("extracts text from content blocks, provider refs, and assistant message metadata", () => {
    assert.equal(contentText("plain"), "plain");
    assert.equal(contentText(42), "");
    assert.equal(
      contentText([
        { type: "text", text: "Hello " },
        { type: "image", data: "abc" },
        { type: "text", text: "world" },
      ]),
      "Hello world",
    );

    assert.deepEqual(providerRef("item-1"), {
      driver: PI_DRIVER,
      nativeId: "item-1",
      strength: "strong",
    });
    assert.deepEqual(providerRef("item-2", "weak"), {
      driver: PI_DRIVER,
      nativeId: "item-2",
      strength: "weak",
    });

    assert.deepEqual(
      extractPiAssistantMessageMetadata({
        provider: "anthropic",
        model: "claude-sonnet-4",
        stopReason: "stop",
      }),
      { reportedModel: "anthropic/claude-sonnet-4" },
    );
    assert.deepEqual(
      extractPiAssistantMessageMetadata({
        stopReason: "error",
        errorMessage: "Rate limit reached",
      }),
      { errorMessage: "Rate limit reached" },
    );
    assert.deepEqual(extractPiAssistantMessageMetadata({ stopReason: "error" }), {
      errorMessage: "Pi reported a model error.",
    });
  });

  it("parses token usage, sums cache buckets into inputTokens, and formats stats", () => {
    assert.isUndefined(nonNegativeInteger({ count: "10" }, "count"));
    assert.equal(nonNegativeInteger({ count: -5 }, "count"), 0);
    assert.equal(nonNegativeInteger({ count: 12.9 }, "count"), 12);

    assert.deepEqual(
      piMessageTokenUsage({ input: 100, cacheRead: 40, cacheWrite: 20, output: 30 }),
      { inputTokens: 160, cachedInputTokens: 40, outputTokens: 30 },
    );
    assert.deepEqual(piMessageTokenUsage({ cacheRead: 10 }), { cachedInputTokens: 10 });

    assert.isUndefined(
      tokenUsageFromStats(
        { contextUsage: { contextWindow: 0, tokens: 100 } },
        null,
        undefined,
        STARTED_AT,
      ),
    );
    assert.deepEqual(
      tokenUsageFromStats(
        { contextUsage: { contextWindow: 200_000 } },
        5_000,
        { inputTokens: 4_000, outputTokens: 250 },
        STARTED_AT,
      ),
      {
        usedTokens: 5_000,
        maxTokens: 200_000,
        inputTokens: 4_000,
        outputTokens: 250,
        updatedAt: DateTime.formatIso(STARTED_AT),
      },
    );
  });

  it("derives stable ordinals and base item fields", () => {
    const turn = makeTurnState();
    assert.equal(itemOrdinal(turn, "item-a"), 101);
    assert.equal(itemOrdinal(turn, "item-b"), 102);
    assert.equal(itemOrdinal(turn, "item-a"), 101);

    const fields = baseItemFields(
      IdAllocator.derive,
      turn,
      "item-b",
      STARTED_AT,
      STARTED_AT,
      "parent-1",
    );
    assert.equal(fields.ordinal, 102);
    assert.equal(
      fields.parentItemId,
      IdAllocator.derive.turnItemFromProviderItem({
        driver: PI_DRIVER,
        nativeItemId: "parent-1",
      }),
    );
    assert.deepEqual(fields.nativeItemRef, {
      driver: PI_DRIVER,
      nativeId: "item-b",
      strength: "strong",
    });
  });

  it.effect("emits live usage updates only when contextWindow is positive and total changes", () =>
    Effect.gen(function* () {
      const emitted: Array<ProviderAdapterV2Event> = [];
      const ctx: PiTurnProjectionContext = {
        derive: IdAllocator.derive,
        emit: (event) => Effect.sync(() => void emitted.push(event)),
      };
      const turn = makeTurnState();

      yield* reportLiveUsage(ctx, turn, { totalTokens: 500, input: 300, output: 200 }, null);
      assert.lengthOf(emitted, 0);
      assert.deepEqual(turn.lastMessageUsage, { inputTokens: 300, outputTokens: 200 });

      yield* reportLiveUsage(ctx, turn, { totalTokens: 500, input: 300, output: 200 }, 100_000);
      assert.lengthOf(emitted, 1);
      yield* reportLiveUsage(ctx, turn, { totalTokens: 500, input: 300, output: 200 }, 100_000);
      assert.lengthOf(emitted, 1);

      const first = emitted[0];
      assert.equal(first?.type, "provider_turn.updated");
      if (first?.type === "provider_turn.updated") {
        assert.equal(first.providerTurn.tokenUsage?.usedTokens, 500);
        assert.equal(first.providerTurn.tokenUsage?.maxTokens, 100_000);
      }
    }),
  );

  it.effect("batches streaming deltas, handles reconnect resets, and flushes open items", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const emitted: Array<ProviderAdapterV2Event> = [];
      const ctx: PiStreamProjectionContext = {
        derive: IdAllocator.derive,
        emit: (event) => Effect.sync(() => void emitted.push(event)),
        scope,
      };
      const turn = makeTurnState();

      yield* projectPiAssistantMessageDelta(ctx, turn, {
        type: "text_delta",
        contentIndex: 0,
        delta: "Hello ",
      });
      yield* projectPiAssistantMessageDelta(ctx, turn, {
        type: "text_delta",
        contentIndex: 0,
        delta: "world",
      });
      // Buffered until STREAM_FLUSH_MS elapses.
      assert.lengthOf(emitted, 0);

      yield* TestClock.adjust(Duration.millis(STREAM_FLUSH_MS));
      const streamingMsg = emitted.find((e) => e.type === "message.updated");
      assert.isDefined(streamingMsg);
      if (streamingMsg?.type === "message.updated") {
        assert.equal(streamingMsg.message.text, "Hello world");
        assert.isTrue(streamingMsg.message.streaming);
      }

      // Reconnecting mid-block clears earlier text, and an empty text_end still settles the published block.
      yield* projectPiAssistantMessageDelta(ctx, turn, {
        type: "text_start",
        contentIndex: 0,
      });
      assert.equal(turn.streamItems.get(streamItemId(turn, 0))?.text, "");

      yield* projectPiAssistantMessageDelta(ctx, turn, {
        type: "text_end",
        contentIndex: 0,
        content: "",
      });
      const completedMsg = emitted.filter((e) => e.type === "message.updated").at(-1);
      assert.isDefined(completedMsg);
      if (completedMsg?.type === "message.updated") {
        assert.equal(completedMsg.message.text, "");
        assert.isFalse(completedMsg.message.streaming);
      }

      // Open reasoning block is completed on turn/message completion.
      yield* projectPiAssistantMessageDelta(ctx, turn, {
        type: "thinking_delta",
        contentIndex: 1,
        delta: "step 1",
      });
      const beforeFlushCount = emitted.length;
      yield* completeOpenStreamItems(ctx, turn);
      const reasoning = emitted
        .slice(beforeFlushCount)
        .find((e) => e.type === "turn_item.updated" && e.turnItem.type === "reasoning");
      assert.isDefined(reasoning);
      if (reasoning?.type === "turn_item.updated" && reasoning.turnItem.type === "reasoning") {
        assert.equal(reasoning.turnItem.text, "step 1");
        assert.isFalse(reasoning.turnItem.streaming);
      }

      // Explicit node emission helper derives parent node when provided.
      yield* emitItemNode(ctx, turn, "child-1", "tool_call", "running", STARTED_AT, null, "p-1");
      const lastNode = emitted.at(-1);
      assert.equal(lastNode?.type, "node.updated");
      if (lastNode?.type === "node.updated") {
        assert.equal(
          lastNode.node.parentNodeId,
          IdAllocator.derive.nodeFromProviderItem({ driver: PI_DRIVER, nativeItemId: "p-1" }),
        );
      }

      yield* Scope.close(scope, { _tag: "Success", value: undefined } as never);
    }),
  );
});
