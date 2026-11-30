import {
  makeConversationMarkAllReadEnvelope,
  makeConversationMarkReadEnvelope,
} from "@exodus/client-runtime/conversation";
import {
  makeTimelineWindowAroundAnchorRequest,
  makeTimelineWindowAroundTurnItemRequest,
  makeTimelineWindowPageRequest,
} from "@exodus/client-runtime/conversation/timeline";
import { TimelineWindowCursor } from "@exodus/contracts/conversation";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  AnchorId,
  ContextHandoffId,
  ProviderInstanceId,
  ProviderThreadId,
  ReceiptId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { GTProvider } from "gt-react";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../render";
import { ConversationTimelineContent } from "~/domains/conversation/timeline/ConversationTimelineView";
import {
  conversationId,
  createdAt,
  firstBinding,
  readState,
  secondBinding,
  timelineItem,
  timelineWindow,
  turnItemBase,
} from "./timeline.test-fixtures";
import { timelineItemKey, timelineReadAnchor } from "~/domains/conversation/timeline/timelineState";

vi.mock("~/domains/conversation/timeline/timelineQueries", () => ({ useTimelineQueries: vi.fn() }));
vi.mock("~/state/environments", () => ({ usePrimaryEnvironmentId: vi.fn() }));
vi.mock("~/state/exodus", () => ({
  newExodusRequestId: vi.fn(),
  useExodusDispatchCommand: vi.fn(),
  useExodusDomainProjection: vi.fn(),
}));
vi.mock("~/state/entities", () => ({ useAssistantMessageText: () => null, useProjects: vi.fn() }));
vi.mock("~/state/threads", () => ({ environmentThreadDetails: {}, useEnvironmentThread: vi.fn() }));
vi.mock("~/domains/conversation/markdown/blocks/ChatMarkdown", () => ({
  default: ({ text }: { readonly text: string }) => <p>{text}</p>,
}));

function fixture() {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const dispatch = vi.fn<(envelope: CommandEnvelope) => Promise<CommandReceipt>>(
    async (envelope) => {
      const base = {
        requestId: envelope.requestId,
        receiptId: ReceiptId.make("receipt"),
        createdAt,
      };
      if (envelope.command === "conversation.markRead") {
        return {
          ...base,
          command: envelope.command,
          outcome: {
            kind: "success",
            value: { readState: readState({ cursor: envelope.payload.anchor }), advanced: true },
          },
        };
      }
      if (envelope.command !== "conversation.markAllRead") throw new Error("Unexpected command");
      return {
        ...base,
        command: envelope.command,
        outcome: { kind: "success", value: { updatedStates: [], advancedCount: 0 } },
      };
    },
  );
  function timeline(
    props: Omit<
      ComponentProps<typeof ConversationTimelineContent>,
      "conversationId" | "environmentId" | "visible" | "dispatch" | "requestId"
    >,
  ) {
    return (
      <GTProvider locale="en" translations={{ en: {} }}>
        <div style={{ width: 700, maxWidth: "100%", height: 420 }}>
          <ConversationTimelineContent
            {...props}
            conversationId={conversationId}
            environmentId={null}
            visible
            dispatch={dispatch}
            requestId={() => "request"}
          />
        </div>
      </GTProvider>
    );
  }
  return { dispatch, timeline, visibility, [Symbol.dispose]: () => visibility.mockRestore() };
}

it("presents a window failure and retries the same navigation", async () => {
  using view = fixture();
  const { timeline } = view;
  const latest = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(timelineWindow([timelineItem("Recovered reply", 0)]));
  await using screen = await render(
    timeline({
      source: { kind: "native", queries: { latest, windowAround: vi.fn() } },
      readState: null,
    }),
  );
  await expect
    .element(screen.getByRole("alert").getByText("Could not load the conversation."))
    .toBeVisible();
  await screen.getByRole("button", { name: "Retry" }).click();
  await expect.element(screen.getByText("Recovered reply")).toBeVisible();
});

