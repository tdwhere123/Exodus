import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import "~/ui/crate.css";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";
import { resolveExodusThemeAttributes } from "~/ui/theme";
import { render } from "../../../render";

const rgba = (value: string) => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = value;
  ctx.fillRect(0, 0, 1, 1);
  return Array.from(ctx.getImageData(0, 0, 1, 1).data);
};
const luminance = (rgba: number[]) =>
  rgba.slice(0, 3).reduce((total, v, i) => {
    const normalized = v / 255;
    return (
      total +
      [0.2126, 0.7152, 0.0722][i]! *
        (normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4)
    );
  }, 0);

it.each(["ember", "dark"] as const)(
  "separates the %s writing surface optically, without a rim or loss of keyboard focus",
  async (theme) => {
    await using screen = await render(
      <div {...resolveExodusThemeAttributes(theme)} data-slot="exodus-composer">
        <button>Before</button>
        <ComposerSurface.Host contextRow={theme === "dark"}>
          <textarea aria-label="Draft" data-slot="composer-input" />
          <button>Attach</button>
        </ComposerSurface.Host>
      </div>,
      { router: false },
    );
    const host = screen.container.querySelector<HTMLElement>(
      '[data-slot="composer-surface"],[data-slot="composer-host"]',
    )!;
    const input = host.querySelector("textarea")!;
    const optical = () => getComputedStyle(host, "::before");
    const border = () => rgba(getComputedStyle(host).borderTopColor);
    const material = () => [
      optical().backgroundColor,
      optical().backgroundImage,
      optical().boxShadow,
    ];
    expect(border()[3]).toBe(0);
    const idleMaterial = material();
    expect(optical().backdropFilter).toMatch(/^blur\(/);
    expect(optical().backgroundImage).toContain("radial-gradient");
    expect(rgba(optical().backgroundColor)[3]).toBeGreaterThan(120);
    expect(rgba(optical().backgroundColor)[3]).toBeLessThan(255);
    expect(getComputedStyle(input).opacity).toBe("1");

    await userEvent.click(screen.getByRole("button", { name: "Before" }));
    await userEvent.keyboard("{Tab}");
    await expect.element(screen.getByRole("textbox")).toHaveFocus();
    expect(input.matches(":focus-visible")).toBe(true);
    expect(getComputedStyle(input).backgroundImage).toContain("linear-gradient");
    const mark = getComputedStyle(host).getPropertyValue("--ex-composer-writing-mark").trim();
    const tint = rgba(optical().backgroundColor);
    const [lo, hi] = [luminance(rgba(mark)), luminance(tint)].sort((a, b) => a - b);
    expect((hi! + 0.05) / (lo! + 0.05)).toBeGreaterThanOrEqual(3);
    expect(border()[3]).toBe(0);
    expect(material()).toEqual(idleMaterial);

    await userEvent.keyboard("{Tab}");
    await expect.element(screen.getByRole("button", { name: "Attach" })).toHaveFocus();
    expect(getComputedStyle(input).backgroundImage).toBe("none");
    expect(material()).toEqual(idleMaterial);
  },
);
