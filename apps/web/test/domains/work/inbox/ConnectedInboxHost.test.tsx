import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import { AttentionWorkspace } from "~/domains/work/attention/AttentionResourceView";
import { projectAttention } from "~/domains/work/attention/attentionController";
import {
  domainWithGrant,
  domainWithRunningAndPublishedWork,
  emptyObservation,
} from "../attention/attentionFixtures";
import {
  ConnectedInboxControllerView,
  ConnectedInboxHost,
  type ConnectedInboxControllerViewProps,
} from "~/domains/work/inbox/ConnectedInboxHost";

vi.mock("~/environments/exodus", () => ({ newExodusRequestId: vi.fn() }));
vi.mock("~/domains/work/attention/useAttentionController", () => ({
  useAttentionController: vi.fn(),
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function render(
  props: Pick<
    ConnectedInboxControllerViewProps,
    "activeSlot" | "projection" | "dispatch" | "defaultTab"
  >,
) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ConnectedInboxControllerView
        {...props}
        companionContent={<span>Build companion</span>}
        dock={{ mode: "docked", placement: { x: 500, right: 12, width: 300, y: 12, height: 540 } }}
        onActiveSlotChange={vi.fn()}
        onOpenResource={vi.fn()}
        onViewAllActivity={vi.fn()}
      />
      <AttentionWorkspace
        pendingItems={props.projection.card.pendingItems}
        dispatch={props.dispatch}
      />
    </GTProvider>,
  );
}

it("uses one floating card for the active slot", () => {
  const dispatch = vi.fn(async () => true);
  const projection = projectAttention({
    domainState: domainWithGrant,
    observationState: emptyObservation,
  });
  const companion = render({ activeSlot: "companion", dispatch, projection });
  expect(companion).toContain("Build companion");
  expect(companion).not.toContain('data-slot="inbox-card"');
  const inbox = render({ activeSlot: "inbox", dispatch, projection });
  expect(inbox).toContain('data-slot="inbox-card"');
  expect(inbox).not.toContain("Build companion");
  expect(inbox.match(/data-slot="floating-details-card"/g)).toHaveLength(1);
  expect(dispatch).not.toHaveBeenCalled();
});

it("projects the same pending item into both views before the domain state changes", () => {
  const dispatch = vi.fn(async () => true);
  const before = projectAttention({
    domainState: domainWithGrant,
    observationState: emptyObservation,
  });
  const after = projectAttention({
    domainState: emptyDomainProjectionState,
    observationState: emptyObservation,
  });
  const pending = render({ activeSlot: "inbox", dispatch, projection: before });
  expect(pending.match(/>Approve<\/button>/g)).toHaveLength(1);
  expect(pending).toContain('aria-label="View approval"');
  expect(pending).toContain(">Waiting for approval</button>");
  expect(pending).toContain('data-slot="inbox-anchor-dot"');
  const cleared = render({ activeSlot: "inbox", dispatch, projection: after });
  expect(cleared).not.toContain(">Approve</button>");
  expect(cleared).not.toContain('data-slot="inbox-anchor-dot"');
});

it("shows activity and the running ring with no red dot or Activity count", () => {
  const dispatch = vi.fn(async () => true);
  const projection = projectAttention({
    domainState: domainWithRunningAndPublishedWork,
    observationState: emptyObservation,
  });
  const html = render({ activeSlot: "inbox", defaultTab: "activity", projection, dispatch });
  expect(html).toContain('data-slot="inbox-anchor-ring"');
  expect(html).toContain('data-slot="inbox-running-section"');
  expect(html).toContain('data-slot="inbox-activity-row"');
  expect(html).toContain("View all activity");
  expect(html).not.toContain('data-slot="inbox-anchor-dot"');
  expect(html.match(/data-slot="segmented-control-count"/gu)).toHaveLength(1);
  expect(html).toContain('data-slot="segmented-control-count">0</span>');
  expect(dispatch).not.toHaveBeenCalled();
});

it("exports ConnectedInboxHost for shell mounting", () => {
  expect(ConnectedInboxHost).toBeTypeOf("function");
});
