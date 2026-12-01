import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  BotHistoryContextInput,
  BotHistoryContextResult,
  BotHistoryCursor,
  BotHistoryReadInput,
  BotHistoryReadResult,
  BotHistorySearchInput,
  BotHistorySearchResult,
  BotHistoryToolNames,
  HistoryContextToolName,
  HistoryReadToolName,
  HistorySearchToolName,
} from "@exodus/contracts/conversation";

const timestamp = "2026-11-26T10:00:00.000Z";
const decodeContextInput = Schema.decodeSync(BotHistoryContextInput);
const decodeSearchInput = Schema.decodeSync(BotHistorySearchInput);

function expectRoundTrip<S extends Schema.Constraint>(
  schema: S & { readonly DecodingServices: never; readonly EncodingServices: never },
  encoded: S["Encoded"],
) {
  expect(Schema.encodeSync(schema)(Schema.decodeUnknownSync(schema)(encoded))).toEqual(encoded);
}

describe("Bot history inspection contracts", () => {
  it("exports stable tool names and round-trips search, read, and context schemas", () => {
    expect(BotHistoryToolNames).toEqual([
      HistorySearchToolName,
      HistoryReadToolName,
      HistoryContextToolName,
    ]);
    expect(BotHistoryToolNames).toEqual([
      "exodus_history_search",
      "exodus_history_read",
      "exodus_history_context",
    ]);

    const cursor = BotHistoryCursor.make("cursor-history-1");

    expectRoundTrip(BotHistorySearchInput, {
      query: "obsidian architecture",
      from: "2026-11-01T00:00:00.000Z",
      to: timestamp,
      scope: "all",
      conversationId: "conv-main-1",
      bindingId: "bind-seg-1",
      order: "newest_first",
      cursor,
      limit: 25,
    });

    const sampleEntry = {
      conversationId: "conv-main-1",
      conversationKind: "main" as const,
      conversationTitle: "Sage",
      bindingId: "bind-seg-1",
      projectId: null,
      turnItemId: "item-1",
      messageId: "msg-1",
      roomSeq: null,
      author: { kind: "user" as const },
      createdAt: timestamp,
      sourceRef: { sourceId: "main-message:msg-1", revision: 1 },
      link: "exodus://history?conversationId=conv-main-1&bindingId=bind-seg-1&turnItemId=item-1",
    };

    expectRoundTrip(BotHistorySearchResult, {
      query: "obsidian architecture",
      totalHits: 1,
      hits: [
        {
          ...sampleEntry,
          snippet: "...obsidian architecture decision...",
          matchCount: 1,
        },
      ],
      nextCursor: null,
      hasMore: false,
    });

    expectRoundTrip(BotHistoryReadInput, {
      conversationId: "conv-room-1",
      from: "2026-11-01T00:00:00.000Z",
      to: timestamp,
      direction: "older",
      cursor,
      limit: 10,
    });

    expectRoundTrip(BotHistoryReadResult, {
      conversationId: "conv-room-1",
      conversationKind: "room",
      conversationTitle: "Design Room",
      entries: [
        {
          conversationId: "conv-room-1",
          conversationKind: "room",
          conversationTitle: "Design Room",
          bindingId: null,
          projectId: "proj-alpha",
          turnItemId: null,
          messageId: "rmsg-1",
          roomSeq: 4,
          author: { kind: "bot", botId: "bot-sage" },
          createdAt: timestamp,
          text: "Agreed on the timeline search contract.",
          sourceRef: { sourceId: "room-msg:rmsg-1", revision: 1 },
          link: "exodus://history?conversationId=conv-room-1&roomSeq=4&messageId=rmsg-1",
        },
      ],
      olderCursor: cursor,
      newerCursor: null,
      hasOlder: true,
      hasNewer: false,
    });

    expectRoundTrip(BotHistoryContextInput, {
      sourceId: "main-message:msg-1",
      beforeCount: 4,
      afterCount: 4,
    });

    expectRoundTrip(BotHistoryContextResult, {
      conversationId: "conv-main-1",
      conversationKind: "main",
      conversationTitle: "Sage",
      targetIndex: 0,
      target: { ...sampleEntry, text: "Let us record the obsidian architecture decision." },
      entries: [{ ...sampleEntry, text: "Let us record the obsidian architecture decision." }],
      hasOlder: false,
      hasNewer: false,
    });

    expect(() =>
      decodeContextInput({
        sourceId: "main-message:msg-1",
        beforeCount: 25,
      }),
    ).toThrow();
    expect(() =>
      decodeSearchInput({
        query: "hello",
        limit: 0,
      }),
    ).toThrow();
  });
});
