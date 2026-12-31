import "~/index.css";
import "~/shell/workspaceAppearance.css";

import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { applyAppearanceFontVariables } from "~/appearance/appearanceFonts";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "~/ui/overlays/menu";

import { render } from "../render";

it("shares the interface role with portaled action and settings menu rows at 372px", async () => {
  await page.viewport(372, 670);
  const root = document.documentElement;
  const originalStyle = root.getAttribute("style");
  const updateFontSize = (sizeInterface: number) =>
    applyAppearanceFontVariables(root, {
      sans: "",
      code: "",
      composer: "",
      sizeInterface,
      sizePrompt: 14,
      sizeCode: 16,
      separate: false,
      smoothing: false,
    });
  try {
    updateFontSize(12);
    const remBase = getComputedStyle(root).fontSize;
    await using screen = await render(
      <div data-ex-desktop="" data-exodus-shell="" data-exodus-theme="ember">
        <span className="text-sm" data-testid="ordinary-action">
          Settings action
        </span>
        <p className="text-base" data-testid="reading-body">
          Long-form prose
        </p>
        <h2 className="text-lg" data-testid="reading-title">
          Heading
        </h2>
        <code style={{ fontSize: "var(--ex-text-code)" }} data-testid="reading-code">
          code()
        </code>
        <Menu>
          <MenuTrigger>Diff options</MenuTrigger>
          <MenuPopup>
            <MenuGroup>
              <MenuGroupLabel>File actions</MenuGroupLabel>
              <MenuCheckboxItem checked>Wrap lines</MenuCheckboxItem>
              <MenuRadioGroup value="unified">
                <MenuRadioItem value="unified">Unified Diff</MenuRadioItem>
              </MenuRadioGroup>
              <MenuItem>Reference this file</MenuItem>
            </MenuGroup>
          </MenuPopup>
        </Menu>
      </div>,
      { router: false },
    );
    await screen.getByRole("button", { name: "Diff options" }).click();
    const action = page.getByRole("menuitem", { name: "Reference this file" });
    await expect.element(action).toBeVisible();
    const label = page.getByText("File actions");
    const nodes = [
      screen.getByTestId("ordinary-action").element(),
      action.element(),
      page.getByRole("menuitemcheckbox", { name: "Wrap lines" }).element(),
      page.getByRole("menuitemradio", { name: "Unified Diff" }).element(),
    ];
    expect(action.element().closest("[data-ex-desktop]")).toBeNull();
    const verify = (size: number) => {
      for (const node of nodes) {
        const style = getComputedStyle(node);
        expect(style.fontSize).toBe(`${size}px`);
        expect(Number.parseFloat(style.lineHeight)).toBeCloseTo(size * 1.45, 1);
      }
      expect(getComputedStyle(label.element()).fontSize).toBe(`${Math.max(11.5, size - 1)}px`);
      expect(getComputedStyle(screen.getByTestId("reading-body").element()).fontSize).toBe(
        `${size + 2}px`,
      );
      expect(getComputedStyle(screen.getByTestId("reading-title").element()).fontSize).toBe(
        `${size + 4}px`,
      );
      expect(getComputedStyle(screen.getByTestId("reading-code").element()).fontSize).toBe("16px");
      expect(getComputedStyle(root).fontSize).toBe(remBase);
    };
    verify(12);
    updateFontSize(13);
    verify(13);
    updateFontSize(20);
    verify(20);
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("button", { name: "Diff options" })).toHaveFocus();
  } finally {
    if (originalStyle === null) root.removeAttribute("style");
    else root.setAttribute("style", originalStyle);
  }
});
