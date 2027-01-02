import { getComposerSendScope } from "@exodus/client-runtime/conversation/composer";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import { EnvironmentId, RequestId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import {
  TimelineAcceptedSend,
  TimelineMessage,
} from "~/domains/conversation/timeline/message/TimelineMessage";
import { useAcceptedComposerHandoffs } from "~/domains/conversation/timeline/message/useAcceptedComposerHandoffs";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { act, render } from "../../../../render";
import { conversationId, timelineItem } from "../timeline.test-fixtures";

vi.mock("~/environments/entities", () => ({ useAssistantMessageText: () => null }));
vi.mock("~/domains/conversation/markdown/blocks/ChatMarkdown", () => ({
  default: ({ text }: { readonly text: string }) => <p>{text}</p>,
}));

const environmentId = EnvironmentId.make("accepted-handoff-browser");
const scope = getComposerSendScope(environmentId, conversationId);
const store = createInteractionTargetStore({ storage: null });

function TestTimeline({
  items,
  target = conversationId,
}: {
  readonly items: readonly TimelineWindowItem[];
  readonly target?: typeof conversationId | null;
}) {
  const { missing: pending } = useAcceptedComposerHandoffs(environmentId, target, items, store);
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      {items.map((row) => (
        <TimelineMessage
          key={row.turnItemId}
          row={row}
          environmentId={null}
          visible
          latestKey={undefined}
          selectedCommittedTurn={null}
          selectionConversationId={undefined}
        />
      ))}
      {pending.map((handoff) => (
        <TimelineAcceptedSend key={handoff.requestId} handoff={handoff} />
      ))}
    </GTProvider>
  );
}

it("keeps accepted sends visible until exact history rows arrive in either order", async () => {
  const first = timelineItem("handoff-first", 1, undefined, {
    type: "user_message",
    text: "same words",
  });
  const second = timelineItem("handoff-second", 2, undefined, {
    type: "user_message",
    text: "same words",
  });
  const third = timelineItem("handoff-third", 3, undefined, {
    type: "user_message",
    text: "same words",
  });
  const accept = (row: TimelineWindowItem) => {
    const requestId = RequestId.make("request:" + row.turnItemId);
    store.setComposerSendState(
      scope,
      { phase: "accepted_running", requestId },
      {
        requestId,
        messageId: String(row.messageId),
        text: "same words",
        attachments: [],
      },
    );
  };
  try {
    await using screen = await render(<TestTimeline items={[]} />, { router: false });
    const bubbles = () =>
      screen.container.querySelectorAll('[data-slot="conversation-timeline-message"]');
    const transient = () => screen.container.querySelectorAll("[data-accepted-send]");
    await act(() => {
      accept(first);
      accept(second);
    });
    await expect.poll(() => bubbles().length).toBe(2);
    expect(transient()).toHaveLength(2);
    await screen.rerender(<TestTimeline items={[]} target={null} />);
    expect(transient()).toHaveLength(0);
    expect(store.getAcceptedHandoffs(scope)).toHaveLength(2);
    await screen.rerender(<TestTimeline items={[]} />);
    expect(transient()).toHaveLength(2);
    await screen.rerender(<TestTimeline items={[first]} />);
    await expect.poll(() => transient().length).toBe(1);
    expect(bubbles()).toHaveLength(2);
    expect(store.getAcceptedHandoffs(scope).map(({ messageId }) => messageId)).toEqual([
      String(second.messageId),
    ]);
    await screen.rerender(<TestTimeline items={[first, second, third]} />);
    await expect.poll(() => transient().length).toBe(0);
    expect(bubbles()).toHaveLength(3);
    await act(() => accept(third));
    expect(bubbles()).toHaveLength(3);
    expect(transient()).toHaveLength(0);
    await expect.poll(() => store.getAcceptedHandoffs(scope).length).toBe(0);
  } finally {
    store.reconcileAcceptedHandoffs(
      scope,
      new Set([first, second, third].map((row) => String(row.messageId))),
    );
  }
});
