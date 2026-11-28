import { assert, describe, it } from "@effect/vitest";
import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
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
import * as Effect from "effect/Effect";

import { providerRef } from "../../../src/server/execution/streamProjection.ts";
import {
  createPiAsyncSubagentState,
  type PiSubagentProjectionContext,
} from "../../../src/server/execution/subagentProjection.ts";
import {
  emitCommandOutputDelta,
  emitToolItem,
  isBoundedStructuredToolValue,
  piCommandOutputDelta,
  piToolOutput,
  piViewedImagePath,
  type PiToolTurnState,
} from "../../../src/server/execution/toolProjection.ts";

const PI_DRIVER = ProviderDriverKind.make("pi");
const INSTANCE_ID = ProviderInstanceId.make("pi");
const THREAD_ID = ThreadId.make("thread-tool-proj-test");
const RUN_ID = RunId.make("run-tool-proj-test");
const ROOT_NODE_ID = NodeId.make("node-root-tool-proj-test");
const PROVIDER_THREAD_ID = ProviderThreadId.make("provider-thread-tool-proj-test");
const PROVIDER_TURN_ID = ProviderTurnId.make("provider-turn-tool-proj-test");
const RUN_ATTEMPT_ID = RunAttemptId.make("attempt-tool-proj-test");
const STARTED_AT = DateTime.makeUnsafe(1_700_000_000_000);

function makeToolTurnState(interrupted = false): PiToolTurnState {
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
    toolArgs: new Map(),
    toolStartedAt: new Map(),
    commandOutputBytes: new Map(),
    interrupted,
  };
}

