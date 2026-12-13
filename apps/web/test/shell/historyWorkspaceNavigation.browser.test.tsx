import { startCounting, stopCounting } from "../renderCounter";

import { BindingId, EnvironmentId, type ConversationId } from "@exodus/contracts/protocol/identity";
import type { HistoryLinkTarget } from "@exodus/shared/historyLinks";
import { formatHistoryLinkHref } from "@exodus/shared/historyLinks";
import { GTProvider } from "gt-react";
import { StrictMode } from "react";
import { expect, it, vi } from "vite-plus/test";

import {
  enqueuePendingHistoryJump,
  readPendingHistoryJump,
} from "~/domains/conversation/history/historyNavigation";
import {
  ConversationTimelineContent,
  type TimelineSlotControls,
} from "~/domains/conversation/timeline/ConversationTimelineView";
import { timelineItemKey, timelineReadAnchor } from "~/domains/conversation/timeline/timelineState";
import {
  clearRetainedTimelineWindows,
  useTimelineWindow,
} from "~/domains/conversation/timeline/useTimelineWindow";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import {
  useOpenWorkspaceHistory,
  usePendingWorkspaceHistoryJump,
} from "~/shell/workspace/historyWorkspaceNavigation";
import { focusWorkspaceConversation } from "~/shell/workspace/useExodusWorkspaceActions";
import { toastManager } from "~/ui/layout/toast";

import {
  environmentId,
  forkId,
  mainId,
  makeWorkspaceDomainState,
  roomConversationId,
  roomHistoryMessage,
  roomId,
  sampleForkReply,
} from "../domains/conversation/conversationWorkspace.test-fixtures";
import {
  firstBinding,
  readState,
  secondBinding,
  timelineItem,
  timelineWindow,
} from "../domains/conversation/timeline/timeline.test-fixtures";
import { act, render } from "../render";

vi.mock(import("~/shell/workspace/useExodusWorkspaceActions"), { spy: true });

function resetTestHistory() {
  clearRetainedTimelineWindows();
  enqueuePendingHistoryJump(null);
}

function isolatedHistory() {
  resetTestHistory();
  return { [Symbol.dispose]: resetTestHistory };
}

function focusMainForTest() {
  const previous = defaultInteractionTargetStore.getActiveTarget();
  defaultInteractionTargetStore.setExplicitTarget({ conversationId: mainId }, "user-select");
  vi.mocked(focusWorkspaceConversation).mockClear();
  return {
    [Symbol.dispose]() {
      defaultInteractionTargetStore.setExplicitTarget(previous, "user-select");
    },
  };
}

async function expectEarlierMainCitationAnchors(alreadyLoaded: boolean) {
  using _focus = focusMainForTest();
  const earlier = { ...timelineItem("Earlier decision", 1, firstBinding), conversationId: mainId };
  const { bindingId, turnItemId } = earlier;
  const href = formatHistoryLinkHref({ conversationId: mainId, bindingId, turnItemId });
  const current = {
    ...timelineItem("Current reply", 2, secondBinding, {
      text: `See [the earlier decision](${href}).`,
    }),
    conversationId: mainId,
  };
  const dispatch = vi.fn();
  const windowAround = vi.fn(async () => timelineWindow([earlier], { conversationId: mainId }));
  const latest = async () =>
    timelineWindow(alreadyLoaded ? [earlier, current] : [current], { conversationId: mainId });

  function MainTimeline() {
    const open = useOpenWorkspaceHistory();
    return (
      <div style={{ height: 400, width: 600 }}>
        <ConversationTimelineContent
          conversationId={mainId}
          environmentId={environmentId}
          visible
          source={{ kind: "native", hasActiveBinding: true, queries: { latest, windowAround } }}
          readState={readState({ cursor: timelineReadAnchor(current) })}
          dispatch={dispatch}
          requestId={() => "request"}
          onOpenHistoryLink={(target, openAnchor) =>
            open({
              target,
              environmentId,
              domainState: makeWorkspaceDomainState(),
              current: { conversationId: mainId, openAnchor },
            })
          }
        />
      </div>
    );
  }

  await using screen = await render(<MainTimeline />);
  await screen.getByRole("button", { name: "the earlier decision" }).click();
  await expect.element(screen.getByText("Earlier decision", { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      screen.container
        .querySelector("[data-timeline-anchor]")
        ?.getAttribute("data-timeline-anchor"),
    )
    .toBe(timelineItemKey(earlier));
  expect(windowAround).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ conversationId: mainId, bindingId, turnItemId }),
    expect.any(AbortSignal),
  );
  expect(focusWorkspaceConversation).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
}

it("anchors an unloaded citation without focusing or dispatching", async () => {
  using _history = isolatedHistory();
  await expectEarlierMainCitationAnchors(false);
});

it("reveals an earlier citation that was already loaded without focusing or dispatching", async () => {
  using _history = isolatedHistory();
  await expectEarlierMainCitationAnchors(true);
});

it("keeps earlier Markdown at rest while history navigation uses the current handler", async () => {
  const earlier = { ...timelineItem("Earlier decision", 1, firstBinding), conversationId: mainId };
  const target = {
    conversationId: mainId,
    bindingId: earlier.bindingId,
    turnItemId: earlier.turnItemId,
  };
  const href = formatHistoryLinkHref(target);
  const linked = {
    ...timelineItem("Current", 2, firstBinding, { text: `See [earlier](${href}).` }),
    conversationId: mainId,
  };
  const source = {
    kind: "native" as const,
    queries: {
      latest: async () => timelineWindow([earlier, linked], { conversationId: mainId }),
      windowAround: vi.fn(),
    },
  };
  const dispatch = vi.fn();
  const requestId = () => "request";
  const timeline = (
    onOpenHistoryLink?: (target: HistoryLinkTarget) => void,
    env = environmentId,
  ) => (
    <div style={{ height: 400, width: 600 }}>
      <ConversationTimelineContent
        conversationId={mainId}
        environmentId={env}
        visible
        source={source}
        readState={null}
        dispatch={dispatch}
        requestId={requestId}
        {...(onOpenHistoryLink && { onOpenHistoryLink })}
      />
    </div>
  );

  const old = vi.fn();
  const current = vi.fn();
  await using screen = await render(timeline(old));
  const chip = screen.getByRole("button", { name: "earlier" });
  await expect.element(chip).toBeVisible();
  startCounting();
  let markdownRenders: number | undefined;
  try {
    await screen.rerender(timeline(current));
  } finally {
    markdownRenders = stopCounting().components.ChatMarkdown ?? 0;
  }
  expect(markdownRenders).toBe(0);
  await chip.click();
  expect(current).toHaveBeenCalledWith(target, expect.any(Function));
  expect(old).not.toHaveBeenCalled();

  const detached = screen.container.querySelector<HTMLButtonElement>(
    '[data-slot="markdown-history-chip"]',
  )!;
  const other = vi.fn();
  const otherEnv = EnvironmentId.make("other-history-environment");
  await screen.rerender(timeline(other, otherEnv));
  expect(detached.isConnected).toBe(false);
  detached.click();
  await chip.click();
  expect(current).toHaveBeenCalledTimes(1);
  expect(other).toHaveBeenCalledExactlyOnceWith(target, expect.any(Function));

  await screen.rerender(timeline(undefined, otherEnv));
  await expect.element(chip).not.toBeInTheDocument();
  await expect.element(screen.getByText("earlier", { exact: true })).toBeVisible();
});

