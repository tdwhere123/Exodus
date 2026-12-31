import { userEvent } from "vite-plus/test/browser";
import { DeskPalettePicker } from "~/domains/settings/theme-editor/DeskPalettePicker";
import { defaultTypography } from "~/appearance/deskTypography";
import {
  exportPalette,
  importPalette,
  swatchProps,
  paletteControls,
  presetPreferences,
  type PalettePreferences,
} from "~/appearance/deskPalette";
import "~/shell/shell.css";
import "~/shell/workspaceAppearance.css";

import { expect, it, onTestFinished, vi } from "vite-plus/test";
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
      const readingSheet = shell.querySelector("[data-ex-activity-column]")!;
      const paper = getComputedStyle(readingSheet);
      const overlay = getComputedStyle(readingSheet, "::after");
      const editor = getComputedStyle(
        shell.querySelector('[data-slot="composer-surface"]')!,
        "::before",
      );
      expect(paper.maskImage).toBe("none");
      expect(paper.backgroundImage).toContain("paper-fiber");
      expect(paper.backgroundRepeat).toBe("no-repeat, repeat");
      expect(overlay.backgroundImage).toBe("none");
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

it("exports the current day and night combination with reading settings without saving a new theme", async () => {
  const change = vi.fn();
  const controls = paletteControls(presetPreferences("grove"), change);
  await using screen = await render(
    <DeskPalettePicker locale="en" typography={defaultTypography} {...controls} />,
    { router: false },
  );
  const file = vi.spyOn(URL, "createObjectURL");
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  onTestFinished(() => {
    file.mockRestore();
    download.mockRestore();
  });
  await screen.getByRole("button", { name: "Export to share" }).click();
  expect(download).toHaveBeenCalledOnce();
  const blob = file.mock.calls[0]?.[0];
  expect(blob).toBeInstanceOf(Blob);
  const theme = importPalette(await (blob as Blob).text());
  expect(theme?.name).toBe("Celadon · Nightfall");
  expect(theme?.typography).toEqual(defaultTypography);
  expect(theme?.light).not.toEqual(theme?.dark);
  expect(change).not.toHaveBeenCalled();
});

it("previews imported reading settings without writing, cancels and saves only colors under a fresh ID", async () => {
  const theme = {
    id: "custom-original",
    name: "Dawn",
    light: { tint: "#998877", accent: "#234567" },
    dark: { tint: "#554433", accent: "#aabbcc" },
    strength: 30,
    typography: {
      ...defaultTypography,
      ui: { family: "inter", size: 16 },
      spacing: "relaxed",
      wrap: false,
    },
  } as const;
  const writes: PalettePreferences[] = [];
  const controls = paletteControls(presetPreferences("grove"), (value) => writes.push(value));
  await using screen = await render(
    <DeskPalettePicker locale="en" typography={defaultTypography} {...controls} />,
    { router: false },
  );
  const upload = () =>
    userEvent.upload(
      screen.container.querySelector<HTMLInputElement>('input[type="file"]')!,
      new File([exportPalette(theme)], "theme.json", { type: "application/json" }),
    );
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await upload();
  await expect.element(button("Save and apply")).toBeEnabled();
  const preview = () =>
    getComputedStyle(
      screen.container.querySelector('[data-palette-editor] [data-palette-swatch="light"]')!,
    );
  expect(preview().fontSize).toBe("16px");
  expect(preview().fontFamily).toContain("Inter Variable");
  expect(preview().getPropertyValue("--desk-tint")).toContain("30%");
  await button("Cancel").click();
  expect(writes).toEqual([]);
  await upload();
  await screen.getByRole("switch", { name: "Colors only" }).click();
  expect(preview().getPropertyValue("--desk-tint")).toBe(theme.light.tint);
  await button("Save and apply").click();
  expect(writes).toHaveLength(1);
  const saved = writes[0]!.custom[0]!;
  expect(saved.id).not.toBe(theme.id);
  expect(saved).toEqual({ id: saved.id, name: theme.name, light: theme.light, dark: theme.dark });
});

it("edits a copy, resets its draft and preserves the original when saving as new", async () => {
  const theme = {
    id: "custom-original",
    name: "Lake",
    light: { tint: "#808080", accent: "#213345" },
    dark: { tint: "#776655", accent: "#bbccdd" },
    strength: 60,
    typography: defaultTypography,
  } as const;
  const writes: PalettePreferences[] = [];
  const controls = paletteControls({ ...presetPreferences("grove"), custom: [theme] }, (value) =>
    writes.push(value),
  );
  await using screen = await render(
    <DeskPalettePicker locale="en" typography={defaultTypography} {...controls} />,
    { router: false },
  );
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await button("Edit theme · Lake").click();
  const name = screen.getByRole("textbox", { name: "Theme name" });
  await name.fill("River");
  await screen.getByText("Paper and typography").click();
  await button("Decrease material strength").click();
  const sample = () =>
    screen.container.querySelector('[data-palette-editor] [data-palette-swatch="light"]')!;
  expect(getComputedStyle(sample()).getPropertyValue("--desk-material")).toBe("0.5");
  await button("Reset changes").click();
  await expect.element(name).toHaveValue("Lake");
  expect(getComputedStyle(sample()).getPropertyValue("--desk-material")).toBe("0.6");
  await name.fill("River");
  await button("Save as new and apply").click();
  expect(writes).toHaveLength(1);
  const [original, copy] = writes[0]!.custom;
  expect(original).toEqual(theme);
  expect(copy?.id).not.toBe(theme.id);
  expect(copy?.name).toBe("River");
  expect(writes[0]!.choices).toEqual({ light: copy?.id, dark: copy?.id });
});
