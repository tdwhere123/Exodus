import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ThreadId, TurnItemId } from "../../identity/baseSchemas.ts";
import {
  BindingId,
  ChapterAnchor,
  ChapterCommand,
  ChapterCreateMarkCommand,
  ChapterDeleteMarkCommand,
  ChapterRenameMarkCommand,
  ChapterUserCommands,
  ConversationId,
  DomainProjectionStreamItem,
  EXODUS_TIMELINE_QUERY_METHODS,
  ExodusTimelineRpcGroup,
  TimelineQueryError,
  TimelineRulerBucket,
  TimelineRulerRequest,
  TimelineRulerResponse,
  TimelineSearchRequest,
  TimelineSearchResponse,
  TimelineWindowAroundRequest,
  TimelineWindowAroundResponse,
  decodeTimelineWindowCursor,
  encodeTimelineWindowCursor,
} from "@exodus/contracts/exodus";

const timestamp = "2026-11-26T00:00:00.000Z";
const decodeRulerBucket = Schema.decodeSync(TimelineRulerBucket);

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
      command: ChapterCreateMarkCommand,
      expectedVersion: null,
      payload: {
        conversationId: "conv-main",
        bindingId: "bind-1",
        turnItemId: "item-1",
        title: "Design review",
      },
    });
    expectRoundTrip(ChapterCommand, {
      command: ChapterRenameMarkCommand,
      expectedVersion: 1,
      payload: {
        anchorId: "anchor-1",
        title: "Updated chapter title",
        expectedVersion: 1,
      },
    });
    expectRoundTrip(ChapterCommand, {
      command: ChapterDeleteMarkCommand,
      expectedVersion: 2,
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

  it("round-trips timeline cursors, ruler buckets, windowAround, search, and RPC definitions", () => {
    const cursor = encodeTimelineWindowCursor({
      conversationId: ConversationId.make("conv-main"),
      snapshotVersion: 42,
      displayOrder: 5,
      bindingId: BindingId.make("bind-1"),
      threadId: ThreadId.make("thread-1"),
      turnItemId: TurnItemId.make("item-5"),
    });
    expect(decodeTimelineWindowCursor(cursor)).toEqual({
      v: 1,
      conversationId: "conv-main",
      snapshotVersion: 42,
      displayOrder: 5,
      bindingId: "bind-1",
      threadId: "thread-1",
      turnItemId: "item-5",
    });
    expect(decodeTimelineWindowCursor("not-valid-base64")).toBeNull();
    expect(decodeTimelineWindowCursor("")).toBeNull();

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
    expect(ExodusTimelineRpcGroup.requests.has(EXODUS_TIMELINE_QUERY_METHODS.ruler)).toBe(true);
    expect(ExodusTimelineRpcGroup.requests.has(EXODUS_TIMELINE_QUERY_METHODS.windowAround)).toBe(
      true,
    );
    expect(ExodusTimelineRpcGroup.requests.has(EXODUS_TIMELINE_QUERY_METHODS.search)).toBe(true);
  });
});
