import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import {
  ChapterAnchor,
  ChapterCommand,
  ChapterCreateMarkCommand,
  ChapterDeleteMarkCommand,
  ChapterRenameMarkCommand,
  ChapterUserCommands,
  TimelineAnchorKind,
  TimelineAnchorL1,
  TimelineQueryError,
  TimelineRoomHistoryRequest,
  TimelineRoomHistoryResponse,
  TimelineRoomNotFoundError,
  TimelineRulerBucket,
  TimelineRulerRequest,
  TimelineRulerResponse,
  TimelineSearchRequest,
  TimelineSearchResponse,
  TimelineWindowAroundRequest,
  TimelineWindowAroundResponse,
  TimelineWindowCursor,
  TimelineWindowItem,
  WorkerDispatchAnchorL1,
} from "@exodus/contracts/conversation";
import { DomainProjectionStreamItem } from "@exodus/contracts/protocol/projection";
import {
  EXODUS_TIMELINE_QUERY_METHODS,
  ExodusTimelineRpcGroup,
} from "@exodus/contracts/protocol/rpc";

const timestamp = "2026-11-26T00:00:00.000Z";
const decodeRulerBucket = Schema.decodeSync(TimelineRulerBucket);
const decodeTimelineAnchorKind = Schema.decodeSync(TimelineAnchorKind);

function expectRoundTrip<S extends Schema.Constraint>(
  schema: S & { readonly DecodingServices: never; readonly EncodingServices: never },
  encoded: S["Encoded"],
) {
  expect(Schema.encodeSync(schema)(Schema.decodeUnknownSync(schema)(encoded))).toEqual(encoded);
}

