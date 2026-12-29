import {
  TimelineWindowCursor,
  type TimelineSearchHit,
  type TimelineSearchRequest,
  type TimelineSearchResponse,
} from "@exodus/contracts/conversation";
import {
  MessageId,
  NonNegativeInt,
  PositiveInt,
  Revision,
  SourceId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { ConversationSearchBar } from "~/domains/conversation/history/ConversationSearchBar";

import { render } from "../../../render";
import {
  mainId,
  roomConversationId,
  roomId,
  sampleForkReply,
} from "../conversationWorkspace.test-fixtures";

const historicalHit: TimelineSearchHit = {
  conversationId: roomConversationId,
  bindingId: sampleForkReply.bindingId,
  turnItemId: sampleForkReply.turnItemId,
  threadId: sampleForkReply.threadId,
  messageId: MessageId.make("room-history-message"),
  projectId: null,
  runId: null,
  anchorId: null,
  roomSeq: PositiveInt.make(18),
  displayOrder: NonNegativeInt.make(18),
  itemType: "assistant_message",
  matchCount: PositiveInt.make(1),
  snippet: "Milestone review notes",
  createdAt: "2026-11-27T12:00:00Z",
};

it("queries full committed Room history with the selected dates and jumps by Room sequence", async () => {
  const search = vi.fn((request: TimelineSearchRequest) =>
    Effect.succeed({
      conversationId: request.conversationId,
      query: request.query,
      snapshotVersion: NonNegativeInt.make(1),
      totalHits: NonNegativeInt.make(1),
      hits: [historicalHit],
      hasMore: false,
    }),
  );
  const jumpToRoom = vi.fn();
  const jumpToNative = vi.fn();
  await using screen = await render(
    <ConversationSearchBar
      conversationId={roomConversationId}
      roomId={roomId}
      roomMessages={[]}
      loadedItems={[]}
      searchTransport={{ search }}
      initialQuery="Milestone"
      defaultOpen
      onJumpToRoomHit={jumpToRoom}
      onJumpToRemoteHit={jumpToNative}
    />,
  );
  await userEvent.click(screen.getByText("Date range", { exact: true }));
  await userEvent.fill(screen.getByLabelText("Start date", { exact: true }), "2026-11-26");
  await userEvent.fill(screen.getByLabelText("End date", { exact: true }), "2026-11-28");
  await expect
    .poll(() => search.mock.calls.at(-1)?.[0])
    .toMatchObject({
      conversationId: roomConversationId,
      query: "Milestone",
      from: new Date("2026-11-26T00:00:00").toISOString(),
      to: new Date(new Date("2026-11-29T00:00:00").getTime() - 1).toISOString(),
    });
  await userEvent.click(screen.getByRole("button", { name: /Milestone review notes/ }));
  expect(jumpToRoom).toHaveBeenCalledExactlyOnceWith(JSON.stringify([roomId, 18]));
  expect(jumpToNative).not.toHaveBeenCalled();
  expect(screen.container.querySelector("time")?.dateTime).toBe(historicalHit.createdAt);
  await screen.rerender(
    <ConversationSearchBar
      conversationId={roomConversationId}
      roomId={roomId}
      roomMessages={[]}
      loadedItems={[]}
      searchTransport={null}
      defaultOpen
    />,
  );
  await expect
    .element(screen.getByRole("status").filter({ hasText: "Full history search is unavailable." }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Milestone review notes/ }))
    .not.toBeInTheDocument();
});

it("shows an invalid date range as an alert inside the search results dropdown", async () => {
  await using screen = await render(
    <ConversationSearchBar conversationId={roomConversationId} loadedItems={[]} defaultOpen />,
  );
  await userEvent.click(screen.getByText("Date range", { exact: true }));
  await userEvent.fill(screen.getByLabelText("Start date", { exact: true }), "2026-11-28");
  await userEvent.fill(screen.getByLabelText("End date", { exact: true }), "2026-11-27");
  const results = screen.getByRole("region", { name: "Search results" });
  await expect.element(results).toHaveAttribute("data-ex-glass", "dropdown");
  const alert = results.getByRole("alert");
  await expect.element(alert).toHaveAttribute("data-tone", "error");
  await expect.element(alert).toHaveTextContent("Choose an end date on or after the start date.");
});

it("applies date bounds to locally loaded results and clears them on request", async () => {
  await using screen = await render(
    <ConversationSearchBar
      conversationId={sampleForkReply.conversationId}
      loadedItems={[sampleForkReply]}
      initialQuery="conclusion"
      defaultOpen
    />,
  );
  await expect.element(screen.getByRole("button", { name: /Fork conclusion/ })).toBeVisible();
  await userEvent.click(screen.getByText("Date range", { exact: true }));
  await userEvent.fill(screen.getByLabelText("End date", { exact: true }), "2026-11-20");
  await expect
    .element(screen.getByRole("button", { name: /Fork conclusion/ }))
    .not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Clear", exact: true }));
  await expect.element(screen.getByRole("button", { name: /Fork conclusion/ })).toBeVisible();
});