it("reveals a global search hit already present in the loaded Main timeline", async () => {
  using _history = isolatedHistory();
  using _focus = focusMainForTest();
  const earlier = { ...timelineItem("Earlier decision", 1, firstBinding), conversationId: mainId };
  const current = { ...timelineItem("Current reply", 2, secondBinding), conversationId: mainId };
  const dispatch = vi.fn();
  const latest = async () => timelineWindow([earlier, current], { conversationId: mainId });
  const windowAround = vi.fn(async () => timelineWindow([earlier], { conversationId: mainId }));

  await using screen = await render(
    <div style={{ height: 400, width: 600 }}>
      <button
        type="button"
        onClick={() =>
          enqueuePendingHistoryJump({
            environmentId,
            conversationId: mainId,
            intent: "search-result",
            anchor: { bindingId: earlier.bindingId, turnItemId: earlier.turnItemId },
          })
        }
      >
        Select earlier search match
      </button>
      <ConversationTimelineContent
        conversationId={mainId}
        environmentId={environmentId}
        visible
        source={{ kind: "native", hasActiveBinding: true, queries: { latest, windowAround } }}
        readState={readState({ cursor: timelineReadAnchor(current) })}
        dispatch={dispatch}
        requestId={() => "request"}
        renderHeader={(controls) => (
          <Destination conversationId={mainId} visible controls={controls} />
        )}
      />
    </div>,
  );
  await expect.element(screen.getByText("Earlier decision", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Select earlier search match" }).click();
  await expect
    .poll(() =>
      screen.container
        .querySelector("[data-timeline-anchor]")
        ?.getAttribute("data-timeline-anchor"),
    )
    .toBe(timelineItemKey(earlier));
  expect(windowAround).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      conversationId: mainId,
      bindingId: earlier.bindingId,
      turnItemId: earlier.turnItemId,
    }),
    expect.any(AbortSignal),
  );
  expect(dispatch).not.toHaveBeenCalled();
});

function makeWorkspaceDomainStateWithRoomMessage() {
  const message = roomHistoryMessage();
  return {
    ...makeWorkspaceDomainState(),
    roomMessages: { [message.messageId]: message },
  };
}

function Citation({ target }: { readonly target: HistoryLinkTarget }) {
  const open = useOpenWorkspaceHistory();
  return (
    <button
      type="button"
      onClick={() =>
        open({
          target,
          environmentId,
          domainState: makeWorkspaceDomainStateWithRoomMessage(),
        })
      }
    >
      Open citation from Main
    </button>
  );
}

function Destination({
  conversationId,
  visible,
  controls,
}: {
  readonly conversationId: ConversationId;
  readonly visible: boolean;
  readonly controls: TimelineSlotControls;
}) {
  usePendingWorkspaceHistoryJump({ environmentId, conversationId, visible, controls });
  return null;
}

it.each([
  {
    target: { conversationId: roomConversationId, roomSeq: roomHistoryMessage().seq },
    expectedText: "Room milestone check",
  },
  {
    target: {
      conversationId: forkId,
      bindingId: sampleForkReply.bindingId,
      turnItemId: sampleForkReply.turnItemId,
    },
    expectedText: sampleForkReply.textPreview,
  },
])(
  "delivers a citation to a destination timeline only when it is visible ($target.conversationId)",
  async ({ target, expectedText }) => {
    using _history = isolatedHistory();
    using _focus = focusMainForTest();
    const dispatch = vi.fn();
    const openAnchor = vi.fn();
    const conversationId = target.conversationId;
    const windowAround = vi.fn(async () => timelineWindow([sampleForkReply], { conversationId }));
    const timeline = (visible: boolean) => (
      <div style={{ height: 400, width: 600 }}>
        <Citation target={target} />
        <ConversationTimelineContent
          conversationId={conversationId}
          environmentId={environmentId}
          visible={visible}
          source={
            "roomSeq" in target
              ? { kind: "room", roomId, messages: [roomHistoryMessage()] }
              : {
                  kind: "native",
                  hasActiveBinding: true,
                  queries: { latest: async () => null, windowAround },
                }
          }
          readState={null}
          dispatch={dispatch}
          requestId={() => "request"}
          onOpenAnchor={openAnchor}
          renderHeader={(controls) => <Destination {...{ conversationId, visible, controls }} />}
        />
      </div>
    );
    await using screen = await render(timeline(false));
    await screen.getByRole("button", { name: "Open citation from Main" }).click();
    expect(focusWorkspaceConversation).toHaveBeenCalledExactlyOnceWith(conversationId);
    expect(openAnchor).not.toHaveBeenCalled();
    expect(readPendingHistoryJump(environmentId, mainId)).toBeNull();
    expect(readPendingHistoryJump(environmentId, conversationId)).not.toBeNull();
    await screen.rerender(timeline(true));
    await expect.element(screen.getByText(expectedText, { exact: true })).toBeVisible();
    expect(readPendingHistoryJump(environmentId, conversationId)).toBeNull();
    if ("roomSeq" in target) {
      expect(openAnchor).toHaveBeenCalledExactlyOnceWith({
        roomMessageKey: JSON.stringify([roomId, target.roomSeq]),
      });
      expect(windowAround).not.toHaveBeenCalled();
    } else {
      expect(openAnchor).toHaveBeenCalledExactlyOnceWith({
        bindingId: target.bindingId,
        turnItemId: target.turnItemId,
      });
      expect(windowAround).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId,
          bindingId: target.bindingId,
          turnItemId: target.turnItemId,
        }),
        expect.any(AbortSignal),
      );
    }
    expect(dispatch).not.toHaveBeenCalled();
  },
);

it("cancels a pending citation when the user navigates away before the destination mounts", async () => {
  using _history = isolatedHistory();
  using _focus = focusMainForTest();
  const target = { conversationId: roomConversationId, roomSeq: roomHistoryMessage().seq };
  const openAnchor = vi.fn();
  await using screen = await render(<Citation target={target} />);
  await screen.getByRole("button", { name: "Open citation from Main" }).click();
  expect(readPendingHistoryJump(environmentId, roomConversationId)).not.toBeNull();

  focusWorkspaceConversation(forkId);
  expect(readPendingHistoryJump(environmentId, roomConversationId)).toBeNull();

  focusWorkspaceConversation(roomConversationId);
  await screen.rerender(
    <div style={{ height: 400, width: 600 }}>
      <ConversationTimelineContent
        conversationId={roomConversationId}
        environmentId={environmentId}
        visible
        source={{ kind: "room", roomId, messages: [roomHistoryMessage()] }}
        readState={null}
        dispatch={vi.fn()}
        requestId={() => "request"}
        onOpenAnchor={openAnchor}
        renderHeader={(controls) => (
          <Destination conversationId={roomConversationId} visible controls={controls} />
        )}
      />
    </div>,
  );
  await expect.element(screen.getByText("Room milestone check", { exact: true })).toBeVisible();
  expect(openAnchor).not.toHaveBeenCalled();
});

