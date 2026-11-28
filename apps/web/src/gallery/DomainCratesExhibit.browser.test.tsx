import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import { render, type Screen } from "../../test/render";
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

vi.mock(import("~/components/ui/toast"), () => {
  throw new Error("The standalone gallery loaded the legacy toast provider");
});
vi.mock(import("~/hooks/useSettings"), () => {
  throw new Error("The standalone gallery loaded legacy client settings");
});

const CRATES = ["conversation", "interaction", "workspace", "environment"] as const;

async function selectDomainCrates(screen: Screen) {
  await expect
    .element(screen.getByRole("tab", { name: "Foundations", selected: true }))
    .toBeVisible();
  await expect.element(screen.getByTestId("gallery-exhibit-domain-crates")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("tab", { name: "Domain Crates" }));
}

describe("Domain Crates gallery exhibit", () => {
  it("requests only the three first-paint fonts on a cold gallery route", async () => {
    const { errors, fonts } = await commands.readColdGallery();
    expect(errors).toEqual([]);
    expect(fonts).toEqual([
      "inter-latin-wght-normal.woff2",
      "jetbrains-mono-latin-wght-normal.woff2",
      "noto-sans-sc-0.woff2",
    ]);
  });

  it.each(EXODUS_THEME_IDS)("renders the five crate states in the %s theme", async (theme) => {
    using consoleError = vi.spyOn(console, "error");
    const pageErrors: unknown[] = [];
    const recordError = (event: ErrorEvent) => pageErrors.push(event.error ?? event.message);
    window.addEventListener("error", recordError);
    try {
      await page.viewport(1440, 900);
      await using screen = await render(<GalleryPage />, { router: false });
      await selectDomainCrates(screen);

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
        const editor = screen.getByLabelText("Primary draft");
        const conversation = screen.getByTestId("domain-crate-conversation");
        const workspace = screen.getByTestId("domain-crate-workspace");
        const environment = screen.getByTestId("domain-crate-environment");
        const terminal = () => environment.element().querySelector("[data-terminal-surface]");
        const markdown = () => conversation.element().querySelector(".chat-markdown");
        await expect.element(editor).toBeVisible();
        if (state === "normal" || state === "interactive") {
          await expect.element(conversation.getByRole("table")).toBeVisible();
          await expect.element(screen.getByText("Preview prepared")).toBeVisible();
          await expect.element(screen.getByTitle("Preview document")).toBeVisible();
          await expect.element(editor).toHaveTextContent("@Bot");
          await expect.element(workspace.getByText("2 changed files")).toBeVisible();
          await expect
            .element(workspace.getByRole("heading", { name: "Preview notes" }))
            .toBeVisible();
          await expect
            .element(workspace.getByText("Preview changes", { exact: true }))
            .toBeVisible();
          await expect
            .element(workspace.getByLabelText("Preview change files", { exact: true }))
            .toBeVisible();
          await expect
            .poll(
              () =>
                workspace
                  .element()
                  .querySelector("diffs-container")
                  ?.shadowRoot?.querySelector("[data-diff]")?.textContent,
            )
            .toContain("export const preview = true;");
          await expect
            .poll(() => terminal()?.querySelector("canvas")?.getBoundingClientRect().height ?? 0)
            .toBeGreaterThan(0);
          expect(terminal()?.querySelector("textarea")?.readOnly).toBe(state !== "interactive");
          await expect.element(screen.getByText("Browser preview connected")).toBeVisible();
        } else if (state === "loading") {
          expect(markdown()?.getAttribute("data-streaming")).toBe("");
          expect(markdown()?.querySelector("strong")?.textContent).toBe("Preparing preview");
          await expect.element(editor).toHaveAttribute("contenteditable", "false");
          await expect
            .element(workspace.getByRole("status", { name: "Loading changes..." }))
            .toBeVisible();
          await expect
            .element(workspace.getByRole("status", { name: "Loading file" }))
            .toBeVisible();
          await expect.element(environment.getByText("Connecting terminal…")).toBeVisible();
        } else if (state === "empty") {
          expect(markdown()?.textContent).toBe("");
          await expect.element(editor).toHaveTextContent("");
          await expect.element(editor).toHaveAttribute("contenteditable", "true");
          await expect
            .element(workspace.getByText("No net changes in this selection."))
            .toBeVisible();
          await expect.element(workspace.getByText("This file is empty.")).toBeVisible();
          await expect.element(environment.getByText("No terminal session.")).toBeVisible();
        } else {
          expect(markdown()?.querySelector("strong")?.textContent).toBe(
            "Preview generation failed",
          );
          await expect
            .element(conversation.getByText("Unable to load Preview document"))
            .toBeVisible();
          await expect.element(editor).toHaveAttribute("contenteditable", "false");
          await expect
            .element(workspace.getByText("Preview changes could not be loaded."))
            .toBeVisible();
          await expect
            .element(workspace.getByText("Preview file could not be read."))
            .toBeVisible();
          await expect
            .element(
              environment.getByText(
                "Sample terminal connection failed. Close and reopen the terminal to retry.",
              ),
            )
            .toBeVisible();
        }
      }
      expect(consoleError).not.toHaveBeenCalled();
      expect(pageErrors).toEqual([]);
    } finally {
      window.removeEventListener("error", recordError);
    }
  });

  it("shares and restores rich drafts, and connects preview and device controls", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(<GalleryPage initialState="interactive" />, {
      router: false,
    });
    await selectDomainCrates(screen);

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
    const reviewer = '[data-bot-id="gallery-reviewer"]';
    await expect
      .poll(() => primary.element().querySelector(reviewer)?.textContent)
      .toBe("@Reviewer");
    await expect
      .poll(() => mirrored.element().querySelector(reviewer)?.textContent)
      .toBe("@Reviewer");
    await userEvent.click(screen.getByRole("button", { name: "Simulate voice input" }));
    await expect
      .element(screen.getByRole("button", { name: "Simulate voice input", pressed: true }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Toggle browser preview" }));
    await expect.element(screen.getByText("Browser preview hidden")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Float sample device" }));
    await expect.element(screen.getByRole("button", { name: "Dock sample device" })).toBeVisible();

    const submittedText = mirrored.element().textContent;
    await userEvent.click(screen.getByTestId("gallery-state-empty"));
    await userEvent.click(screen.getByTestId("gallery-state-interactive"));
    await expect
      .poll(() => mirrored.element().querySelector(reviewer)?.textContent)
      .toBe("@Reviewer");
    expect(mirrored.element().textContent).toBe(submittedText);

    await userEvent.click(screen.getByTestId("gallery-locale-zh"));
    await expect
      .element(screen.getByRole("tab", { name: "域积木箱", selected: true }))
      .toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Git 与文件" })).toBeVisible();
    await expect.element(screen.getByLabelText("主草稿")).toHaveTextContent("@助手");
  });
});
