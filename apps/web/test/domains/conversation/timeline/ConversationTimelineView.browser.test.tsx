import {
  makeConversationMarkAllReadEnvelope,
  makeConversationMarkReadEnvelope,
  makeSegmentRestoreEnvelope,
} from "@exodus/client-runtime/conversation";
import {
  makeTimelineWindowAroundAnchorRequest,
  makeTimelineWindowAroundTurnItemRequest,
  makeTimelineWindowPageRequest,
} from "@exodus/client-runtime/conversation/timeline";
import {
  RoomMessage,
  TimelineWindowCursor,
  type TimelineWindowItem,
} from "@exodus/contracts/conversation";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  AnchorId,
  BotId,
  ContextHandoffId,
  EntityVersion,
  EnvironmentId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  ReceiptId,
  RequestId,
  Revision,
  RoomId,
  RuntimeRequestId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { GTProvider } from "gt-react";
import type { ComponentProps, CSSProperties } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/space/space.css";
import "~/domains/interaction/composer/composer.css";

import { act, render } from "../../../render";
import { persistClientSettingsPatch } from "~/environments/settings/clientSettings";
import {
  adaId,
  linId,
  makeRoomMessage,
  makeRun,
  message as invitation,
} from "../room/delivery/roomDeliveryFixtures";
import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposerView";
import {
  createInteractionTargetStore,
  defaultInteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { getComposerSendScope } from "@exodus/client-runtime/conversation/composer";
import { MAIN_TARGET, makeMemoryStorage } from "../../interaction/composer/composer.test-fixtures";
import { ConversationBranchHistory } from "~/domains/conversation/history/ConversationBranchHistory";
import { ConversationSearchBar } from "~/domains/conversation/history/ConversationSearchBar";
import { conversationSearchOpenAnchor } from "~/domains/conversation/history/conversationSearchLogic";
import { ConversationTimelineContent } from "~/domains/conversation/timeline/ConversationTimelineView";
import { clearRetainedTimelineWindows } from "~/domains/conversation/timeline/useTimelineWindow";
import { retainedScrollViewport } from "~/ui/dom/retainedScrollViewport";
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
import {
  roomReadAnchor,
  roomTimelineMessageKey,
  timelineItemKey,
  timelineReadAnchor,
} from "~/domains/conversation/timeline/timelineState";

vi.mock("~/domains/conversation/timeline/timelineQueries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/domains/conversation/timeline/timelineQueries")>()),
  useTimelineQueries: vi.fn(),
}));
vi.mock("~/environments/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: vi.fn(),
}));
vi.mock("~/environments/exodus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/exodus")>()),
  newExodusRequestId: vi.fn(),
  useExodusDispatchCommand: vi.fn(),
  useExodusDomainProjection: () => ({
    status: "ready" as const,
    state: emptyDomainProjectionState,
    error: null,
  }),
}));
vi.mock("~/environments/entities", () => ({
  useAssistantMessageText: () => null,
  useProjects: vi.fn(),
}));
vi.mock("~/environments/threads", () => ({
  environmentThreadDetails: {},
  useEnvironmentThread: vi.fn(),
}));
vi.mock("~/domains/conversation/markdown/blocks/ChatMarkdown", () => ({
  default: ({ text }: { readonly text: string }) => <p>{text}</p>,
}));

function fixture() {
  clearRetainedTimelineWindows();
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
    width = 700,
    visible = true,
  ) {
    return (
      <GTProvider locale="en" translations={{ en: {} }}>
        <div style={{ width, maxWidth: "100%", height: 420 }}>
          <ConversationTimelineContent
            {...props}
            conversationId={conversationId}
            environmentId={null}
            visible={visible}
            dispatch={dispatch}
            requestId={() => "request"}
          />
        </div>
      </GTProvider>
    );
  }
  return {
    dispatch,
    timeline,
    visibility,
    [Symbol.dispose]() {
      visibility.mockRestore();
      clearRetainedTimelineWindows();
    },
  };
}

it("updates an existing virtualized request when its authoritative status changes independently of the timeline", async () => {
  using view = fixture();
  const requestId = RuntimeRequestId.make("live-receipt");
  const approval: TimelineWindowItem = {
    ...timelineItem("live-receipt", 2),
    messageId: null,
    item: {
      ...turnItemBase("live-receipt", 2, undefined, { status: "waiting" }),
      type: "approval_request",
      requestId,
      requestKind: "command",
      title: "Run checks?",
      prompt: "pnpm test",
      options: [
        { decision: "decline", label: "Deny" },
        { decision: "accept", label: "Allow once" },
      ],
    },
  };
  const window = timelineWindow([timelineItem("before-receipt", 1), approval]);
  const queries = { latest: async () => window, windowAround: vi.fn() };
  const respond = vi.fn();
  const layout = (status: "pending" | "resolved") =>
    view.timeline({
      readState: null,
      source: {
        kind: "native",
        queries,
        isMainConversation: true,
        runtimeRequestStatusById: new Map([[requestId, status]]),
      },
      onRespondApproval: respond,
    });
  await using screen = await render(layout("pending"));
  const card = () =>
    screen.container.querySelector<HTMLElement>(
      '[data-timeline-runtime-request-id="live-receipt"]',
    )!;
  await expect.poll(() => card()?.dataset.requestStatus).toBe("pending");
  const original = card();
  await screen.rerender(layout("resolved"));
  await expect.poll(() => card()?.dataset.requestStatus).toBe("resolved");
  expect(card()).toBe(original);
  expect(card().querySelector('[data-slot="timeline-runtime-request-actions"]')).toBeNull();
  expect(respond).not.toHaveBeenCalled();
});

it("keeps an empty sibling signature off the page until the reply is opened", async () => {
  using view = fixture();
  function reply(seq: number, botId: typeof adaId, bodyText: string) {
    const run = makeRun(botId);
    return makeRoomMessage(seq, {
      author: { kind: "bot", botId },
      nativeSource: { threadId: run.threadId, runId: run.id, messageId: null },
      replyToMessageId: invitation.messageId,
      publicationStatus: bodyText ? "committed" : "publishing",
      bodyText,
    });
  }
  const rows = [invitation, reply(2, adaId, "First reply")];
  const scene = (messages: readonly RoomMessage[]) =>
    view.timeline({
      readState: null,
      source: {
        kind: "room",
        roomId: invitation.roomId,
        messages,
        resolveBotName: (id) => (id === adaId ? "Ada" : "Lin"),
      },
      renderComposer: () => <textarea />,
    });
  await using screen = await render(scene(rows));
  await expect.element(screen.getByText("First reply")).toBeVisible();
  await screen.rerender(scene([...rows, reply(3, linId, "")]));
  const signatures = () =>
    screen.container.querySelectorAll('[data-slot="conversation-timeline-author"]');
  expect(signatures()).toHaveLength(1);
  await screen.rerender(scene([...rows, reply(3, linId, "Second reply")]));
  expect(signatures()).toHaveLength(1);
  await screen.getByRole("button", { name: /Read Lin/ }).click();
  await expect.element(screen.getByText("Second reply")).toBeVisible();
  expect(signatures()).toHaveLength(2);
});