it.each([
  { conversationId: roomConversationId, messageId: "missing-message" },
  {
    conversationId: roomConversationId,
    roomSeq: roomHistoryMessage().seq,
    messageId: "mismatched-message",
  },
  { conversationId: forkId, bindingId: BindingId.make("segment-without-item") },
])("reports an unresolved citation without focusing $conversationId", async (target) => {
  using _history = isolatedHistory();
  using _focus = focusMainForTest();
  using toast = vi.spyOn(toastManager, "add").mockImplementation(() => "history-toast");
  await using screen = await render(<Citation target={target} />);
  await screen.getByRole("button", { name: "Open citation from Main" }).click();
  expect(toast).toHaveBeenCalledExactlyOnceWith({
    type: "error",
    title: "Unable to open referenced history.",
  });
  expect(focusWorkspaceConversation).not.toHaveBeenCalled();
  expect(defaultInteractionTargetStore.getActiveTarget()?.conversationId).toBe(mainId);
  expect(readPendingHistoryJump(environmentId, target.conversationId)).toBeNull();
});

it.each([false, true])(
  "loads a cold search hit without stranding the window (StrictMode: %s)",
  async (strictMode) => {
    using _history = isolatedHistory();
    using _focus = focusMainForTest();
    const hit = { ...timelineItem("Search hit", 2, firstBinding), conversationId: mainId };
    enqueuePendingHistoryJump({
      environmentId,
      conversationId: mainId,
      anchor: { bindingId: hit.bindingId, turnItemId: hit.turnItemId },
    });
    using _jump = {
      [Symbol.dispose]() {
        enqueuePendingHistoryJump(null);
      },
    };
    let releaseJump: (() => void) | null = null;
    const jumpWindow = timelineWindow([hit], { conversationId: mainId });
    const latest = vi.fn(() => new Promise<ReturnType<typeof timelineWindow>>(() => {}));
    const windowAround = vi.fn(
      (_request: unknown, signal: AbortSignal) =>
        new Promise<typeof jumpWindow>((resolve) => {
          releaseJump = () => resolve(jumpWindow);
          signal.addEventListener("abort", () => resolve(jumpWindow), { once: true });
        }),
    );

    const content = (
      <GTProvider locale="en" translations={{ en: {} }}>
        <div style={{ height: 400, width: 600 }}>
          <ConversationTimelineContent
            conversationId={mainId}
            environmentId={environmentId}
            visible
            source={{
              kind: "native",
              hasActiveBinding: true,
              queries: { latest, windowAround },
            }}
            readState={null}
            dispatch={vi.fn()}
            requestId={() => "request"}
            renderHeader={(controls) => (
              <Destination conversationId={mainId} visible controls={controls} />
            )}
          />
        </div>
      </GTProvider>
    );
    await using screen = await render(strictMode ? <StrictMode>{content}</StrictMode> : content, {
      router: false,
    });

    const sourceStatus = () =>
      screen.container
        .querySelector("[data-timeline-source-status]")
        ?.getAttribute("data-timeline-source-status");

    await expect.element(screen.getByText("Loading conversation…")).toBeVisible();
    await vi.waitFor(() => {
      expect(windowAround).toHaveBeenCalledTimes(strictMode ? 2 : 1);
      expect(windowAround.mock.lastCall?.[1].aborted).toBe(false);
    });
    expect(screen.container.textContent).not.toContain("Live reply");
    expect(screen.container.textContent).not.toContain("Search hit");
    expect(screen.container.textContent).not.toContain("Return to latest");
    expect(sourceStatus()).toBe("loading");
    expect(
      screen.container.querySelector("[data-timeline-state]")?.getAttribute("data-timeline-state"),
    ).not.toBe("history-anchored");

    await act(() => {
      releaseJump?.();
    });
    await expect.element(screen.getByText("Search hit", { exact: true })).toBeVisible();
    expect(screen.container.textContent).not.toContain("Live reply");
    expect(sourceStatus()).not.toBe("loading");
  },
);

it("opens a search hit after the first window while later live refreshes are still moving", async () => {
  using _history = isolatedHistory();
  using _focus = focusMainForTest();
  const hit = { ...timelineItem("Search hit", 2, firstBinding), conversationId: mainId };
  const streaming = { ...timelineItem("Streaming reply", 3, firstBinding), conversationId: mainId };
  const duringLoad = new Map([[timelineItemKey(streaming), streaming.item]]);
  const stillMoving = new Map([
    [timelineItemKey(streaming), { ...streaming.item, text: "Streaming reply keeps going" }],
  ]);
  enqueuePendingHistoryJump({
    environmentId,
    conversationId: mainId,
    anchor: { bindingId: hit.bindingId, turnItemId: hit.turnItemId },
  });
  using _jump = {
    [Symbol.dispose]() {
      enqueuePendingHistoryJump(null);
    },
  };

  let releaseJump: (() => void) | undefined;
  const jumpWindow = timelineWindow([hit], { conversationId: mainId });
  const latest = vi.fn(() => new Promise<ReturnType<typeof timelineWindow>>(() => {}));
  const windowAround = vi.fn(
    () =>
      new Promise<typeof jumpWindow>((resolve) => {
        releaseJump = () => resolve(jumpWindow);
      }),
  );

  const view = (liveItems: ReadonlyMap<string, typeof streaming.item>) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ height: 400, width: 600 }}>
        <ConversationTimelineContent
          conversationId={mainId}
          environmentId={environmentId}
          visible
          source={{
            kind: "native",
            hasActiveBinding: true,
            liveItems,
            queries: { latest, windowAround },
          }}
          readState={null}
          dispatch={vi.fn()}
          requestId={() => "request"}
          renderHeader={(controls) => (
            <Destination conversationId={mainId} visible controls={controls} />
          )}
        />
      </div>
    </GTProvider>
  );

  await using screen = await render(view(duringLoad));
  const sourceStatus = () =>
    screen.container
      .querySelector("[data-timeline-source-status]")
      ?.getAttribute("data-timeline-source-status");
  const timelineState = () =>
    screen.container.querySelector("[data-timeline-state]")?.getAttribute("data-timeline-state");

  await expect.element(screen.getByText("Loading conversation…")).toBeVisible();
  await vi.waitFor(() => {
    expect(windowAround).toHaveBeenCalledOnce();
  });
  expect(screen.container.textContent).not.toContain("Search hit");
  expect(screen.container.textContent).not.toContain("Return to latest");
  expect(sourceStatus()).toBe("loading");
  expect(timelineState()).not.toBe("history-anchored");

  await act(() => {
    releaseJump?.();
  });
  await expect.element(screen.getByText("Search hit", { exact: true })).toBeVisible();
  expect(sourceStatus()).not.toBe("loading");
  expect(screen.container.textContent).toContain("Search hit");

  await screen.rerender(view(stillMoving));
  await expect.element(screen.getByText("Search hit", { exact: true })).toBeVisible();
  expect(sourceStatus()).not.toBe("loading");
});

