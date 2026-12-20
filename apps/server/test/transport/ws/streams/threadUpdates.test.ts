import {
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  RunId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import { it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { describe, expect } from "vite-plus/test";
import {
  coalesceLiveUpdatedEvents,
  coalesceThreadLiveStream,
} from "../../../../src/transport/ws/streams/threadUpdates.ts";

import { applyOrchestrationV2ProjectionEvent } from "../../../../../../packages/client-runtime/src/execution/engine/projection/orchestrationV2Projection.ts";

type ThreadEvent = Extract<OrchestrationV2ThreadStreamItem, { readonly kind: "event" }>;
const threadId = ThreadId.make("thread-coalescer-test");
const runId = RunId.make("run-coalescer-test");
const now = DateTime.makeUnsafe("2026-01-01T00:00:01.000Z");

function makeToolActivity(
  sequence: number,
  options: {
    readonly kind?: "tool.updated" | "tool.completed";
    readonly toolCallId?: string;
    readonly turnId?: RunId;
    readonly output?: string;
  } = {},
): ThreadEvent {
  const itemRunId = options.turnId ?? runId;
  const status = options.kind === "tool.completed" ? "completed" : "running";
  return {
    kind: "event",
    sequence,
    event: {
      id: EventId.make(`event-${sequence}`),
      type: "turn-item.updated",
      threadId,
      runId: itemRunId,
      occurredAt: now,
      payload: {
        id: TurnItemId.make(options.toolCallId ?? "call-edit"),
        type: "command_execution",
        threadId,
        runId: itemRunId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status,
        title: "Editing app.ts",
        startedAt: now,
        completedAt: status === "completed" ? now : null,
        updatedAt: now,
        input: "echo app.ts",
        output: options.output ?? `output-${sequence}`,
      },
    },
  };
}

function makeMessage(sequence: number, text = "Still working"): ThreadEvent {
  return {
    kind: "event",
    sequence,
    event: {
      id: EventId.make(`event-${sequence}`),
      type: "message.updated",
      threadId,
      runId,
      occurredAt: now,
      payload: {
        id: MessageId.make(`message-${sequence}`),
        threadId,
        runId,
        nodeId: null,
        createdBy: "agent",
        creationSource: "provider",
        role: "assistant",
        text,
        attachments: [],
        streaming: false,
        createdAt: now,
        updatedAt: now,
      },
    },
  };
}

function makeStreamingMessage(
  sequence: number,
  options: {
    readonly id?: string;
    readonly text?: string;
    readonly streaming?: boolean;
  } = {},
): ThreadEvent {
  const message = makeMessage(sequence, options.text ?? `text-${sequence}`);
  if (message.event.type !== "message.updated") throw new Error("Expected message");
  return {
    ...message,
    event: {
      ...message.event,
      payload: {
        ...message.event.payload,
        id: MessageId.make(options.id ?? "message"),
        streaming: options.streaming ?? true,
      },
    },
  };
}

function makeTextItem(
  sequence: number,
  options: {
    readonly id?: string;
    readonly text?: string;
    readonly type?: "assistant_message" | "reasoning";
    readonly status?: OrchestrationV2TurnItem["status"];
    readonly streaming?: boolean;
  } = {},
): ThreadEvent {
  const tool = makeToolActivity(sequence);
  if (tool.event.type !== "turn-item.updated" || tool.event.payload.type !== "command_execution")
    throw new Error("Expected command item");
  const { input: _input, output: _output, ...base } = tool.event.payload;
  return {
    ...tool,
    event: {
      ...tool.event,
      payload: {
        ...base,
        id: TurnItemId.make(options.id ?? "item"),
        type: options.type ?? "assistant_message",
        messageId: MessageId.make("message"),
        text: options.text ?? `text-${sequence}`,
        status: options.status ?? "running",
        streaming: options.streaming ?? true,
      },
    },
  };
}

describe("thread updates", () => {
  it("preserves the first and last paired updates in source sequence order", () => {
    const events = [
      makeStreamingMessage(1),
      makeTextItem(2),
      makeStreamingMessage(3),
      makeTextItem(4),
      makeTextItem(5),
      makeStreamingMessage(6),
    ];
    expect(coalesceLiveUpdatedEvents(events).map((event) => event.sequence)).toEqual([1, 2, 5, 6]);
  });

  it("preserves tool-call identity switches as insertion-order boundaries", () => {
    const events = [
      makeToolActivity(1, { toolCallId: "call-a" }),
      makeToolActivity(2, { toolCallId: "call-b" }),
      makeToolActivity(3, { toolCallId: "call-a" }),
    ];

    expect(coalesceLiveUpdatedEvents(events).map((event) => event.sequence)).toEqual([1, 2, 3]);
  });

  it("does not coalesce stable tool calls across turns", () => {
    const events = [
      makeToolActivity(1, { turnId: RunId.make("turn-old") }),
      makeToolActivity(2, { turnId: RunId.make("turn-new") }),
    ];

    expect(coalesceLiveUpdatedEvents(events).map((event) => event.sequence)).toEqual([1, 2]);
  });

  it("flushes a stable update run before a completion boundary", () => {
    const events = [
      makeToolActivity(1),
      makeToolActivity(2),
      makeToolActivity(3, { kind: "tool.completed" }),
      makeToolActivity(4),
    ];

    expect(coalesceLiveUpdatedEvents(events).map((event) => event.sequence)).toEqual([1, 2, 3, 4]);
  });

  it("keeps the latest full text in sequence order and preserves state after every survivor cursor", () => {
    const events = [
      makeStreamingMessage(1, { id: "shared", text: "H" }),
      makeTextItem(2, { id: "shared", text: "H" }),
      makeTextItem(3, { id: "reasoning", type: "reasoning", text: "Think" }),
      makeToolActivity(4),
      makeTextItem(5, { id: "unique", text: "Keep me" }),
      makeStreamingMessage(6, { id: "shared", text: "Hello" }),
      makeTextItem(7, { id: "shared", text: "Hello" }),
      makeTextItem(8, { id: "reasoning", type: "reasoning", text: "Thinking done" }),
      makeToolActivity(9),
      makeStreamingMessage(10, { id: "shared", streaming: false, text: "Hello!" }),
      makeTextItem(11, { id: "shared", streaming: false, status: "completed", text: "Hello!" }),
    ];
    const survivors = coalesceLiveUpdatedEvents(events);
    expect(survivors).toEqual(events);

    const latestStates = (input: ReadonlyArray<ThreadEvent>) =>
      Object.fromEntries(
        input.map(({ event }) => [
          `${event.type}:${"id" in event.payload ? event.payload.id : ""}`,
          event.payload,
        ]),
      );
    for (let index = 0; index < survivors.length; index += 1) {
      const received = survivors.slice(0, index + 1);
      const cursor = received.at(-1)!.sequence;
      const resumed = coalesceLiveUpdatedEvents(events.filter((event) => event.sequence > cursor));
      expect(latestStates([...received, ...resumed])).toEqual(latestStates(events));
    }
  });

  it("preserves assistant-message identity changes as insertion-order boundaries", () => {
    const events = [
      makeStreamingMessage(1, { id: "message-a" }),
      makeTextItem(2, { id: "item-a" }),
      makeStreamingMessage(3, { id: "message-b" }),
      makeTextItem(4, { id: "item-b" }),
      makeStreamingMessage(5, { id: "message-a" }),
      makeTextItem(6, { id: "item-a" }),
    ];
    expect(coalesceLiveUpdatedEvents(events)).toEqual(events);
  });

  it.effect(
    "preserves turn-item insertion and partial timeline state after every survivor cursor",
    () =>
      Effect.gen(function* () {
        const item = (
          sequence: number,
          id: string,
          text: string,
          completed = false,
        ): ThreadEvent => {
          const input = makeTextItem(sequence, {
            id,
            text,
            type: "reasoning",
            status: completed ? "completed" : "running",
            streaming: !completed,
          });
          if (input.event.type !== "turn-item.updated") throw new Error("Expected turn item");
          return {
            ...input,
            event: {
              ...input.event,
              runId: undefined,
              payload: {
                ...input.event.payload,
                runId: null,
                ordinal: id === "a" ? 1 : 2,
                completedAt: completed ? now : null,
              },
            },
          };
        };
        const events = [
          item(1, "a", "A"),
          item(2, "b", "B"),
          item(3, "a", "AA"),
          item(4, "a", "Final A", true),
          item(5, "b", "Final B", true),
        ];
        const emptyProjection = {
          thread: {
            id: threadId,
            projectId: ProjectId.make("project-reducer"),
            title: "Reducer",
            providerInstanceId: ProviderInstanceId.make("codex"),
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: null,
            lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
            forkedFrom: null,
            createdBy: "user",
            creationSource: "web",
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
          runs: [],
          attempts: [],
          nodes: [],
          subagents: [],
          providerSessions: [],
          providerThreads: [],
          providerTurns: [],
          runtimeRequests: [],
          messages: [],
          plans: [],
          turnItems: [],
          checkpointScopes: [],
          checkpoints: [],
          contextHandoffs: [],
          contextTransfers: [],
          visibleTurnItems: [],
          updatedAt: now,
        } satisfies OrchestrationV2ThreadProjection;
        const apply = (inputs: ReadonlyArray<ThreadEvent>, partialTimeline: boolean) => {
          let projection: OrchestrationV2ThreadProjection = emptyProjection;
          let latestLocalTurnOrdinal = 0;
          for (const { event } of inputs) {
            const next = applyOrchestrationV2ProjectionEvent(projection, event, {
              partialTimeline,
              latestLocalTurnOrdinal,
            });
            if (next === null || next === projection) continue;
            projection = next;
            if (partialTimeline && event.type === "turn-item.updated") {
              latestLocalTurnOrdinal = Math.max(latestLocalTurnOrdinal, event.payload.ordinal);
            }
          }
          return projection;
        };
        const survivors = yield* Stream.fromIterable(events).pipe(
          coalesceThreadLiveStream,
          Stream.runCollect,
        );
        for (const partialTimeline of [true, false]) {
          const expected = apply(events, partialTimeline);
          expect(
            expected.turnItems.map((item) => [item.id, "text" in item ? item.text : null]),
          ).toEqual([
            ["a", "Final A"],
            ["b", "Final B"],
          ]);
          expect(apply(survivors, partialTimeline)).toEqual(expected);
          for (const [index, survivor] of survivors.entries()) {
            const received = survivors.slice(0, index + 1);
            const replay = yield* Stream.fromIterable(
              events.filter((event) => event.sequence > survivor.sequence),
            ).pipe(coalesceThreadLiveStream, Stream.runCollect);
            expect(apply([...received, ...replay], partialTimeline)).toEqual(expected);
          }
        }
      }),
  );
});

it.effect("flushes the last update before a finite source ends", () =>
  Effect.gen(function* () {
    const result = yield* Stream.make(
      makeToolActivity(1),
      makeToolActivity(2),
      makeToolActivity(3),
    ).pipe(coalesceThreadLiveStream, Stream.runCollect);
    expect(result.map((item) => item.sequence)).toEqual([1, 3]);
  }),
);

it.effect("propagates an upstream failure instead of leaving the subscriber waiting", () =>
  Effect.gen(function* () {
    const result = yield* Stream.fail("source stopped").pipe(
      coalesceThreadLiveStream,
      Stream.runCollect,
      Effect.result,
    );
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") expect(result.failure).toBe("source stopped");
  }),
);