it("shows a Room's accepted receipt until its actual timeline row and never exposes it as a read anchor", async () => {
  using view = fixture();
  const store = defaultInteractionTargetStore;
  const prior = store.getSession();
  store.setSession({
    environmentId: EnvironmentId.make("room-handoff-fixture"),
    localSubjectId: "test",
    canSend: true,
  });
  const scope = getComposerSendScope(null, conversationId);
  const receipt = makeRoomMessage(2, { bodyText: "Room receipt" });
  const requestId = RequestId.make("room-handoff-view");
  const scene = (messages: readonly RoomMessage[], isAnchored = false) =>
    view.timeline({
      readState: null,
      source: {
        kind: "room",
        roomId: invitation.roomId,
        messages,
        isAnchored,
        resolveBotName: () => "Ada",
      },
      renderComposer: () => <textarea />,
    });
  try {
    await using screen = await render(scene([invitation]));
    await act(() =>
      store.setComposerSendState(
        scope,
        { phase: "accepted_running", requestId },
        {
          requestId,
          messageId: receipt.messageId,
          text: receipt.bodyText,
          attachments: [],
          roomId: receipt.roomId,
        },
      ),
    );
    await expect.element(screen.getByText("Room receipt")).toBeVisible();
    const transient = screen.container.querySelector<HTMLElement>("[data-accepted-send]")!;
    expect(transient).not.toBeNull();
    expect(transient.closest("[data-room-row-key]")).toBeNull();
    expect(transient.closest("[data-timeline-latest]")).toBeNull();
    await screen.rerender(scene([invitation], true));
    expect(screen.container.querySelector("[data-accepted-send]")).toBeNull();
    await screen.rerender(scene([invitation]));
    await expect.element(screen.getByText("Room receipt")).toBeVisible();
    await screen.rerender(scene([invitation, receipt]));
    expect(screen.container.querySelector("[data-accepted-send]")).toBeNull();
    await expect.element(screen.getByText("Room receipt")).toBeVisible();
    expect(
      Array.from(screen.container.querySelectorAll("[data-room-row-key]")).some(
        (element) =>
          element.getAttribute("data-room-row-key") ===
          roomTimelineMessageKey(receipt.roomId, receipt.seq),
      ),
    ).toBe(true);
    expect(view.dispatch).not.toHaveBeenCalled();
  } finally {
    store.reconcileAcceptedHandoffs(scope, new Set([receipt.messageId]));
    store.setSession(prior ?? "unknown");
  }
});

it("places the live thinking marker immediately after the user's row, then replaces it with the reply", async () => {
  using view = fixture();
  const user = timelineItem("A question", 1, firstBinding, { type: "user_message" });
  const reply = timelineItem("The first reply", 2);
  const queries = {
    latest: vi
      .fn()
      .mockResolvedValueOnce(timelineWindow([user]))
      .mockResolvedValue(timelineWindow([user, reply])),
    windowAround: vi.fn(),
  };
  const scene = (thinking: boolean, visible = true) =>
    view.timeline(
      {
        source: {
          kind: "native",
          queries,
          thinking,
          liveItems: thinking ? new Map() : new Map([[timelineItemKey(reply), reply.item]]),
        },
        readState: null,
      },
      700,
      visible,
    );
  await using screen = await render(scene(true));
  await expect.element(screen.getByText("Thinking…")).toBeVisible();
  expect(screen.container.querySelectorAll('[data-slot="timeline-thinking"]')).toHaveLength(1);
  const initial = screen.container
    .querySelector('[data-slot="timeline-thinking"]')!
    .getBoundingClientRect();
  const userBox = screen.getByText("A question").element().getBoundingClientRect();
  expect(initial.top).toBeGreaterThanOrEqual(userBox.bottom);
  await screen.rerender(scene(false));
  await expect.element(screen.getByText("The first reply")).toBeVisible();
  expect(screen.container.querySelector('[data-slot="timeline-thinking"]')).toBeNull();
  const answer = screen.getByText("The first reply").element().getBoundingClientRect();
  expect(Math.abs(answer.x - initial.x)).toBeLessThanOrEqual(20);
  expect(Math.abs(answer.y - initial.y)).toBeLessThanOrEqual(40);
});

it("does not present the stop reason as a receipt before the provider confirms", async () => {
  using view = fixture();
  const request = {
    ...timelineItem("stop", 1),
    messageId: null,
    textPreview: "Stopped by user",
    item: {
      ...turnItemBase("stop", 1),
      type: "run_interrupt_request" as const,
      message: "Stopped by user",
    },
  };
  await using screen = await render(
    view.timeline({
      source: {
        kind: "native",
        queries: { latest: async () => timelineWindow([request]), windowAround: vi.fn() },
      },
      readState: null,
    }),
  );
  await expect.element(screen.getByText("Stop requested")).toBeVisible();
  await expect.element(screen.getByText("Stopped by user", { exact: true })).not.toBeVisible();
});

it.each([
  { width: 460, docked: false },
  { width: 850, docked: true },
  { width: 1200, docked: true },
  { width: 1200, docked: false },
])(
  "keeps the reading lane and input aligned at $width px (docked: $docked)",
  async ({ width, docked }) => {
    using view = fixture();
    const rows = Array.from({ length: 40 }, (_, index) => timelineItem(`Lane row ${index}`, index));
    await using screen = await render(
      <div data-exodus-shell="">
        <div
          data-ex-activity-column=""
          data-right-dock={docked ? "open" : undefined}
          style={{ "--ex-right-dock-reserve": "328px", width } as CSSProperties}
        >
          {view.timeline(
            {
              source: {
                kind: "native",
                queries: { latest: async () => timelineWindow(rows), windowAround: vi.fn() },
              },
              readState: null,
              renderBranchRail: () => <aside style={{ width: 28 }} aria-label="Timeline rail" />,
              renderComposer: () => (
                <div data-slot="composer-shell">
                  <div data-slot="exodus-composer">
                    <div data-slot="composer-surface">
                      <textarea aria-label="Draft" />
                    </div>
                  </div>
                </div>
              ),
            },
            width,
          )}
        </div>
      </div>,
    );
    await expect.element(screen.getByText("Lane row 39", { exact: true })).toBeVisible();

    const viewport = screen.container.querySelector<HTMLElement>(
      '[data-slot="conversation-timeline-list"]',
    )!;
    const composer = screen.container.querySelector<HTMLElement>('[data-slot="composer-surface"]')!;
    const row = screen
      .getByText("Lane row 39", { exact: true })
      .element()
      .closest('[data-slot="conversation-timeline-row"]')!;
    const rail = screen.getByRole("complementary", { name: "Timeline rail" }).element();
    await vi.waitFor(() => {
      const listBox = viewport.getBoundingClientRect();
      const rowBox = row.getBoundingClientRect();
      const inputBox = composer.getBoundingClientRect();
      expect(Math.abs(rowBox.left - inputBox.left)).toBeLessThan(1);
      expect(Math.abs(rowBox.right - inputBox.right)).toBeLessThan(1);
      expect(inputBox.left - listBox.left).toBeGreaterThanOrEqual(12);
      expect(listBox.right - inputBox.right).toBeGreaterThanOrEqual(12);
      expect(inputBox.right).toBeLessThan(rail.getBoundingClientRect().left);
    });
    expect(getComputedStyle(viewport).scrollbarWidth).toBe("none");
    const stage = viewport.closest('[data-slot="conversation-timeline-stage"]')!;
    await vi.waitFor(() => expect(stage.getAttribute("data-composer-backdrop")).toBe("paper"));

    const before = viewport.scrollTop;
    expect(before).toBeGreaterThan(0);
    viewport.focus();
    await userEvent.keyboard("{Home}");
    await vi.waitFor(() => expect(viewport.scrollTop).toBeLessThan(before));
    expect(document.activeElement).toBe(viewport);
    expect(getComputedStyle(viewport).outlineStyle).toBe("none");
    await vi.waitFor(() => expect(stage.hasAttribute("data-composer-backdrop")).toBe(false));

    const input = screen.getByRole("textbox", { name: "Draft" });
    await input.fill("A draft stays editable");
    await expect.element(input).toHaveValue("A draft stays editable");
    const readingWidth = composer.getBoundingClientRect().width;
    const persist = async () => {};
    try {
      for (const chatWidth of ["wide", "full", "comfortable"] as const) {
        await act(async () => {
          await persistClientSettingsPatch({ chatWidth }, persist);
        });
        await vi.waitFor(() => {
          const box = composer.getBoundingClientRect();
          const lane = viewport
            .querySelector('[data-slot="conversation-timeline-row"]')!
            .getBoundingClientRect();
          expect(Math.abs(box.left - lane.left)).toBeLessThan(1);
          expect(Math.abs(box.right - lane.right)).toBeLessThan(1);
          if (width === 460 || chatWidth === "comfortable") expect(box.width).toBe(readingWidth);
          if (width === 1200 && !docked) {
            expect(readingWidth).toBe(740);
            if (chatWidth === "wide") expect(box.width).toBe(960);
            if (chatWidth === "full") expect(box.width).toBeGreaterThan(960);
          }
        });
        await expect.element(input).toHaveValue("A draft stays editable");
      }
    } finally {
      await act(async () => {
        await persistClientSettingsPatch({ chatWidth: "comfortable" }, persist);
      });
    }
  },
);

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