const sourceRef = { sourceId: SourceId.make("message-a"), revision: Revision.make(1) };
const firstHit: TimelineSearchHit = {
  conversationId: mainId,
  bindingId: sampleForkReply.bindingId,
  turnItemId: sampleForkReply.turnItemId,
  threadId: sampleForkReply.threadId,
  messageId: sampleForkReply.messageId,
  projectId: null,
  runId: null,
  anchorId: null,
  displayOrder: sampleForkReply.displayOrder,
  sourceRef,
  itemType: "assistant_message",
  matchCount: PositiveInt.make(1),
  snippet: "First conclusion in A",
  createdAt: sampleForkReply.createdAt,
};
const firstPage: TimelineSearchResponse = {
  conversationId: mainId,
  query: "conclusion",
  snapshotVersion: NonNegativeInt.make(1),
  totalHits: NonNegativeInt.make(2),
  hits: [firstHit],
  hasMore: true,
};
const exactWindow = {
  conversationId: mainId,
  snapshotVersion: firstPage.snapshotVersion,
  totalVisibleTurns: NonNegativeInt.make(2),
  anchor: null,
  targetDisplayOrder: firstHit.displayOrder,
  items: [{ ...sampleForkReply, conversationId: mainId, sourceRef }],
  anchorsInWindow: [],
  olderCursor: null,
  newerCursor: TimelineWindowCursor.make("after-first"),
  hasOlder: false,
  hasNewer: true,
};

it("pages within the current matter and opens only the checked revision outside the live timeline", async () => {
  const readWindow = vi.fn(async () => exactWindow);
  const openOriginal = vi.fn();
  const jump = vi.fn();
  const search = vi.fn((request: TimelineSearchRequest) =>
    Effect.succeed(
      request.cursor
        ? {
            ...firstPage,
            hits: [
              {
                ...firstHit,
                turnItemId: TurnItemId.make("later"),
                displayOrder: NonNegativeInt.make(3),
                snippet: "Later conclusion in A",
              },
            ],
            hasMore: false,
          }
        : firstPage,
    ),
  );
  await using screen = await render(
    <ConversationSearchBar
      conversationId={mainId}
      matter={{ id: "A", readWindow, openOriginal }}
      loadedItems={[{ ...sampleForkReply, conversationId: mainId }]}
      initialQuery="conclusion"
      searchTransport={{ search }}
      onJumpToRemoteHit={jump}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Search current matter" }));
  await userEvent.click(screen.getByRole("button", { name: "More matches" }));
  await expect.element(screen.getByText("Later conclusion in A")).toBeVisible();
  expect(search.mock.calls[0]?.[0].matterId).toBe("A");
  expect(search.mock.calls[1]?.[0]).toMatchObject({
    matterId: "A",
    cursor: exactWindow.newerCursor,
  });
  expect(screen.container.textContent).not.toContain("Fork conclusion");
  await userEvent.click(screen.getByText("First conclusion in A"));
  await expect.poll(() => openOriginal.mock.calls).toEqual([[sourceRef]]);
  expect(readWindow).toHaveBeenLastCalledWith(
    {
      conversationId: mainId,
      matterId: "A",
      bindingId: firstHit.bindingId,
      turnItemId: firstHit.turnItemId,
      beforeCount: 0,
      afterCount: 0,
    },
    expect.any(AbortSignal),
  );
  expect(jump).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Current matter only" }));
  await expect.element(screen.getByRole("button", { name: /Fork conclusion/ })).toBeVisible();
  expect(search.mock.calls.at(-1)?.[0]).not.toHaveProperty("matterId");
});

it("discards late results and original jumps on focus change, without falling back to loaded hits", async () => {
  const delayed = Promise.withResolvers<TimelineSearchResponse>();
  const original = Promise.withResolvers<typeof exactWindow>();
  const readWindow = vi.fn(() => original.promise);
  const openOriginal = vi.fn();
  const search = vi.fn((request: TimelineSearchRequest) =>
    request.matterId === "B"
      ? Effect.promise(() => delayed.promise)
      : Effect.succeed({ ...firstPage, hasMore: false }),
  );
  const bar = (id: string, offline = false) => (
    <ConversationSearchBar
      conversationId={mainId}
      matter={{ id, readWindow, openOriginal }}
      loadedItems={[{ ...sampleForkReply, conversationId: mainId }]}
      initialQuery="conclusion"
      defaultOpen
      searchTransport={offline ? null : { search }}
    />
  );
  await using screen = await render(bar("A"));
  await userEvent.click(screen.getByText("First conclusion in A"));
  await screen.rerender(bar("B"));
  await expect.poll(() => search.mock.calls.at(-1)?.[0].matterId).toBe("B");
  expect(screen.container.textContent).not.toContain("First conclusion");
  original.resolve(exactWindow);
  await screen.rerender(bar("A", true));
  delayed.resolve({ ...firstPage, hits: [{ ...firstHit, snippet: "B conclusion" }] });
  await expect.element(screen.getByText("Matter search is unavailable.")).toBeVisible();
  expect(screen.container.querySelectorAll('[data-slot="conversation-search-hit"]')).toHaveLength(
    0,
  );
  expect(openOriginal).not.toHaveBeenCalled();
});

it("keeps the original closed when the anchored source revision has changed", async () => {
  const openOriginal = vi.fn();
  const readWindow = async () => ({
    ...exactWindow,
    items: exactWindow.items.map((item) => ({
      ...item,
      sourceRef: { ...sourceRef, revision: Revision.make(2) },
    })),
  });
  await using screen = await render(
    <ConversationSearchBar
      conversationId={mainId}
      matter={{ id: "A", readWindow, openOriginal }}
      loadedItems={[]}
      initialQuery="conclusion"
      defaultOpen
      searchTransport={{ search: () => Effect.succeed(firstPage) }}
    />,
  );
  await userEvent.click(screen.getByText("First conclusion in A"));
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The original message revision is unavailable.");
  expect(openOriginal).not.toHaveBeenCalled();
});
