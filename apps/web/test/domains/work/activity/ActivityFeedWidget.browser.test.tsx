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

it.each([false, true])(
  "recovers empty, failed and offline activity with compact=%s",
  async (compact) => {
    const projection = projectActivityFeed({ domainState: emptyDomainProjectionState });
    const refresh = vi.fn();
    const retry = vi.fn();
    const view = (status: "ready" | "error" | "offline" | "unbound") => (
      <GTProvider locale="en" translations={{ en: {} }}>
        <ActivityFeedWorkspace
          projection={projection}
          compact={compact}
          status={status}
          onRefreshAll={refresh}
          onRetry={retry}
        />
      </GTProvider>
    );
    await using screen = await render(view("ready"), { router: false });
    expect(refresh).not.toHaveBeenCalled();
    if (!compact) {
      await expect.element(screen.getByText(/Add subscriptions in Settings/)).toBeVisible();
      await screen.getByRole("button", { name: "Automations" }).click();
      await screen.getByRole("button", { name: "Show all categories" }).click();
      await expect
        .element(screen.getByRole("button", { name: "All", exact: true }))
        .toHaveAttribute("aria-pressed", "true");
    }
    await screen.getByRole("button", { name: "Refresh activity" }).click();
    expect(refresh).toHaveBeenCalledOnce();
    for (const [status, label] of [
      ["error", "Retry"],
      ["offline", "Reconnect"],
      ["unbound", "Check for host"],
    ] as const) {
      await screen.rerender(view(status));
      await expect.element(screen.getByText("No activity yet")).not.toBeInTheDocument();
      await screen.getByRole("button", { name: label }).click();
    }
    expect(retry).toHaveBeenCalledTimes(3);
    expect(refresh).toHaveBeenCalledOnce();
  },
);