it("shows a just-viewed thread immediately and does not jump away from that body", async () => {
  using _history = isolatedHistory();
  using _focus = focusMainForTest();
  const hit = { ...timelineItem("Known card", 2, firstBinding), conversationId: mainId };
  let releaseLatest: (() => void) | undefined;
  const latestWindow = timelineWindow([hit], { conversationId: mainId });
  const latest = vi.fn(
    () =>
      new Promise<typeof latestWindow>((resolve) => {
        releaseLatest = () => resolve(latestWindow);
      }),
  );
  const windowAround = vi.fn(async () => timelineWindow([], { conversationId: mainId }));
  const view = (shown: boolean) =>
    shown ? (
      <GTProvider locale="en" translations={{ en: {} }}>
        <div style={{ height: 400, width: 600 }}>
          <ConversationTimelineContent
            conversationId={mainId}
            environmentId={environmentId}
            visible
            source={{
              kind: "native",
              hasActiveBinding: true,
              queries: { latest, windowAround },
            }}
            readState={null}
            dispatch={vi.fn()}
            requestId={() => "request"}
            renderHeader={(controls) => (
              <Destination conversationId={mainId} visible controls={controls} />
            )}
          />
        </div>
      </GTProvider>
    ) : (
      <div />
    );

  await using screen = await render(view(true));
  await vi.waitFor(() => {
    expect(latest).toHaveBeenCalledTimes(1);
  });
  await act(() => {
    releaseLatest?.();
  });
  await expect.element(screen.getByText("Known card", { exact: true })).toBeVisible();

  await screen.rerender(view(false));
  await screen.rerender(view(true));
  expect(screen.container.textContent).toContain("Known card");
  expect(screen.container.textContent).not.toContain("Loading conversation");

  enqueuePendingHistoryJump({
    environmentId,
    conversationId: mainId,
    anchor: { bindingId: hit.bindingId, turnItemId: hit.turnItemId },
  });
  await screen.rerender(view(true));
  await expect.element(screen.getByText("Known card", { exact: true })).toBeVisible();
  expect(windowAround).not.toHaveBeenCalled();
  expect(screen.container.textContent).not.toContain("Loading conversation");
  expect(readPendingHistoryJump(environmentId, mainId)).toBeNull();
});

it("applies an empty search jump without painting the first window", async () => {
  using _history = isolatedHistory();
  using _focus = focusMainForTest();
  const tail = { ...timelineItem("Live reply", 1, firstBinding), conversationId: mainId };
  const hit = { ...timelineItem("Search hit", 2, secondBinding), conversationId: mainId };
  const latest = vi.fn(async () => timelineWindow([tail], { conversationId: mainId }));
  let releaseJump: (() => void) | undefined;
  const windowAround = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
        releaseJump = () => resolve(timelineWindow([], { conversationId: mainId }));
      }),
  );
  enqueuePendingHistoryJump({
    environmentId,
    conversationId: mainId,
    anchor: { bindingId: hit.bindingId, turnItemId: hit.turnItemId },
  });

  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ height: 400, width: 600 }}>
        <ConversationTimelineContent
          conversationId={mainId}
          environmentId={environmentId}
          visible
          source={{
            kind: "native",
            hasActiveBinding: true,
            queries: { latest, windowAround },
          }}
          readState={null}
          dispatch={vi.fn()}
          requestId={() => "request"}
          renderHeader={(controls) => (
            <Destination conversationId={mainId} visible controls={controls} />
          )}
        />
      </div>
    </GTProvider>,
  );

  await expect.element(screen.getByText("Loading conversation…", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Live reply");
  await vi.waitFor(() => {
    expect(windowAround).toHaveBeenCalledOnce();
  });
  expect(screen.container.textContent).not.toContain("Live reply");
  expect(
    screen.container.querySelector("[data-timeline-state]")?.getAttribute("data-timeline-state"),
  ).not.toBe("history-anchored");

  await act(() => {
    releaseJump?.();
  });
  await vi.waitFor(() => {
    expect(screen.container.textContent).not.toContain("Loading conversation");
  });
  expect(screen.container.textContent).not.toContain("Live reply");
  expect(screen.container.textContent).toContain("No messages yet");
});

it("applies an attachment-only search jump without staying on Loading", async () => {
  using _history = isolatedHistory();
  using _focus = focusMainForTest();
  const base = timelineItem("attachment", 1, secondBinding, { type: "user_message", text: "" });
  const attachment = {
    ...base,
    textPreview: "report.txt",
    item: {
      ...base.item,
      text: "",
      attachments: [
        {
          type: "file" as const,
          id: "report",
          name: "report.txt",
          mimeType: "text/plain",
          sizeBytes: 30,
        },
      ],
    },
  };
  const latest = vi.fn(() => new Promise<ReturnType<typeof timelineWindow>>(() => {}));
  let releaseJump: (() => void) | undefined;
  const windowAround = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
        releaseJump = () => resolve(timelineWindow([attachment], { conversationId: mainId }));
      }),
  );
  enqueuePendingHistoryJump({
    environmentId,
    conversationId: mainId,
    anchor: { bindingId: attachment.bindingId, turnItemId: attachment.turnItemId },
  });

  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ height: 400, width: 600 }}>
        <ConversationTimelineContent
          conversationId={mainId}
          environmentId={environmentId}
          visible
          source={{
            kind: "native",
            hasActiveBinding: true,
            queries: { latest, windowAround },
          }}
          readState={null}
          dispatch={vi.fn()}
          requestId={() => "request"}
          renderHeader={(controls) => (
            <Destination conversationId={mainId} visible controls={controls} />
          )}
        />
      </div>
    </GTProvider>,
  );

  await expect.element(screen.getByText("Loading conversation…", { exact: true })).toBeVisible();
  await vi.waitFor(() => expect(windowAround).toHaveBeenCalledOnce());
  expect(screen.container.textContent).not.toContain("report.txt");

  await act(() => {
    releaseJump?.();
  });
  await expect.element(screen.getByRole("button", { name: "Preview report.txt" })).toBeVisible();
  expect(
    screen.container
      .querySelector("[data-timeline-source-status]")
      ?.getAttribute("data-timeline-source-status"),
  ).not.toBe("loading");
});