it("jumps to a historic window, pages both edges, and returns to the current tail", async () => {
  using view = fixture();
  const { timeline, dispatch } = view;
  const current = timelineItem("Current reply", 6);
  const historic = timelineItem("Historic target", 3);
  const earlier = timelineItem("Earlier reply", 2);
  const later = timelineItem("Later reply", 4);
  const anchorId = AnchorId.make("chapter");
  const olderCursor = TimelineWindowCursor.make("before");
  const newerCursor = TimelineWindowCursor.make("after");
  const latest = vi.fn(async () => timelineWindow([current]));
  const windowAround = vi
    .fn()
    .mockResolvedValueOnce(
      timelineWindow([historic], { hasOlder: true, hasNewer: true, olderCursor, newerCursor }),
    )
    .mockResolvedValueOnce(timelineWindow([earlier], { hasNewer: true, newerCursor }))
    .mockResolvedValueOnce(timelineWindow([later], { hasOlder: true, olderCursor }));
  await using screen = await render(
    timeline({
      source: { kind: "native", queries: { latest, windowAround } },
      readState: readState({ unreadCount: 1, firstUnreadAnchor: timelineReadAnchor(current) }),
      renderBranchRail: ({ openAnchor }) => (
        <button onClick={() => openAnchor({ anchorId })}>Jump to chapter</button>
      ),
    }),
  );
  await expect.element(screen.getByText("Current reply")).toBeVisible();
  await screen.getByRole("button", { name: "Jump to chapter" }).click();
  await expect.element(screen.getByText("Historic target")).toBeVisible();
  expect(
    screen.container.querySelector("[data-timeline-state]")?.getAttribute("data-timeline-state"),
  ).toBe("history-anchored");
  expect(windowAround.mock.calls[0]?.[0]).toEqual(
    makeTimelineWindowAroundAnchorRequest({ conversationId, anchorId }),
  );
  await screen.getByRole("button", { name: "Load earlier messages" }).click();
  await expect.element(screen.getByText("Earlier reply")).toBeVisible();
  await screen.getByRole("button", { name: "Load later messages" }).click();
  await expect.element(screen.getByText("Later reply")).toBeVisible();
  expect(windowAround.mock.calls[1]?.[0]).toEqual(
    makeTimelineWindowPageRequest({ conversationId, cursor: olderCursor, direction: "older" }),
  );
  expect(windowAround.mock.calls[2]?.[0]).toEqual(
    makeTimelineWindowPageRequest({ conversationId, cursor: newerCursor, direction: "newer" }),
  );
  expect(dispatch).not.toHaveBeenCalled();
  await expect.element(screen.getByText("Unread messages")).toBeVisible();
  const returnButton = screen.getByRole("button", { name: "Return to latest" });
  await returnButton.click();
  await expect.element(screen.getByText("Current reply")).toBeVisible();
  await expect.element(returnButton).not.toBeInTheDocument();
  expect(latest).toHaveBeenCalledTimes(2);
});

it("renders rich content and opens a carried-over reference through the handoff disclosure", async () => {
  using view = fixture();
  const { timeline, dispatch } = view;
  const session = ProviderThreadId.make("previous");
  const earlier = timelineItem("Earlier reply", 0, firstBinding, { providerThreadId: session });
  const handoff = timelineItem("handoff", 1);
  const windowAround = vi.fn(async () => timelineWindow([earlier]));
  const onOpenAnchor = vi.fn();
  await using screen = await render(
    timeline({
      source: {
        kind: "native",
        queries: {
          latest: async () =>
            timelineWindow([
              earlier,
              {
                ...handoff,
                item: {
                  ...turnItemBase("handoff", 1),
                  type: "handoff",
                  contextHandoffId: ContextHandoffId.make("handoff"),
                  fromProviderThreadIds: [session],
                  toProviderThreadId: ProviderThreadId.make("next"),
                  fromProviderInstanceIds: [],
                  toProviderInstanceId: ProviderInstanceId.make("provider"),
                  toModel: "Next model",
                  strategy: "manual_context",
                  summary: "Carried notes.",
                },
              },
            ]),
          windowAround,
        },
      },
      readState: null,
      onOpenAnchor,
      renderRichContentSlot: (row) =>
        row.turnItemId === earlier.turnItemId ? <aside>Rich card</aside> : null,
    }),
  );
  await expect.element(screen.getByText("Rich card")).toBeVisible();
  const trigger = screen.getByRole("button", { name: /What carried over/ });
  await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
  await trigger.click();
  await expect.element(screen.getByText("Carried notes.")).toBeVisible();
  await screen.getByRole("button", { name: /Jump to source: Earlier message/ }).click();
  const target = { bindingId: earlier.bindingId, turnItemId: earlier.turnItemId };
  expect(onOpenAnchor).toHaveBeenCalledExactlyOnceWith(target);
  expect(windowAround).toHaveBeenCalledExactlyOnceWith(
    makeTimelineWindowAroundTurnItemRequest({ conversationId, ...target }),
    expect.any(AbortSignal),
  );
  expect(dispatch).not.toHaveBeenCalled();
});

