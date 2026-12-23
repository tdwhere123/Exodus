import { expect } from "e2e";

import { test, WEB } from "./exodus.ts";

test(
  "An expanded command shows the JSON line it printed, keys and all",
  WEB,
  async ({ t3, app, screen, browser }) => {
    await t3.project("demo");
    await t3.open();

    await screen.getByRole("button", "Select project").tap();
    await screen.getByText("demo", { exact: false }).first().tap();
    await screen.getByRole("combobox", "Project access").tap();
    await screen.getByRole("option", "Can work").tap();
    await screen.getByRole("button", "Grant and switch").tap();

    await screen.getByRole("button", "Choose model and effort").tap();
    await screen.getByRole("menuitemradio", "Command output (replay)").tap();
    await browser.keyboard.press("Escape");

    await screen.getByRole("textbox").fill("Print the JSON");
    await screen.getByRole("textbox").press("Enter");

    await expect(screen.getByText("The command printed one JSON line.")).toBeVisible({
      timeout: 30_000,
    });
    // Expand the bash tool-activity group and row to inspect real command stdout.
    const toolActivity = screen.getByRole("region", "Tool activity");
    await toolActivity.getByRole("button", "bash", { exact: false }).first().tap();
    await toolActivity.getByRole("button", "bash", { exact: false }).last().tap();
    await app.screenshot("expanded");
    await expect(toolActivity.getByText('"requestId":"keep-me"', { exact: false })).toBeVisible();
  },
);