it("prefetches on upward scrolling without moving the reader, and falls back to manual retry", async () => {
  using view = fixture();
  const batch = (from: number) =>
    Array.from({ length: 40 }, (_, i) => timelineItem(`Page row ${from + i}`, from + i));
  const cursor = TimelineWindowCursor.make("older-first");
  const nextCursor = TimelineWindowCursor.make("older-second");
  const first = timelineWindow(batch(80), { hasOlder: true, olderCursor: cursor });
  const older = timelineWindow(batch(40), { hasOlder: true, olderCursor: nextCursor });
  const firstPage = Promise.withResolvers<typeof older>();
  const windowAround = vi
    .fn()
    .mockReturnValueOnce(firstPage.promise)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(timelineWindow(batch(0)));
  await using screen = await render(
    view.timeline({
      source: { kind: "native", queries: { latest: async () => first, windowAround } },
      readState: null,
    }),
  );
  await expect.element(screen.getByText("Page row 119", { exact: true })).toBeVisible();
  expect(windowAround).not.toHaveBeenCalled();
  const viewport = screen.container.querySelector<HTMLElement>(
    '[data-slot="conversation-timeline-list"]',
  )!;
  await act(() => {
    viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -500 }));
    viewport.scrollTop = 90;
  });
  await vi.waitFor(() => expect(windowAround).toHaveBeenCalledTimes(1));
  expect(windowAround.mock.calls[0]?.[0]).toEqual(
    makeTimelineWindowPageRequest({ conversationId, cursor, direction: "older" }),
  );
  const rowInView = () => {
    const clip = viewport.getBoundingClientRect();
    return [...viewport.querySelectorAll("article")].find((row) => {
      const box = row.getBoundingClientRect();
      return box.top >= clip.top && box.bottom <= clip.bottom;
    });
  };
  const anchor = rowInView();
  expect(anchor).toBeDefined();
  const initialY = anchor!.getBoundingClientRect().top;
  await act(() => firstPage.resolve(older));
  await vi.waitFor(() => {
    expect(viewport.scrollTop).toBeGreaterThan(90);
    expect(anchor!.isConnected).toBe(true);
    expect(Math.abs(anchor!.getBoundingClientRect().top - initialY)).toBeLessThan(5);
  });
  expect(windowAround).toHaveBeenCalledTimes(1);
  await act(() => {
    viewport.dispatchEvent(new KeyboardEvent("keydown", { key: "Home" }));
    viewport.scrollTop = 70;
  });
  await expect.element(screen.getByText("Could not load earlier activity.")).toBeVisible();
  await act(() => {
    viewport.scrollTop = 0;
  });
  expect(windowAround).toHaveBeenCalledTimes(2);
  await screen.getByRole("button", { name: "Retry" }).click();
  await vi.waitFor(() => expect(windowAround).toHaveBeenCalledTimes(3));
  expect(windowAround.mock.calls[2]?.[0]).toEqual(
    makeTimelineWindowPageRequest({ conversationId, cursor: nextCursor, direction: "older" }),
  );
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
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
  const trigger = screen.getByRole("button", { name: /Carried-over context/ });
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