it("keeps unread visible through a mark-all receipt until the read projection changes", async () => {
  using view = fixture();
  const { timeline, dispatch } = view;
  const current = timelineItem("Current reply", 1);
  const source = {
    kind: "native",
    queries: {
      latest: async () => timelineWindow([current]),
      windowAround: vi.fn(),
    },
  } as const;
  await using screen = await render(
    timeline({
      source,
      readState: readState({ unreadCount: 1, firstUnreadAnchor: timelineReadAnchor(current) }),
    }),
  );
  await expect.element(screen.getByText("Current reply")).toBeVisible();
  await screen.getByRole("button", { name: "Mark all read" }).click();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    makeConversationMarkAllReadEnvelope({
      requestId: "request",
      conversationId,
    }),
  );
  await expect.element(screen.getByText("Unread messages")).toBeVisible();
  await screen.rerender(
    timeline({ source, readState: readState({ cursor: timelineReadAnchor(current) }) }),
  );
  await expect.element(screen.getByText("Unread messages")).not.toBeInTheDocument();
});

it("ignores send while anchored with the latest reply in view and marks it after returning", async () => {
  using view = fixture();
  const earlier = timelineItem("Earlier discussion", 0);
  const latest = timelineItem("Final reply", 1);
  const anchorId = AnchorId.make("chapter");
  const items = [earlier, latest];
  const windowAround = vi.fn(async () => timelineWindow(items, { targetDisplayOrder: 0 }));
  await using screen = await render(
    view.timeline({
      source: {
        kind: "native",
        queries: { latest: async () => timelineWindow(items), windowAround },
      },
      readState: null,
      renderBranchRail: ({ openAnchor }) => (
        <button onClick={() => openAnchor({ anchorId })}>Earlier discussion anchor</button>
      ),
      renderComposer: ({ notifyUserSent }) => (
        <button onClick={notifyUserSent}>Composer sent</button>
      ),
    }),
  );
  await expect.element(screen.getByText("Final reply")).toBeVisible();
  await screen.getByRole("button", { name: "Earlier discussion anchor" }).click();
  const returnButton = screen.getByRole("button", { name: "Return to latest" });
  await expect.element(returnButton).toBeVisible();
  await expect.element(screen.getByText("Final reply")).toBeVisible();
  await act(() => {
    view.visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const sent = screen.getByRole("button", { name: "Composer sent" });
  await sent.click();
  expect(view.dispatch).not.toHaveBeenCalled();
  await returnButton.click();
  await expect.element(returnButton).not.toBeInTheDocument();
  await expect.element(screen.getByText("Final reply")).toBeVisible();
  await sent.click();
  expect(view.dispatch).toHaveBeenCalledExactlyOnceWith(
    makeConversationMarkReadEnvelope({
      requestId: "request",
      conversationId,
      anchor: timelineReadAnchor(latest)!,
    }),
  );
});

it("virtualizes long history and preserves an older segment row when its result arrives", async () => {
  using view = fixture();
  const items = Array.from({ length: 240 }, (_, index) =>
    timelineItem(`Turn ${index}`, index, index < 120 ? firstBinding : secondBinding),
  );
  const first = items[0]!;
  const queries = { latest: async () => timelineWindow(items), windowAround: vi.fn() };
  await using screen = await render(
    view.timeline({
      source: { kind: "native", queries },
      readState: null,
    }),
  );
  await expect.element(screen.getByText("Turn 239", { exact: true })).toBeVisible();
  const viewport = screen.container.querySelector<HTMLElement>(
    '[data-slot="conversation-timeline-list"]',
  )!;
  expect(viewport.querySelectorAll("article").length).toBeLessThan(items.length);
  await act(() => {
    viewport.scrollTop = 0;
  });
  const earlier = screen.getByText("Turn 0", { exact: true });
  await expect.element(earlier).toBeVisible();
  const article = earlier.element().closest("article");
  expect(first.item.type).toBe("assistant_message");
  if (first.item.type !== "assistant_message") throw new Error("Expected assistant fixture");
  const updated = {
    ...first.item,
    text: "Older segment finished",
    updatedAt: DateTime.makeUnsafe("2026-01-01T12:00:00.000Z"),
  };
  await screen.rerender(
    view.timeline({
      source: { kind: "native", queries, liveItems: new Map([[timelineItemKey(first), updated]]) },
      readState: null,
    }),
  );
  const result = screen.getByText("Older segment finished");
  await expect.element(result).toBeVisible();
  expect(result.element().closest("article")).toBe(article);
  expect(viewport.scrollTop).toBe(0);
  await expect.element(screen.getByRole("button", { name: "Return to latest" })).toBeVisible();
  expect(view.dispatch).not.toHaveBeenCalled();
});

it("gates valid-empty strictly on current snapshot settlement across liveItems refresh and retry", async () => {
  using view = fixture();
  let resolveRefresh!: (value: ReturnType<typeof timelineWindow>) => void;
  let rejectRefresh!: (reason?: unknown) => void;
  let resolveRetry!: (value: ReturnType<typeof timelineWindow>) => void;

  const latest = vi
    .fn()
    .mockResolvedValueOnce(timelineWindow([]))
    .mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          resolveRefresh = resolve;
          rejectRefresh = reject;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRetry = resolve;
        }),
    );

  const queries = { latest, windowAround: vi.fn() };
  const initialLiveItems = new Map();
  await using screen = await render(
    view.timeline({
      source: { kind: "native", queries, liveItems: initialLiveItems },
      readState: null,
    }),
  );

  // Initial empty snapshot settles to valid-empty.
  await expect.element(screen.getByText("No messages yet.")).toBeVisible();
  expect(
    screen.container
      .querySelector("[data-timeline-source-status]")
      ?.getAttribute("data-timeline-source-status"),
  ).toBe("valid-empty");

  // Updating liveItems invalidates the previous empty snapshot and transitions to loading.
  const incoming = timelineItem("Incoming reply", 0);
  const updatedLiveItems = new Map([[timelineItemKey(incoming), incoming.item]]);
  await screen.rerender(
    view.timeline({
      source: { kind: "native", queries, liveItems: updatedLiveItems },
      readState: null,
    }),
  );
  await expect.element(screen.getByText("Loading conversation…")).toBeVisible();
  expect(
    screen.container
      .querySelector("[data-timeline-source-status]")
      ?.getAttribute("data-timeline-source-status"),
  ).toBe("loading");

  // Wait for the debounced refresh request to fire, then fail it.
  await vi.waitFor(() => {
    expect(latest).toHaveBeenCalledTimes(2);
  });
  await act(() => {
    rejectRefresh(new Error("refresh failed"));
  });
  await expect
    .element(screen.getByRole("alert").getByText("Could not load the conversation."))
    .toBeVisible();
  expect(
    screen.container
      .querySelector("[data-timeline-source-status]")
      ?.getAttribute("data-timeline-source-status"),
  ).toBe("error");

  // Clicking Retry enters loading (never valid-empty) until the replacement read settles.
  await screen.getByRole("button", { name: "Retry" }).click();
  await expect.element(screen.getByText("Loading conversation…")).toBeVisible();
  expect(
    screen.container
      .querySelector("[data-timeline-source-status]")
      ?.getAttribute("data-timeline-source-status"),
  ).toBe("loading");
  expect(screen.container.textContent).not.toContain("No messages yet.");

  await act(() => {
    resolveRetry(timelineWindow([incoming]));
  });
  await expect.element(screen.getByText("Incoming reply")).toBeVisible();
  expect(
    screen.container
      .querySelector("[data-timeline-source-status]")
      ?.getAttribute("data-timeline-source-status"),
  ).toBe("ready");
  void resolveRefresh;
});