it("clears a cached transcript when a later window is legitimately empty", async () => {
  using _history = isolatedHistory();
  using _focus = focusMainForTest();
  const hit = { ...timelineItem("Known card", 2, firstBinding), conversationId: mainId };
  const latest = vi
    .fn<() => Promise<ReturnType<typeof timelineWindow>>>()
    .mockResolvedValueOnce(timelineWindow([hit], { conversationId: mainId }))
    .mockResolvedValue(timelineWindow([], { conversationId: mainId }));
  const view = (shown: boolean) =>
    shown ? (
      <GTProvider locale="en" translations={{ en: {} }}>
        <div style={{ height: 400, width: 600 }}>
          <ConversationTimelineContent
            conversationId={mainId}
            environmentId={environmentId}
            visible
            source={{
              kind: "native",
              hasActiveBinding: true,
              queries: { latest, windowAround: vi.fn() },
            }}
            readState={null}
            dispatch={vi.fn()}
            requestId={() => "request"}
            renderHeader={() => <header>Conversation header</header>}
          />
        </div>
      </GTProvider>
    ) : (
      <div />
    );

  await using screen = await render(view(true));
  await expect.element(screen.getByText("Known card", { exact: true })).toBeVisible();
  await screen.rerender(view(false));
  await screen.rerender(view(true));
  expect(screen.container.textContent).toContain("Known card");
  expect(screen.container.textContent).not.toContain("Loading conversation");
  await vi.waitFor(() => {
    expect(screen.container.textContent).not.toContain("Known card");
  });

  await screen.rerender(view(false));
  await screen.rerender(view(true));
  expect(screen.container.textContent).not.toContain("Known card");
});

it("does not restore a transcript after its environment session changes", async () => {
  using _history = isolatedHistory();
  using _focus = focusMainForTest();
  const hit = { ...timelineItem("Known card", 2, firstBinding), conversationId: mainId };
  let releaseLatest: (() => void) | undefined;
  const latest = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
        releaseLatest = () => resolve(timelineWindow([hit], { conversationId: mainId }));
      }),
  );
  const view = (shown: boolean, retentionKey: string) =>
    shown ? (
      <GTProvider locale="en" translations={{ en: {} }}>
        <div style={{ height: 400, width: 600 }}>
          <ConversationTimelineContent
            conversationId={mainId}
            environmentId={environmentId}
            retentionKey={retentionKey}
            visible
            source={{
              kind: "native",
              hasActiveBinding: true,
              queries: { latest, windowAround: vi.fn() },
            }}
            readState={null}
            dispatch={vi.fn()}
            requestId={() => "request"}
            renderHeader={() => <header>Conversation header</header>}
          />
        </div>
      </GTProvider>
    ) : (
      <div />
    );

  await using screen = await render(view(true, "environment-1"));
  await act(() => {
    releaseLatest?.();
  });
  await expect.element(screen.getByText("Known card", { exact: true })).toBeVisible();
  await screen.rerender(view(true, "environment-2"));
  await screen.rerender(view(false, "environment-2"));
  latest.mockImplementation(() => new Promise(() => undefined));
  await screen.rerender(view(true, "environment-2"));
  expect(screen.container.textContent).not.toContain("Known card");
});

it("drops a late window when grants change on the same mounted timeline", async () => {
  using _history = isolatedHistory();
  const hit = { ...timelineItem("Known card", 2, firstBinding), conversationId: mainId };
  const stale = { ...timelineItem("Stale reply", 1, secondBinding), conversationId: mainId };
  let latestCalls = 0;
  const latest = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
        latestCalls += 1;
        if (latestCalls === 1) resolve(timelineWindow([hit], { conversationId: mainId }));
      }),
  );
  const releases: Array<() => void> = [];
  const windowAround = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
        releases.push(() => resolve(timelineWindow([stale], { conversationId: mainId })));
      }),
  );

  function Probe({ retentionKey }: { readonly retentionKey: string | null }) {
    const history = useTimelineWindow({
      conversationId: mainId,
      enabled: true,
      visible: true,
      queries: { latest, windowAround },
      liveItems: undefined,
      committed: null,
      retentionKey,
    });
    const jump = () => {
      void history.run({
        kind: "jump",
        target: { bindingId: stale.bindingId, turnItemId: stale.turnItemId },
      });
    };
    return (
      <div>
        <button type="button" onClick={jump}>
          Jump in fixture
        </button>
        {history.window.items.map((item) => (
          <p key={timelineItemKey(item)}>{item.textPreview}</p>
        ))}
      </div>
    );
  }

  await using screen = await render(<Probe retentionKey="session-a" />);
  await expect.element(screen.getByText("Known card", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Jump in fixture" }).click();
  await vi.waitFor(() => expect(windowAround).toHaveBeenCalledOnce());

  await screen.rerender(<Probe retentionKey={null} />);
  expect(screen.container.textContent).not.toContain("Known card");
  await act(() => {
    releases[0]?.();
  });
  expect(screen.container.textContent).not.toContain("Known card");
  expect(screen.container.textContent).not.toContain("Stale reply");

  await screen.rerender(<Probe retentionKey="session-a" />);
  expect(screen.container.textContent).toContain("Known card");
  expect(screen.container.textContent).not.toContain("Stale reply");
  await vi.waitFor(() => expect(windowAround).toHaveBeenCalledTimes(2));

  await screen.rerender(<Probe retentionKey="session-b" />);
  expect(screen.container.textContent).not.toContain("Known card");
  await act(() => {
    releases[1]?.();
  });
  expect(screen.container.textContent).not.toContain("Stale reply");
  expect(screen.container.textContent).not.toContain("Known card");
});

it("drops a late window when the conversation changes on the same mounted timeline", async () => {
  using _history = isolatedHistory();
  const hit = { ...timelineItem("Known card", 2, firstBinding), conversationId: mainId };
  const stale = { ...timelineItem("Stale reply", 1, secondBinding), conversationId: mainId };
  let latestCalls = 0;
  const latest = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
        latestCalls += 1;
        if (latestCalls === 1) resolve(timelineWindow([hit], { conversationId: mainId }));
      }),
  );
  let releaseWindow: (() => void) | undefined;
  const windowAround = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
        releaseWindow = () => resolve(timelineWindow([stale], { conversationId: mainId }));
      }),
  );

  function Probe({ conversationId }: { readonly conversationId: ConversationId }) {
    const history = useTimelineWindow({
      conversationId,
      enabled: true,
      visible: true,
      queries: { latest, windowAround },
      liveItems: undefined,
      committed: null,
      retentionKey: "session-a",
    });
    const jump = () => {
      void history.run({
        kind: "jump",
        target: { bindingId: stale.bindingId, turnItemId: stale.turnItemId },
      });
    };
    return (
      <div>
        <button type="button" onClick={jump}>
          Jump in fixture
        </button>
        {history.window.items.map((item) => (
          <p key={timelineItemKey(item)}>{item.textPreview}</p>
        ))}
      </div>
    );
  }

  await using screen = await render(<Probe conversationId={mainId} />);
  await expect.element(screen.getByText("Known card", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Jump in fixture" }).click();
  await vi.waitFor(() => expect(windowAround).toHaveBeenCalledOnce());

  await screen.rerender(<Probe conversationId={forkId} />);
  expect(screen.container.textContent).not.toContain("Known card");
  await act(() => {
    releaseWindow?.();
  });
  expect(screen.container.textContent).not.toContain("Stale reply");

  await screen.rerender(<Probe conversationId={mainId} />);
  expect(screen.container.textContent).toContain("Known card");
  expect(screen.container.textContent).not.toContain("Stale reply");
});

