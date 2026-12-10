import type { TimelineWindowAroundResponse } from "@exodus/contracts/conversation";
import { ConversationId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";

import type { TimelineQueries } from "~/domains/conversation/timeline/timelineQueries";
import {
  clearRetainedTimelineWindows,
  useTimelineWindow,
} from "~/domains/conversation/timeline/useTimelineWindow";

import { render } from "../../../render";
import { timelineItem, timelineWindow } from "./timeline.test-fixtures";

function Probe({
  conversationId,
  queries,
}: {
  readonly conversationId: ConversationId;
  readonly queries: TimelineQueries;
}) {
  const history = useTimelineWindow({
    conversationId,
    enabled: true,
    visible: true,
    queries,
    liveItems: undefined,
    committed: null,
    retentionKey: "env:1:auth",
    historyEpoch: "",
  });

  return (
    <div
      data-testid="probe"
      data-ready={history.settled ? "true" : "false"}
      data-texts={history.window.items.map((entry) => entry.textPreview).join("|")}
    />
  );
}

it("bounds retainedTimelineWindows to an LRU cap of 12 and promotes hits", async () => {
  using _clearRetained = { [Symbol.dispose]: clearRetainedTimelineWindows };
  let pendingGate: Promise<void> | null = null;
  const makeQueries = (conversationId: ConversationId): TimelineQueries => ({
    latest: vi.fn(async (): Promise<TimelineWindowAroundResponse> => {
      if (pendingGate) await pendingGate;
      return {
        ...timelineWindow([{ ...timelineItem(`msg-${conversationId}`, 1), conversationId }]),
        conversationId,
      };
    }),
    windowAround: vi.fn(),
  });

  const conv = (n: number) => ConversationId.make(`conv-${n}`);
  const queriesById = new Map<ConversationId, TimelineQueries>();
  const getQueries = (id: ConversationId) => {
    let existing = queriesById.get(id);
    if (!existing) {
      existing = makeQueries(id);
      queriesById.set(id, existing);
    }
    return existing;
  };

  await using screen = await render(
    <Probe conversationId={conv(1)} queries={getQueries(conv(1))} />,
    {
      router: false,
    },
  );

  for (let i = 1; i <= 13; i += 1) {
    const id = conv(i);
    await screen.rerender(<Probe conversationId={id} queries={getQueries(id)} />);
    await vi.waitFor(() => {
      const node = screen.getByTestId("probe").element() as HTMLElement;
      expect(node.dataset.ready).toBe("true");
      expect(node.dataset.texts).toBe(`msg-conv-${i}`);
    });
  }

  // Promote conv-2 on hit so conv-3 becomes the oldest retained entry.
  await screen.rerender(<Probe conversationId={conv(2)} queries={getQueries(conv(2))} />);
  const hitConv2Node = screen.getByTestId("probe").element() as HTMLElement;
  expect(hitConv2Node.dataset.texts).toBe("msg-conv-2");
  await vi.waitFor(() => expect(hitConv2Node.dataset.ready).toBe("true"));

  // Adding conv-14 evicts conv-3 (LRU) while keeping conv-2 warm.
  await screen.rerender(<Probe conversationId={conv(14)} queries={getQueries(conv(14))} />);
  await vi.waitFor(() => {
    const node = screen.getByTestId("probe").element() as HTMLElement;
    expect(node.dataset.ready).toBe("true");
    expect(node.dataset.texts).toBe("msg-conv-14");
  });

  // Pause subsequent latest fetches so initial synchronous retention state is directly observable.
  let releasePending!: () => void;
  pendingGate = new Promise<void>((resolve) => {
    releasePending = resolve;
  });

  // conv-2 was promoted so it restores synchronously from the 12-entry LRU cache.
  await screen.rerender(<Probe conversationId={conv(2)} queries={getQueries(conv(2))} />);
  expect((screen.getByTestId("probe").element() as HTMLElement).dataset.texts).toBe("msg-conv-2");

  // conv-1 (evicted at conv-13) and conv-3 (evicted at conv-14) both missed cache and start blank.
  await screen.rerender(<Probe conversationId={conv(1)} queries={getQueries(conv(1))} />);
  expect((screen.getByTestId("probe").element() as HTMLElement).dataset.texts).toBe("");

  await screen.rerender(<Probe conversationId={conv(3)} queries={getQueries(conv(3))} />);
  expect((screen.getByTestId("probe").element() as HTMLElement).dataset.texts).toBe("");

  releasePending();
});
