import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { EntityVersion, RequestId } from "@exodus/contracts/protocol/identity";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../render";
import { AttentionWorkspace } from "~/domains/work/attention/AttentionResourceView";
import { projectAttention } from "~/domains/work/attention/attentionController";
import {
  delivery,
  domainWithGrant,
  emptyObservation,
  grantRequest,
  timestamp,
  workItem,
} from "../attention/attentionFixtures";
import {
  ConnectedInboxControllerView,
  type ConnectedInboxControllerViewProps,
} from "~/domains/work/inbox/ConnectedInboxHost";
import type { RightDockSlot } from "~/domains/work/inbox/inboxTypes";

vi.mock("~/state/exodus", () => ({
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
  expect(screen.container.querySelector('[data-testid="companion"]')).toBeNull();
  await expect.element(screen.getByRole("region", { name: "Activity" })).toBeInTheDocument();
  await screen.getByRole("button", { name: "Return to companion" }).click();
  expect(screen.container.querySelector('[data-slot="inbox-card"]')).toBeNull();
  await expect.element(companion).toBeInTheDocument();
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
    const decisions = screen.getByRole("button", { name: label, exact: true });
    expect(decisions.elements()).toHaveLength(2);
    expect(dispatch).not.toHaveBeenCalled();
    await decisions.first().click();
    expect(decisions.elements()).toHaveLength(2);
    await expect
      .element(screen.getByRole("status"))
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
    await act(() => receipt.resolve(true));
    expect(decisions.elements()).toHaveLength(2);
    await expect
      .element(screen.getByRole("status"))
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
    expect(decisions.elements()).toHaveLength(0);
    expect(screen.container.querySelectorAll('[data-slot="inbox-anchor-dot"]')).toHaveLength(0);
  },
);
