import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { EXODUS_THEME_IDS } from "../ui/theme";
import { GalleryPage } from "./GalleryPage";
import { GALLERY_STATES } from "./galleryRegistry";

vi.mock(import("~/composerDraftStore"), () => {
  throw new Error("The standalone gallery loaded the legacy composer draft store");
});
vi.mock(import("~/diffPanelStore"), () => {
  throw new Error("The standalone gallery loaded the legacy diff panel store");
});
vi.mock(import("~/rightPanelStore"), () => {
  throw new Error("The standalone gallery loaded the legacy right panel store");
});
vi.mock(import("~/uiStateStore"), () => {
  throw new Error("The standalone gallery loaded the legacy UI state store");
});

const CRATES = ["conversation", "interaction", "workspace", "environment"] as const;

describe("Domain Crates gallery exhibit", () => {
  it("mounts all four crates without a router in all states and themes", async () => {
    using consoleError = vi.spyOn(console, "error");
    const pageErrors: unknown[] = [];
    const recordError = (event: ErrorEvent) => pageErrors.push(event.error ?? event.message);
    window.addEventListener("error", recordError);
    try {
      await page.viewport(1440, 900);
      await using screen = await render(<GalleryPage />, { router: false });
      await expect
        .element(screen.getByRole("tab", { name: "Foundations", selected: true }))
        .toBeVisible();
      await expect
        .element(screen.getByTestId("gallery-exhibit-domain-crates"))
        .not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("tab", { name: "Domain Crates" }));

      for (const theme of EXODUS_THEME_IDS) {
        await userEvent.click(screen.getByTestId(`gallery-theme-${theme}`));
        expect(
          document.querySelector("[data-ex-gallery-root]")?.getAttribute("data-exodus-theme"),
        ).toBe(theme);
        for (const state of GALLERY_STATES) {
          await userEvent.click(screen.getByTestId(`gallery-state-${state}`));
          for (const crate of CRATES) {
            await expect
              .element(screen.getByTestId(`domain-crate-${crate}`))
              .toHaveAttribute("data-state", state);
          }
          if (state === "normal" || state === "interactive") {
            await expect.element(screen.getByRole("table")).toBeVisible();
            await expect.element(screen.getByText("Preview prepared")).toBeVisible();
            await expect.element(screen.getByTitle("Preview document")).toBeVisible();
            await expect.element(screen.getByLabelText("Primary draft")).toBeVisible();
            await expect.element(screen.getByText("2 changed files")).toBeVisible();
            await expect.element(screen.getByText("Browser preview connected")).toBeVisible();
          }
        }
      }

      const primary = screen.getByLabelText("Primary draft");
      const mirrored = screen.getByLabelText("Mirrored draft");
      await expect.element(primary).toHaveTextContent("@Bot");
      await expect.element(mirrored).toHaveTextContent("@Bot");
      await userEvent.click(primary);
      await userEvent.keyboard("{End} review");
      await expect.element(mirrored).toHaveTextContent("review");
      await userEvent.click(mirrored);
      await userEvent.keyboard("{End} together");
      await expect.element(primary).toHaveTextContent("review together");
      await userEvent.click(screen.getByRole("button", { name: "Insert Bot mention" }).first());
      expect(primary.element().querySelector("[data-bot-id]")).not.toBeNull();
      expect(mirrored.element().querySelector("[data-bot-id]")).not.toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Simulate voice input" }));
      await expect
        .element(screen.getByRole("button", { name: "Simulate voice input", pressed: true }))
        .toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "Toggle browser preview" }));
      await expect.element(screen.getByText("Browser preview hidden")).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "Float sample device" }));
      await expect
        .element(screen.getByRole("button", { name: "Dock sample device" }))
        .toBeVisible();

      await userEvent.click(screen.getByTestId("gallery-locale-zh"));
      await expect
        .element(screen.getByRole("tab", { name: "域积木箱", selected: true }))
        .toBeVisible();
      await expect.element(screen.getByRole("heading", { name: "Git 与文件" })).toBeVisible();
      await expect.element(screen.getByLabelText("主草稿")).toHaveTextContent("@助手");
      expect(consoleError).not.toHaveBeenCalled();
      expect(pageErrors).toEqual([]);
    } finally {
      window.removeEventListener("error", recordError);
    }
  });

  it("requests only the three first-paint fonts on a cold gallery route", async () => {
    const { errors, fonts } = await commands.readColdGallery();
    expect(errors).toEqual([]);
    expect(fonts).toEqual([
      "inter-latin-wght-normal.woff2",
      "jetbrains-mono-latin-wght-normal.woff2",
      "noto-sans-sc-0.woff2",
    ]);
  });
});
