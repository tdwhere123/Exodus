import type { TimelineSearchHit, TimelineSearchRequest } from "@exodus/contracts/conversation";
import { MessageId, NonNegativeInt, PositiveInt } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { ConversationSearchBar } from "~/domains/conversation/history/ConversationSearchBar";

import { render } from "../../../render";
import {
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
