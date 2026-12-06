import { BotId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { CreateRoomModal } from "~/domains/conversation/room/connected/CreateRoomModal";

import { render } from "../../../../render";
import { botId, makeWorkspaceDomainState } from "../../conversationWorkspace.test-fixtures";

function multiBotState() {
  const state = makeWorkspaceDomainState();
  const template = state.bots[botId]!;
  return {
    ...state,
    bots: {
      [botId]: template,
      ...Object.fromEntries(
        Array.from({ length: 10 }, (_, i) => {
          const id = BotId.make(`bot-room-fixture-${i}`);
          return [
            id,
            { ...template, botId: id, name: `Room fixture ${i}`, isMain: false as const },
          ];
        }),
      ),
    },
  };
}

function pointerCanHit(button: Element) {
  const rect = button.getBoundingClientRect();
  const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
  return rect.top >= 0 && rect.bottom <= window.innerHeight && hit !== null && button.contains(hit);
}

it.each([450, 850])(
  "keeps the Create Room footer reachable at 900×%s after selecting members",
  async (height) => {
    await page.viewport(900, height);
    const dispatch = vi.fn(async () => undefined);
    await using _view = await render(
      <CreateRoomModal
        open
        onOpenChange={() => {}}
        state={multiBotState()}
        projects={[]}
        onDispatchCommand={dispatch}
      />,
      { router: false },
    );
    const dialog = page.getByRole("dialog", { name: "Create Room" });
    await expect.element(dialog).toBeVisible();
    await dialog.getByRole("textbox", { name: "Room name" }).fill("Room layout check");
    await dialog.getByRole("checkbox", { name: "Include Mira in Room" }).click();
    await dialog.getByRole("checkbox", { name: "Include Room fixture 0 in Room" }).click();
    const create = dialog.getByRole("button", { name: "Create Room", exact: true });
    const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
    await expect.element(create).toBeEnabled();
    await expect
      .poll(() => {
        const rect = dialog.element().getBoundingClientRect();
        return (
          rect.top >= 0 &&
          rect.bottom <= window.innerHeight &&
          pointerCanHit(create.element()) &&
          pointerCanHit(cancel.element())
        );
      })
      .toBe(true);

    if (height === 450) {
      const body = dialog.element().querySelector('[data-slot="scroll-area-viewport"]')!;
      const footerBefore = create.element().getBoundingClientRect().bottom;
      expect(body.scrollHeight).toBeGreaterThan(body.clientHeight);
      body.scrollTop = body.scrollHeight;
      expect(body.scrollTop).toBeGreaterThan(0);
      expect(create.element().getBoundingClientRect().bottom).toBeCloseTo(footerBefore, 0);
    }
    await userEvent.click(create);
    expect(dispatch).toHaveBeenCalledTimes(1);
    (cancel.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Tab}");
    await expect.element(create).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(dispatch).toHaveBeenCalledTimes(2);
  },
);
