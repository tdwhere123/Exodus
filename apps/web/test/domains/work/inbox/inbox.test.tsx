import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { InboxAnchor } from "~/domains/work/inbox/InboxAnchor";
import { InboxCard } from "~/domains/work/inbox/InboxCard";
import { RightDockCardHost } from "~/domains/work/inbox/RightDockCardHost";
import {
  type InboxActivityEntry,
  type InboxPendingItem,
  type InboxRunningTask,
  resolveInboxAnchorIndicator,
} from "~/domains/work/inbox/inboxTypes";

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

function renderEn(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const samplePending: ReadonlyArray<InboxPendingItem> = [
  {
    id: "item-1",
    kind: "approval",
    summary: "Run database migration on staging workspace",
    sourceLabel: "Lin · Exodus",
    timestampLabel: "4m ago",
  },
  {
    id: "item-2",
    kind: "failed-automation",
    summary: "Morning digest failed with rate limit",
    sourceLabel: "Automation",
    timestampLabel: "19m ago",
  },
];

const sampleRunning: ReadonlyArray<InboxRunningTask> = [
  {
    id: "run-1",
    title: "Rebuild design token snapshot",
    sourceLabel: "Lin",
    elapsedLabel: "1m 42s",
  },
];

const sampleActivity: ReadonlyArray<InboxActivityEntry> = [
  {
    id: "act-1",
    summary: "Completed PR diff summary for workspace shell",
    sourceLabel: "Lin",
    timestampLabel: "12m ago",
    tone: "completed",
  },
];

describe("InboxAnchor", () => {
  it("resolves pending, running, and idle indicators strictly without mixing signals", () => {
    expect(resolveInboxAnchorIndicator(3, 2)).toBe("pending");
    expect(resolveInboxAnchorIndicator(0, 2)).toBe("running");
    expect(resolveInboxAnchorIndicator(0, 0)).toBe("idle");
  });

  it("renders a warm dot for pending items, a muted ring for running-only, and a plain icon at rest", () => {
    const pendingHtml = renderEn(
      <InboxAnchor onToggle={() => {}} open={false} pendingCount={2} runningCount={1} />,
    );
    expect(pendingHtml).toContain('data-indicator="pending"');
    expect(pendingHtml).toContain('data-slot="inbox-anchor-dot"');
    expect(pendingHtml).not.toContain('data-slot="inbox-anchor-ring"');
    expect(pendingHtml).toContain("2 waiting for you");
    expect(pendingHtml).toContain('aria-expanded="false"');
    expect(pendingHtml).not.toContain(" title=");

    const runningHtml = renderEn(
      <InboxAnchor onToggle={() => {}} open={false} pendingCount={0} runningCount={3} />,
    );
    expect(runningHtml).toContain('data-indicator="running"');
    expect(runningHtml).toContain('data-slot="inbox-anchor-ring"');
    expect(runningHtml).not.toContain('data-slot="inbox-anchor-dot"');
    expect(runningHtml).toContain("3 running");

    const idleHtml = renderEn(
      <InboxAnchor onToggle={() => {}} open pendingCount={0} runningCount={0} />,
    );
    expect(idleHtml).toContain('data-indicator="idle"');
    expect(idleHtml).toContain('data-open="true"');
    expect(idleHtml).toContain('aria-expanded="true"');
    expect(idleHtml).not.toContain('data-slot="inbox-anchor-dot"');
    expect(idleHtml).not.toContain('data-slot="inbox-anchor-ring"');
    expect(idleHtml).toContain(">Inbox</span>");
  });
});

describe("InboxCard", () => {
  it("renders Needs you with count and Activity with strictly zero count badge or unread dot", () => {
    const html = renderEn(
      <InboxCard
        activityEntries={sampleActivity}
        onApproveItem={() => {}}
        onClose={() => {}}
        onDismissItem={() => {}}
        onReturnToCompanion={() => {}}
        onReviewItem={() => {}}
        pendingItems={samplePending}
        returnLabel="Lin"
        runningTasks={sampleRunning}
      />,
    );

    expect(html).toContain('data-slot="inbox-card"');
    expect(html).toContain(">Inbox</h2>");
    expect(html).toContain('data-slot="inbox-return-button"');
    expect(html).toContain('aria-label="Return to Lin"');
    expect(html).toContain("Return</button>");
    expect(html).toContain('data-slot="inbox-close-button"');

    // Exactly one segmented count badge (for Needs you), never for Activity.
    expect(html.match(/data-slot="segmented-control-count"/gu)).toHaveLength(1);
    expect(html).toContain('data-slot="segmented-control-count">2</span>');

    expect(html).toContain("Run database migration on staging workspace");
    expect(html).toContain("Approve");
    expect(html).toContain("Review");
    expect(html).toContain("Dismiss");
    expect(html).not.toContain(" title=");
  });

  it("renders only available actions and keeps informational activity rows out of the tab order", () => {
    const pending = renderEn(
      <InboxCard
        activityEntries={[]}
        onApproveItem={() => {}}
        onDismissItem={() => {}}
        onReturnToCompanion={() => {}}
        pendingItems={[{ ...samplePending[0]!, canApprove: false, canDismiss: false }]}
        runningTasks={[]}
      />,
    );
    expect(pending).toContain('aria-label="Return to companion"');
    expect(pending).not.toContain('data-slot="inbox-pending-actions"');

    const activity = renderEn(
      <InboxCard
        activeTab="activity"
        activityEntries={sampleActivity}
        pendingItems={samplePending}
        runningTasks={sampleRunning}
      />,
    );
    expect(activity).not.toMatch(/<button[^>]*data-slot="inbox-(running|activity)-row"/u);
  });

  it("pins running tasks above the chronological activity log with zero unread dots", () => {
    const html = renderEn(
      <InboxCard
        activeTab="activity"
        activityEntries={sampleActivity}
        pendingItems={samplePending}
        runningTasks={sampleRunning}
      />,
    );

    const runningIdx = html.indexOf('data-slot="inbox-running-section"');
    const logIdx = html.indexOf('data-slot="inbox-activity-list"');
    expect(runningIdx).toBeGreaterThan(-1);
    expect(logIdx).toBeGreaterThan(runningIdx);
    expect(html).toContain("Rebuild design token snapshot");
    expect(html).toContain("1m 42s");
    expect(html).toContain("Completed PR diff summary for workspace shell");
    expect(html).not.toContain('data-slot="inbox-anchor-dot"');
    expect(html).not.toContain("unread");
  });

  it("renders calm empty, loading, and error states", () => {
    const emptyNeedsYou = renderEn(
      <InboxCard activityEntries={[]} pendingItems={[]} runningTasks={[]} />,
    );
    expect(emptyNeedsYou).toContain("Nothing waiting for you");

    const emptyActivity = renderEn(
      <InboxCard activeTab="activity" activityEntries={[]} pendingItems={[]} runningTasks={[]} />,
    );
    expect(emptyActivity).toContain("No recent activity");

    const loading = renderEn(
      <InboxCard
        activityEntries={[]}
        pendingItems={samplePending}
        runningTasks={[]}
        status="loading"
      />,
    );
    expect(loading).toContain('data-slot="skeleton"');
    expect(loading).not.toContain('data-slot="segmented-control-count"');

    const error = renderEn(
      <InboxCard
        activityEntries={[]}
        errorMessage="Inbox projection disconnected"
        onRetry={() => {}}
        pendingItems={[]}
        runningTasks={[]}
        status="error"
      />,
    );
    expect(error).toContain("Inbox projection disconnected");
    expect(error).toContain("Retry");
  });
});

describe("RightDockCardHost", () => {
  it("does not open before a measured dock or in-flow portal is available", () => {
    const html = renderEn(
      <RightDockCardHost
        activeSlot="inbox"
        companionContent={null}
        inboxContent={<div>Inbox Body</div>}
        mode="docked"
      />,
    );
    expect(html).not.toContain('data-slot="floating-details-card"');
  });

  it("hosts companion and inbox mutually exclusively inside one shared floating card frame", () => {
    const placement = { x: 500, right: 12, width: 300, y: 12, height: 540 };
    const companionHtml = renderEn(
      <RightDockCardHost
        activeSlot="companion"
        companionContent={<div>Companion Body</div>}
        inboxContent={<div>Inbox Body</div>}
        mode="docked"
        placement={placement}
      />,
    );
    expect(companionHtml.match(/data-slot="floating-details-card"/gu)).toHaveLength(1);
    expect(companionHtml.match(/data-ex-glass="dropdown"/gu)).toHaveLength(1);
    expect(companionHtml).toContain('data-content-key="companion"');
    expect(companionHtml).toContain("width:300px");
    expect(companionHtml).toContain("Companion Body");
    expect(companionHtml).not.toContain("Inbox Body");

    const inboxHtml = renderEn(
      <RightDockCardHost
        activeSlot="inbox"
        companionContent={<div>Companion Body</div>}
        inboxContent={<div>Inbox Body</div>}
        mode="docked"
        placement={{ ...placement, width: 312 }}
      />,
    );
    expect(inboxHtml.match(/data-slot="floating-details-card"/gu)).toHaveLength(1);
    expect(inboxHtml.match(/data-ex-glass="dropdown"/gu)).toHaveLength(1);
    expect(inboxHtml).toContain('data-content-key="inbox"');
    expect(inboxHtml).toContain("width:312px");
    expect(inboxHtml).toContain("Inbox Body");
    expect(inboxHtml).not.toContain("Companion Body");

    const closedHtml = renderEn(
      <RightDockCardHost
        activeSlot={null}
        companionContent={<div>Companion Body</div>}
        inboxContent={<div>Inbox Body</div>}
        mode="docked"
        placement={placement}
      />,
    );
    expect(closedHtml).not.toContain('data-slot="floating-details-card"');
  });
});