it("keeps one unread divider in the right place as the first unread row changes", async () => {
  using view = fixture();
  const earlier = timelineItem("Already read row", 1);
  const unread = timelineItem("First unread row", 2);
  const later = timelineItem("Still unread row", 3);
  const outside = timelineItem("Unread elsewhere", 4);
  const source = {
    kind: "native",
    queries: {
      latest: async () => timelineWindow([earlier, unread, later]),
      windowAround: vi.fn(),
    },
  } as const;
  const timeline = (firstUnread: typeof unread, unreadCount = 2) =>
    view.timeline({
      source,
      readState: readState({ unreadCount, firstUnreadAnchor: timelineReadAnchor(firstUnread) }),
    });

  await using screen = await render(timeline(unread));
  const list = screen.getByLabelText("Conversation timeline", { exact: true });
  const inline = list.getByText("Unread messages", { exact: true });
  const divider = screen.getByText("Unread messages", { exact: true });
  await expect.element(inline).toBeVisible();
  const follows = (first: Element, second: Element) =>
    Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
  expect(follows(list.getByText("Already read row").element(), inline.element())).toBe(true);
  expect(follows(inline.element(), list.getByText("First unread row").element())).toBe(true);
  expect(divider.elements()).toHaveLength(1);

  await screen.rerender(timeline(outside));
  await expect.element(inline).not.toBeInTheDocument();
  await expect.element(divider).toBeVisible();
  expect(list.getByText("Still unread row").elements()).toHaveLength(1);

  await screen.rerender(timeline(later));
  await expect.element(inline).toBeVisible();
  expect(follows(list.getByText("First unread row").element(), inline.element())).toBe(true);
  expect(follows(inline.element(), list.getByText("Still unread row").element())).toBe(true);
  expect(divider.elements()).toHaveLength(1);

  await screen.rerender(timeline(later, 0));
  await expect.element(divider).not.toBeInTheDocument();
  expect(view.dispatch).not.toHaveBeenCalled();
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

it.each(["live", "cold"])("shows a Main resume once on %s read", async (mode) => {
  using view = fixture();
  const text = "Continue the website redesign";
  const original = timelineItem("original", 1, firstBinding, { type: "user_message", text });
  const target = timelineItem("dispatch", 2, secondBinding, { type: "user_message", text });
  const dispatch = { ...target, contextTransferFrom: firstBinding };
  let items = mode === "live" ? [original] : [original, dispatch];
  const queries = { latest: async () => timelineWindow(items), windowAround: vi.fn() };
  const source = { kind: "native" as const, isMainConversation: true, queries };
  await using screen = await render(
    view.timeline({ source: { ...source, liveItems: new Map() }, readState: null }),
  );
  await expect.element(screen.getByText(text)).toBeVisible();
  if (mode === "live") {
    items = [original, dispatch];
    const liveItems = new Map([[timelineItemKey(dispatch), dispatch.item]]);
    await screen.rerender(view.timeline({ source: { ...source, liveItems }, readState: null }));
  }
  await expect.element(screen.getByText("Resumed matter")).toBeVisible();
  expect(screen.container.querySelectorAll('article[data-author="user"]')).toHaveLength(1);
  await expect.element(screen.getByText(text)).toBeVisible();
  expect(screen.container.querySelectorAll('[data-slot="handoff-line"]')).toHaveLength(1);
  await expect.element(screen.getByRole("button", { name: "Switch back" })).not.toBeInTheDocument();
  expect(view.dispatch).not.toHaveBeenCalled();
});

const stoppedNotice = "No automatic handoff. Switching segments won’t resend this message.";

function stoppedMessage() {
  const original = timelineItem("Original request", 1, firstBinding, { type: "user_message" });
  if (original.item.type !== "user_message") throw new Error("Expected a user message");
  return {
    ...original,
    item: {
      ...original.item,
      updatedAt: DateTime.makeUnsafe("2026-01-01T12:00:00.000Z"),
      contextTransferStoppedTo: secondBinding,
    },
  };
}

it("adds a live stop notice to the original Main message without sending or switching", async () => {
  using view = fixture();
  const original = timelineItem("Original request", 1, firstBinding, { type: "user_message" });
  const stopped = stoppedMessage();
  const queries = { latest: async () => timelineWindow([original]), windowAround: vi.fn() };
  const source = { kind: "native" as const, queries, isMainConversation: true };
  await using screen = await render(
    view.timeline({ source: { ...source, liveItems: new Map() }, readState: null }),
  );
  await expect.element(screen.getByText("Original request")).toBeVisible();
  await expect.element(screen.getByText(stoppedNotice)).not.toBeInTheDocument();
  const liveItems = new Map([[timelineItemKey(original), stopped.item]]);
  await screen.rerender(view.timeline({ source: { ...source, liveItems }, readState: null }));
  await expect.element(screen.getByText(stoppedNotice)).toBeVisible();
  await expect.element(screen.getByText("Original request")).toBeVisible();
  expect(screen.container.querySelectorAll('article[data-author="user"]')).toHaveLength(1);
  const action = screen.getByRole("button", { name: "Switch to target segment" });
  await expect.element(action).not.toBeInTheDocument();
  await screen.rerender(
    view.timeline({
      source: {
        ...source,
        liveItems,
        isMainConversation: false,
        writableMain: { botId: adaId, bindingId: firstBinding, version: EntityVersion.make(7) },
      },
      readState: null,
    }),
  );
  await expect.element(screen.getByText(stoppedNotice)).not.toBeInTheDocument();
  await expect.element(action).not.toBeInTheDocument();
  expect(view.dispatch).not.toHaveBeenCalled();
});

it.each([
  { stopped: false, result: "switched" },
  { stopped: false, result: "version_conflict" },
  { stopped: false, result: "permission_denied" },
  { stopped: true, result: "switched" },
  { stopped: true, result: "version_conflict" },
  { stopped: true, result: "permission_denied" },
] as const)(
  "restores only the recorded segment with the current pointer (stopped=$stopped, $result)",
  async ({ stopped, result }) => {
    using view = fixture();
    const current = stopped ? firstBinding : secondBinding;
    const destination = stopped ? secondBinding : firstBinding;
    const transfer = stopped
      ? stoppedMessage()
      : {
          ...timelineItem("dispatch", 2, secondBinding, { type: "user_message" }),
          contextTransferFrom: firstBinding,
        };
    const source = {
      kind: "native" as const,
      isMainConversation: true,
      queries: { latest: async () => timelineWindow([transfer]), windowAround: vi.fn() },
    };
    const main = { botId: adaId, bindingId: current, version: EntityVersion.make(7) };
    const timeline = (bindingId: typeof firstBinding) =>
      view.timeline({
        source: { ...source, writableMain: { ...main, bindingId } },
        readState: null,
      });
    await using screen = await render(timeline(destination));
    await expect
      .element(screen.getByText(stopped ? stoppedNotice : "Resumed matter"))
      .toBeVisible();
    const action = screen.getByRole("button", {
      name: stopped ? "Switch to target segment" : "Switch back",
    });
    await expect.element(action).not.toBeInTheDocument();
    await screen.rerender(timeline(current));
    const envelope = makeSegmentRestoreEnvelope({
      requestId: "request",
      botId: main.botId,
      bindingId: destination,
      expectedVersion: main.version,
    });
    const receipt = {
      command: envelope.command,
      requestId: envelope.requestId,
      receiptId: ReceiptId.make("restore"),
      createdAt,
    };
    if (result === "switched") {
      const restored = timelineItem("restored", 1, destination);
      view.dispatch.mockResolvedValueOnce({
        ...receipt,
        outcome: {
          kind: "success",
          value: {
            kind: "switched",
            botId: main.botId,
            conversationId,
            binding: {
              botId: main.botId,
              conversationId,
              bindingId: destination,
              generation: restored.bindingGeneration,
              threadId: restored.threadId,
              projectId: null,
              status: "valid",
              invalidationReason: null,
              version: EntityVersion.make(8),
            },
            previousBindingId: current,
            action: "restored",
            handoffPrepared: false,
            handoffId: null,
          },
        },
      });
      await action.click();
      await expect.element(action).not.toBeInTheDocument();
      await screen.rerender(timeline(destination));
      await expect.element(action).not.toBeInTheDocument();
      await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
      expect(view.dispatch).toHaveBeenCalledExactlyOnceWith(envelope);
      return;
    }
    view.dispatch.mockResolvedValueOnce({
      ...receipt,
      outcome: {
        kind: "error",
        error:
          result === "version_conflict"
            ? { _tag: result, expectedVersion: 7, actualVersion: 8 }
            : { _tag: result },
      },
    });
    await action.click();
    const alert = screen.getByRole("alert");
    await expect.element(alert).toBeVisible();
    const message =
      result === "version_conflict"
        ? "Conversation segment changed elsewhere. Refresh and try again."
        : "Cannot switch segments. Check the work location lock and project access.";
    await expect.element(alert.getByText(message, { exact: true })).toBeVisible();
    if (result === "version_conflict") await expect.element(action).not.toBeInTheDocument();
    await screen.rerender(timeline(destination));
    await expect.element(alert).not.toBeInTheDocument();
    await expect.element(action).not.toBeInTheDocument();
    expect(view.dispatch).toHaveBeenCalledExactlyOnceWith(envelope);
  },
);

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
  // A native Home gesture releases LegendList's initial tail placement owner.
  // A raw offset write during bootstrap is not a reader action.
  viewport.focus();
  await userEvent.keyboard("{Home}");
  await expect.poll(() => viewport.scrollTop).toBe(0);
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

it("auto-advances multi-question UserInput on single-select, supports manual back/forward review, and folds in place on resolution", async () => {
  using view = fixture();
  let resolveSubmit!: (ok: boolean) => void;
  const onRespondRuntimeRequest = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        resolveSubmit = resolve;
      }),
  );

  const multiQuestion = {
    ...timelineItem("multi-q", 0),
    item: {
      ...turnItemBase("multi-q", 0),
      type: "user_input_request" as const,
      status: "waiting" as const,
      requestId: RuntimeRequestId.make("req-multi-q"),
      title: "Deployment target",
      questions: [
        {
          id: "q-env",
          header: "Environment",
          question: "Which environment should run?",
          options: [
            { label: "Staging", description: "Pre-production", value: "staging" },
            { label: "Production", description: "Live cluster", value: "prod" },
          ],
          multiSelect: false,
          allowCustomAnswer: false,
        },
        {
          id: "q-region",
          header: "Region",
          question: "Which region should host it?",
          options: [{ label: "Tokyo", description: "ap-northeast-1", value: "apne1" }],
          multiSelect: false,
          allowCustomAnswer: false,
        },
      ],
    },
  };

  let currentRow: TimelineWindowItem = multiQuestion;
  const queries = {
    latest: async () => timelineWindow([currentRow]),
    windowAround: vi.fn(),
  };
  await using screen = await render(
    view.timeline({
      source: { kind: "native", queries },
      readState: null,
      onRespondRuntimeRequest,
    }),
  );

  await expect.element(screen.getByText("1 / 2")).toBeVisible();
  await expect.element(screen.getByText("Which environment should run?")).toBeVisible();

  // Picking a single-select option on Q1 auto-advances to Q2 (2 / 2).
  await screen.getByText("Staging").click();
  await expect.element(screen.getByText("2 / 2")).toBeVisible();
  await expect.element(screen.getByText("Which region should host it?")).toBeVisible();

  // Manual ← / → navigation preserves selections before submitting.
  await screen.getByRole("button", { name: "Previous question" }).click();
  await expect.element(screen.getByText("1 / 2")).toBeVisible();
  await expect.element(screen.getByText("Which environment should run?")).toBeVisible();
  await screen.getByRole("button", { name: "Next question" }).click();
  await expect.element(screen.getByText("2 / 2")).toBeVisible();

  await screen.getByText("Tokyo").click();
  await screen.getByRole("button", { name: "Send answer" }).click();

  expect(onRespondRuntimeRequest).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      requestId: RuntimeRequestId.make("req-multi-q"),
      payload: { answers: { "q-env": "staging", "q-region": "apne1" } },
    }),
  );
  // Submitting state stays inside the button with zero height-jumping confirmation text.
  expect(screen.container.textContent).not.toContain("Waiting for server confirmation");

  await act(() => {
    resolveSubmit(true);
  });

  const answeredItem = {
    ...multiQuestion.item,
    status: "completed" as const,
    updatedAt: DateTime.makeUnsafe("2026-01-01T12:00:00.000Z"),
    questionAnswer: {
      requestId: RuntimeRequestId.make("req-multi-q"),
      answers: { "q-env": "staging", "q-region": "apne1" },
      attachmentsByQuestionId: {},
    },
  };
  currentRow = { ...multiQuestion, runtimeRequestStatus: "resolved" as const, item: answeredItem };
  await screen.rerender(
    view.timeline({
      source: {
        kind: "native",
        queries,
        liveItems: new Map([[timelineItemKey(multiQuestion), answeredItem]]),
      },
      readState: null,
      onRespondRuntimeRequest,
    }),
  );

  await expect.element(screen.getByText("Answered")).toBeVisible();
  expect(screen.container.querySelector('[data-slot="timeline-request-receipt"]')).not.toBeNull();
});

