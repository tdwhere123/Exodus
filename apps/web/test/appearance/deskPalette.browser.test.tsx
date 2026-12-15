import "~/shell/shell.css";
import "~/shell/workspaceAppearance.css";

import { expect, it, onTestFinished } from "vite-plus/test";
import { swatchProps } from "~/appearance/deskPalette";
import { contrastRatio, rgbToHex } from "~/ui/color-picker/colorMath";
import { resolveExodusThemeAttributes } from "~/ui/theme";
import { render } from "../render";

it.each(["grove", "ember"] as const)(
  "keeps the %s desk wash quiet and legible without muting actions",
  async (theme) => {
    const root = document.documentElement;
    const attributes = { ...resolveExodusThemeAttributes(theme), "data-desk-palette": theme };
    for (const [name, value] of Object.entries(attributes)) {
      const original = root.getAttribute(name);
      onTestFinished(() => {
        if (original === null) root.removeAttribute(name);
        else root.setAttribute(name, original);
      });
      root.setAttribute(name, value);
    }
    await using screen = await render(
      <>
        <div data-testid="desk" data-ex-desktop="" {...resolveExodusThemeAttributes(theme)}>
          <header data-ex-shell-topbar="" />
          <div data-ex-shell-body="">
            <div data-ex-activity-column="">
              <div data-slot="conversation-timeline">
                <div data-slot="composer-surface" />
              </div>
            </div>
          </div>
        </div>
        <div data-testid="swatch" {...swatchProps("light", theme)} />
      </>,
      { router: false },
    );
    const desk = getComputedStyle(screen.getByTestId("desk").element());
    const shell = screen.getByTestId("desk").element();
    if (theme === "grove") {
      expect(desk.backgroundImage).toContain("linear-gradient(140deg");
      for (const layer of shell.querySelectorAll("[data-ex-shell-topbar], [data-ex-shell-body]")) {
        expect(getComputedStyle(layer).backgroundColor).toBe("rgba(0, 0, 0, 0)");
      }
      const paper = getComputedStyle(shell.querySelector("[data-ex-activity-column]")!, "::after");
      const editor = getComputedStyle(
        shell.querySelector('[data-slot="composer-surface"]')!,
        "::before",
      );
      expect(paper.maskImage).toContain("radial-gradient");
      expect(paper.backgroundImage).toContain("url(");
      expect(editor.backgroundImage).toContain("url(");
      expect(editor.backgroundImage).not.toContain(paper.backgroundImage);
    } else {
      expect(desk.backgroundImage).toBe("none");
    }
    const swatch = getComputedStyle(screen.getByTestId("swatch").element());
    // Resolve nested color-mix() in Chromium, not by reimplementing the CSS formula.
    const ctx = document.createElement("canvas").getContext("2d")!;
    const sample = (token: string) => {
      const value = desk.getPropertyValue(token);
      expect(value).toBe(swatch.getPropertyValue(token));
      expect(value).toBe(getComputedStyle(root).getPropertyValue(token));
      expect(CSS.supports("color", value)).toBe(true);
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      const pixel = ctx.getImageData(0, 0, 1, 1).data;
      return { r: pixel[0]!, g: pixel[1]!, b: pixel[2]! };
    };
    const rail = sample("--ex-rail");
    const canvas = sample("--ex-canvas");
    expect(Math.max(rail.r, rail.g, rail.b) - Math.min(rail.r, rail.g, rail.b)).toBeLessThanOrEqual(
      8,
    );
    expect(theme === "grove" ? rail.g : rail.r).toBeGreaterThan(
      theme === "grove" ? rail.r : rail.b,
    );
    expect(contrastRatio(rgbToHex(canvas), rgbToHex(rail))).toBeGreaterThan(1.1);
    for (const surface of [rail, canvas, sample("--desk-composer"), sample("--ex-bubble-user")]) {
      expect(
        contrastRatio(rgbToHex(sample("--ex-text")), rgbToHex(surface)),
      ).toBeGreaterThanOrEqual(10);
      expect(
        contrastRatio(rgbToHex(sample("--ex-text-muted")), rgbToHex(surface)),
      ).toBeGreaterThanOrEqual(4.5);
    }
    expect(sample("--ex-action-bg")).toEqual(sample("--ex-accent"));
  },
);

it("keeps a custom light palette's own ink even though it uses Grove as its base", async () => {
  const colors = { tint: "#62608f", accent: "#483769" };
  await using screen = await render(
    <div data-testid="custom" {...swatchProps("light", "custom-dusk", colors)} />,
    { router: false },
  );
  const style = getComputedStyle(screen.getByTestId("custom").element());
  expect(style.getPropertyValue("--desk-tint")).toBe(colors.tint);
  expect(style.getPropertyValue("--ex-accent")).toBe(colors.accent);
});
