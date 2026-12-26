import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../render";
import { RoomCompanionCard } from "~/domains/relations/companion/RoomCompanionCard";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

describe("RoomCompanionCard interactive member management", () => {
  it("invites an available bot from the + Add portaled menu and toggles coordinator via right-click", async () => {
    const onChangeCoordinator = vi.fn();
    const onAddMember = vi.fn();
    const onSetCoordinator = vi.fn();
    const onConfigureMember = vi.fn();
    const onRemoveMember = vi.fn();

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <RoomCompanionCard
          room={{
            id: "study",
            displayName: "Study",
            coordinatorId: "lin",
            project: null,
            members: [
              { id: "lin", displayName: "Lin", state: "idle" },
              { id: "ada", displayName: "Ada", state: "idle" },
            ],
            runningWorkers: [],
          }}
          availableBots={[{ id: "ren", displayName: "Ren" }]}
          onAddMember={onAddMember}
          onChangeCoordinator={onChangeCoordinator}
          onSetCoordinator={onSetCoordinator}
          onConfigureMember={onConfigureMember}
          onRemoveMember={onRemoveMember}
        />
      </GTProvider>,
      { router: false },
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Change default responder, currently Lin" }),
    );
    expect(onChangeCoordinator).toHaveBeenCalledOnce();
    expect(onSetCoordinator).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Add member" }));
    await expect
      .element(page.getByText(/New members can read earlier Room messages/))
      .toBeVisible();
    expect(onAddMember).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("menuitem", { name: "Ren" }));
    expect(onAddMember).toHaveBeenCalledWith("ren");

    const memberRows = screen.container.querySelectorAll<HTMLElement>(
      '[data-relation="room-member"]',
    );
    const adaRow = memberRows[1]!;
    adaRow.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 80 }),
    );
    await userEvent.click(page.getByRole("menuitem", { name: "Set as coordinator" }));
    expect(onSetCoordinator).toHaveBeenCalledWith("ada");

    const linRow = memberRows[0]!;
    linRow.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 40 }),
    );
    await userEvent.click(page.getByRole("menuitem", { name: "Change coordinator" }));
    expect(onSetCoordinator).toHaveBeenCalledWith(null);
  });
});