it("replays a jump onto the history generation that is current when it returns", async () => {
  using _history = isolatedHistory();
  const hit = { ...timelineItem("Known card", 2, firstBinding), conversationId: mainId };
  const oldHistory = { ...timelineItem("Old history", 1, secondBinding), conversationId: mainId };
  const newHistory = { ...timelineItem("New history", 1, secondBinding), conversationId: mainId };
  let latestCalls = 0;
  const latest = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
        latestCalls += 1;
        if (latestCalls === 1) resolve(timelineWindow([hit], { conversationId: mainId }));
      }),
  );
  const releases: Array<() => void> = [];
  const windows = [oldHistory, newHistory];
  const windowAround = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
        const page = windows[releases.length] ?? newHistory;
        releases.push(() => resolve(timelineWindow([page], { conversationId: mainId })));
      }),
  );

  function Probe({ historyEpoch }: { readonly historyEpoch: string }) {
    const history = useTimelineWindow({
      conversationId: mainId,
      enabled: true,
      visible: true,
      queries: { latest, windowAround },
      liveItems: undefined,
      committed: null,
      retentionKey: "session-a",
      historyEpoch,
    });
    const jump = () => {
      void history.run({
        kind: "jump",
        target: { bindingId: newHistory.bindingId, turnItemId: newHistory.turnItemId },
      });
    };
    return (
      <div>
        <button type="button" onClick={jump}>
          Jump in fixture
        </button>
        {history.window.items.map((item) => (
          <p key={timelineItemKey(item)}>{item.textPreview}</p>
        ))}
      </div>
    );
  }

  await using screen = await render(<Probe historyEpoch="epoch-1" />);
  await expect.element(screen.getByText("Known card", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Jump in fixture" }).click();
  await vi.waitFor(() => expect(windowAround).toHaveBeenCalledOnce());

  await screen.rerender(<Probe historyEpoch="epoch-2" />);
  await act(() => {
    releases[0]?.();
  });
  expect(screen.container.textContent).not.toContain("Old history");
  await vi.waitFor(() => expect(windowAround).toHaveBeenCalledTimes(2));
  await act(() => {
    releases[1]?.();
  });
  await expect.element(screen.getByText("New history", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Old history");
});

it("does not adopt an old jump or stay on Loading when the history epoch changes first", async () => {
  using _history = isolatedHistory();
  using _focus = focusMainForTest();
  const stale = { ...timelineItem("Stale epoch", 1, secondBinding), conversationId: mainId };
  const hit = { ...timelineItem("Search hit", 2, firstBinding), conversationId: mainId };
  enqueuePendingHistoryJump({
    environmentId,
    conversationId: mainId,
    anchor: { bindingId: hit.bindingId, turnItemId: hit.turnItemId },
  });
  using _jump = {
    [Symbol.dispose]() {
      enqueuePendingHistoryJump(null);
    },
  };
  const releases: Array<() => void> = [];
  const pages = [stale, hit];
  const windowAround = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
        const page = pages[releases.length] ?? hit;
        releases.push(() => resolve(timelineWindow([page], { conversationId: mainId })));
      }),
  );
  const latest = vi.fn(() => new Promise<ReturnType<typeof timelineWindow>>(() => {}));

  function Probe({ historyEpoch }: { readonly historyEpoch: string }) {
    return (
      <GTProvider locale="en" translations={{ en: {} }}>
        <div style={{ height: 400, width: 600 }}>
          <ConversationTimelineContent
            conversationId={mainId}
            environmentId={environmentId}
            historyEpoch={historyEpoch}
            visible
            source={{
              kind: "native",
              hasActiveBinding: true,
              queries: { latest, windowAround },
            }}
            readState={null}
            dispatch={vi.fn()}
            requestId={() => "request"}
            renderHeader={(controls) => (
              <Destination conversationId={mainId} visible controls={controls} />
            )}
          />
        </div>
      </GTProvider>
    );
  }

  const sourceStatus = (screen: { container: HTMLElement }) =>
    screen.container
      .querySelector("[data-timeline-source-status]")
      ?.getAttribute("data-timeline-source-status");

  await using screen = await render(<Probe historyEpoch="epoch-1" />);
  await expect.element(screen.getByText("Loading conversation…")).toBeVisible();
  await vi.waitFor(() => expect(windowAround).toHaveBeenCalledOnce());
  expect(screen.container.textContent).not.toContain("Search hit");
  expect(screen.container.textContent).not.toContain("Stale epoch");
  expect(latest).not.toHaveBeenCalled();

  await screen.rerender(<Probe historyEpoch="epoch-2" />);
  await vi.waitFor(() => expect(windowAround).toHaveBeenCalledTimes(2));
  expect(screen.container.textContent).toContain("Loading conversation");
  expect(screen.container.textContent).not.toContain("Stale epoch");
  expect(screen.container.textContent).not.toContain("Return to latest");
  expect(latest).not.toHaveBeenCalled();

  await act(() => {
    releases[1]?.();
  });
  await expect.element(screen.getByText("Search hit", { exact: true })).toBeVisible();
  expect(sourceStatus(screen)).not.toBe("loading");
  expect(screen.container.textContent).not.toContain("Stale epoch");
  expect(screen.container.textContent).not.toContain("Loading conversation");

  await act(() => {
    releases[0]?.();
  });
  expect(screen.container.textContent).toContain("Search hit");
  expect(screen.container.textContent).not.toContain("Stale epoch");
  expect(windowAround).toHaveBeenCalledTimes(2);
  expect(latest).not.toHaveBeenCalled();
  expect(sourceStatus(screen)).not.toBe("loading");
});

it("does not render cached text while grants are unconfirmed", async () => {
  using _history = isolatedHistory();
  const hit = { ...timelineItem("Known card", 2, firstBinding), conversationId: mainId };
  let latestCalls = 0;
  const latest = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
        latestCalls += 1;
        if (latestCalls === 1) resolve(timelineWindow([hit], { conversationId: mainId }));
      }),
  );
  const view = (retentionKey: string | null) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ height: 400, width: 600 }}>
        <ConversationTimelineContent
          conversationId={mainId}
          environmentId={environmentId}
          retentionKey={retentionKey}
          visible
          source={{
            kind: "native",
            hasActiveBinding: true,
            queries: { latest, windowAround: vi.fn() },
          }}
          readState={null}
          dispatch={vi.fn()}
          requestId={() => "request"}
          renderHeader={() => <header>Conversation header</header>}
        />
      </div>
    </GTProvider>
  );

  await using screen = await render(view("session-a"));
  await expect.element(screen.getByText("Known card", { exact: true })).toBeVisible();

  await screen.rerender(view(null));
  expect(screen.container.textContent).not.toContain("Known card");

  await screen.rerender(<div />);
  await screen.rerender(view(null));
  expect(screen.container.textContent).not.toContain("Known card");

  await screen.rerender(<div />);
  await screen.rerender(view("session-a"));
  expect(screen.container.textContent).toContain("Known card");

  await screen.rerender(<div />);
  await screen.rerender(view("session-b"));
  expect(screen.container.textContent).not.toContain("Known card");
});

