import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render, type Screen } from "../../../test/render";
import { EXODUS_THEME_IDS } from "../../ui/theme";
import { SpecimenPage } from "./SpecimenPage";

async function openScene(screen: Screen, scene: string) {
  await userEvent.click(screen.getByTestId(`specimen-option-${scene}`));
}

describe("Visual north star specimen", () => {
  it("opens on a quiet study chat: empty top-right, floating composer, paused queue and branch rail", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(<SpecimenPage />, { router: false });
    await expect.element(screen.getByTestId("specimen-timeline")).toBeVisible();
    const studioBar = screen.container.querySelector<HTMLElement>('[data-sp~="studio"]')!;
    expect(studioBar.getBoundingClientRect().height).toBeLessThanOrEqual(36);
    expect(screen.getByTestId("specimen-topbar-trail").element().childElementCount).toBe(0);
    await expect.element(screen.getByTestId("specimen-composer")).toBeVisible();
    await expect.element(screen.getByText("已停止 · 3 条排队已暂停")).toBeVisible();
    await expect.element(screen.getByRole("navigation", { name: "会话分支" })).toBeVisible();
    expect(screen.container.querySelector('[data-turn-id="worker-sync-notes"]')).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "继续" }));
    await expect.element(screen.getByText("已停止 · 3 条排队已暂停")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "待处理演示" }));
    await expect.element(screen.getByRole("button", { name: "2 项待处理" })).toBeVisible();

    await userEvent.click(screen.getByTestId("specimen-model-picker-trigger"));
    await expect.element(page.getByTestId("specimen-model-picker-popover")).toBeVisible();
    await userEvent.click(page.getByRole("radio", { name: "High" }));
    await userEvent.click(page.getByRole("option", { name: /GPT-5\.4/ }));
    await expect
      .element(screen.getByTestId("specimen-model-picker-trigger"))
      .toHaveTextContent("GPT-5.4 High");
  });

  it("switches to a fork from the rail and back to the main line", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(<SpecimenPage />, { router: false });
    await userEvent.click(screen.container.querySelector<HTMLElement>('[data-turn-id="f1"]')!);
    await expect
      .element(screen.getByRole("status").filter({ hasText: "你正在查看分支" }))
      .toBeVisible();
    await expect
      .element(
        screen.getByTestId("specimen-timeline").getByText("换个思路：直接用 CRDT 会不会更省事？"),
      )
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "回到主线" }));
    await expect
      .element(screen.getByText("你正在查看分支 · 换成 CRDT 的思路"))
      .not.toBeInTheDocument();
  });

  it.each(EXODUS_THEME_IDS)("renders every scene in the %s theme", async (theme) => {
    await page.viewport(1440, 900);
    await using screen = await render(<SpecimenPage />, { router: false });
    await userEvent.click(screen.getByTestId(`specimen-option-${theme}`));
    await expect
      .element(screen.getByTestId("specimen-root"))
      .toHaveAttribute("data-exodus-theme", theme);
    const rootStyle = getComputedStyle(document.documentElement);
    const shellStyle = getComputedStyle(screen.getByTestId("specimen-root").element());
    expect(rootStyle.getPropertyValue("--ex-diff-add").trim()).toBe(
      shellStyle.getPropertyValue("--ex-diff-add").trim(),
    );
    expect(rootStyle.getPropertyValue("--ex-diff-add")).not.toContain("oklch");
    expect(rootStyle.getPropertyValue("--ex-focus-ring").trim()).toBe(
      rootStyle.getPropertyValue("--ex-accent").trim(),
    );

    await openScene(screen, "empty-option-c");
    await expect.element(screen.getByTestId("specimen-first-meeting")).toBeVisible();
    await userEvent.click(screen.getByTestId("specimen-neighbor-hugo"));
    await expect
      .element(screen.getByRole("heading", { name: "下午好，我是 Hugo。" }))
      .toBeVisible();

    await openScene(screen, "companion-card");
    await expect.element(screen.getByRole("complementary", { name: "Mira" })).toBeVisible();
    await expect.element(screen.getByText("Claude Sonnet 4.5").first()).toBeVisible();

    await openScene(screen, "precision-workbench");
    await expect.element(screen.getByRole("tablist", { name: "资源区" })).toBeVisible();
    if (theme === "dark") {
      const changedFilesCard = screen.container.querySelector<HTMLElement>(
        '[data-changed-files-state="tree"]',
      )!;
      const channels =
        getComputedStyle(changedFilesCard).backgroundColor.match(/\d+/gu)?.map(Number) ?? [];
      expect(channels.length).toBeGreaterThanOrEqual(3);
      expect(Math.max(channels[0] ?? 255, channels[1] ?? 255, channels[2] ?? 255)).toBeLessThan(40);
    }
    await userEvent.click(screen.getByRole("tab", { name: "Git" }));
    await expect.element(screen.getByText("feat/annotation-merge").first()).toBeVisible();
    await userEvent.click(screen.getByRole("tab", { name: "sync-notes.md" }));
    await expect.element(screen.getByText("离线批注同步设计笔记")).toBeVisible();
    await expect.element(screen.getByText("Mira 正在润色这份文档…")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "源代码" }));
    await expect.element(screen.getByText("# 离线批注同步设计笔记")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "预览" }));

    await openScene(screen, "settings");
    await expect.element(screen.getByTestId("specimen-settings-page")).toBeVisible();
    await userEvent.click(screen.getByTestId("specimen-settings-nav-models"));
    await expect.element(screen.getByTestId("specimen-settings-model-list")).toBeVisible();

    await openScene(screen, "neighbor-bench");
    expect(screen.container.querySelectorAll('[data-testid^="specimen-bench-"]')).toHaveLength(12);
  });

  it("docks the companion card on the right even at 1280px desktop width", async () => {
    await page.viewport(1280, 800);
    await using screen = await render(<SpecimenPage />, { router: false });
    await openScene(screen, "companion-card");
    const dock = screen.getByRole("complementary", { name: "Mira" });
    await expect.element(dock).toBeVisible();
    const rect = dock.element().getBoundingClientRect();
    expect(rect.left).toBeGreaterThan(800);
    expect(1280 - rect.right).toBeLessThan(32);
  });

  it("degrades the workbench panel to a sheet in the 760px frame and speaks English", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(<SpecimenPage />, { router: false });
    await openScene(screen, "precision-workbench");
    await userEvent.click(screen.getByTestId("specimen-option-narrow"));
    await expect
      .element(screen.getByRole("region", { name: "资源区" }))
      .toHaveAttribute("data-presentation", "sheet");
    await userEvent.click(screen.getByTestId("specimen-option-en"));
    await expect
      .element(screen.getByTestId("specimen-option-study-chat"))
      .toHaveTextContent("Study chat");
    await expect.element(screen.getByRole("region", { name: "Resources" })).toBeVisible();
  });
});
