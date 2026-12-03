import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../render";
import { RoomHeader } from "~/domains/conversation/room/RoomHeader";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

describe("RoomHeader companion triggers", () => {
  it("opens the Room companion card from both the circular avatar cluster and title without inline add/member menus", async () => {
    const onOpenCompanion = vi.fn();

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <RoomHeader
          title="Design review"
          members={[
            { botId: "lin", name: "Lin" },
            { botId: "ada", name: "Ada" },
          ]}
          coordinatorId="ada"
          onOpenCompanion={onOpenCompanion}
        />
      </GTProvider>,
      { router: false },
    );

    expect(screen.container.querySelector('[data-slot="room-header-add-member"]')).toBeNull();
    expect(screen.container.querySelector('[data-slot="room-header-member-trigger"]')).toBeNull();

    await userEvent.click(
      screen.getByRole("button", { name: "Toggle Room companion for Design review" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Design review" }));
    expect(onOpenCompanion).toHaveBeenCalledTimes(2);
  });

  it("toggles companion from a custom avatar stack trigger and renders trailing actions without onToggleCompanion", async () => {
    const onOpenCompanion = vi.fn();
    const onSearch = vi.fn();

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <RoomHeader
          title="Design review"
          members={[
            { botId: "lin", name: "Lin" },
            { botId: "ada", name: "Ada" },
          ]}
          avatarStack={<span data-testid="room-stack">Lin + Ada</span>}
          onOpenCompanion={onOpenCompanion}
          trailingActions={
            <button type="button" onClick={onSearch}>
              Search room
            </button>
          }
        />
      </GTProvider>,
      { router: false },
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Toggle Room companion for Design review" }),
    );
    expect(onOpenCompanion).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Search room" }));
    expect(onSearch).toHaveBeenCalledTimes(1);
  });
});
