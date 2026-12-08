import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { ComposerBanner } from "~/ui/surfaces/ComposerBanner";
import { render } from "../render";

it("keeps an exiting composer banner inert until its visual exit finishes", async () => {
  const view = (paused: boolean) => (
    <>
      <button type="button">Before composer</button>
      <ComposerBanner.Stack
        items={paused ? [{ id: "held-queue", content: <button type="button">Resume</button> }] : []}
      />
      <button type="button">After composer</button>
    </>
  );
  await using screen = await render(view(true), { router: false });
  const before = screen.getByRole("button", { name: "Before composer" });
  await expect.element(screen.getByRole("button", { name: "Resume" })).toBeVisible();
  (before.element() as HTMLButtonElement).focus();
  await screen.rerender(view(false));
  const wrapper = screen.container.querySelector<HTMLElement>(
    '[data-slot="composer-banner-stack-item"]',
  );
  expect(wrapper).not.toBeNull();
  expect(wrapper?.inert).toBe(true);
  expect(wrapper?.getAttribute("aria-hidden")).toBe("true");
  await userEvent.keyboard("{Tab}");
  await expect.element(screen.getByRole("button", { name: "After composer" })).toHaveFocus();
  await expect.poll(() => wrapper?.isConnected).toBe(false);
});