describe("Exodus timeline and chapter contracts", () => {
  it("validates chapter commands, anchors, and domain projection deltas", () => {
    expect(ChapterUserCommands).toEqual([
      ChapterCreateMarkCommand,
      ChapterRenameMarkCommand,
      ChapterDeleteMarkCommand,
    ]);

    expectRoundTrip(ChapterCommand, {
      requestId: "req-chapter-create",
      command: ChapterCreateMarkCommand,
      payload: {
        conversationId: "conv-main",
        bindingId: "bind-1",
        turnItemId: "item-1",
        title: "Design review",
      },
    });
    expectRoundTrip(ChapterCommand, {
      requestId: "req-chapter-rename",
      command: ChapterRenameMarkCommand,
      payload: {
        anchorId: "anchor-1",
        title: "Updated chapter title",
        expectedVersion: 1,
      },
    });
    expectRoundTrip(ChapterCommand, {
      requestId: "req-chapter-delete",
      command: ChapterDeleteMarkCommand,
      payload: { anchorId: "anchor-1", expectedVersion: 2 },
    });

    const anchor = {
      anchorId: "anchor-1",
      conversationId: "conv-main",
      bindingId: "bind-1",
      threadId: "thread-1",
      turnItemId: "item-1",
      kind: "compaction_hint",
      title: "Compacted context",
      projectId: null,
      displayOrder: 12,
      anchoredAt: timestamp,
      metadata: {
        compactionId: "comp-1",
        piEntryId: "entry-9",
        beforeTokenCount: 160_000,
        afterTokenCount: 20_000,
        summaryPreview: "Retained recent architectural choices.",
      },
      deletedAt: null,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    } as const;
    expectRoundTrip(ChapterAnchor, anchor);

    const cursor = { streamId: "stream-1", sequence: 8 } as const;
    expectRoundTrip(DomainProjectionStreamItem, {
      kind: "snapshot",
      page: 0,
      last: true,
      snapshot: {
        cursor,
        bots: [],
        grants: [],
        conversations: [],
        bindings: [],
        currentBindings: [],
        chapterAnchors: [anchor],
      },
    });
    expectRoundTrip(DomainProjectionStreamItem, {
      kind: "delta",
      delta: {
        cursor,
        event: {
          eventId: "event-anchor-1",
          requestId: "req-1",
          occurredAt: timestamp,
          change: {
            kind: "upsert",
            entity: { entity: "chapter_anchor", value: anchor },
          },
        },
      },
    });
    expectRoundTrip(DomainProjectionStreamItem, {
      kind: "delta",
      delta: {
        cursor,
        event: {
          eventId: "event-anchor-remove",
          requestId: "req-2",
          occurredAt: timestamp,
          change: {
            kind: "remove",
            key: { entity: "chapter_anchor", anchorId: "anchor-1" },
            version: 2,
          },
        },
      },
    });
  });

  it("round-trips ruler buckets, windowAround with opaque cursors, search, and RPC definitions", () => {
    const cursor = TimelineWindowCursor.make("opaque-cursor-1");

    expectRoundTrip(TimelineRulerRequest, { conversationId: "conv-main", bucketCount: 32 });
    expectRoundTrip(TimelineRulerBucket, {
      bucketIndex: 0,
      startOffset: 0,
      endOffset: 0.25,
      startDisplayOrder: 0,
      endDisplayOrder: 9,
      turnCount: 10,
      representativeAnchorId: "anchor-1",
      representativeBindingId: "bind-1",
      representativeThreadId: "thread-1",
      representativeTurnItemId: "item-0",
      projectIds: ["proj-1"],
    });
    expect(() =>
      decodeRulerBucket({
        bucketIndex: 0,
        startOffset: 0.5,
        endOffset: 0.2,
        startDisplayOrder: 0,
        endDisplayOrder: 2,
        turnCount: 3,
        representativeAnchorId: null,
        representativeBindingId: "bind-1",
        representativeThreadId: "thread-1",
        representativeTurnItemId: "item-0",
        projectIds: [],
      }),
    ).toThrow();

    expectRoundTrip(TimelineRulerResponse, {
      conversationId: "conv-main",
      snapshotVersion: 42,
      totalVisibleTurns: 10,
      buckets: [],
      anchors: [],
    });

    expectRoundTrip(TimelineWindowAroundRequest, {
      conversationId: "conv-main",
      anchorId: "anchor-1",
      beforeCount: 5,
      afterCount: 5,
    });
    expectRoundTrip(TimelineWindowAroundRequest, {
      conversationId: "conv-main",
      cursor,
      direction: "older",
      limit: 20,
    });
    const turnTimestamp = DateTime.makeUnsafe(timestamp);
    expectRoundTrip(TimelineWindowItem, {
      displayOrder: 5,
      conversationId: "conv-main",
      bindingId: "bind-1",
      bindingGeneration: 1,
      threadId: "thread-1",
      projectId: null,
      turnItemId: "item-q-1",
      runId: "run-1",
      messageId: null,
      item: {
        id: "item-q-1",
        threadId: "thread-1",
        runId: "run-1",
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 5,
        type: "user_input_request",
        status: "cancelled",
        title: "Choose environment",
        startedAt: turnTimestamp,
        completedAt: turnTimestamp,
        updatedAt: turnTimestamp,
        requestId: "req-q-1",
        questions: [],
      },
      runtimeRequestStatus: "expired",
      textPreview: "Choose environment",
      createdAt: timestamp,
    });

    expectRoundTrip(TimelineWindowAroundResponse, {
      conversationId: "conv-main",
      snapshotVersion: 42,
      totalVisibleTurns: 10,
      anchor: null,
      targetDisplayOrder: 5,
      items: [],
      anchorsInWindow: [],
      olderCursor: cursor,
      newerCursor: null,
      hasOlder: true,
      hasNewer: false,
    });

    expectRoundTrip(TimelineSearchRequest, {
      conversationId: "conv-main",
      query: "migration",
      from: "2026-11-01T00:00:00.000Z",
      to: timestamp,
      bindingId: "bind-1",
      limit: 25,
      order: "chronological",
    });
    expectRoundTrip(TimelineSearchResponse, {
      conversationId: "conv-main",
      snapshotVersion: 42,
      query: "migration",
      totalHits: 1,
      hits: [
        {
          displayOrder: 2,
          conversationId: "conv-main",
          bindingId: "bind-1",
          threadId: "thread-1",
          projectId: null,
          turnItemId: "item-2",
          runId: "run-2",
          messageId: "msg-2",
          roomSeq: 2,
          sourceRef: { sourceId: "main-message:msg-2", revision: 1 },
          itemType: "user_message",
          snippet: "...early migration discussion...",
          matchCount: 1,
          anchorId: "anchor-1",
          createdAt: timestamp,
        },
      ],
      hasMore: false,
    });

    expectRoundTrip(TimelineQueryError, {
      _tag: "anchor_not_found",
      conversationId: "conv-main",
      anchorId: "anchor-missing",
    });

    expect(EXODUS_TIMELINE_QUERY_METHODS.ruler).toBe("exodus.timeline.ruler");
    expect(EXODUS_TIMELINE_QUERY_METHODS.windowAround).toBe("exodus.timeline.windowAround");
    expect(EXODUS_TIMELINE_QUERY_METHODS.search).toBe("exodus.timeline.search");
    expect(EXODUS_TIMELINE_QUERY_METHODS.roomHistory).toBe("exodus.timeline.roomHistory");
    expect(ExodusTimelineRpcGroup.requests.has(EXODUS_TIMELINE_QUERY_METHODS.ruler)).toBe(true);
    expect(ExodusTimelineRpcGroup.requests.has(EXODUS_TIMELINE_QUERY_METHODS.windowAround)).toBe(
      true,
    );
    expect(ExodusTimelineRpcGroup.requests.has(EXODUS_TIMELINE_QUERY_METHODS.search)).toBe(true);
    expect(ExodusTimelineRpcGroup.requests.has(EXODUS_TIMELINE_QUERY_METHODS.roomHistory)).toBe(
      true,
    );
    expectRoundTrip(TimelineRoomHistoryRequest, {
      roomId: "room-1",
      aroundSeq: 12,
      beforeCount: 5,
      afterCount: 5,
    });
    expectRoundTrip(TimelineRoomHistoryResponse, {
      roomId: "room-1",
      nextSeq: 20,
      messages: [],
      recipientDeliveries: [],
      hasOlder: true,
      hasNewer: false,
      oldestSeq: null,
      newestSeq: null,
    });
    expectRoundTrip(TimelineRoomNotFoundError, {
      _tag: "room_not_found",
      roomId: "room-missing",
    });

    expect(decodeTimelineAnchorKind("fork_cut_point")).toBe("fork_cut_point");
    expect(decodeTimelineAnchorKind("worker_dispatch")).toBe("worker_dispatch");

    const workerAnchor = {
      anchorId: "worker-dispatch:work-1",
      conversationId: "conv-main",
      bindingId: "bind-1",
      threadId: "thread-1",
      turnItemId: "item-5",
      kind: "worker_dispatch" as const,
      title: "Audit dependencies",
      projectId: "proj-1",
      displayOrder: 5,
      anchoredAt: timestamp,
      workItemId: "work-1",
      responsibleBotId: "bot-1",
      workStatus: "running" as const,
      waitingReason: null,
    };
    expectRoundTrip(WorkerDispatchAnchorL1, workerAnchor);
    expectRoundTrip(TimelineAnchorL1, workerAnchor);
    expectRoundTrip(TimelineRulerResponse, {
      conversationId: "conv-main",
      snapshotVersion: 43,
      totalVisibleTurns: 10,
      buckets: [],
      anchors: [
        workerAnchor,
        {
          anchorId: "fork-cut:conv-fork-1",
          conversationId: "conv-main",
          bindingId: "bind-1",
          threadId: "thread-1",
          turnItemId: "item-6",
          kind: "fork_cut_point",
          title: "Explore branch",
          projectId: null,
          displayOrder: 6,
          anchoredAt: timestamp,
          forkConversationId: "conv-fork-1",
          forkBindingId: "bind-fork-1",
          forkThreadId: "thread-fork-1",
          botId: "bot-1",
          forkProjectId: null,
          originCutRunId: "run-3",
          mode: "native_fork",
          status: "active",
        },
      ],
    });
  });
});
