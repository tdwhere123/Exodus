import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import "~/ui/crate.css";
import "~/shell/workspaceAppearance.css";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";
import { resolveExodusThemeAttributes } from "~/ui/theme";
import { ComposerModelPicker } from "~/domains/interaction/controls/model/ComposerModelPicker";
import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposerView";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { render } from "../../../render";
import { FORK_TARGET, MAIN_TARGET, REQ_1 } from "./composer.test-fixtures";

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
      <div data-ex-desktop="" {...resolveExodusThemeAttributes(theme)} data-slot="exodus-composer">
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
    expect(optical().backdropFilter).toContain("blur(");
    expect(optical().backgroundImage).toContain("linear-gradient");
    const tintAlpha = rgba(optical().backgroundColor)[3];
    expect(tintAlpha).toBeGreaterThanOrEqual(225);
    expect(tintAlpha).toBeLessThan(255);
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

it("keeps the context rail legible over scrolling prose and desk choice surfaces solid", async () => {
  await using screen = await render(
    <div data-ex-desktop="" {...resolveExodusThemeAttributes("grove")}>
      <div data-slot="conversation-timeline-composer">
        <ComposerSurface.ContextStrip>Project and context</ComposerSurface.ContextStrip>
      </div>
      <div data-slot="menu-popup">View choices</div>
      <div data-slot="toast-root">Notification</div>
    </div>,
    { router: false },
  );
  const strip = screen.container.querySelector('[data-slot="composer-context-strip"]')!;
  const veil = getComputedStyle(strip, "::before");
  expect(veil.maskImage).toContain("linear-gradient");
  expect(rgba(veil.backgroundColor)[3]).toBe(255);
  expect(veil.pointerEvents).toBe("none");
  for (const slot of ["menu-popup", "toast-root"]) {
    const surface = screen.container.querySelector(`[data-slot="${slot}"]`)!;
    const style = getComputedStyle(surface);
    expect(rgba(style.backgroundColor)[3]).toBe(255);
    expect(style.backgroundImage).toContain("paper-fiber");
  }
});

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

it("preserves inherited off when selecting the same Fork model without an effort tray", async () => {
  const onSelectModel = vi.fn();
  const selection = { ...modelSummary.selection, effort: "off" };
  await using screen = await render(
    <ComposerModelPicker
      target={{ ...FORK_TARGET, modelSource: "inherited" }}
      summary={{ ...modelSummary, selection, effortLevels: [] }}
      disabled={false}
      onSelectModel={onSelectModel}
    />,
    { router: false },
  );
  await screen.getByRole("button", { name: "Choose model and effort" }).click();
  await expect.element(screen.getByText("deepseek/flash (off)")).toBeVisible();
  await screen.getByText("DeepSeek Flash", { exact: true }).last().click();
  expect(onSelectModel).toHaveBeenCalledExactlyOnceWith(selection);
});

it("restores the Bot default by keyboard without model options and preserves the Fork draft", async () => {
  const update = vi.fn();
  const store = createInteractionTargetStore({ storage: null });
  store.setDraftText(FORK_TARGET.conversationId, "分支草稿");
  const composer = (modelSource: "inherited" | "override", canUpdateModelOverride = true) => (
    <ExodusComposer
      target={{ ...FORK_TARGET, modelSource, canUpdateModelOverride }}
      store={store}
      modelSummary={{ selection: modelSummary.selection, modelLabel: modelSummary.modelLabel }}
      createRequestId={() => REQ_1}
      onUpdateModel={update}
    />
  );
  await using screen = await render(composer("override"), { router: false });
  const trigger = screen.getByRole("button", { name: "Choose model and effort" });
  const reset = screen.getByRole("button", { name: "Restore Bot default" });
  await trigger.click();
  await expect.element(reset).toBeVisible();
  (reset.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  expect(update).toHaveBeenCalledExactlyOnceWith(
    null,
    expect.objectContaining({
      command: "fork.updateModelOverride",
      payload: expect.objectContaining({
        expectedVersion: FORK_TARGET.expectedVersion,
        forkConversationId: FORK_TARGET.forkConversationId,
        modelOverride: null,
      }),
    }),
  );
  await expect.element(trigger).toHaveFocus();
  await screen.rerender(composer("inherited"));
  await trigger.click();
  await expect.element(screen.getByText("Using Bot default.")).toBeVisible();
  await expect.element(reset).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await screen.rerender(composer("override", false));
  await expect.element(trigger).toBeDisabled();
  expect(store.getDraft(FORK_TARGET.conversationId)?.text).toBe("分支草稿");
});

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
    const popup = content?.closest('[data-slot="menu-popup"]');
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

it("keeps the conversation paper behind live ink when the input stops sampling the backdrop", async () => {
  await using screen = await render(
    <div data-ex-desktop="" {...resolveExodusThemeAttributes("grove")}>
      <div data-ex-activity-column="">
        <div data-slot="conversation-timeline">
          <div data-slot="conversation-timeline-stage" data-composer-backdrop="paper">
            <div data-slot="conversation-timeline-composer">
              <ComposerSurface.Host>
                <textarea aria-label="Draft" data-slot="composer-input" />
              </ComposerSurface.Host>
            </div>
          </div>
        </div>
      </div>
    </div>,
    { router: false },
  );
  const column = screen.container.querySelector("[data-ex-activity-column]")!;
  const stage = screen.container.querySelector('[data-slot="conversation-timeline-stage"]')!;
  const host = screen.container.querySelector('[data-slot="composer-surface"]')!;
  const paper = () => {
    const style = getComputedStyle(column, "::after");
    return [style.backgroundImage, style.maskImage, style.opacity, style.zIndex];
  };
  const before = paper();
  expect(before[0]).toContain("paper-fiber");
  expect(before[1]).toContain("radial-gradient");
  expect(before[1]).toContain("0.52");
  expect(Number(before[2])).toBeGreaterThan(0);
  expect(before[3]).toBe("-1");
  expect(getComputedStyle(host, "::before").backdropFilter).toBe("none");
  stage.removeAttribute("data-composer-backdrop");
  expect(getComputedStyle(host, "::before").backdropFilter).toContain("blur(");
  expect(paper()).toEqual(before);
});
