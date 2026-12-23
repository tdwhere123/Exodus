import { expect } from "e2e";

import { test, WEB } from "./exodus.ts";

const LITERAL_JSON_LINE = JSON.stringify({
  stdout: "line 1\n行 2 🚀",
  stderr: "é warning",
  interrupted: false,
  requestId: "keep-me",
});

test(
  "An expanded command shows the JSON line it printed, keys and all",
  WEB,
  async ({ t3, app, screen, browser }) => {
    // Seed command-output.json for container hosts where PhysicalResourceAdmission refuses bash
    // (containment_unavailable) and the replay falls back to Pi's bounded_read tool.
    await t3.project("demo", {
      "command-output.json": `${LITERAL_JSON_LINE}\n`,
    });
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
    // Expand the tool-activity group and the output-bearing tool row.
    const toolActivity = screen.getByRole("region", "Tool activity");
    await toolActivity.getByRole("button").first().tap();
    await toolActivity.getByRole("button").last().tap();
    await app.screenshot("expanded");
    await expect(toolActivity.getByText(/"requestId":\s*"keep-me"/)).toBeVisible();
  },
);
