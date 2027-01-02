import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { EnvironmentId, RequestId } from "@exodus/contracts/protocol/identity";
import { MobileTimeline } from "~/mobile/conversation/MobileTimeline";
import {
  deriveViewportReadTarget,
  isViewportReadTargetVisible,
  type ViewportReadTarget,
} from "~/domains/conversation/timeline/readCursorController";
import {
  buildTimelineRows,
  openTimelineWindow,
  timelineReadAnchor,
} from "~/domains/conversation/timeline/timelineState";
import {
  conversationId,
  timelineItem,
  timelineWindow,
} from "../domains/conversation/timeline/timeline.test-fixtures";
import { act, fakeTimers, render } from "../render";
import "~/mobile/mobileScreens.css";

const { dispatch } = vi.hoisted(() => ({ dispatch: vi.fn() }));
vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<typeof import("~/environments/exodus")>()),
  useExodusDispatchCommand: () => dispatch,
}));
vi.mock("~/environments/access", async (original) => ({
  ...(await original<typeof import("~/environments/access")>()),
  useEnvironmentScope: () => true,
}));

const environmentId = EnvironmentId.make("mobile-read-test");
function scene(
  target: ViewportReadTarget,
  visible: boolean,
  rows: ReturnType<typeof buildTimelineRows>,
  options: {
    readonly anchored?: boolean;
    readonly otherEnvironment?: boolean;
    readonly blocked?: boolean;
    readonly handoff?: { requestId: RequestId; messageId: string; text: string; attachments: [] };
    readonly returnToLatest?: () => void;
  } = {},
) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ height: 390, width: 320, display: "flex", flexDirection: "column" }}>
        <MobileTimeline
          conversationId={conversationId}
          environmentId={environmentId}
          visible={visible}
          items={[]}
          canonicalRows={rows}
          missingHandoffs={options.handoff ? [options.handoff] : []}
          isMainConversation
          resolveRoomBotName={undefined}
          renderRichContentSlot={undefined}
          onOpenTimelineAnchor={undefined}
          runtimeRequestStatusById={undefined}
          renderRoomContent={undefined}
          onApproveDecision={() => {}}
          readContext={{
            environmentId: options.otherEnvironment
              ? EnvironmentId.make("another-host")
              : environmentId,
            conversationId,
            target,
            isViewingHistory: Boolean(options.anchored),
            isReadBlocked: () => Boolean(options.blocked),
            returnToLatest: options.returnToLatest ?? (() => {}),
          }}
        />
      </div>
    </GTProvider>
  );
}
const advanceDwell = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
it("only advances an actual final visible message after dwell, not accepted-only or wrong Host", async () => {
  await page.viewport(390, 844);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  dispatch.mockReset();
  dispatch.mockImplementation(async (_env: EnvironmentId, envelope: CommandEnvelope) => ({
    _tag: "Success",
    value: {
      command: envelope.command,
      requestId: envelope.requestId,
      outcome: { kind: "success" },
    },
  }));
  const user = timelineItem("mobile-read-user", 1, undefined, {
    type: "user_message",
    text: "Sent",
  });
  const answer = timelineItem("mobile-read-answer", 2, undefined, { text: "Read this response" });
  const rows = buildTimelineRows(
    openTimelineWindow(timelineWindow([user, answer]), "live"),
    () => undefined,
    true,
  );
  const target = deriveViewportReadTarget([user, answer], [], null, null);
  const none = deriveViewportReadTarget([], [], null, null);
  try {
    using _timers = fakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    await using screen = await render(
      scene(none, true, [], {
        handoff: {
          requestId: RequestId.make("handoff"),
          messageId: String(user.messageId),
          text: "Sent",
          attachments: [],
        },
      }),
    );
    await expect.element(screen.getByText("Sent")).toBeVisible();
    await advanceDwell(1150);
    expect(dispatch).not.toHaveBeenCalled();
    await screen.rerender(scene(target, true, rows, { otherEnvironment: true }));
    await advanceDwell(1150);
    expect(dispatch).not.toHaveBeenCalled();
    await screen.rerender(scene(target, false, rows));
    await expect.element(screen.getByText("Read this response")).toBeVisible();
    await advanceDwell(1150);
    expect(dispatch).not.toHaveBeenCalled();
    await screen.rerender(scene(target, true, rows, { blocked: true }));
    await advanceDwell(1150);
    expect(dispatch).not.toHaveBeenCalled();
    screen.container.inert = true;
    await screen.rerender(scene(target, true, rows));
    await advanceDwell(1150);
    expect(dispatch).not.toHaveBeenCalled();
    screen.container.inert = false;
    await screen.rerender(scene(target, true, rows));
    await advanceDwell(350);
    expect(dispatch).not.toHaveBeenCalled();
    const viewport = screen.container.querySelector<HTMLElement>(
      '[data-mobile-part="timeline-list"]',
    )!;
    expect(isViewportReadTargetVisible(viewport, target)).toBe(true);
    await advanceDwell(1000);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toBe(environmentId);
    expect(dispatch.mock.calls[0]?.[1]).toMatchObject({
      command: "conversation.markRead",
      payload: { conversationId, anchor: timelineReadAnchor(answer) },
    });
    await advanceDwell(1150);
    expect(dispatch).toHaveBeenCalledTimes(1);
  } finally {
    visibility.mockRestore();
  }
});

it("returns to the actual live window rather than marking a history anchor as read", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  dispatch.mockReset();
  const answer = timelineItem("mobile-history-answer", 1, undefined, { text: "Older reply" });
  const rows = buildTimelineRows(
    openTimelineWindow(timelineWindow([answer]), "anchored"),
    () => undefined,
    true,
  );
  const target = deriveViewportReadTarget([answer], [], null, null);
  const returnToLatest = vi.fn();
  try {
    using _timers = fakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    await using screen = await render(
      scene(target, true, rows, { anchored: true, returnToLatest }),
    );
    await expect.element(screen.getByText("Older reply")).toBeVisible();
    await advanceDwell(1200);
    expect(dispatch).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Jump to latest" }).click();
    expect(returnToLatest).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    visibility.mockRestore();
  }
});
