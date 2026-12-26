import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../render";
import { SpaceSwitcher } from "~/shell/SpaceSwitcher";
import { createSpaceStore, type SpaceStore } from "~/space/spaceStore";

function SpaceSwitcherChrome({ store }: { readonly store: SpaceStore }) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return <SpaceSwitcher store={store} snapshot={snapshot} />;
}

it("opens a specified space in another desktop window without switching this one", async () => {
  const store = createSpaceStore({ storage: null });
  const reading = store.createSpace({ name: "Reading", mode: "blank", activate: false });
  const command = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("desktopShell", { command });
  try {
    await using screen = await render(<SpaceSwitcherChrome store={store} />, { router: false });
    await screen.getByTestId("space-switcher-trigger").click();
    await page.getByRole("menuitem", { name: "More actions for Reading" }).click();
    await page.getByRole("menuitem", { name: "Open in new window" }).click();
    expect(command).toHaveBeenCalledWith({ action: "open-space", spaceId: reading.id });
    expect(store.getSnapshot().activeSpace.isDefault).toBe(true);
  } finally {
    store.dispose();
    vi.unstubAllGlobals();
  }
});

it("keeps focus in a portaled submenu when the outer SpaceSwitcher menu finishes opening", async () => {
  const store = createSpaceStore({ storage: null });
  const reading = store.createSpace({ name: "Reading", mode: "blank", activate: false });
  const root = document.documentElement;
  const previousDuration = root.style.getPropertyValue("--ex-duration-card");
  // Hold the outer opening transition so the submenu can take focus before open-complete.
  root.style.setProperty("--ex-duration-card", "60s");
  try {
    // SpaceSwitcher reads the space store snapshot, not the route.
    await using screen = await render(<SpaceSwitcherChrome store={store} />, { router: false });
    const trigger = screen.getByTestId("space-switcher-trigger");
    flushSync(() => {
      (trigger.element() as HTMLButtonElement).click();
    });
    const outerMenu = await vi.waitFor(() => {
      const popup = document.querySelector("[data-ex-space-menu]");
      if (!(popup instanceof HTMLElement)) throw new Error("outer SpaceSwitcher menu is missing");
      return popup;
    });
    await expect.poll(() => outerMenu.getAnimations().length).toBeGreaterThan(0);
    const opening = outerMenu.getAnimations();
    for (const animation of opening) animation.pause();

    const more = page.getByRole("menuitem", { name: `More actions for ${reading.name}` });
    (more.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    const rename = page.getByRole("menuitem", { name: "Rename" });
    await expect.element(rename).toBeVisible();
    await expect.element(rename).toHaveFocus();
    expect(document.querySelector("[data-ex-space-menu-content]")?.contains(rename.element())).toBe(
      false,
    );

    for (const animation of opening) animation.finish();
    await Promise.all(opening.map((animation) => animation.finished));
    await expect.element(rename).toHaveFocus();
    await expect.element(page.getByTestId("space-option-default")).not.toHaveFocus();
  } finally {
    if (previousDuration) root.style.setProperty("--ex-duration-card", previousDuration);
    else root.style.removeProperty("--ex-duration-card");
    store.dispose();
  }
});
