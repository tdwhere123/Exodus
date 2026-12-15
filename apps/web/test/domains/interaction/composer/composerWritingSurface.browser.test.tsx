import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import "~/ui/crate.css";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";
import { resolveExodusThemeAttributes } from "~/ui/theme";
import { ComposerModelPicker } from "~/domains/interaction/composer/ComposerControls";
import { render } from "../../../render";
import { MAIN_TARGET } from "./composer.test-fixtures";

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
    expect(optical().backdropFilter).toBe("none");
    expect(optical().backgroundImage).toContain("radial-gradient");
    expect(rgba(optical().backgroundColor)[3]).toBe(255);
    expect(getComputedStyle(input).opacity).toBe("1");

    await userEvent.click(screen.getByRole("button", { name: "Before" }));
    await userEvent.keyboard("{Tab}");
    await expect.element(screen.getByRole("textbox")).toHaveFocus();
    expect(input.matches(":focus-visible")).toBe(true);
    expect(getComputedStyle(input).backgroundImage).toBe("none");
    const caret = getComputedStyle(input).caretColor;
    const tint = rgba(optical().backgroundColor);
    const [lo, hi] = [luminance(rgba(caret)), luminance(tint)].sort((a, b) => a - b);
    expect((hi! + 0.05) / (lo! + 0.05)).toBeGreaterThanOrEqual(3);
    expect(border()[3]).toBe(0);
    expect(material()).toEqual(idleMaterial);

    await userEvent.keyboard("句");
    expect(input.value).toBe("句");
    await userEvent.keyboard("{Tab}");
    await expect.element(screen.getByRole("button", { name: "Attach" })).toHaveFocus();
    expect(getComputedStyle(input).backgroundImage).toBe("none");
    expect(material()).toEqual(idleMaterial);
  },
);

const instanceId = ProviderInstanceId.make("pi");
const modelSummary = {
  selection: { instanceId, model: "deepseek/flash", effort: "high" },
  modelLabel: "DeepSeek Flash",
  options: [
    { instanceId, model: "deepseek/flash", label: "DeepSeek Flash" },
    { instanceId, model: "deepseek/pro", label: "DeepSeek Pro" },
  ],
  effortLevels: [
    { id: "low", label: "Low" },
    { id: "high", label: "High" },
  ],
} as const;

it("keeps effort keys inside the slider when a different model is highlighted", async () => {
  const selectModel = vi.fn();
  await using screen = await render(
    <ComposerModelPicker
      target={MAIN_TARGET}
      summary={modelSummary}
      disabled={false}
      onSelectModel={selectModel}
    />,
    { router: false },
  );
  await screen.getByRole("button", { name: "Choose model and effort" }).click();
  await screen.getByRole("searchbox", { name: "Search models" }).fill("Pro");
  const effort = screen.getByRole("slider", { name: "Effort" });
  await expect.element(effort).toBeVisible();
  (effort.element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.element(effort).toHaveAttribute("aria-valuetext", "Low");
  expect(selectModel).toHaveBeenCalledExactlyOnceWith({ ...modelSummary.selection, effort: "low" });
});

it.each(["ember", "dark"] as const)(
  "keeps the %s model picker opaque even above high-contrast text",
  async (theme) => {
    const attrs = resolveExodusThemeAttributes(theme);
    const root = document.body;
    const previous = Object.entries(attrs).map(([key, value]) => {
      const prior = root.getAttribute(key);
      root.setAttribute(key, value);
      return [key, prior] as const;
    });
    using _resetTheme = {
      [Symbol.dispose]() {
        for (const [key, value] of previous) {
          if (value === null) root.removeAttribute(key);
          else root.setAttribute(key, value);
        }
      },
    };
    const selectModel = vi.fn();
    await using screen = await render(
      <div style={{ position: "relative", height: 500, width: 420 }}>
        <div
          style={{ position: "absolute", inset: "0 0 35px", background: "#0c0804", color: "#fff" }}
        >
          Text beneath menu
        </div>
        <div style={{ position: "absolute", insetInlineEnd: 0, bottom: 0 }}>
          <ComposerModelPicker
            target={MAIN_TARGET}
            summary={modelSummary}
            disabled={false}
            onSelectModel={selectModel}
          />
        </div>
      </div>,
      { router: false },
    );
    const trigger = screen.getByRole("button", { name: "Choose model and effort" });
    await trigger.click();
    const content = document.querySelector('[data-slot="composer-model-popover"]');
    const popup = content?.closest('[data-slot="popover-popup"]');
    if (!popup) throw new Error("Expected the actual model popup");
    const style = getComputedStyle(popup);
    expect(rgba(style.backgroundColor)[3]).toBe(255);
    expect(style.backdropFilter).toBe("none");
    const search = screen.getByRole("searchbox", { name: "Search models" });
    await search.fill("Pro");
    await userEvent.keyboard("{Enter}");
    expect(selectModel).toHaveBeenCalledWith(
      expect.objectContaining({ model: "deepseek/pro", effort: null }),
    );
    await userEvent.keyboard("{Escape}");
    await expect.element(trigger).toHaveFocus();
  },
);
