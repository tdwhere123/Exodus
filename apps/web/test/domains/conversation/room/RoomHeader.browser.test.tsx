import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../render";
import { RoomHeader } from "~/domains/conversation/room/RoomHeader";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

describe("RoomHeader interactive member avatars", () => {
  it("opens portaled menus on avatar right-click to change coordinator and on + to add a bot", async () => {
    const onSetCoordinator = vi.fn();
    const onAddMember = vi.fn();
    const onRemoveMember = vi.fn();
    const onConfigureMember = vi.fn();

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <RoomHeader
          title="Design review"
          members={[
            { botId: "lin", name: "Lin" },
            { botId: "ada", name: "Ada" },
          ]}
          coordinatorId="lin"
          availableBots={[{ botId: "ren", name: "Ren" }]}
          onSetCoordinator={onSetCoordinator}
          onAddMember={onAddMember}
          onRemoveMember={onRemoveMember}
          onConfigureMember={onConfigureMember}
        />
      </GTProvider>,
      { router: false },
    );

    const adaTrigger = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Ada actions"]',
    )!;
    adaTrigger.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 30 }),
    );
    await userEvent.click(page.getByRole("menuitem", { name: "Set as coordinator" }));
    expect(onSetCoordinator).toHaveBeenCalledWith("ada");

    await userEvent.click(screen.getByRole("button", { name: "Add member to Room" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Ren" }));
    expect(onAddMember).toHaveBeenCalledWith("ren");
  });

  it("toggles companion from the native avatar trigger and renders trailing actions without onToggleCompanion", async () => {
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
