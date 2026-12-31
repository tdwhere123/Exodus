import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { EntityVersion, EnvironmentId, RequestId } from "@exodus/contracts/protocol/identity";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../render";
import { AttentionWorkspace } from "~/domains/work/attention/AttentionResourceView";
import {
  enqueuePendingHistoryJump,
  readPendingHistoryJump,
} from "~/domains/conversation/history/historyNavigation";
import { useAttentionController } from "~/domains/work/attention/useAttentionController";
import { projectAttention } from "~/domains/work/attention/attentionController";
import {
  attentionThread,
  bindingFor,
  delivery,
  domainWithGrant,
  emptyObservation,
  grantRequest,
  runtimeRequest,
  timestamp,
  workItem,
} from "../attention/attentionFixtures";
import {
  ConnectedInboxControllerView,
  ConnectedInboxHost,
  type ConnectedInboxControllerViewProps,
} from "~/domains/work/inbox/ConnectedInboxHost";
import { InboxCard } from "~/domains/work/inbox/InboxCard";
import { NavigationInbox } from "~/domains/work/inbox/NavigationInbox";
import type { InboxPendingItem, RightDockSlot } from "~/domains/work/inbox/inboxTypes";

vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<typeof import("~/environments/exodus")>()),
  newExodusRequestId: () => RequestId.make("decision-from-inbox"),
}));
vi.mock("~/domains/work/attention/useAttentionController", () => ({
  useAttentionController: vi.fn(),
}));

function InboxHarness(
  props: Omit<
    ConnectedInboxControllerViewProps,
    "activeSlot" | "onActiveSlotChange" | "dock" | "companionContent"
  > & {
    readonly initialSlot: RightDockSlot;
  },
) {
  const [activeSlot, setActiveSlot] = useState(props.initialSlot);
  return (
    <ConnectedInboxControllerView
      {...props}
      activeSlot={activeSlot}
      onActiveSlotChange={setActiveSlot}
      companionContent={<span data-testid="companion">Build companion</span>}
      dock={{ mode: "docked", placement: { x: 500, right: 12, width: 300, y: 12, height: 540 } }}
    />
  );
}

it("routes workflow questions from Attention and Inbox to the exact run and question", async () => {
  const dispatch = vi.fn(async () => true);
  const question = {
    runId: "release-3",
    name: "approve-release",
    request: { title: "Ship the release?", choices: ["Ship release", "Hold release"] },
    askedAt: timestamp,
    thread: null,
  };
  const present = (waiting: boolean) => {
    const projection = projectAttention({
      domainState: emptyDomainProjectionState,
      observationState: emptyObservation,
      workflowQuestions: waiting ? [question] : [],
    });
    return (
      <>
        <InboxHarness
          initialSlot="inbox"
          projection={projection}
          dispatch={dispatch}
          onOpenResource={vi.fn()}
          onViewAllActivity={vi.fn()}
        />
        <AttentionWorkspace pendingItems={projection.card.pendingItems} dispatch={dispatch} />
      </>
    );
  };
  await using screen = await render(present(true));
  const choices = page.getByRole("button", { name: "Ship release" });
  expect(choices.elements()).toHaveLength(1);
  const review = screen.getByRole("button", { name: "View question" });
  const trigger = review.element();
  if (trigger instanceof HTMLElement) trigger.focus();
  await userEvent.keyboard("{Enter}");
  const dialog = page.getByRole("dialog", { name: "Ship the release?" });
  await expect.element(dialog).toBeVisible();
  expect(dispatch).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Ship release" }).click();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith({
    channel: "workflow",
    input: { runId: "release-3", name: "approve-release", choice: "Ship release" },
  });
  expect(choices.elements()).toHaveLength(2);
  await screen.rerender(present(false));
  await expect.poll(() => choices.elements().length).toBe(0);
});

it("switches one dock between Companion and Inbox without dispatching on hover or open", async () => {
  const dispatch = vi.fn(async () => true);
  const work = workItem("running");
  const projection = projectAttention({
    domainState: {
      ...emptyDomainProjectionState,
      workItems: { [work.workItemId]: work },
      workDeliveries: { [delivery.deliveryId]: delivery },
    },
    observationState: emptyObservation,
  });
  const viewAll = vi.fn();
  await using screen = await render(
    <InboxHarness
      initialSlot="companion"
      defaultTab="activity"
      projection={projection}
      dispatch={dispatch}
      onOpenResource={vi.fn()}
      onViewAllActivity={viewAll}
    />,
  );
  const companion = screen.getByTestId("companion");
  const anchor = screen.getByRole("button", { name: "Inbox, 1 running" });
  await expect.element(companion).toBeInTheDocument();
  await anchor.hover();
  expect(dispatch).not.toHaveBeenCalled();
  await anchor.click();
  expect(screen.container.querySelectorAll('[data-slot="floating-details-card"]')).toHaveLength(1);
  await expect.element(screen.getByRole("region", { name: "Activity" })).toBeInTheDocument();
  if (import.meta.env.VITE_EXODUS_MATERIAL_CAPTURE === "1") {
    await page.viewport(900, 740);
    await page.screenshot({ path: ".workbench-previews/inbox-card.png", animations: "disabled" });
  }
  await expect.poll(() => screen.container.querySelector('[data-testid="companion"]')).toBeNull();
  await screen.getByRole("button", { name: "Return to companion" }).click();
  await expect.element(companion).toBeInTheDocument();
  await expect.poll(() => screen.container.querySelector('[data-slot="inbox-card"]')).toBeNull();
  await anchor.click();
  await screen.getByRole("button", { name: "View all activity" }).click();
  expect(viewAll).toHaveBeenCalledOnce();
  expect(dispatch).not.toHaveBeenCalled();
});

