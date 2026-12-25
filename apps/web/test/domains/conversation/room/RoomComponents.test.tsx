import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import { RoomDeliveryStrip } from "~/domains/conversation/room/RoomDeliveryStrip";
import { RoomHeader } from "~/domains/conversation/room/RoomHeader";
import { RoomRecipientBar } from "~/domains/conversation/room/RoomRecipientBar";
import type { RoomDelivery } from "~/domains/conversation/room/roomTypes";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const lin = { botId: "lin", name: "Lin", portraitSrc: "/lin.webp" };
const ada = { botId: "ada", name: "Ada", portraitSrc: "/ada.webp" };
const members = [lin, ada];

it("exposes the discussion project and both companion controls on a single serene line", () => {
  const html = render(
    <RoomHeader
      title="Design review"
      members={members}
      coordinatorId="ada"
      trailingActions={<button type="button">Room settings</button>}
      companionOpen
      onToggleCompanion={() => {}}
      projectName="Notes"
      onSelectProject={() => {}}
    />,
  );
  expect(html.match(/<img/g)).toHaveLength(2);
  expect(html.indexOf('src="/ada.webp"')).toBeLessThan(html.indexOf('src="/lin.webp"'));
  expect(html).toContain("width:24px;height:24px");
  expect(html).toContain("2 members");
  expect(html).toMatch(
    /Design review.*2 members.*Notes.*Room settings.*Room companion card.*<\/header>/,
  );
  expect(html).toContain('aria-label="Room companion card"');
  expect(html).toContain('aria-label="Toggle Room companion for Design review"');
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(2);
  expect(html).not.toContain('data-slot="room-header-add-member"');
  expect(html).not.toContain('data-slot="room-header-member-trigger"');
});

it("keeps the room title and circular avatar cluster interactive when the companion toggle is in the shell", () => {
  const html = render(
    <RoomHeader
      title="Design review"
      members={members}
      coordinatorId="lin"
      projectName="Notes"
      companionOpen
      onOpenCompanion={() => {}}
    />,
  );

  expect(html).toMatch(/<button[^>]*data-slot="room-header-avatar-trigger"/);
  expect(html).toMatch(/<button[^>]*data-slot="room-title"[^>]*>Design review<\/button>/);
  expect(html).toContain('aria-pressed="true"');
  expect(html).toMatch(/Design review.*2 members.*Notes/);
  expect(html).not.toContain('data-slot="room-header-actions"');
  expect(html).not.toContain('aria-label="Room companion card"');
  expect(html).toContain('data-slot="hover-scatter-stack"');
  expect(html).not.toContain('data-slot="room-header-coordinator-mark"');
  expect(html).not.toContain('data-slot="room-header-add-member"');
});

it("supports a custom avatar stack, error banner, companion slot, and trailing actions without member menus", () => {
  const unifiedHtml = render(
    <RoomHeader
      title="Design review"
      members={members}
      coordinatorId="lin"
      avatarStack={<span data-testid="custom-avatar-stack">Stack</span>}
      errorMessage="Room update failed"
      companionSlot={<aside data-testid="inline-companion">Companion</aside>}
      trailingActions={<button type="button">Search room</button>}
      companionOpen
      onOpenCompanion={() => {}}
    />,
  );
  expect(unifiedHtml).toContain('data-slot="room-header-avatar-trigger"');
  expect(unifiedHtml).toContain('aria-label="Toggle Room companion for Design review"');
  expect(unifiedHtml).toContain('data-testid="custom-avatar-stack"');
  expect(unifiedHtml).not.toContain('data-slot="hover-scatter-stack"');
  expect(unifiedHtml).not.toContain('data-slot="room-header-add-member"');
  expect(unifiedHtml).not.toContain('data-slot="room-header-member-trigger"');
  expect(unifiedHtml).toContain('data-slot="room-header-error"');
  expect(unifiedHtml).toContain("Room update failed");
  expect(unifiedHtml).toContain('data-testid="inline-companion"');
  expect(unifiedHtml).toContain('data-slot="room-header-actions"');
  expect(unifiedHtml).toContain("Search room");
});

