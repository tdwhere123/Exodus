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
});