it.each(["Approve", "Deny"])(
  "dispatches %s and keeps both surfaces visible until the projection updates",
  async (label) => {
    const receipt = Promise.withResolvers<boolean>();
    const dispatch = vi.fn(() => receipt.promise);
    const present = (domainState: typeof domainWithGrant) => {
      const projection = projectAttention({ domainState, observationState: emptyObservation });
      return (
        <>
          <InboxHarness
            initialSlot="inbox"
            projection={projection}
            dispatch={dispatch}
            onOpenResource={vi.fn()}
            onViewAllActivity={vi.fn()}
          />
          <AttentionWorkspace pendingItems={projection.card.pendingItems} dispatch={dispatch} />
        </>
      );
    };
    await using screen = await render(present(domainWithGrant));
    const decisions = page.getByRole("button", { name: label, exact: true });
    expect(decisions.elements()).toHaveLength(1);
    expect(dispatch).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "View approval" }).click();
    expect(dispatch).not.toHaveBeenCalled();
    await page.getByRole("dialog").getByRole("button", { name: label, exact: true }).click();
    expect(decisions.elements()).toHaveLength(2);
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("Waiting for server confirmation…");
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({
      channel: "exodus",
      envelope: {
        requestId: "decision-from-inbox",
        command:
          label === "Approve"
            ? "access.approveProjectGrantRequest"
            : "access.rejectProjectGrantRequest",
        payload: { requestId: grantRequest.requestId, expectedVersion: grantRequest.version },
      },
    });
    await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "View approval" }).click();
    await expect
      .element(page.getByRole("dialog").getByRole("button", { name: label, exact: true }))
      .toBeDisabled();
    expect(dispatch).toHaveBeenCalledOnce();
    await act(() => receipt.resolve(true));
    expect(decisions.elements()).toHaveLength(2);
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("Confirmed. Waiting for the update…");
    await screen.rerender(
      present({
        ...domainWithGrant,
        projectGrantRequests: {
          [grantRequest.requestId]: {
            ...grantRequest,
            status: label === "Approve" ? "approved" : "rejected",
            decidedAt: timestamp,
            version: EntityVersion.make(4),
          },
        },
      }),
    );
    await expect.poll(() => decisions.elements().length).toBe(0);
    await expect
      .poll(() => screen.container.querySelectorAll('[data-slot="inbox-anchor-dot"]').length)
      .toBe(0);
  },
);

it("folds dismissed pending rows in place and transitions cleanly between Inbox tabs", async () => {
  const initialPending: ReadonlyArray<InboxPendingItem> = [
    {
      id: "pending-a",
      kind: "approval",
      summary: "Approve staging deployment",
      sourceLabel: "Lin",
      timestampLabel: "Just now",
    },
    {
      id: "pending-b",
      kind: "question",
      summary: "Confirm branch name",
      sourceLabel: "Kai",
      timestampLabel: "2m ago",
    },
  ];

  function CardHarness() {
    const [items, setItems] = useState(initialPending);
    return (
      <InboxCard
        activityEntries={[
          {
            id: "act-1",
            summary: "Completed schema check",
            sourceLabel: "Lin",
            timestampLabel: "5m ago",
            tone: "completed",
          },
        ]}
        pendingItems={items}
        runningTasks={[]}
        onDismissItem={(id) => setItems((current) => current.filter((item) => item.id !== id))}
      />
    );
  }

  await using screen = await render(<CardHarness />);
  expect(screen.container.querySelectorAll('[data-slot="inbox-pending-row-shell"]')).toHaveLength(
    2,
  );

  await screen.getByRole("button", { name: "Deny" }).click();
  await expect
    .poll(() => screen.container.querySelectorAll('[data-slot="inbox-pending-row-shell"]').length)
    .toBe(1);
  await expect.element(screen.getByText("Confirm branch name")).toBeVisible();

  await screen.getByRole("button", { name: "Dismiss" }).click();
  await expect
    .poll(() => screen.container.querySelectorAll('[data-slot="inbox-pending-row-shell"]').length)
    .toBe(0);
  await expect.element(screen.getByText("Nothing waiting for you")).toBeVisible();

  await screen.getByRole("tab", { name: "Activity" }).click();
  await expect.element(screen.getByText("Completed schema check")).toBeVisible();
  expect(screen.container.querySelector('[data-slot="inbox-tab-viewport"]')).not.toBeNull();
  expect(screen.container.querySelector('[data-slot="animated-height"]')).not.toBeNull();
});

