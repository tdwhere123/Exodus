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
