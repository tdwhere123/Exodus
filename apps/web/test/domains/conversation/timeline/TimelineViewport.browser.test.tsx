// Install the commit counter before react-dom.
import { startCounting, stopCounting } from "../../../renderCounter";

import { GTProvider } from "gt-react";
import { expect, it } from "vite-plus/test";
import { ConversationTimelineContent } from "~/domains/conversation/timeline/ConversationTimelineContent";
import { render } from "../../../render";
import { makeRoomMessage } from "../room/delivery/roomDeliveryFixtures";
import { conversationId } from "./timeline.test-fixtures";

const translations = { en: {} };

function workspace(visible: boolean, tab: string, bodyText: string, count = 1) {
  return (
    <GTProvider locale="en" translations={translations}>
      <div style={{ width: 700, height: 420 }} inert={!visible}>
        <ConversationTimelineContent
          conversationId={conversationId}
          environmentId={null}
          visible={visible}
          source={{
            kind: "room",
            messages: Array.from({ length: count }, (_, i) =>
              makeRoomMessage(i + 1, {
                bodyText: i === count - 1 ? bodyText : "Earlier message " + (i + 1),
              }),
            ),
          }}
          readState={null}
          renderHeader={() => <span>{tab}</span>}
          dispatch={async () => {
            throw new Error("Unexpected read command");
          }}
          requestId={() => "request"}
        />
      </div>
    </GTProvider>
  );
}

it("skips parked list and row renders on workspace updates and catches up on reveal", async () => {
  await using screen = await render(workspace(true, "Chat", "first message"));
  const list = () => screen.container.querySelector('[data-slot="conversation-timeline-list"]');
  await expect.poll(() => list()?.textContent).toContain("first message");
  const retained = list();
  await screen.rerender(workspace(false, "Files", "first message"));
  startCounting();
  await screen.rerender(workspace(false, "Diff", "first message"));
  const { components } = stopCounting();
  expect(screen.container.textContent).toContain("Diff");
  expect(components.MountedTimeline).toBeGreaterThan(0);
  expect(
    Object.keys(components).filter((name) => /TimelineViewport|LegendList|TimelineRow/.test(name)),
  ).toEqual([]);
  await screen.rerender(workspace(false, "Diff", "updated while parked"));
  await screen.rerender(workspace(true, "Chat", "updated while parked"));
  expect(list()).toBe(retained);
  await expect.poll(() => list()?.textContent).toContain("updated while parked");
  await screen.rerender(workspace(true, "Chat", "visible update"));
  await expect.poll(() => list()?.textContent).toContain("visible update");
});

it("keeps a bounded Room window at the reader's position during tail updates", async () => {
  await using screen = await render(workspace(true, "Chat", "Live tail", 500));
  const list = screen.container.querySelector<HTMLElement>(
    '[data-slot="conversation-timeline-list"]',
  )!;
  await expect.poll(() => list.textContent).toContain("Live tail");
  expect(list.querySelectorAll("[data-room-row-key]").length).toBeLessThan(100);
  list.dispatchEvent(new WheelEvent("wheel", { deltaY: -1000, bubbles: true }));
  list.scrollTop = 0;
  await expect.poll(() => list.textContent).toContain("Earlier message 1");
  for (let i = 0; i < 3; i++) {
    await screen.rerender(workspace(true, "Chat", "Live tail " + i, 500));
    await new Promise(requestAnimationFrame);
  }
  expect(list.scrollTop).toBeLessThan(2);
  expect(list.textContent).not.toContain("Live tail");
});