it("scrolls Room search jumps smoothly by default and switches to instant positioning under prefers-reduced-motion", async () => {
  using view = fixture();
  const roomId = RoomId.make("room-motion");
  const botId = BotId.make("bot-lin");
  const messages: readonly RoomMessage[] = Array.from({ length: 48 }, (_, index) => {
    const seq = index + 1;
    return {
      messageId: RoomMessage.fields.messageId.make(`room-msg-${seq}`),
      roomId,
      seq: PositiveInt.make(seq),
      author: { kind: "bot", botId },
      sourceId: SourceId.make(`room-source:${seq}`),
      revision: Revision.make(1),
      publicationStatus: "committed",
      replyToMessageId: null,
      mentions: [],
      bodyText: `Room message ${seq}`,
      nativeSource: null,
      createdAt,
      updatedAt: createdAt,
    };
  });

  let reducedMotion = false;
  const originalMatchMedia = window.matchMedia.bind(window);
  const matchMediaSpy = vi.spyOn(window, "matchMedia").mockImplementation((query: string) => {
    const base = originalMatchMedia(query);
    if (query !== "(prefers-reduced-motion: reduce)") return base;
    return {
      matches: reducedMotion,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    } as MediaQueryList;
  });
  const scrollIntoViewSpy = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  const scrollToSpy = vi.spyOn(Element.prototype, "scrollTo");

  try {
    const nearTailKey = roomTimelineMessageKey(roomId, 47);
    const earlyMountedKey = roomTimelineMessageKey(roomId, 2);
    const earliestOffscreenKey = roomTimelineMessageKey(roomId, 1);

    const roomTimeline = (visible: boolean, rows = messages) =>
      view.timeline(
        {
          source: { kind: "room", roomId, messages: rows, resolveBotName: () => "Lin" },
          readState: null,
          renderHeader: ({ openAnchor }) => (
            <div>
              <button type="button" onClick={() => openAnchor({ roomMessageKey: nearTailKey })}>
                Jump near tail
              </button>
              <button
                type="button"
                onClick={() => openAnchor({ roomMessageKey: earliestOffscreenKey })}
              >
                Jump earliest
              </button>
              <button type="button" onClick={() => openAnchor({ roomMessageKey: earlyMountedKey })}>
                Jump early mounted
              </button>
            </div>
          ),
        },
        700,
        visible,
      );
    await using screen = await render(roomTimeline(true));

    await expect.element(screen.getByText("Room message 48", { exact: true })).toBeVisible();

    scrollIntoViewSpy.mockClear();
    await screen.getByRole("button", { name: "Jump near tail" }).click();
    await expect.element(screen.getByText("Room message 47", { exact: true })).toBeVisible();
    expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });
    expect(
      screen.container.querySelector("[data-timeline-state]")?.getAttribute("data-timeline-state"),
    ).toBe("history-anchored");

    reducedMotion = true;
    scrollToSpy.mockClear();
    await screen.getByRole("button", { name: "Jump earliest" }).click();
    await expect.element(screen.getByText("Room message 1", { exact: true })).toBeVisible();
    const smoothScrollCalls = scrollToSpy.mock.calls.filter(([arg]) => {
      const options = arg as ScrollToOptions | number | undefined;
      return typeof options === "object" && options !== null && options.behavior === "smooth";
    });
    expect(smoothScrollCalls).toHaveLength(0);

    scrollIntoViewSpy.mockClear();
    await screen.getByRole("button", { name: "Jump early mounted" }).click();
    await expect.element(screen.getByText("Room message 2", { exact: true })).toBeVisible();
    expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: "center", behavior: "instant" });

    scrollIntoViewSpy.mockClear();
    await screen.rerender(roomTimeline(false));
    await screen.rerender(roomTimeline(true));
    await screen.rerender(roomTimeline(true, messages.slice(1)));
    expect(scrollIntoViewSpy).not.toHaveBeenCalledWith({ block: "center", behavior: "instant" });
    await screen.getByRole("button", { name: "Jump early mounted" }).click();
    expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: "center", behavior: "instant" });
  } finally {
    scrollToSpy.mockRestore();
    scrollIntoViewSpy.mockRestore();
    matchMediaSpy.mockRestore();
  }
});

