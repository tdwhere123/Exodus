import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../render";
import { ContactsRail } from "~/domains/relations/contacts/ContactsRail";
import type { BotContact, RoomContact } from "~/domains/relations/contacts/contactsTypes";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const bots: readonly BotContact[] = [
  {
    id: "mira",
    displayName: "Mira",
    portraitSrc: "/mira.webp",
    bio: "Editorial partner",
    chatting: false,
    lifecycle: "ready",
    blockingReason: null,
    unreadCount: 0,
    latestMessagePreview: "Draft notes are updated",
    running: false,
  },
  {
    id: "ren",
    displayName: "Ren",
    portraitSrc: "/ren.webp",
    bio: "Systems architect",
    chatting: false,
    lifecycle: "ready",
    blockingReason: null,
    unreadCount: 0,
    latestMessagePreview: "Checked the worktree",
    running: false,
  },
];

const rooms: readonly RoomContact[] = [
  {
    id: "review",
    displayName: "Design Review",
    members: bots,
    coordinatorId: "mira",
    blockingReason: null,
    unreadCount: 0,
    latestMessagePreview: "Token contrast pass",
    running: false,
  },
];

describe("ContactsRail interactive search", () => {
  it("temporarily reveals matches without mutating hidden or folded groups or selecting a contact", async () => {
    const toggle = vi.fn(),
      select = vi.fn();
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ContactsRail
          bots={bots}
          rooms={rooms}
          mainBotId="ren"
          onSelectBot={select}
          onSelectRoom={select}
          navigation={{
            sections: [
              { id: "rooms", expanded: false, visible: true },
              { id: "neighbors", visible: false, expanded: true },
            ],
            onToggle: toggle,
          }}
        />
      </GTProvider>,
      { router: false },
    );
    const roomsButton = screen.getByRole("button", { name: "Rooms", exact: true });
    await expect.element(roomsButton).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(
      screen.getByRole("button", { name: "Search neighbors, rooms, and conversations" }),
    );
    const search = screen.getByRole("searchbox");
    await userEvent.fill(search, "e");
    await expect.element(roomsButton).toHaveAttribute("aria-expanded", "true");
    const groups = screen.container.querySelectorAll('[data-relation="contact-group"]');
    expect(groups).toHaveLength(2);
    expect(groups[1]?.querySelector('[data-relation="contact-row"]')?.textContent).toContain("Ren");
    await userEvent.fill(search, "");
    expect(screen.container.querySelectorAll('[data-relation="contact-group"]')).toHaveLength(1);
    await expect.element(roomsButton).toHaveAttribute("aria-expanded", "false");
    expect(toggle).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });
  it("expands ExpandableSearch, filters neighbors and rooms in real time, and shows the empty state", async () => {
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ContactsRail
          bots={bots}
          rooms={rooms}
          mainBotId="mira"
          onSelectBot={vi.fn()}
          onSelectRoom={vi.fn()}
          onOpenCompanion={vi.fn()}
          onOpenRoomCompanion={vi.fn()}
        />
      </GTProvider>,
      { router: false },
    );

    expect(screen.container.querySelector('[data-relation="contact-inspect"]')).toBeNull();

    await userEvent.click(
      screen.getByRole("button", { name: "Search neighbors, rooms, and conversations" }),
    );
    const input = screen.getByRole("searchbox", {
      name: "Search neighbors, rooms, and conversations",
    });
    await userEvent.fill(input, "architect");

    expect(screen.container.textContent).toContain("Ren");
    expect(screen.container.textContent).not.toContain("Mira");
    expect(screen.container.textContent).not.toContain("Design Review");

    await userEvent.fill(input, "zzz-no-match");
    expect(screen.container.textContent).toContain(
      "No matching neighbors, rooms, or conversations",
    );
  });
});
