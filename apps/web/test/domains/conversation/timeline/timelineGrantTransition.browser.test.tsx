import { startTransition, Suspense, useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import type { TimelineQueries } from "~/domains/conversation/timeline/timelineQueries";
import {
  clearRetainedTimelineWindows,
  useTimelineWindow,
} from "~/domains/conversation/timeline/useTimelineWindow";

import { act, render } from "../../../render";
import { conversationId, timelineItem, timelineWindow } from "./timeline.test-fixtures";

it("keeps the committed jump alive when an alternate grant renders but never commits", async () => {
  clearRetainedTimelineWindows();
  const visible = timelineItem("Visible message", 0);
  const hit = timelineItem("Jump result", 1);
  const response = Promise.withResolvers<ReturnType<typeof timelineWindow>>();
  const windowAround = vi.fn<TimelineQueries["windowAround"]>(() => response.promise);
  const queries: TimelineQueries = {
    latest: async () => timelineWindow([visible]),
    windowAround,
  };
  const triedAlternate = vi.fn();
  const waiting = new Promise<never>(() => {});

  function Timeline({ grant }: { readonly grant: string }) {
    const history = useTimelineWindow({
      conversationId,
      enabled: true,
      visible: true,
      queries,
      liveItems: undefined,
      committed: null,
      retentionKey: grant,
    });
    if (grant === "alternate") {
      triedAlternate();
      throw waiting;
    }
    return (
      <>
        <button
          onClick={() =>
            void history.run({
              kind: "jump",
              target: { bindingId: hit.bindingId, turnItemId: hit.turnItemId },
            })
          }
        >
          Open result
        </button>
        {history.window.items.map((item) => (
          <p key={item.turnItemId}>{item.textPreview}</p>
        ))}
      </>
    );
  }

  function Shell() {
    const [grant, setGrant] = useState("current");
    return (
      <>
        <button onClick={() => startTransition(() => setGrant("alternate"))}>
          Try another grant
        </button>
        <button onClick={() => setGrant("current")}>Stay here</button>
        <Suspense fallback={<span>Resolving grant</span>}>
          <Timeline grant={grant} />
        </Suspense>
      </>
    );
  }

  await using screen = await render(<Shell />, { router: false });
  await expect.element(screen.getByText("Visible message")).toBeVisible();
  await screen.getByRole("button", { name: "Open result" }).click();
  await vi.waitFor(() => expect(windowAround).toHaveBeenCalledOnce());
  const [, signal] = windowAround.mock.calls[0]!;

  await screen.getByRole("button", { name: "Try another grant" }).click();
  await vi.waitFor(() => expect(triedAlternate).toHaveBeenCalled());
  await expect.element(screen.getByText("Visible message")).toBeVisible();
  expect(signal.aborted).toBe(false);

  await screen.getByRole("button", { name: "Stay here" }).click();
  await act(() => response.resolve(timelineWindow([hit])));
  await expect.element(screen.getByText("Jump result")).toBeVisible();
  expect(windowAround).toHaveBeenCalledOnce();
});