it("jumps from Find to an older message that is outside the current window", async () => {
  using view = fixture();
  const current = timelineItem("Current reply", 6);
  const historic = timelineItem("Older milestone", 1);
  const latest = vi.fn(async () => timelineWindow([current]));
  const windowAround = vi.fn(async () => timelineWindow([historic], { hasNewer: true }));
  const search = vi.fn(() =>
    Effect.succeed({
      conversationId,
      query: "milestone",
      snapshotVersion: NonNegativeInt.make(1),
      totalHits: NonNegativeInt.make(1),
      hits: [
        {
          conversationId,
          bindingId: historic.bindingId,
          turnItemId: historic.turnItemId,
          threadId: historic.threadId,
          messageId: historic.messageId,
          projectId: null,
          runId: historic.runId,
          anchorId: null,
          displayOrder: NonNegativeInt.make(historic.displayOrder),
          itemType: "assistant_message" as const,
          matchCount: PositiveInt.make(1),
          snippet: "Older milestone",
          createdAt,
        },
      ],
      hasMore: false,
    }),
  );
  await using screen = await render(
    view.timeline({
      source: {
        kind: "native",
        queries: { latest, windowAround, searchTransport: { search } },
      },
      readState: null,
      renderHeader: ({ openAnchor, items, searchTransport }) => (
        <ConversationSearchBar
          conversationId={conversationId}
          loadedItems={items}
          searchTransport={searchTransport}
          defaultOpen
          initialQuery="milestone"
          {...conversationSearchOpenAnchor(openAnchor)}
        />
      ),
    }),
  );
  await expect.element(screen.getByText("Current reply")).toBeVisible();
  expect(
    [...screen.container.querySelectorAll("[data-slot='conversation-timeline-row']")].some((row) =>
      row.textContent?.includes("Older milestone"),
    ),
  ).toBe(false);
  await screen.getByRole("button", { name: /Older milestone/ }).click();
  await expect
    .element(
      screen.getByLabelText("Assistant message").getByText("Older milestone", { exact: true }),
    )
    .toBeVisible();
  expect(windowAround).toHaveBeenCalled();
});

it.each([0, 50])(
  "reads a late Room reply behind a shared read-ahead cursor only if visible (%i intervening rows)",
  async (intervening) => {
    using view = fixture();
    const roomId = RoomId.make("room-read-ahead");
    const messages: RoomMessage[] = Array.from({ length: intervening + 2 }, (_, index) => ({
      messageId: RoomMessage.fields.messageId.make(`read-ahead-${index}`),
      roomId,
      seq: PositiveInt.make(index + 1),
      author: { kind: "bot", botId: BotId.make("reader-bot") },
      sourceId: SourceId.make(`read-ahead-source:${index}`),
      revision: Revision.make(1),
      publicationStatus: "committed",
      replyToMessageId: null,
      mentions: [],
      bodyText: `Completed Room reply ${index + 1}`,
      nativeSource: null,
      createdAt,
      updatedAt: createdAt,
    }));
    const gap = roomReadAnchor(messages[0]!)!;
    const cursor = roomReadAnchor(messages.at(-1)!)!;
    const timeline = (unread: boolean) =>
      view.timeline({
        source: { kind: "room", roomId, messages },
        renderHeader: ({ notifyUserSent }) => <button onClick={notifyUserSent}>User sent</button>,
        readState: readState({
          conversationKind: "room",
          cursor,
          unreadCount: unread ? 1 : 0,
          firstUnreadAnchor: unread ? gap : null,
        }),
      });
    await using screen = await render(timeline(true));
    const list = screen.getByLabelText("Conversation timeline", { exact: true });
    const latest = screen.getByText(messages.at(-1)!.bodyText, { exact: true });
    await expect.element(latest).toBeVisible();
    const viewport = list.element();
    viewport.scrollTop = viewport.scrollHeight;
    view.visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    if (intervening > 0) {
      await screen.getByRole("button", { name: "User sent" }).click();
      expect(view.dispatch).not.toHaveBeenCalled();
      viewport.scrollTop = 0;
      await expect.element(screen.getByText(messages[0]!.bodyText, { exact: true })).toBeVisible();
    }
    await expect.poll(() => view.dispatch.mock.calls.length, { timeout: 4000 }).toBe(1);
    expect(view.dispatch).toHaveBeenCalledWith(
      makeConversationMarkReadEnvelope({ requestId: "request", conversationId, anchor: gap }),
    );
    await screen.rerender(timeline(false));
    await expect.element(screen.getByText("Unread messages")).not.toBeInTheDocument();
  },
);

it("jumps a Room Find hit by its Room key", async () => {
  using view = fixture();
  const roomId = RoomId.make("room-search");
  const botId = BotId.make("bot-lin");
  const messages = Array.from({ length: 48 }, (_, index) => {
    const seq = index + 1;
    return {
      messageId: RoomMessage.fields.messageId.make(`room-search-${seq}`),
      roomId,
      seq: PositiveInt.make(seq),
      author: { kind: "bot" as const, botId },
      sourceId: SourceId.make(`room-search-source:${seq}`),
      revision: Revision.make(1),
      publicationStatus: "committed" as const,
      replyToMessageId: null,
      mentions: [],
      bodyText: `Room message ${seq}`,
      nativeSource: null,
      createdAt,
      updatedAt: createdAt,
    };
  });
  const search = vi.fn(() =>
    Effect.succeed({
      conversationId,
      query: "message 1",
      snapshotVersion: NonNegativeInt.make(1),
      totalHits: NonNegativeInt.make(1),
      hits: [
        {
          conversationId,
          bindingId: firstBinding,
          turnItemId: timelineItem("unused", 1).turnItemId,
          threadId: timelineItem("unused", 1).threadId,
          messageId: null,
          projectId: null,
          runId: null,
          anchorId: null,
          roomSeq: PositiveInt.make(1),
          displayOrder: NonNegativeInt.make(1),
          itemType: "assistant_message" as const,
          matchCount: PositiveInt.make(1),
          snippet: "Earliest committed room note",
          createdAt,
        },
      ],
      hasMore: false,
    }),
  );
  const anchor: { open: ((target: { readonly roomMessageKey: string }) => void) | null } = {
    open: null,
  };
  await using screen = await render(
    <div>
      <ConversationSearchBar
        conversationId={conversationId}
        roomId={roomId}
        loadedItems={[]}
        roomMessages={[]}
        searchTransport={{ search }}
        defaultOpen
        initialQuery="earliest room note"
        {...conversationSearchOpenAnchor((target) => {
          if ("roomMessageKey" in target) anchor.open?.(target);
        })}
      />
      {view.timeline({
        source: { kind: "room", roomId, messages, resolveBotName: () => "Lin" },
        readState: null,
        renderHeader: ({ openAnchor }) => {
          anchor.open = openAnchor;
          return null;
        },
      })}
    </div>,
  );
  await expect.element(screen.getByText("Room message 48", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: /Earliest committed room note/ }).click();
  await expect.element(screen.getByText("Room message 1", { exact: true })).toBeVisible();
});

