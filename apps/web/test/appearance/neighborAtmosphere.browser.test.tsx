import { BUILT_IN_BOT_PORTRAIT_IDS, parseBotLook } from "@exodus/contracts/bot";
import { expect, it } from "vite-plus/test";
import { neighborTone, neighborToneStyle } from "~/assets/avatars/neighborTone";
import { contrastRatio, rgbToHex } from "~/ui/color-picker/colorMath";
import { palettes, schemes, swatchProps, type Palette } from "~/appearance/deskPalette";
import "~/ui/tokens.css";
import "~/shell/workspaceAppearance.css";
import "~/shell/shell.css";
import "~/space/space.css";

const canvas = document.createElement("canvas");
canvas.width = canvas.height = 1;
const context = canvas.getContext("2d", { willReadFrequently: true })!;
function hex(css: string) {
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = css;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
  expect(a).toBe(255);
  return rgbToHex({ r: r!, g: g!, b: b! });
}

it("keeps personal pigments within the actual theme's readable shell and leaves the paper unchanged", () => {
  const root = document.documentElement;
  const old = root.getAttribute("data-desk-palette");
  const previousReduced = root.getAttribute("data-ex-reduced-motion");
  root.setAttribute("data-ex-reduced-motion", "true");
  const scope = document.createElement("div");
  const shell = document.createElement("div");
  shell.setAttribute("data-ex-shell-topbar", "");
  const ink = document.createElement("span");
  ink.style.color = "var(--ex-text-muted)";
  shell.append(ink);
  const paper = document.createElement("div");
  paper.style.backgroundColor = "var(--ex-reading-paper)";
  paper.style.color = "var(--ex-text)";
  scope.append(shell, paper);
  scope.setAttribute("data-ex-desktop", "");
  document.body.append(scope);
  const cases: Array<{ key: string; normal: number; muted: number }> = [];
  try {
    for (const scheme of schemes) {
      for (const palette of Object.keys(palettes) as Palette[]) {
        root.setAttribute("data-desk-palette", palette);
        const { style, ...attributes } = swatchProps(scheme, palette);
        scope.removeAttribute("style");
        for (const [key, value] of Object.entries(attributes)) scope.setAttribute(key, value);
        scope.setAttribute("data-desk-palette", palette);
        for (const [key, value] of Object.entries(style))
          scope.style.setProperty(key, String(value));
        scope.removeAttribute("data-neighbor-atmosphere");
        const basePaper = getComputedStyle(paper).backgroundColor;
        const baseInk = getComputedStyle(paper).color;
        scope.setAttribute("data-neighbor-atmosphere", "");
        for (const id of BUILT_IN_BOT_PORTRAIT_IDS) {
          for (const color of [0, 5, 7, 8, 11, 12]) {
            scope.style.setProperty(
              "--ex-neighbor-tone",
              neighborTone({ ...parseBotLook(id)!, color }),
            );
            const background = hex(getComputedStyle(shell).backgroundColor);
            cases.push({
              key: `${scheme}/${palette}/${id}/${color}`,
              normal: contrastRatio(hex(getComputedStyle(shell).color), background),
              muted: contrastRatio(hex(getComputedStyle(ink).color), background),
            });
            expect(getComputedStyle(paper).backgroundColor).toBe(basePaper);
            expect(getComputedStyle(paper).color).toBe(baseInk);
          }
        }
      }
    }
    const weak = cases.filter(({ normal, muted }) => normal < 10 || muted < 4.5);
    expect(weak).toEqual([]);
    expect(cases).toHaveLength(720);
    root.setAttribute("data-desk-palette", "custom-example");
    expect(getComputedStyle(scope).getPropertyValue("--ex-neighbor-edge").trim()).toBe("");
    expect(neighborToneStyle("https://example.com/custom.png")).toBeUndefined();
    expect(neighborToneStyle(null)).toBeUndefined();
    expect(neighborToneStyle("mira")).toBeDefined();
  } finally {
    scope.remove();
    if (old === null) root.removeAttribute("data-desk-palette");
    else root.setAttribute("data-desk-palette", old);
    if (previousReduced === null) root.removeAttribute("data-ex-reduced-motion");
    else root.setAttribute("data-ex-reduced-motion", previousReduced);
  }
});
