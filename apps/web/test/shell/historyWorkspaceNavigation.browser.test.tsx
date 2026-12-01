import type { ConversationId } from "@exodus/contracts/protocol/identity";
import type { HistoryLinkTarget } from "@exodus/shared/historyLinks";
import { formatHistoryLinkHref } from "@exodus/shared/historyLinks";
import { expect, it, vi } from "vite-plus/test";

import { readPendingHistoryJump } from "~/domains/conversation/history/historyNavigation";
import {
  ConversationTimelineContent,
  type TimelineSlotControls,
} from "~/domains/conversation/timeline/ConversationTimelineView";
import { timelineReadAnchor } from "~/domains/conversation/timeline/timelineState";
import {
  useOpenWorkspaceHistory,
  usePendingWorkspaceHistoryJump,
} from "~/shell/workspace/historyWorkspaceNavigation";
import { focusWorkspaceConversation } from "~/shell/workspace/useExodusWorkspaceActions";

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
import { render } from "../render";

vi.mock("~/shell/workspace/useExodusWorkspaceActions", () => ({
  focusWorkspaceConversation: vi.fn(),
}));

it("anchors a Markdown citation to an earlier Main Segment without focusing or dispatching", async () => {
  vi.mocked(focusWorkspaceConversation).mockClear();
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
  const latest = async () => timelineWindow([current], { conversationId: mainId });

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
  expect(windowAround).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ conversationId: mainId, bindingId, turnItemId }),
    expect.any(AbortSignal),
  );
  expect(focusWorkspaceConversation).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
});

function Citation({ target }: { readonly target: HistoryLinkTarget }) {
  const open = useOpenWorkspaceHistory();
  return (
    <button
      type="button"
      onClick={() =>
        open({
          target,
          environmentId,
          domainState: makeWorkspaceDomainState(),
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
    vi.mocked(focusWorkspaceConversation).mockClear();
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
