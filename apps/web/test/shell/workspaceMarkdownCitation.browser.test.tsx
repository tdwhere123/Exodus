import { formatHistoryLinkHref } from "@exodus/shared/historyLinks";
import { useSyncExternalStore } from "react";
import { expect, it, vi } from "vite-plus/test";

import { enqueuePendingHistoryJump } from "~/domains/conversation/history/historyNavigation";
import type { ConnectedConversationTimelineProps } from "~/domains/conversation/timeline/ConversationTimelineView";
import { timelineItemKey, timelineReadAnchor } from "~/domains/conversation/timeline/timelineState";
import { clearRetainedTimelineWindows } from "~/domains/conversation/timeline/useTimelineWindow";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { ConnectedConversationWorkspace } from "~/shell/ConnectedConversationWorkspace";
import { focusWorkspaceConversation } from "~/shell/workspace/useExodusWorkspaceActions";
import {
  environmentId,
  forkId,
  mainId,
  makeWorkspaceDomainState,
  sampleForkReply,
} from "../domains/conversation/conversationWorkspace.test-fixtures";
import {
  firstBinding,
  readState,
  timelineItem,
  timelineWindow,
} from "../domains/conversation/timeline/timeline.test-fixtures";
import { render } from "../render";

const target = sampleForkReply;
const later = Array.from({ length: 49 }, (_, index) => ({
  ...timelineItem(`Later Fork note ${index + 1}`, index + 2, target.bindingId),
  conversationId: forkId,
}));
const tail = later[later.length - 1]!;
const href = formatHistoryLinkHref({
  conversationId: forkId,
  bindingId: target.bindingId,
  turnItemId: target.turnItemId,
});
const mainReply = {
  ...timelineItem("main-citation", 1, firstBinding, {
    text: `See [the original decision](${href}).`,
  }),
  conversationId: mainId,
};
const forkLatest = async () => timelineWindow([target, ...later], { conversationId: forkId });
const mainLatest = async () => timelineWindow([mainReply], { conversationId: mainId });
const windowAround = vi.fn(async () => timelineWindow([target], { conversationId: forkId }));
const dispatch = vi.fn();

vi.mock(import("~/environments/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => environmentId,
  useEnvironmentProviders: () => new Map(),
}));
vi.mock(import("~/environments/exodus"), async (original) => ({
  ...(await original()),
  useExodusDomainProjection: () => ({
    status: "ready",
    state: makeWorkspaceDomainState(),
    error: null,
  }),
  useExodusDispatchCommand: () => dispatch,
}));
vi.mock(
  import("~/domains/conversation/rich-content/registry/RichContentHost"),
  async (original) => ({
    ...(await original()),
    useConversationRichViews: vi.fn(),
  }),
);
vi.mock(import("~/domains/conversation/header/ConversationHeader"), async (original) => ({
  ...(await original()),
  ConnectedConversationHeader: () => <></>,
}));
vi.mock(import("~/domains/conversation/history/ConversationSearchBar"), async (original) => ({
  ...(await original()),
  ConversationSearchBar: () => null,
}));

// Substitute only the transport/data and unrelated chrome. The workspace supplies
// the real Markdown click callback AND its real destination jump consumer via renderHeader.
vi.mock(import("~/domains/conversation/timeline/ConversationTimelineView"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    ConnectedConversationTimeline: (props: ConnectedConversationTimelineProps) => {
      const isFork = props.conversationId === forkId;
      return (
        <actual.ConversationTimelineContent
          conversationId={props.conversationId}
          environmentId={props.environmentId}
          visible={props.visible}
          source={{
            kind: "native",
            hasActiveBinding: true,
            queries: { latest: isFork ? forkLatest : mainLatest, windowAround },
          }}
          readState={readState({
            conversationId: props.conversationId,
            cursor: timelineReadAnchor(isFork ? tail : mainReply),
          })}
          dispatch={dispatch}
          requestId={() => "request"}
          onOpenHistoryLink={props.onOpenHistoryLink}
          renderHeader={props.renderHeader}
        />
      );
    },
  };
});

function Workspaces() {
  const active = useSyncExternalStore(
    defaultInteractionTargetStore.subscribe,
    () => defaultInteractionTargetStore.getActiveTarget()?.conversationId,
  );
  return (
    <>
      <button type="button" onClick={() => focusWorkspaceConversation(mainId)}>
        Read Main
      </button>
      <button type="button" onClick={() => focusWorkspaceConversation(forkId)}>
        Read Fork
      </button>
      {[forkId, mainId].map((conversationId) => (
        <div
          key={conversationId}
          hidden={conversationId !== active}
          style={{ height: 320, width: 600 }}
        >
          <ConnectedConversationWorkspace
            container="activity"
            visible={conversationId === active}
            resource={{ kind: "conversation", conversationId }}
          />
        </div>
      ))}
    </>
  );
}

function inViewport(row: Element | null | undefined) {
  const viewport = row
    ?.closest('[data-slot="conversation-timeline-list"]')
    ?.getBoundingClientRect();
  const bounds = row?.getBoundingClientRect();
  return !!(
    bounds &&
    viewport &&
    viewport.height > 0 &&
    bounds.height > 0 &&
    bounds.bottom > viewport.top &&
    bounds.top < viewport.bottom
  );
}

it("clicking Main's Markdown citation reveals the exact offscreen turn in an already-open Fork", async () => {
  const previous = defaultInteractionTargetStore.getActiveTarget();
  clearRetainedTimelineWindows();
  enqueuePendingHistoryJump(null);
  defaultInteractionTargetStore.setExplicitTarget({ conversationId: forkId }, "user-select");
  try {
    await using screen = await render(<Workspaces />);
    const row = (text: string) =>
      Array.from(screen.container.querySelectorAll('[data-slot="conversation-timeline-row"]')).find(
        (element) => element.textContent?.includes(text),
      );
    await expect.poll(() => inViewport(row(tail.textPreview))).toBe(true);
    expect(inViewport(row(target.textPreview))).toBe(false);
    await screen.getByRole("button", { name: "Read Main" }).click();
    await screen.getByRole("button", { name: "Read Fork" }).click();
    await expect.poll(() => inViewport(row(tail.textPreview))).toBe(true);
    expect(inViewport(row(target.textPreview))).toBe(false);
    expect(windowAround).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Read Main" }).click();
    await screen.getByRole("button", { name: "the original decision" }).click();
    expect(defaultInteractionTargetStore.getActiveTarget()?.conversationId).toBe(forkId);
    await expect.poll(() => windowAround.mock.calls.length).toBe(1);
    expect(windowAround).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        conversationId: forkId,
        bindingId: target.bindingId,
        turnItemId: target.turnItemId,
      }),
      expect.any(AbortSignal),
    );
    await expect
      .poll(() => {
        const anchored = screen.container.querySelector("[data-timeline-anchor]");
        return (
          anchored?.getAttribute("data-timeline-anchor") === timelineItemKey(target) &&
          anchored.textContent?.includes(target.textPreview) &&
          inViewport(anchored)
        );
      })
      .toBe(true);
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    defaultInteractionTargetStore.setExplicitTarget(previous, "user-select");
    enqueuePendingHistoryJump(null);
    clearRetainedTimelineWindows();
  }
});
