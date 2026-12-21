// Install the commit counter before react-dom.
import { startCounting, stopCounting } from "../../../renderCounter";

import { GTProvider } from "gt-react";
import { expect, it } from "vite-plus/test";
import { ConversationTimelineContent } from "~/domains/conversation/timeline/ConversationTimelineContent";
import { render } from "../../../render";
import { makeRoomMessage } from "../room/delivery/roomDeliveryFixtures";
import { conversationId } from "./timeline.test-fixtures";

const translations = { en: {} };

function workspace(visible: boolean, tab: string, bodyText: string) {
  return (
    <GTProvider locale="en" translations={translations}>
      <div style={{ width: 700, height: 420 }} inert={!visible}>
        <ConversationTimelineContent
          conversationId={conversationId}
          environmentId={null}
          visible={visible}
          source={{ kind: "room", messages: [makeRoomMessage(1, { bodyText })] }}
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
