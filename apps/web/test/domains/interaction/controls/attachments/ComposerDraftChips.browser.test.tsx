import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposerView";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { act, render } from "../../../../render";
import { CONV_MAIN, MAIN_TARGET, makeMemoryStorage } from "../../composer/composer.test-fixtures";

it("restores writing focus and ends the last attachment without leaving a phantom control", async () => {
  const store = createInteractionTargetStore({ storage: makeMemoryStorage() });
  await using screen = await render(<ExodusComposer target={MAIN_TARGET} store={store} />, {
    router: false,
  });
  const editor = screen.getByRole("textbox"),
    wrapper = screen.container.querySelector<HTMLElement>('[data-slot="composer-chip-region"]')!;
  await editor.fill("Keep writing here");
  expect(wrapper.inert).toBe(true);
  expect(wrapper.getBoundingClientRect().height).toBe(0);
  await act(async () => {
    store.addDraftAttachment(CONV_MAIN, {
      id: "outline-file",
      name: "Outline.md",
      mimeType: "text/markdown",
      sizeBytes: 32,
    });
  });
  await expect.poll(() => wrapper.getBoundingClientRect().height).toBeGreaterThan(0);
  const button = screen.getByRole("button", { name: "Remove attachment Outline.md" });
  await expect.element(button).toBeVisible();
  (button.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveValue("Keep writing here");
  expect(wrapper.inert).toBe(true);
  await expect.poll(() => wrapper.getBoundingClientRect().height).toBe(0);
  await expect.element(button).not.toBeInTheDocument();
});
