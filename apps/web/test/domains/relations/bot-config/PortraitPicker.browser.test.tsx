import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { NEIGHBOR_AVATARS } from "~/assets/avatars/avatarCatalog";
import { PortraitPicker } from "~/domains/relations/bot-config/CreateBotModal";
import { PortraitStage } from "~/ui/motion/PortraitStage";

import { render } from "../../../render";

it("keeps 12 portraits centered, selects with the keyboard, and preserves the labeled fallback", async () => {
  const onPick = vi.fn();
  const avatar = NEIGHBOR_AVATARS[0]!;
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <main style={{ inlineSize: 620 }}>
        <PortraitPicker selected={avatar.id} onPick={onPick} />
        <PortraitStage
          size={48}
          src="/deliberately-missing-portrait"
          alt="Custom avatar"
          fallbackLabel="Lin"
        />
        <PortraitStage
          size={48}
          src={avatar.headshot.src}
          alt="Configuration preview"
          opticalCenter={avatar.headshot.opticalCenter}
        />
      </main>
    </GTProvider>,
    { router: false },
  );
  const candidates = screen.getByRole("button", { name: / portrait$/ });
  expect(candidates.elements()).toHaveLength(12);
  const selected = screen.getByRole("button", { name: `${avatar.displayName} portrait` });
  await expect.element(selected).toHaveAttribute("aria-pressed", "true");
  const button = selected.element() as HTMLButtonElement;
  const picture = button.querySelector<HTMLElement>('[data-slot="portrait-stage"]')!;
  const br = button.getBoundingClientRect();
  const pr = picture.getBoundingClientRect();
  expect(Math.abs((br.left + br.right) / 2 - (pr.left + pr.right) / 2)).toBeLessThan(1);
  expect(Math.abs((br.top + br.bottom) / 2 - (pr.top + pr.bottom) / 2)).toBeLessThan(1);
  const preview = screen.getByRole("img", { name: "Configuration preview" }).element();
  const frame = preview.closest('[data-slot="portrait-stage"]')!;
  expect(frame.getBoundingClientRect().width).toBe(48);
  expect(parseFloat(getComputedStyle(frame).paddingLeft)).toBeCloseTo(3.84);
  await expect.element(screen.getByRole("img", { name: "Custom avatar" })).toHaveTextContent("L");
  const second = screen
    .getByRole("button", { name: `${NEIGHBOR_AVATARS[1]!.displayName} portrait` })
    .element() as HTMLButtonElement;
  second.focus();
  await userEvent.keyboard("{Enter}");
  expect(onPick).toHaveBeenCalledExactlyOnceWith(NEIGHBOR_AVATARS[1]!.id);
});
