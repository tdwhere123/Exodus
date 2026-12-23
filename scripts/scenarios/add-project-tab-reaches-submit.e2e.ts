import { expect } from "e2e";

import { test, WEB } from "./exodus.ts";

test(
  "Tab moves from the add-project folder dialog inputs to its submit button",
  WEB,
  async ({ t3, app, screen, browser }) => {
    await t3.project("demo");
    await t3.open();

    await screen.getByRole("button", "Select project").tap();
    await screen.getByText("Add project folder…").tap();

    const pathInput = screen.getByRole("textbox", "Existing folder or parent path");
    await pathInput.fill("/tmp");

    const submit = screen.getByRole("button", "Add & switch");
    await expect(submit).toBeEnabled();

    // From the last text input: Tab -> access radio ("Read-only") -> access radio ("Read & write") -> Cancel -> Add & switch.
    const childInput = screen.getByRole("textbox", "New folder name (optional)");
    await childInput.tap();
    await browser.keyboard.press("Tab");
    await browser.keyboard.press("Tab");
    await browser.keyboard.press("Tab");
    await browser.keyboard.press("Tab");
    await app.screenshot("after-tab");
    await expect(submit).toBeFocused();
  },
);