it.each([420, 920])(
  "centers Return to latest over the message lane at %ipx with the history rail mounted",
  async (width) => {
    using view = fixture();
    const { timeline } = view;
    const current = timelineItem("Centered current reply", 7);
    const historic = timelineItem("Centered historic reply", 2);
    const anchorId = AnchorId.make("centered-return");
    const latest = vi.fn(async () => timelineWindow([current]));
    const windowAround = vi.fn(async () =>
      timelineWindow([historic], {
        hasNewer: true,
        newerCursor: TimelineWindowCursor.make("after-centered"),
      }),
    );
    await using screen = await render(
      <div data-exodus-shell="" style={{ width }}>
        {timeline(
          {
            source: { kind: "native", queries: { latest, windowAround } },
            readState: null,
            renderHeader: ({ openAnchor }) => (
              <button onClick={() => openAnchor({ anchorId })}>Open centered history test</button>
            ),
            renderBranchRail: (controls) => (
              <ConversationBranchHistory
                conversationId={conversationId}
                ruler={controls.ruler}
                loadedItems={controls.items}
                visibleDisplayOrderRange={controls.visibleDisplayOrderRange}
              />
            ),
            renderComposer: () => (
              <textarea aria-label="History test draft" style={{ width: "100%", height: 72 }} />
            ),
          },
          width,
        )}
      </div>,
    );
    await expect.element(screen.getByText("Centered current reply")).toBeVisible();
    await screen.getByRole("button", { name: "Open centered history test" }).click();
    await expect.element(screen.getByText("Centered historic reply")).toBeVisible();

    const returnButton = screen.getByRole("button", { name: "Return to latest", exact: true });
    const list = screen.getByLabelText("Conversation timeline", { exact: true });
    const draft = screen.getByRole("textbox", { name: "History test draft" });
    await expect.element(returnButton).toBeVisible();
    await expect
      .poll(() => {
        const pane = list.element().getBoundingClientRect();
        const button = returnButton.element().getBoundingClientRect();
        return Math.abs((pane.left + pane.right - button.left - button.right) / 2);
      })
      .toBeLessThan(2);
    await expect
      .poll(() => {
        const edge = returnButton.element().getBoundingClientRect().bottom;
        return draft.element().getBoundingClientRect().top - edge;
      })
      .toBeGreaterThanOrEqual(8);
    await returnButton.click();
    await expect.element(screen.getByText("Centered current reply")).toBeVisible();
    await expect.element(returnButton).not.toBeInTheDocument();
    await draft.fill("Can still edit the draft");
    await expect.element(draft).toHaveValue("Can still edit the draft");
  },
);

it("keeps a tail action above a composer that grows past the initial footer reserve", async () => {
  using view = fixture();
  const roomId = RoomId.make("room-tall-composer");
  const messages = Array.from({ length: 12 }, (_, index) => ({
    messageId: RoomMessage.fields.messageId.make(`room-tall-composer-${index}`),
    roomId,
    seq: PositiveInt.make(index + 1),
    author: { kind: "user" as const },
    sourceId: SourceId.make(`room-tall-composer-source:${index}`),
    revision: Revision.make(1),
    publicationStatus: "committed" as const,
    replyToMessageId: null,
    mentions: [],
    bodyText: `Room message with tall composer ${index}`,
    nativeSource: null,
    createdAt,
    updatedAt: createdAt,
  }));
  const stop = vi.fn();
  await using screen = await render(
    <div data-exodus-shell="">
      {view.timeline({
        source: {
          kind: "room",
          roomId,
          messages,
          resolveBotName: () => "Room member",
          renderContent: (message) =>
            message.messageId === messages.at(-1)?.messageId ? (
              <button onClick={stop}>Stop final delivery</button>
            ) : null,
        },
        readState: null,
        renderComposer: () => (
          <textarea aria-label="Room draft" style={{ width: 420, height: 72 }} />
        ),
      })}
    </div>,
  );
  const input = screen.getByRole("textbox", { name: "Room draft" });
  const action = screen.getByRole("button", { name: "Stop final delivery" });
  const list = screen.getByLabelText("Conversation timeline", { exact: true });
  await expect.element(input).toBeVisible();
  input.element().style.height = "240px";
  const atEnd = () => {
    const scroll = list.element();
    scroll.scrollTop = scroll.scrollHeight;
    return scroll;
  };
  await expect
    .poll(() => {
      atEnd();
      const target = action.query();
      if (target === null) return false;
      const { x, y, width, height } = target.getBoundingClientRect();
      return target.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    })
    .toBe(true);
  await action.click();
  expect(stop).toHaveBeenCalledOnce();
});

it.each([420, 920])(
  "returns to the latest after manually scrolling Room at %ipx",
  async (width) => {
    using view = fixture();
    const roomId = RoomId.make("room-manual-scroll");
    const messages = Array.from({ length: 48 }, (_, index) => ({
      messageId: RoomMessage.fields.messageId.make(`room-manual-${index}`),
      roomId,
      seq: PositiveInt.make(index + 1),
      author: { kind: "user" as const },
      sourceId: SourceId.make(`room-manual-source:${index}`),
      revision: Revision.make(1),
      publicationStatus: "committed" as const,
      replyToMessageId: null,
      mentions: [],
      bodyText: `Room manual message ${index}`,
      nativeSource: null,
      createdAt,
      updatedAt: createdAt,
    }));
    await using screen = await render(
      <div data-exodus-shell="" style={{ width }}>
        {view.timeline(
          {
            source: { kind: "room", roomId, messages, resolveBotName: () => "Room member" },
            readState: null,
            renderComposer: () => (
              <textarea aria-label="Room draft" style={{ width: "100%", height: 96 }} />
            ),
          },
          width,
        )}
      </div>,
    );
    const latest = screen.getByText("Room manual message 47", { exact: true });
    const list = screen.getByLabelText("Conversation timeline", { exact: true });
    const initialListNode = list.element();
    const draft = screen.getByRole("textbox", { name: "Room draft" });
    const returnButton = screen.getByRole("button", { name: "Return to latest", exact: true });
    await expect.element(latest).toBeVisible();
    await expect
      .poll(() => {
        const viewport = list.element();
        return viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
      })
      .toBeLessThanOrEqual(2);
    await expect.element(returnButton).not.toBeInTheDocument();
    await draft.fill("Unsent Room draft");
    await act(() => {
      list.element().scrollTop = 0;
    });
    await expect.element(screen.getByText("Room manual message 0", { exact: true })).toBeVisible();
    await expect.element(returnButton).toBeVisible();
    await expect
      .poll(() => {
        const pane = list.element().getBoundingClientRect();
        const button = returnButton.element().getBoundingClientRect();
        return Math.abs((pane.left + pane.right - button.left - button.right) / 2);
      })
      .toBeLessThan(2);
    await expect
      .poll(
        () =>
          draft.element().getBoundingClientRect().top -
          returnButton.element().getBoundingClientRect().bottom,
      )
      .toBeGreaterThanOrEqual(8);
    await returnButton.click();
    await expect.element(latest).toBeVisible();
    expect(list.element()).toBe(initialListNode);
    await expect
      .poll(() => {
        const viewport = list.element();
        return viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
      })
      .toBeLessThanOrEqual(2);
    await expect.element(returnButton).not.toBeInTheDocument();
    await expect.element(draft).toHaveValue("Unsent Room draft");
    expect(view.dispatch).not.toHaveBeenCalled();
  },
);