it("switches from the coordinator to explicit members and warns when no recipient is available", () => {
  const props = { members, coordinator: lin, onToggleMember: () => {} };
  const defaults = render(<RoomRecipientBar {...props} selectedBotIds={[]} />);
  expect(defaults).toContain('aria-label="Coordinator: Lin"');
  expect(defaults.match(/aria-pressed="false"/g)).toHaveLength(2);

  const targeted = render(
    <RoomRecipientBar {...props} coordinatorMissing selectedBotIds={["ada"]} />,
  );
  expect(targeted.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(targeted.match(/aria-pressed="false"/g)).toHaveLength(1);
  expect(targeted).toContain('aria-label="Remove Ada from recipients"');
  expect(targeted).not.toContain(">@Ada</button>");
  expect(targeted).toContain(">@Lin</button>");
  expect(targeted).not.toContain("Coordinator: Lin");
  expect(targeted).not.toContain("No coordinator");

  const allSelected = render(<RoomRecipientBar {...props} selectedBotIds={["lin", "ada"]} />);
  expect(allSelected.match(/aria-pressed="true"/g)).toHaveLength(2);
  expect(allSelected).not.toContain("data-options");

  const missing = render(<RoomRecipientBar {...props} coordinatorMissing selectedBotIds={[]} />);
  expect(missing).toContain("No coordinator. Choose a recipient.");
});

it("preserves an unavailable explicit recipient as removable", () => {
  const html = render(
    <RoomRecipientBar
      members={members}
      coordinator={lin}
      selectedBotIds={["removed"]}
      onToggleMember={() => {}}
    />,
  );
  expect(html).toContain('aria-label="Remove unavailable recipient"');
  expect(html).not.toContain("Coordinator: Lin");
});

it.each([
  ["accepted", "Accepted"],
  ["dispatching", "Dispatching"],
  ["running", "Working", "Stop Ada"],
  ["using_tool", "Using a tool", "Stop Ada"],
  ["replying", "Replying", "Stop Ada"],
  ["waiting", "Waiting"],
  ["stopped", "Stopped"],
  ["failed", "Failed", "Retry delivery to Ada"],
  ["unknown", "Checking status…"],
  ["cancelled", "Cancelled"],
] as const)(
  "shows %s delivery with only the action that status permits",
  (status: RoomDelivery["status"], label, action?) => {
    const html = render(
      <RoomDeliveryStrip
        deliveries={[{ ...ada, status }]}
        onStopMember={() => {}}
        onRetryMember={() => {}}
      />,
    );
    expect(html).toContain(`data-status="${status}"`);
    expect(html).toContain(label);
    if (action) {
      expect(html.match(/<button/g)).toHaveLength(1);
      expect(html).toContain('data-slot="room-delivery-action"');
      expect(html).toContain(`aria-label="${action}"`);
    } else {
      expect(html).not.toContain("<button");
    }
  },
);

it("keeps completed recipient details available without repeating the author by default", () => {
  const deliveries = [{ ...ada, status: "completed" as const }];
  const detail = vi.fn(() => "Token usage");
  const closed = render(<RoomDeliveryStrip deliveries={deliveries} recipientDetail={detail} />);
  expect(detail).not.toHaveBeenCalled();
  expect(closed).toContain("Delivery details");
  expect(closed).not.toContain("Ada");
  expect(closed).toContain('aria-expanded="false"');
  const open = render(
    <RoomDeliveryStrip deliveries={deliveries} recipientDetail={detail} defaultExpanded />,
  );
  expect(open).toContain("Token usage");
  expect(open).toContain("Ada");
  expect(open).toContain("Completed");
  expect(open).toContain('data-status="completed"');
  expect(open).not.toContain('data-slot="room-delivery-action"');
});
it("summarizes recipients without duplicate portraits and expands to show actions", () => {
  const ren = { botId: "ren", name: "Ren", portraitSrc: "/ren.webp" };
  const ellis = { botId: "ellis", name: "Ellis", portraitSrc: "/ellis.webp" };
  const multiDeliveries: readonly RoomDelivery[] = [
    { ...lin, status: "queued" },
    { ...ada, status: "running" },
    { ...ren, status: "failed" },
    { ...ellis, status: "unknown" },
  ];

  const collapsed = render(
    <RoomDeliveryStrip
      deliveries={multiDeliveries}
      onStopMember={() => {}}
      onRetryMember={() => {}}
    />,
  );
  expect(collapsed).not.toContain('data-slot="hover-scatter-stack"');
  expect(collapsed).toContain('data-slot="room-delivery-trigger"');
  expect(collapsed).toContain('aria-expanded="false"');
  expect(collapsed).toContain('data-tone="danger"');
  expect(collapsed).toContain("4 members");
  expect(collapsed).toContain("1 running · 1 queued · 1 failed · 1 checking");
  expect(collapsed).not.toContain('data-slot="room-delivery-list"');
  expect(collapsed).not.toContain('aria-label="Stop Ada"');

  const expanded = render(
    <RoomDeliveryStrip
      deliveries={multiDeliveries}
      defaultExpanded
      onStopMember={() => {}}
      onRetryMember={() => {}}
    />,
  );
  expect(expanded).toContain('aria-expanded="true"');
  expect(expanded).toContain('data-slot="room-delivery-list"');
  expect(expanded).toContain('data-status="queued"');
  expect(expanded).toContain('data-status="running"');
  expect(expanded).toContain('data-status="failed"');
  expect(expanded).toContain('data-status="unknown"');
  expect(expanded).toContain('aria-label="Stop Ada"');
  expect(expanded).toContain('aria-label="Retry delivery to Ren"');

  const settled = render(
    <RoomDeliveryStrip
      deliveries={[
        { ...lin, status: "completed" },
        { ...ada, status: "completed" },
      ]}
    />,
  );
  expect(settled).toContain('data-tone="muted"');
  expect(settled).toContain("2 members");
  expect(settled).not.toContain("All completed");
});

it("keeps stops distinct from cancellations and only flags the failed peer", () => {
  const pair = (status: RoomDelivery["status"]) =>
    render(
      <RoomDeliveryStrip
        deliveries={[
          { ...lin, status: "completed" },
          { ...ada, status },
        ]}
      />,
    );
  const stopped = pair("stopped");
  expect(stopped).toContain("2 members");
  expect(stopped).toContain("1 stopped");
  expect(stopped).not.toMatch(/Completed|Ada|Lin|portrait-stage/);
  expect(pair("cancelled")).toContain("1 cancelled");
  expect(pair("failed")).toContain("Ada: Failed");
  expect(pair("failed")).not.toContain("Lin");
  expect(pair("unknown")).toContain("Ada: Checking status…");
  expect(pair("accepted")).toContain("1 accepted");
  expect(pair("dispatching")).toContain("1 dispatching");
  expect(pair("dispatching")).not.toContain("running");
});
