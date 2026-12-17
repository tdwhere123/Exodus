import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { ActivityFeedWorkspace } from "~/domains/work/activity/ActivityFeedWorkspace";
import { projectActivityFeed } from "~/domains/work/activity/activityProjection";
import { render } from "../../../render";

it("opens a gap from the widget and preserves the selected category across resizing", async () => {
  const subscriptionId = ObservationSubscriptionId.make("news");
  const target = { kind: "observation", subscriptionId } as const;
  const onInspectTarget = vi.fn();
  const onFloat = vi.fn();
  const projection = {
    ...projectActivityFeed({ domainState: emptyDomainProjectionState }),
    historyGaps: [
      {
        id: "obs-gap:news",
        subscriptionId,
        sourceKind: "external.news",
        sourceLabel: "News",
        gapReason: "private reason",
        coveredFromAt: null,
        coveredThroughAt: null,
        lastSyncAt: null,
        gapWindowLabel: "Yesterday",
        occurredAt: "2026-12-15T10:00:00Z",
        timestampLabel: "Dec 15, 10:00",
        alertSourceId: "external.news",
        alertIntensity: "silent" as const,
        target,
      },
    ],
  };
  const view = (compact: boolean) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ width: 328, height: 214 }}>
        <ActivityFeedWorkspace
          projection={projection}
          compact={compact}
          onFloat={onFloat}
          onInspectTarget={onInspectTarget}
        />
      </div>
    </GTProvider>
  );
  await using screen = await render(view(false), { router: false });
  await screen.getByText("Environment", { exact: true }).click();
  await screen.getByRole("button", { name: "Show as widget" }).click();
  expect(onFloat).toHaveBeenCalledOnce();
  await screen.rerender(view(true));
  await screen.getByRole("button", { name: /News.*History gap/ }).click();
  expect(onInspectTarget).toHaveBeenCalledWith(target, {
    sourceLabel: "News",
    title: "History gap",
  });
  await screen.rerender(view(false));
  await expect
    .element(screen.getByText("Environment", { exact: true }))
    .toHaveAttribute("aria-pressed", "true");
});