it("a real click to the first Room row supersedes a clamped retained-viewport restore", async () => {
  using view = fixture();
  const roomId = RoomId.make("room-first-row-restore");
  const botId = BotId.make("bot-first-row");
  const messages: readonly RoomMessage[] = Array.from({ length: 48 }, (_, index) => {
    const seq = index + 1;
    return {
      messageId: RoomMessage.fields.messageId.make(`room-restore-${seq}`),
      roomId,
      seq: PositiveInt.make(seq),
      author: { kind: "bot", botId },
      sourceId: SourceId.make(`room-restore-source:${seq}`),
      revision: Revision.make(1),
      publicationStatus: "committed",
      replyToMessageId: null,
      mentions: [],
      bodyText: `Room restore message ${seq}`,
      nativeSource: null,
      createdAt,
      updatedAt: createdAt,
    };
  });
  let viewport: HTMLElement | null = null;
  const intents: Array<number | undefined> = [];

  await using screen = await render(
    view.timeline({
      source: { kind: "room", roomId, messages, resolveBotName: () => "Lin" },
      readState: null,
      renderHeader: ({ openAnchor }) => (
        <button
          type="button"
          onClick={() => {
            const owner = retainedScrollViewport(viewport!)!;
            owner.restoreAfterLayout(120, () => viewport?.isConnected === true);
            viewport!.scrollTop = 0;
            intents.push(owner.pendingTop());
            openAnchor({ roomMessageKey: roomTimelineMessageKey(roomId, 1) });
            intents.push(owner.pendingTop());
          }}
        >
          Jump to first Room message
        </button>
      ),
    }),
  );

  await expect.element(screen.getByText("Room restore message 48", { exact: true })).toBeVisible();
  viewport = screen.container.querySelector('[data-slot="conversation-timeline-list"]');
  expect(viewport).not.toBeNull();
  expect(retainedScrollViewport(viewport!)).toBeDefined();
  await screen.getByRole("button", { name: "Jump to first Room message" }).click();
  expect(intents).toEqual([120, undefined]);
  await expect.element(screen.getByText("Room restore message 1", { exact: true })).toBeVisible();
});

it("opens a quoted message outside the loaded window in the original binding and returns to the same draft", async () => {
  using view = fixture();
  const current = timelineItem("Current reply", 5, secondBinding);
  const historic = timelineItem("Historic passage", 1, firstBinding);
  const store = createInteractionTargetStore({ storage: makeMemoryStorage() });
  const messageLocation = { bindingId: firstBinding, turnItemId: historic.turnItemId };
  store.setDraftText(conversationId, "A follow-up");
  store.setDraftSelection(conversationId, {
    resource: { kind: "conversation", conversationId },
    label: "Message from Lin",
    excerpt: "Historic passage",
    messageAnchor: historic.messageId!,
    messageLocation,
  });
  const latest = vi.fn(async () => timelineWindow([current]));
  const windowAround = vi.fn().mockResolvedValue(timelineWindow([historic], { hasNewer: true }));
  await using screen = await render(
    view.timeline({
      source: { kind: "native", queries: { latest, windowAround } },
      readState: null,
      renderComposer: () => (
        <ExodusComposer target={{ ...MAIN_TARGET, conversationId }} store={store} />
      ),
    }),
  );
  await expect.element(screen.getByText("Current reply")).toBeVisible();
  const editor = screen.getByRole("textbox", { name: "Message composer" });
  await expect.element(editor).toHaveValue("A follow-up");
  await screen.getByRole("button", { name: "Preview Message from Lin" }).click();
  expect(windowAround).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "View source" }).click();
  await expect.element(screen.getByText("Historic passage", { exact: true })).toBeVisible();
  expect(windowAround.mock.calls[0]?.[0]).toEqual(
    makeTimelineWindowAroundTurnItemRequest({ conversationId, ...messageLocation }),
  );
  await screen.getByRole("button", { name: "Return to latest" }).click();
  await expect.element(screen.getByText("Current reply")).toBeVisible();
  await expect.element(editor).toHaveValue("A follow-up");
  expect(store.getDraft(conversationId)?.selection?.messageLocation).toEqual(messageLocation);
  expect(view.dispatch).not.toHaveBeenCalled();
});

it("preserves each changed file's source and discloses long lists without a working-tree fallback", async () => {
  using view = fixture();
  const onJumpToDiff = vi.fn();
  const edits = Array.from({ length: 9 }, (_, index) => {
    const id = "edit-" + index;
    return {
      ...timelineItem(id, index),
      projectId: ProjectId.make("project"),
      messageId: null,
      item: {
        ...turnItemBase(id, index),
        type: "file_change" as const,
        fileName: "src/components/" + index + "/index.ts",
        additions: index + 1,
        deletions: index,
      },
    };
  });
  const rows = [...edits, timelineItem("Review the changes", 9)];
  await using screen = await render(
    view.timeline(
      {
        source: {
          kind: "native",
          queries: { latest: async () => timelineWindow(rows), windowAround: vi.fn() },
        },
        readState: null,
        onJumpToDiff,
      },
      340,
    ),
  );
  await screen.getByRole("button", { name: "9 files", exact: true }).click();
  const files = () =>
    screen.container.querySelectorAll<HTMLButtonElement>('[data-slot="turn-change-file"]');
  await expect.poll(() => files().length).toBe(7);
  expect(files()[0]?.textContent).toContain("index.ts");
  expect(files()[0]?.textContent).toContain("src/components/0");
  await userEvent.click(files()[0]!);
  expect(onJumpToDiff).toHaveBeenCalledWith({ item: edits[0], path: edits[0]!.item.fileName });
  await screen.getByRole("button", { name: "Show 2 more" }).click();
  await expect.poll(() => files().length).toBe(9);
  if (import.meta.env.VITE_EXODUS_MATERIAL_CAPTURE === "1") {
    await page.viewport(900, 740);
    await page.screenshot({ path: ".workbench-previews/change-list.png", animations: "disabled" });
  }
  await userEvent.click(files()[8]!);
  expect(onJumpToDiff).toHaveBeenLastCalledWith({ item: edits[8], path: edits[8]!.item.fileName });
  expect(view.dispatch).not.toHaveBeenCalled();
});

it("uses genuine recorded edit text for projectless turns instead of opening an unavailable Git snapshot", async () => {
  using view = fixture();
  const onJumpToDiff = vi.fn();
  const edit = {
    ...timelineItem("private-edit", 0),
    messageId: null,
    item: {
      ...turnItemBase("private-edit", 0),
      type: "file_change" as const,
      fileName: "notes.md",
      diffStr: "-before\n+after",
      additions: 1,
      deletions: 1,
    },
  };
  await using screen = await render(
    view.timeline(
      {
        source: {
          kind: "native",
          queries: {
            latest: async () => timelineWindow([edit, timelineItem("Updated your note", 1)]),
            windowAround: vi.fn(),
          },
        },
        readState: null,
        onJumpToDiff,
      },
      340,
    ),
  );
  await screen.getByRole("button", { name: "Recorded edits", exact: true }).click();
  await expect
    .element(screen.getByText("Individual recorded edits; not a complete turn snapshot."))
    .toBeVisible();
  await expect.element(screen.getByText("-before\n+after", { exact: true })).toBeVisible();
  if (import.meta.env.VITE_EXODUS_MATERIAL_CAPTURE === "1") {
    await page.viewport(900, 740);
    await page.screenshot({
      path: ".workbench-previews/recorded-edits.png",
      animations: "disabled",
    });
  }
  expect(onJumpToDiff).not.toHaveBeenCalled();
  expect(view.dispatch).not.toHaveBeenCalled();
});