it.each([false, true])(
  "keeps a queued jump through initial loading (parked: %s)",
  async (parked) => {
    using _history = isolatedHistory();
    using _focus = focusMainForTest();
    const tail = { ...timelineItem("Live reply", 2, firstBinding), conversationId: mainId };
    const hit = { ...timelineItem("Search hit", 1, secondBinding), conversationId: mainId };
    const latest = vi.fn(() => new Promise<ReturnType<typeof timelineWindow>>(() => {}));
    let releaseJump: (() => void) | undefined;
    const windowAround = vi.fn(
      () =>
        new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
          releaseJump = () => resolve(timelineWindow([hit], { conversationId: mainId }));
        }),
    );
    enqueuePendingHistoryJump({
      environmentId,
      conversationId: mainId,
      anchor: { bindingId: hit.bindingId, turnItemId: hit.turnItemId },
    });

    const timeline = (visible: boolean) => (
      <GTProvider locale="en" translations={{ en: {} }}>
        <div style={{ height: visible ? 400 : 0, width: 600, overflow: "hidden" }}>
          <ConversationTimelineContent
            conversationId={mainId}
            environmentId={environmentId}
            visible={visible}
            source={{
              kind: "native",
              hasActiveBinding: true,
              queries: { latest, windowAround },
            }}
            readState={null}
            dispatch={vi.fn()}
            requestId={() => "request"}
            renderHeader={(controls) => (
              <Destination conversationId={mainId} visible={visible} controls={controls} />
            )}
          />
        </div>
      </GTProvider>
    );
    await using screen = await render(timeline(true));

    const timelineState = () =>
      screen.container.querySelector("[data-timeline-state]")?.getAttribute("data-timeline-state");

    await expect.element(screen.getByText("Loading conversation…", { exact: true })).toBeVisible();
    expect(
      screen.container
        .querySelector("[data-timeline-source-status]")
        ?.getAttribute("data-timeline-source-status"),
    ).toBe("loading");
    expect(timelineState()).toBe("loading");
    expect(screen.container.textContent).not.toContain("Live reply");
    expect(screen.container.textContent).not.toContain("Return to latest");
    await vi.waitFor(() => expect(windowAround).toHaveBeenCalledOnce());
    expect(screen.container.textContent).not.toContain(tail.textPreview);
    expect(timelineState()).not.toBe("history-anchored");

    if (parked) {
      await screen.rerender(timeline(false));
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldClearNativeTimers: true });
      try {
        await act(() => releaseJump?.());
        await act(() => vi.advanceTimersByTimeAsync(2_100));
        expect(latest).not.toHaveBeenCalled();
        expect(screen.container.textContent).not.toContain("Could not locate that message.");
      } finally {
        vi.useRealTimers();
      }
      await screen.rerender(timeline(true));
    } else {
      await act(() => releaseJump?.());
    }
    await expect.element(screen.getByText("Search hit", { exact: true })).toBeVisible();
    expect(windowAround).toHaveBeenCalledOnce();
    expect(timelineState()).toBe("history-anchored");
  },
);

it("does not abort an in-flight first load when a jump arrives", async () => {
  using _history = isolatedHistory();
  using _focus = focusMainForTest();
  const tail = { ...timelineItem("Live reply", 2, firstBinding), conversationId: mainId };
  const hit = { ...timelineItem("Search hit", 1, secondBinding), conversationId: mainId };
  let releaseLatest: (() => void) | undefined;
  let firstSignal: AbortSignal | undefined;
  const latest = vi.fn((signal: AbortSignal) => {
    firstSignal = signal;
    return new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
      releaseLatest = () => resolve(timelineWindow([tail], { conversationId: mainId }));
    });
  });
  let releaseJump: (() => void) | undefined;
  const windowAround = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
        releaseJump = () => resolve(timelineWindow([hit], { conversationId: mainId }));
      }),
  );
  const view = (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ height: 400, width: 600 }}>
        <ConversationTimelineContent
          conversationId={mainId}
          environmentId={environmentId}
          visible
          source={{
            kind: "native",
            hasActiveBinding: true,
            queries: { latest, windowAround },
          }}
          readState={null}
          dispatch={vi.fn()}
          requestId={() => "request"}
          renderHeader={(controls) => (
            <Destination conversationId={mainId} visible controls={controls} />
          )}
        />
      </div>
    </GTProvider>
  );

  await using screen = await render(view);
  const timelineState = () =>
    screen.container.querySelector("[data-timeline-state]")?.getAttribute("data-timeline-state");
  await vi.waitFor(() => expect(latest).toHaveBeenCalledOnce());
  expect(firstSignal?.aborted).toBe(false);
  expect(windowAround).not.toHaveBeenCalled();

  enqueuePendingHistoryJump({
    environmentId,
    conversationId: mainId,
    anchor: { bindingId: hit.bindingId, turnItemId: hit.turnItemId },
  });
  await screen.rerender(view);
  expect(firstSignal?.aborted).toBe(false);
  expect(screen.container.textContent).not.toContain("Live reply");
  expect(screen.container.textContent).not.toContain("Return to latest");
  expect(timelineState()).not.toBe("history-anchored");

  await act(() => {
    releaseLatest?.();
  });
  expect(firstSignal?.aborted).toBe(false);
  expect(screen.container.textContent).not.toContain("Live reply");
  expect(screen.container.textContent).not.toContain("No messages yet");
  expect(timelineState()).not.toBe("history-anchored");
  expect(
    screen.container
      .querySelector("[data-timeline-source-status]")
      ?.getAttribute("data-timeline-source-status"),
  ).toBe("loading");
  await vi.waitFor(() => expect(windowAround).toHaveBeenCalledOnce());

  await act(() => {
    releaseJump?.();
  });
  await expect.element(screen.getByText("Search hit", { exact: true })).toBeVisible();
  expect(firstSignal?.aborted).toBe(false);
  expect(screen.container.textContent).not.toContain("Live reply");
});

