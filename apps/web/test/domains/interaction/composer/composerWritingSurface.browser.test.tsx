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
  "keeps the %s writing surface neutral, with a distinct native-focus state and local toolbar focus",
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
    const optical = () => getComputedStyle(host, "::before"),
      edge = () => getComputedStyle(host).borderTopColor;
    const idleEdge = edge(),
      idleShadow = optical().boxShadow;
    expect(optical().backgroundImage).toBe("none");
    expect(optical().backdropFilter).toBe("none");
    expect(rgba(optical().backgroundColor)[3]).toBe(255);
    await userEvent.click(screen.getByRole("button", { name: "Before" }));
    await userEvent.keyboard("{Tab}");
    await expect.element(screen.getByRole("textbox")).toHaveFocus();
    await expect
      .poll(() => {
        const color = rgba(edge()),
          bg = rgba(optical().backgroundColor),
          [lo, hi] = [luminance(color), luminance(bg)].sort((a, b) => a - b);
        return (hi! + 0.05) / (lo! + 0.05);
      })
      .toBeGreaterThanOrEqual(3);
    expect(optical().boxShadow).toBe(idleShadow);
    const [r, g, b] = rgba(edge());
    expect(Math.max(r!, g!, b!) - Math.min(r!, g!, b!)).toBeLessThan(8);
    await userEvent.keyboard("{Tab}");
    await expect.element(screen.getByRole("button", { name: "Attach" })).toHaveFocus();
    await expect.poll(edge).toBe(idleEdge);
    expect(optical().boxShadow).toBe(idleShadow);
  },
);
