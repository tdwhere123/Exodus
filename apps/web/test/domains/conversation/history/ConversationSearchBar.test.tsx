import { it as effectIt } from "@effect/vitest";
import type { TimelineQueryTransport } from "@exodus/client-runtime/conversation/timeline";
import {
  RoomMessage,
  type TimelineSearchHit,
  type TimelineSearchResponse,
  type TimelineWindowItem,
} from "@exodus/contracts/conversation";
import {
  AnchorId,
  BindingId,
  BotId,
  ConversationId,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  Revision,
  RoomId,
  RunId,
  SourceId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const decodeRoomMessageId = Schema.decodeSync(RoomMessage.fields.messageId);
import { describe, expect, it, vi } from "vite-plus/test";

import {
  ConversationSearchBar,
  buildSearchHitJumpRequest,
  dispatchSearchHitSelection,
  executeConversationSearch,
  isConversationSearchShortcut,
  mergeConversationSearchHits,
  resolveConversationSearchStatus,
  searchLoadedRoomMessages,
  searchLoadedTimelineItems,
} from "~/domains/conversation/history/ConversationSearchBar";
import { conversationSearchTimeBounds } from "~/domains/conversation/history/conversationSearchLogic";
import { publishConversationSearchQuery } from "~/domains/conversation/history/historyNavigation";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const CONV_ID = ConversationId.make("conv-search");
const BINDING_OLD = BindingId.make("bind-old");
const BINDING_NEW = BindingId.make("bind-new");
const THREAD_ID = ThreadId.make("thread-search");
const PROJECT_ID = ProjectId.make("proj-search");
const ISO_OLD = "2026-11-28T08:00:00.000Z";
const ISO_NEW = "2026-11-30T10:30:00.000Z";
const DT = DateTime.makeUnsafe(ISO_NEW);

it("uses the last millisecond before the next local midnight on a fall-back day", () => {
  vi.stubEnv("TZ", "America/Santiago");
  try {
    const nextMidnight = new Date(2025, 3, 6).getTime();
    expect(nextMidnight).toBe(Date.parse("2025-04-06T04:00:00.000Z"));
    const bounds = conversationSearchTimeBounds("2025-04-05", "2025-04-05");
    expect(bounds.to && Date.parse(bounds.to)).toBe(nextMidnight - 1);
    expect(bounds.from).toBe("2025-04-05T03:00:00.000Z");
  } finally {
    vi.unstubAllEnvs();
  }
});

function makeLoadedMessage(input: {
  readonly displayOrder: number;
  readonly bindingId: BindingId;
  readonly turnItemId: string;
  readonly text: string;
}): TimelineWindowItem {
  const id = TurnItemId.make(input.turnItemId);
  const messageId = MessageId.make(`msg-${input.turnItemId}`);
  return {
    displayOrder: NonNegativeInt.make(input.displayOrder),
    conversationId: CONV_ID,
    bindingId: input.bindingId,
    bindingGeneration: PositiveInt.make(2),
    threadId: THREAD_ID,
    projectId: PROJECT_ID,
    turnItemId: id,
    runId: RunId.make("run-search"),
    messageId,
    item: {
      id,
      threadId: THREAD_ID,
      runId: RunId.make("run-search"),
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: NonNegativeInt.make(input.displayOrder),
      status: "completed",
      title: null,
      startedAt: DT,
      completedAt: DT,
      updatedAt: DT,
      type: "assistant_message",
      messageId,
      text: input.text,
      streaming: false,
    },
    textPreview: input.text,
    createdAt: ISO_NEW,
  };
}

const LOADED_ITEMS: readonly TimelineWindowItem[] = [
  makeLoadedMessage({
    displayOrder: 20,
    bindingId: BINDING_NEW,
    turnItemId: "turn-20",
    text: "Offline cache uses SQLite WAL mode for cache durability.",
  }),
  makeLoadedMessage({
    displayOrder: 21,
    bindingId: BINDING_NEW,
    turnItemId: "turn-21",
    text: "No matching keyword here.",
  }),
];

const REMOTE_HITS: readonly TimelineSearchHit[] = [
  {
    displayOrder: NonNegativeInt.make(3),
    conversationId: CONV_ID,
    bindingId: BINDING_OLD,
    threadId: THREAD_ID,
    projectId: PROJECT_ID,
    turnItemId: TurnItemId.make("turn-3"),
    runId: RunId.make("run-old"),
    messageId: MessageId.make("msg-3"),
    itemType: "user_message",
    snippet: "Initial cache design discussion with anchor.",
    matchCount: PositiveInt.make(1),
    anchorId: AnchorId.make("anchor-cache-3"),
    createdAt: ISO_OLD,
  },
  {
    displayOrder: NonNegativeInt.make(8),
    conversationId: CONV_ID,
    bindingId: BINDING_OLD,
    threadId: THREAD_ID,
    projectId: PROJECT_ID,
    turnItemId: TurnItemId.make("turn-8"),
    runId: RunId.make("run-old-2"),
    messageId: MessageId.make("msg-8"),
    itemType: "assistant_message",
    snippet: "Secondary cache benchmark without anchor.",
    matchCount: PositiveInt.make(1),
    anchorId: null,
    createdAt: ISO_OLD,
  },
  {
    displayOrder: NonNegativeInt.make(20),
    conversationId: CONV_ID,
    bindingId: BINDING_NEW,
    threadId: THREAD_ID,
    projectId: PROJECT_ID,
    turnItemId: TurnItemId.make("turn-20"),
    runId: RunId.make("run-search"),
    messageId: MessageId.make("msg-20"),
    itemType: "assistant_message",
    snippet: "Offline cache uses SQLite WAL mode for cache durability.",
    matchCount: PositiveInt.make(2),
    anchorId: AnchorId.make("anchor-cache-20"),
    createdAt: ISO_NEW,
  },
];

describe("ConversationSearchBar search logic", () => {
  it("merges loaded and backend TimelineSearchHit results and deduplicates by (bindingId, turnItemId)", () => {
    const localHits = searchLoadedTimelineItems(LOADED_ITEMS, "cache");
    expect(localHits).toHaveLength(1);
    expect(localHits[0]?.matchCount).toBe(2);
    expect(localHits[0]?.source).toBe("loaded");

    const remoteResponse: TimelineSearchResponse = {
      conversationId: CONV_ID,
      snapshotVersion: NonNegativeInt.make(4),
      query: "cache",
      totalHits: NonNegativeInt.make(3),
      hits: REMOTE_HITS,
      hasMore: false,
    };

    const merged = mergeConversationSearchHits(localHits, remoteResponse, "chronological");
    expect(merged).toHaveLength(3);
    expect(merged.map((hit) => `${hit.bindingId}:${hit.turnItemId}:${hit.source}`)).toEqual([
      "bind-old:turn-3:remote",
      "bind-old:turn-8:remote",
      "bind-new:turn-20:loaded",
    ]);
    expect(merged[2]?.anchorId).toBe(AnchorId.make("anchor-cache-20"));
  });

  effectIt.effect(
    "queries backend transport and jumps to remote hits via windowAround anchor or turnItem",
    () =>
      Effect.gen(function* () {
        const searchSpy = vi.fn((request) =>
          Effect.succeed<TimelineSearchResponse>({
            conversationId: request.conversationId,
            snapshotVersion: NonNegativeInt.make(4),
            query: request.query,
            totalHits: NonNegativeInt.make(3),
            hits: REMOTE_HITS,
            hasMore: true,
          }),
        );
        const transport: Pick<TimelineQueryTransport<never>, "search"> = {
          search: searchSpy,
        };

        const result = yield* executeConversationSearch({
          conversationId: CONV_ID,
          query: "  cache  ",
          loadedItems: LOADED_ITEMS,
          searchTransport: transport,
          limit: 25,
        });

        expect(searchSpy).toHaveBeenCalledWith({
          conversationId: CONV_ID,
          query: "cache",
          order: "chronological",
          limit: 25,
        });
        expect(result.hasMore).toBe(true);
        expect(result.hits).toHaveLength(3);

        const onSelectLoadedHit = vi.fn();
        const onJumpToRemoteHit = vi.fn();

        dispatchSearchHitSelection(result.hits[0]!, { onSelectLoadedHit, onJumpToRemoteHit });
        expect(onJumpToRemoteHit).toHaveBeenCalledWith(
          {
            conversationId: CONV_ID,
            anchorId: AnchorId.make("anchor-cache-3"),
          },
          result.hits[0],
        );
        expect(onSelectLoadedHit).not.toHaveBeenCalled();

        const turnItemRequest = buildSearchHitJumpRequest(result.hits[1]!);
        expect(turnItemRequest).toEqual({
          conversationId: CONV_ID,
          bindingId: BINDING_OLD,
          turnItemId: TurnItemId.make("turn-8"),
        });

        dispatchSearchHitSelection(result.hits[2]!, { onSelectLoadedHit, onJumpToRemoteHit });
        expect(onSelectLoadedHit).toHaveBeenCalledWith(result.hits[2]);
      }),
  );

  it("recognizes Cmd/Ctrl+F shortcuts and resolves explicit idle/loading/empty/error/ready states", () => {
    expect(
      isConversationSearchShortcut({
        key: "f",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(true);
    expect(
      isConversationSearchShortcut({
        key: "F",
        metaKey: false,
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(true);
    expect(
      isConversationSearchShortcut({
        key: "f",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: true,
      }),
    ).toBe(false);

    expect(
      resolveConversationSearchStatus({
        query: "   ",
        remoteLoading: false,
        remoteError: false,
        hitCount: 0,
      }),
    ).toBe("idle");
    expect(
      resolveConversationSearchStatus({
        query: "cache",
        remoteLoading: true,
        remoteError: false,
        hitCount: 0,
      }),
    ).toBe("loading");
    expect(
      resolveConversationSearchStatus({
        query: "cache",
        remoteLoading: false,
        remoteError: true,
        hitCount: 0,
      }),
    ).toBe("error");
    expect(
      resolveConversationSearchStatus({
        query: "cache",
        remoteLoading: false,
        remoteError: false,
        remoteUnavailable: true,
        hitCount: 0,
      }),
    ).toBe("degraded");
    expect(
      resolveConversationSearchStatus({
        query: "cache",
        remoteLoading: false,
        remoteError: false,
        remoteUnavailable: false,
        hitCount: 0,
      }),
    ).toBe("empty");
    expect(
      resolveConversationSearchStatus({
        query: "cache",
        remoteLoading: false,
        remoteError: false,
        hitCount: 2,
      }),
    ).toBe("ready");
  });
});

describe("ConversationSearchBar rendering", () => {
  it("leaves global empty feedback to the sidebar but renders explicitly opened find", () => {
    publishConversationSearchQuery("no-match");
    try {
      expect(render(<ConversationSearchBar conversationId={CONV_ID} loadedItems={[]} />)).toBe("");
      const explicitHtml = render(
        <ConversationSearchBar
          conversationId={CONV_ID}
          loadedItems={[]}
          initialQuery="no-match"
          defaultOpen
        />,
      );
      expect(explicitHtml).toContain('data-slot="find-bar"');
      expect(explicitHtml).toContain('data-slot="conversation-search-results"');
    } finally {
      publishConversationSearchQuery("");
    }
  });

  it("follows the contacts query with match controls and without the find field", () => {
    publishConversationSearchQuery("cache");
    try {
      const html = render(
        <ConversationSearchBar conversationId={CONV_ID} loadedItems={LOADED_ITEMS} open={false} />,
      );
      expect(html).toContain('data-slot="conversation-search-navigation"');
      expect(html).toContain('aria-label="Previous match"');
      expect(html).toContain('aria-label="Next match"');
      expect(html).not.toContain('data-slot="find-bar"');
    } finally {
      publishConversationSearchQuery("");
    }
  });

  it("renders FindBar and honest degraded state when search transport is unavailable instead of false empty", () => {
    const closedHtml = render(
      <ConversationSearchBar conversationId={CONV_ID} loadedItems={LOADED_ITEMS} open={false} />,
    );
    expect(closedHtml).toBe("");

    const matchedHtml = render(
      <ConversationSearchBar
        conversationId={CONV_ID}
        loadedItems={LOADED_ITEMS}
        open
        initialQuery="cache"
      />,
    );
    expect(matchedHtml).toContain('data-slot="find-bar"');
    expect(matchedHtml).toContain('data-slot="conversation-search-results"');
    expect(matchedHtml).toContain('data-ex-glass="dropdown"');
    expect(matchedHtml).toContain('data-search-status="ready"');
    expect(matchedHtml).toContain("Offline cache uses SQLite WAL mode");
    expect(matchedHtml).toContain("Full history search is unavailable.");
    expect(matchedHtml).not.toMatch(/\stitle="/);

    const unavailableHtml = render(
      <ConversationSearchBar
        conversationId={CONV_ID}
        loadedItems={LOADED_ITEMS}
        open
        initialQuery="nonexistent-token"
      />,
    );
    expect(unavailableHtml).toContain('data-search-status="degraded"');
    expect(unavailableHtml).toContain(
      "No matches in loaded messages. Full history search is unavailable.",
    );
    expect(unavailableHtml).not.toContain("No matching messages found.");

    const loadingRemoteHtml = render(
      <ConversationSearchBar
        conversationId={CONV_ID}
        loadedItems={LOADED_ITEMS}
        searchTransport={{
          search: () =>
            Effect.succeed({
              conversationId: CONV_ID,
              snapshotVersion: NonNegativeInt.make(4),
              query: "nonexistent-token",
              totalHits: NonNegativeInt.make(0),
              hits: [],
              hasMore: false,
            }),
        }}
        open
        initialQuery="nonexistent-token"
      />,
    );
    expect(loadingRemoteHtml).toContain('data-search-status="loading"');
    expect(loadingRemoteHtml).toContain("Searching conversation history");
  });

  it("searches committed Room messages by text and sender, disclosing unavailable full history", () => {
    const roomId = RoomId.make("room-search");
    const miraId = BotId.make("bot-mira");
    const roomMessages: readonly RoomMessage[] = [
      {
        messageId: decodeRoomMessageId("rm-1"),
        roomId,
        seq: PositiveInt.make(1),
        author: { kind: "bot", botId: miraId },
        sourceId: SourceId.make("room-msg:1"),
        revision: Revision.make(1),
        publicationStatus: "committed",
        replyToMessageId: null,
        mentions: [],
        bodyText: "Let's finalize the migration checklist.",
        nativeSource: null,
        createdAt: ISO_OLD,
        updatedAt: ISO_OLD,
      },
      ...(["deleted", "publishing", "interrupted"] as const).map((publicationStatus, index) => ({
        messageId: decodeRoomMessageId(`rm-${publicationStatus}`),
        roomId,
        seq: PositiveInt.make(index + 2),
        author: { kind: "bot" as const, botId: miraId },
        sourceId: SourceId.make(`room-msg:${publicationStatus}`),
        revision: Revision.make(1),
        publicationStatus,
        replyToMessageId: null,
        mentions: [],
        bodyText: `${publicationStatus} migration note.`,
        nativeSource: null,
        createdAt: ISO_NEW,
        updatedAt: ISO_NEW,
      })),
    ];

    const byBody = searchLoadedRoomMessages({
      conversationId: CONV_ID,
      messages: roomMessages,
      query: "migration",
      resolveBotName: (id) => (id === miraId ? "Mira" : undefined),
    });
    expect(byBody).toHaveLength(1);
    expect(byBody[0]?.roomMessageKey).toBe(JSON.stringify([roomId, 1]));
    expect(byBody[0]?.snippet).toContain("Mira:");

    const bySender = searchLoadedRoomMessages({
      conversationId: CONV_ID,
      messages: roomMessages,
      query: "mira",
      resolveBotName: (id) => (id === miraId ? "Mira" : undefined),
    });
    expect(bySender).toHaveLength(1);
    expect(bySender[0]?.roomMessageKey).toBe(JSON.stringify([roomId, 1]));

    const html = render(
      <ConversationSearchBar
        conversationId={CONV_ID}
        loadedItems={[]}
        roomMessages={roomMessages}
        resolveRoomBotName={(id) => (id === miraId ? "Mira" : undefined)}
        open
        initialQuery="migration"
      />,
    );
    expect(html).toContain('data-search-status="ready"');
    expect(html).toContain("Mira: Let&#x27;s finalize the migration checklist.");
    expect(html).toContain("Showing loaded matches only. Full history search is unavailable.");
  });
});