it("opens the same exact request from the live dock adapter", async () => {
  const dispatch = vi.fn(async () => false);
  const opened = vi.fn(() => true);
  const closed = vi.fn();
  const environmentId = EnvironmentId.make("pending-dock-environment");
  const binding = bindingFor("bot_fork");
  const question = runtimeRequest("user_input");
  const turnItemId = "turn-item:earlier-request";
  const projection = projectAttention({
    domainState: { ...emptyDomainProjectionState, bindings: { [binding.bindingId]: binding } },
    observationState: emptyObservation,
    threads: [
      {
        ...attentionThread("bot_fork", [question]),
        sourceItemIds: new Map([[question.id, turnItemId]]),
      },
    ],
  });
  vi.mocked(useAttentionController).mockReturnValue({
    projection,
    status: "ready",
    dispatch,
    environmentId,
  });
  enqueuePendingHistoryJump(null);
  try {
    await using screen = await render(
      <ConnectedInboxHost
        activeSlot="inbox"
        companionContent={null}
        environmentId={environmentId}
        onActiveSlotChange={closed}
        onOpenResource={opened}
        dock={{ mode: "docked", placement: { x: 500, right: 12, width: 300, y: 12, height: 540 } }}
      />,
    );
    await screen.getByRole("button", { name: "View question" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Go to source" }).click();
    expect(opened).toHaveBeenCalledExactlyOnceWith(projection.card.pendingItems[0]?.item.target);
    expect(closed).toHaveBeenCalledExactlyOnceWith(null);
    expect(readPendingHistoryJump(environmentId, binding.conversationId!)).toMatchObject({
      anchor: { bindingId: binding.bindingId, turnItemId },
      intent: "source-link",
    });
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    enqueuePendingHistoryJump(null);
  }
});

it.each([
  ["error", "Retry"],
  ["offline", "Reconnect"],
  ["unbound", "Check for host"],
] as const)(
  "offers recovery instead of stale pending actions when the inbox is %s",
  async (status, label) => {
    const retry = vi.fn();
    const dispatch = vi.fn();
    const projection = projectAttention({
      domainState: domainWithGrant,
      observationState: emptyObservation,
    });
    await using screen = await render(
      <InboxHarness
        initialSlot="inbox"
        projection={projection}
        status={status}
        onRetry={retry}
        dispatch={dispatch}
        onOpenResource={vi.fn()}
        onViewAllActivity={vi.fn()}
      />,
    );
    expect(screen.container.querySelector('[data-slot="inbox-anchor-dot"]')).toBeNull();
    expect(screen.container.querySelector('[data-slot="segmented-control-count"]')).toBeNull();
    await screen.getByRole("button", { name: label }).click();
    expect(retry).toHaveBeenCalledOnce();
    expect(dispatch).not.toHaveBeenCalled();
  },
);

it("hands an empty inbox to all activity without dispatching a decision", async () => {
  const viewAll = vi.fn();
  const dispatch = vi.fn();
  const projection = projectAttention({
    domainState: emptyDomainProjectionState,
    observationState: emptyObservation,
  });
  await using screen = await render(
    <InboxHarness
      initialSlot="inbox"
      projection={projection}
      dispatch={dispatch}
      onOpenResource={vi.fn()}
      onViewAllActivity={viewAll}
    />,
  );
  await expect.element(screen.getByText("Nothing waiting for you")).toBeVisible();
  await screen.getByRole("button", { name: "View all activity" }).click();
  expect(viewAll).toHaveBeenCalledOnce();
  expect(dispatch).not.toHaveBeenCalled();
});

it("keeps the notification timeline on demand and opens the full feed from an empty source", async () => {
  const projection = projectAttention({
    domainState: emptyDomainProjectionState,
    observationState: emptyObservation,
  });
  const open = vi.fn();
  const invalidate = vi.fn();
  const inspect = vi.fn();
  await using screen = await render(
    <NavigationInbox
      open
      onOpenChange={vi.fn()}
      projection={{ ...projection, connectedKinds: ["gmail", "rss"] }}
      status="ready"
      archive={undefined}
      timeline={[]}
      renderPendingCard={vi.fn()}
      onOpenResource={open}
      onViewChange={invalidate}
      onOpenActivityEntry={inspect}
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Cards" }))
    .toHaveAttribute("aria-pressed", "true");
  await screen.getByRole("button", { name: "Timeline" }).click();
  await expect.element(screen.getByText("No notifications yet.")).toBeVisible();
  await screen.getByRole("button", { name: "Mail" }).click();
  await expect.element(screen.getByText(/Add a subscription/)).toBeVisible();
  expect(invalidate).toHaveBeenCalledTimes(2);
  expect(inspect).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "View all activity" }).click();
  expect(open).toHaveBeenCalledExactlyOnceWith({ kind: "activity-feed", filter: {} });
});
