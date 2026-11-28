import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { EXODUS_THEME_IDS } from "../ui/theme";
import { GalleryPage } from "./GalleryPage";

describe("UI Primitives & Surfaces gallery exhibit", () => {
  it("renders all five states, four themes, and Chinese translations cleanly", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(<GalleryPage />);

    const exhibit = screen.getByTestId("gallery-exhibit-ui-primitives-surfaces");
    await expect.element(exhibit).toBeVisible();
    await expect
      .element(screen.getByRole("heading", { name: "UI Primitives & Surfaces" }))
      .toBeVisible();

    for (const themeId of EXODUS_THEME_IDS) {
      await userEvent.click(screen.getByTestId(`gallery-theme-${themeId}`));
      await expect
        .element(screen.getByRole("heading", { name: "UI Primitives & Surfaces" }))
        .toBeVisible();
    }

    await userEvent.click(screen.getByTestId("gallery-state-loading"));
    await expect.element(screen.getByText("Loading interface showcase...")).toBeVisible();

    await userEvent.click(screen.getByTestId("gallery-state-empty"));
    await expect.element(screen.getByText("No active widgets pinned")).toBeVisible();

    await userEvent.click(screen.getByTestId("gallery-state-error"));
    await expect.element(screen.getByText("Surface verification failed")).toBeVisible();

    await userEvent.click(screen.getByTestId("gallery-state-interactive"));
    await expect.element(screen.getByText(/Channel set to/)).toBeVisible();

    await userEvent.click(screen.getByTestId("gallery-locale-zh"));
    await expect.element(screen.getByRole("heading", { name: "基础 UI 原语与表面" })).toBeVisible();
  });
});