it("opens the latest messages after a cold jump fails to locate the hit", async () => {
  using _history = isolatedHistory();
  using _focus = focusMainForTest();
  const tail = { ...timelineItem("Live reply", 2, firstBinding), conversationId: mainId };
  const hit = { ...timelineItem("Search hit", 1, secondBinding), conversationId: mainId };
  let releaseLatest: (() => void) | undefined;
  const latest = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
        releaseLatest = () => resolve(timelineWindow([tail], { conversationId: mainId }));
      }),
  );
  let failJump: (() => void) | undefined;
  const windowAround = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((_resolve, reject) => {
        failJump = () => reject(new Error("missing"));
      }),
  );
  enqueuePendingHistoryJump({
    environmentId,
    conversationId: mainId,
    anchor: { bindingId: hit.bindingId, turnItemId: hit.turnItemId },
  });

  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ height: 400, width: 600 }}>
        <ConversationTimelineContent
          conversationId={mainId}
          environmentId={environmentId}
          visible
          source={{
            kind: "native",
            hasActiveBinding: true,
            queries: { latest, windowAround },
          }}
          readState={null}
          dispatch={vi.fn()}
          requestId={() => "request"}
          renderHeader={(controls) => (
            <Destination conversationId={mainId} visible controls={controls} />
          )}
        />
      </div>
    </GTProvider>,
  );

  await expect.element(screen.getByText("Loading conversation…", { exact: true })).toBeVisible();
  await vi.waitFor(() => expect(windowAround).toHaveBeenCalledOnce());
  expect(latest).not.toHaveBeenCalled();
  expect(screen.container.textContent).not.toContain("Live reply");
  expect(screen.container.textContent).not.toContain("Return to latest");

  await act(() => {
    failJump?.();
  });
  await expect
    .element(screen.getByText("Could not locate that message.", { exact: true }))
    .toBeVisible();
  expect(screen.container.textContent).not.toContain("Could not load the conversation");
  await vi.waitFor(() => expect(latest).toHaveBeenCalledOnce());
  expect(screen.container.textContent).not.toContain("Live reply");

  await act(() => {
    releaseLatest?.();
  });
  await expect.element(screen.getByText("Live reply", { exact: true })).toBeVisible();
  expect(screen.container.textContent).toContain("Could not locate that message.");
  expect(screen.container.textContent).not.toContain("Return to latest");
});

it("does not show Return to latest over an empty viewport, then opens latest", async () => {
  using _history = isolatedHistory();
  using _focus = focusMainForTest();
  const tail = { ...timelineItem("Live reply", 2, firstBinding), conversationId: mainId };
  const hit = { ...timelineItem("Search hit", 1, secondBinding), conversationId: mainId };
  let releaseLatest: (() => void) | undefined;
  const latest = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
        releaseLatest = () => resolve(timelineWindow([tail], { conversationId: mainId }));
      }),
  );
  let releaseJump: (() => void) | undefined;
  const windowAround = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
        releaseJump = () => resolve(timelineWindow([hit], { conversationId: mainId }));
      }),
  );
  enqueuePendingHistoryJump({
    environmentId,
    conversationId: mainId,
    anchor: { bindingId: hit.bindingId, turnItemId: hit.turnItemId },
  });
  const violations: string[] = [];

  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ height: 0, width: 600, overflow: "hidden" }}>
        <ConversationTimelineContent
          conversationId={mainId}
          environmentId={environmentId}
          visible
          source={{
            kind: "native",
            hasActiveBinding: true,
            queries: { latest, windowAround },
          }}
          readState={null}
          dispatch={vi.fn()}
          requestId={() => "request"}
          renderHeader={(controls) => (
            <Destination conversationId={mainId} visible controls={controls} />
          )}
        />
      </div>
    </GTProvider>,
  );
  const observer = new MutationObserver(() => {
    const hasReturn =
      screen.container.querySelector("[data-slot='conversation-timeline-return']") !== null;
    const anchor = screen.container.querySelector<HTMLElement>("[data-timeline-anchor]");
    const box = anchor?.getBoundingClientRect();
    const anchorVisible = Boolean(box && box.height >= 1 && box.width >= 1);
    if (hasReturn && !anchorVisible) violations.push("return-without-body");
  });
  observer.observe(screen.container, { subtree: true, childList: true, attributes: true });

  await vi.waitFor(() => expect(windowAround).toHaveBeenCalledOnce());
  expect(latest).not.toHaveBeenCalled();
  await act(() => {
    releaseJump?.();
  });
  expect(screen.container.textContent).toContain("Loading conversation");
  expect(screen.container.textContent).not.toContain("Return to latest");
  expect(screen.container.querySelector("[data-slot='conversation-timeline-return']")).toBeNull();

  await vi.waitFor(
    () => {
      expect(screen.container.textContent).toContain("Could not locate that message.");
      expect(latest).toHaveBeenCalled();
    },
    { timeout: 5000 },
  );
  expect(violations).toEqual([]);
  expect(screen.container.textContent).not.toContain("Return to latest");
  const viewport = screen.container.querySelector("div");
  if (viewport instanceof HTMLElement) viewport.style.height = "400px";
  await act(() => {
    releaseLatest?.();
  });
  await expect.element(screen.getByText("Live reply", { exact: true })).toBeVisible();
  expect(screen.container.textContent).toContain("Could not locate that message.");
  expect(screen.container.querySelector("[data-slot='conversation-timeline-return']")).toBeNull();
  observer.disconnect();
});

it("opens latest when a cold jump cannot complete", async () => {
  using _history = isolatedHistory();
  using _focus = focusMainForTest();
  const tail = { ...timelineItem("Live reply", 2, firstBinding), conversationId: mainId };
  const hit = { ...timelineItem("Search hit", 1, secondBinding), conversationId: mainId };
  let releaseLatest: (() => void) | undefined;
  const latest = vi.fn(
    () =>
      new Promise<ReturnType<typeof timelineWindow>>((resolve) => {
        releaseLatest = () => resolve(timelineWindow([tail], { conversationId: mainId }));
      }),
  );
  const windowAround = vi.fn(() => new Promise<ReturnType<typeof timelineWindow>>(() => {}));
  enqueuePendingHistoryJump({
    environmentId,
    conversationId: mainId,
    anchor: { bindingId: hit.bindingId, turnItemId: hit.turnItemId },
  });

  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ height: 400, width: 600 }}>
        <ConversationTimelineContent
          conversationId={mainId}
          environmentId={environmentId}
          visible
          source={{
            kind: "native",
            hasActiveBinding: true,
            queries: { latest, windowAround },
          }}
          readState={null}
          dispatch={vi.fn()}
          requestId={() => "request"}
          renderHeader={(controls) => (
            <Destination conversationId={mainId} visible controls={controls} />
          )}
        />
      </div>
    </GTProvider>,
  );

  await expect.element(screen.getByText("Loading conversation…", { exact: true })).toBeVisible();
  await vi.waitFor(() => expect(windowAround).toHaveBeenCalledOnce());
  expect(latest).not.toHaveBeenCalled();
  expect(screen.container.querySelector("[data-slot='conversation-timeline-return']")).toBeNull();

  await vi.waitFor(
    () => {
      expect(latest).toHaveBeenCalled();
      expect(screen.container.textContent).toContain("Could not locate that message.");
    },
    { timeout: 12000 },
  );
  expect(screen.container.querySelector("[data-slot='conversation-timeline-return']")).toBeNull();
  await act(() => {
    releaseLatest?.();
  });
  await expect.element(screen.getByText("Live reply", { exact: true })).toBeVisible();
  expect(screen.container.textContent).toContain("Could not locate that message.");
  expect(screen.container.querySelector("[data-slot='conversation-timeline-return']")).toBeNull();
});