describe("Pi toolProjection", () => {
  it("enforces structured output size, depth, and node bounds", () => {
    assert.isTrue(isBoundedStructuredToolValue({ ok: true, list: [1, "two", null] }));
    assert.isFalse(isBoundedStructuredToolValue({ oversized: "x".repeat(70 * 1024) }));
    assert.isFalse(isBoundedStructuredToolValue(Array.from({ length: 5_000 }, () => 1)));

    let deep: unknown = "leaf";
    for (let index = 0; index < 35; index += 1) deep = { nested: deep };
    assert.isFalse(isBoundedStructuredToolValue(deep));
  });

  it("normalizes tool outputs for plain text, read mirrors, MCP results, and oversized payloads", () => {
    assert.equal(piToolOutput({ content: [{ type: "text", text: "done" }] }, "grep"), "done");
    assert.isUndefined(piToolOutput({ content: [] }, "grep"));

    const image = { type: "image", data: "aGVsbG8=", mimeType: "image/png" };
    assert.deepEqual(
      piToolOutput(
        {
          content: [{ type: "text", text: "Read image" }, image],
          structuredContent: { ...image, note: "Read image" },
        },
        "read",
      ),
      { content: [{ type: "text", text: "Read image" }, image] },
    );

    assert.deepEqual(
      piToolOutput(
        {
          content: [{ type: "text", text: "Read image" }, image],
          structuredContent: { ...image, note: "Read image", extra: 1 },
        },
        "read",
      ),
      {
        content: [{ type: "text", text: "Read image" }, image],
        structuredContent: { ...image, note: "Read image", extra: 1 },
      },
    );

    assert.deepEqual(
      piToolOutput(
        {
          content: [{ type: "text", text: "wrapped" }],
          details: { server: "docs", tool: "search" },
          structuredContent: {
            content: [{ type: "text", text: "wrapped" }],
            structuredContent: { hits: 2 },
          },
        },
        "mcp__docs__search",
      ),
      {
        content: [{ type: "text", text: "wrapped" }],
        structuredContent: { hits: 2 },
      },
    );

    assert.deepEqual(
      piToolOutput(
        {
          content: [{ type: "text", text: "summary" }],
          structuredContent: { big: "a".repeat(70 * 1024) },
        },
        "custom",
      ),
      {
        content: [
          { type: "text", text: "summary" },
          {
            type: "text",
            text: "Structured output omitted because it exceeds the stored result limit.",
          },
        ],
      },
    );
  });

  it("slices UTF-8 command output deltas cleanly across continuation bytes and truncation metadata", () => {
    assert.deepEqual(piCommandOutputDelta({ content: "hello" }, 0), {
      totalBytes: 5,
      chunk: "hello",
    });
    assert.deepEqual(piCommandOutputDelta({ content: "hello" }, 5), {
      totalBytes: 5,
      chunk: null,
    });

    // Multi-byte emoji (4 UTF-8 bytes) sliced mid-codepoint skips trailing continuation bytes.
    const text = "a😀b";
    assert.deepEqual(piCommandOutputDelta({ content: text }, 2), {
      totalBytes: Buffer.byteLength(text, "utf8"),
      chunk: "b",
    });

    assert.deepEqual(
      piCommandOutputDelta(
        {
          content: "tail-output",
          details: { truncation: { totalBytes: 1_004 } },
        },
        1_000,
      ),
      { totalBytes: 1_004, chunk: "tput" },
    );
  });

  it("validates viewed image paths on read calls", () => {
    assert.equal(piViewedImagePath("read", { path: "  /repo/shot.png  " }), "/repo/shot.png");
    assert.isUndefined(piViewedImagePath("bash", { path: "/repo/shot.png" }));
    assert.isUndefined(piViewedImagePath("read", { path: "/repo/code.ts" }));
    assert.isUndefined(piViewedImagePath("read", { path: "/repo/bad\nshot.png" }));
    assert.isUndefined(piViewedImagePath("read", { path: `${"a".repeat(4100)}.png` }));
  });

  it.effect("projects bash, edit, write, read, and interrupted dynamic tool executions", () =>
    Effect.gen(function* () {
      const emitted: Array<ProviderAdapterV2Event> = [];
      const ctx: PiSubagentProjectionContext = {
        derive: IdAllocator.derive,
        emit: (event) => Effect.sync(() => void emitted.push(event)),
        instanceId: INSTANCE_ID,
        asyncSubagents: createPiAsyncSubagentState(),
      };
      const turn = makeToolTurnState();

      // bash start -> update (delta only) -> end
      yield* emitToolItem(
        ctx,
        turn,
        { toolCallId: "bash-1", toolName: "bash", args: { command: "echo hi" } },
        "start",
      );
      yield* emitToolItem(
        ctx,
        turn,
        {
          toolCallId: "bash-1",
          toolName: "bash",
          partialResult: { content: [{ type: "text", text: "hi\n" }] },
        },
        "update",
      );
      yield* emitToolItem(
        ctx,
        turn,
        {
          toolCallId: "bash-1",
          toolName: "bash",
          result: {
            content: [{ type: "text", text: "hi\n" }],
            details: { exitCode: 0 },
          },
        },
        "end",
      );

      const deltaEvent = emitted.find((e) => e.type === "command_output.delta");
      assert.isDefined(deltaEvent);
      if (deltaEvent?.type === "command_output.delta") {
        assert.equal(deltaEvent.chunk, "hi\n");
      }

      const bashEnd = emitted.filter((e) => e.type === "turn_item.updated").at(-1);
      assert.isDefined(bashEnd);
      if (bashEnd?.type === "turn_item.updated" && bashEnd.turnItem.type === "command_execution") {
        assert.equal(bashEnd.turnItem.input, "echo hi");
        assert.equal(bashEnd.turnItem.output, "hi\n");
        assert.equal(bashEnd.turnItem.exitCode, 0);
        assert.equal(bashEnd.turnItem.status, "completed");
      }

      // write & error edit file changes
      yield* emitToolItem(
        ctx,
        turn,
        {
          toolCallId: "write-1",
          toolName: "write",
          args: { file_path: "src/a.ts", content: "export const a = 1;\n" },
          result: { content: [], details: { patch: "+export const a = 1;" } },
        },
        "end",
      );
      const writeItem = emitted.at(-1);
      if (writeItem?.type === "turn_item.updated" && writeItem.turnItem.type === "file_change") {
        assert.equal(writeItem.turnItem.fileName, "src/a.ts");
        assert.equal(writeItem.turnItem.diffStr, "+export const a = 1;");
        assert.equal(writeItem.turnItem.newStr, "export const a = 1;\n");
      }

      // read image preview with parentToolCallId
      yield* emitToolItem(
        ctx,
        turn,
        {
          toolCallId: "read-1",
          parentToolCallId: "bash-1",
          toolName: "read",
          args: { path: "/ws/preview.webp" },
          result: { content: [] },
        },
        "end",
      );
      const readItem = emitted.at(-1);
      if (readItem?.type === "turn_item.updated" && readItem.turnItem.type === "dynamic_tool") {
        assert.equal(readItem.turnItem.viewedImagePath, "/ws/preview.webp");
        assert.equal(
          readItem.turnItem.parentItemId,
          IdAllocator.derive.turnItemFromProviderItem({
            driver: PI_DRIVER,
            nativeItemId: "bash-1",
          }),
        );
      }

      // Interrupted turn marks errored tool as interrupted
      const interruptedTurn = makeToolTurnState(true);
      yield* emitToolItem(
        ctx,
        interruptedTurn,
        {
          toolCallId: "custom-1",
          toolName: "search",
          isError: true,
          result: { content: [{ type: "text", text: "aborted" }] },
        },
        "end",
      );
      const interruptedItem = emitted.at(-1);
      if (interruptedItem?.type === "turn_item.updated") {
        assert.equal(interruptedItem.turnItem.status, "interrupted");
      }

      // Direct delta helper ignores non-increasing byte offsets
      yield* emitCommandOutputDelta(ctx, turn, "bash-1", { content: "hi\n" });
      assert.equal(emitted.filter((e) => e.type === "command_output.delta").length, 1);
    }),
  );
});
