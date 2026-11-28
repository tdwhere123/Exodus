import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render, type Screen } from "../../../test/render";
import { EXODUS_THEME_IDS } from "../../ui/theme";
import { SpecimenPage } from "./SpecimenPage";

async function openScene(screen: Screen, scene: string) {
  await userEvent.click(screen.getByTestId(`specimen-option-${scene}`));
}

describe("Visual north star specimen", () => {
  it("opens on a quiet study chat with a running inbox, floating composer, paused queue and branch rail", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(<SpecimenPage />, { router: false });
    await expect.element(screen.getByTestId("specimen-timeline")).toBeVisible();
    const studioBar = screen.container.querySelector<HTMLElement>('[data-sp~="studio"]')!;
    expect(studioBar.getBoundingClientRect().height).toBeLessThanOrEqual(36);
    const runningInbox = screen.getByRole("button", { name: "收件匣，1 项运行中" });
    await expect.element(runningInbox).toHaveAttribute("data-indicator", "running");
    for (const variant of ["a2", "a3", "a1"]) {
      await userEvent.click(screen.getByTestId("specimen-option-" + variant));
      expect(
        screen.container.querySelector("[data-ex-wordmark] svg")?.getAttribute("data-variant"),
      ).toBe(variant);
    }
    await userEvent.click(screen.getByTestId("space-switcher-trigger"));
    expect(screen.container.querySelectorAll('[data-testid^="space-option-"]')).toHaveLength(1);
    await userEvent.click(screen.getByTestId("space-create-new"));
    await expect.element(screen.getByTestId("space-switcher-trigger")).toHaveTextContent("空间 2");
    await expect.element(screen.getByTestId("specimen-composer")).toBeVisible();
    await expect.element(screen.getByText("已停止 · 3 条排队已暂停")).toBeVisible();
    await expect.element(screen.getByRole("navigation", { name: "会话分支" })).toBeVisible();
    expect(screen.container.querySelector('[data-turn-id="worker-sync-notes"]')).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "继续" }));
    await expect.element(screen.getByText("已停止 · 3 条排队已暂停")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "待处理演示" }));
    const inbox = screen.getByRole("button", { name: "收件匣，2 项等你处理" });
    await userEvent.hover(inbox);
    await expect
      .poll(
        () =>
          getComputedStyle(inbox.element().querySelector('[data-slot="inbox-anchor-label-track"]')!)
            .opacity,
      )
      .toBe("1");
    await userEvent.click(inbox);

    await expect.element(screen.getByRole("tab", { name: /等你处理.*2/ })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "返回 Mira" }));
    await expect.element(screen.getByRole("complementary", { name: "Mira" })).toBeVisible();
    await userEvent.click(screen.getByTestId("specimen-conversation-name"));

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
    expect(
      screen.container.querySelector('[data-slot="diff-surface"][data-navigation="rail"]'),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("tab", { name: "Git", exact: true }));
    await expect.element(screen.getByText("feat/annotation-merge").first()).toBeVisible();
    await userEvent.click(screen.getByRole("tab", { name: "图谱" }));
    const rows = screen.container.querySelectorAll<HTMLElement>('[data-slot="git-graph-row"]');
    expect(rows.length).toBeGreaterThanOrEqual(12);
    await userEvent.click(rows[2]!);
    await expect.element(screen.getByRole("complementary", { name: "提交详情" })).toBeVisible();

    await userEvent.click(screen.getByRole("tab", { name: "文件 · 2" }));
    await userEvent.click(screen.getByRole("tab", { name: "sync-notes.md" }));
    await expect.element(screen.getByText("离线批注同步设计笔记")).toBeVisible();
    await expect.element(screen.getByText("Mira 正在润色这份文档…")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "源代码" }));
    await expect.element(screen.getByText("# 离线批注同步设计笔记")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "预览", exact: true }));
    await openScene(screen, "settings");
    await expect.element(screen.getByRole("heading", { name: "关于我" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "模型与 Pi 运行时" }));
    await expect.element(screen.getByRole("heading", { name: "模型与 Pi 运行时" })).toBeVisible();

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

  it("keeps automation drafts unsent and shares approvals and grants with Settings", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(<SpecimenPage />, { router: false });
    await openScene(screen, "companion-card");
    await userEvent.click(screen.getByRole("button", { name: "待处理演示" }));
    await userEvent.click(screen.getByRole("button", { name: /自动化 2 项/ }));
    const toggle = screen.getByRole("switch").first();
    await userEvent.click(toggle);
    await expect.element(toggle).toHaveAttribute("aria-checked", "false");
    await userEvent.click(screen.getByRole("button", { name: "查看「整理新批注」" }));
    await expect
      .element(screen.getByRole("tab", { name: /等你处理.*2/ }))
      .toHaveAttribute("aria-selected", "true");
    await userEvent.click(screen.getByRole("button", { name: "批准", exact: true }));
    await expect
      .element(screen.getByRole("button", { name: "收件匣，1 项等你处理" }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "返回 Mira" }));
    await expect
      .poll(() =>
        Array.from(screen.container.querySelectorAll('[data-slot="right-dock-slot"]'), (el) =>
          el.getAttribute("data-active-slot"),
        ),
      )
      .toEqual(["companion"]);
    const automationGroup = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="bot-automations-trigger"]',
    )!;
    if (automationGroup.getAttribute("aria-expanded") !== "true")
      await userEvent.click(automationGroup);
    const timeline = screen.getByTestId("specimen-timeline").element();
    const turns = timeline.querySelectorAll("[data-message-id]").length;
    await userEvent.click(screen.getByRole("button", { name: "请 Mira 帮我设置" }));
    await expect
      .element(screen.getByTestId("specimen-composer").getByRole("textbox"))
      .toHaveValue("请帮我为 Mira 设置自动化：");
    expect(timeline.querySelectorAll("[data-message-id]")).toHaveLength(turns);
    await userEvent.click(screen.getByTestId("shell-cluster-settings"));
    await userEvent.click(screen.getByRole("button", { name: "项目与权限" }));
    await userEvent.click(screen.getByRole("button", { name: /撤销|撤回/ }).first());
    await openScene(screen, "companion-card");
    expect(
      screen.container
        .querySelector('[data-slot="companion-project-row"]')
        ?.getAttribute("data-bound"),
    ).toBe("false");
  });

  it("persists a dragged split in its Space and commits staged files into graph history", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(<SpecimenPage />, { router: false });
    await openScene(screen, "precision-workbench");
    const git = screen.getByRole("tab", { name: "Git", exact: true });
    await userEvent.click(git);
    const msg = screen.getByRole("textbox", { name: "提交说明" });
    await userEvent.fill(msg, "Keep both annotations");
    await userEvent.click(screen.getByRole("button", { name: "提交", exact: true }));
    await userEvent.click(screen.getByRole("tab", { name: "图谱" }));
    await expect.element(screen.getByText("Keep both annotations").first()).toBeVisible();
    const panel = screen.getByRole("region", { name: "资源区" });
    const rect = panel.element().getBoundingClientRect();
    await userEvent.dragAndDrop(git, panel, {
      targetPosition: { x: Math.floor(rect.width) - 10, y: Math.floor(rect.height / 2) },
      force: true,
    });
    await expect
      .poll(
        () =>
          screen.container.querySelectorAll(
            '[data-presentation="docked"][data-slot="connected-right-panel"]',
          ).length,
      )
      .toBe(2);
    await userEvent.click(screen.getByTestId("space-switcher-trigger"));
    await userEvent.click(screen.getByTestId("space-create-new"));
    await expect.element(screen.getByTestId("space-switcher-trigger")).toHaveTextContent("空间 2");
    expect(screen.container.querySelectorAll('[data-slot="connected-right-panel"]')).toHaveLength(
      0,
    );
    await userEvent.click(screen.getByTestId("space-switcher-trigger"));
    await userEvent.click(screen.getByTestId("space-option-default"));
    expect(screen.container.querySelectorAll('[data-slot="connected-right-panel"]')).toHaveLength(
      2,
    );
  });

  it("saves the profile, switches the demo account, and shares theme selection with Studio", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(<SpecimenPage />, { router: false });
    await userEvent.click(screen.getByTestId("specimen-option-en"));
    await openScene(screen, "settings");
    await userEvent.click(screen.getByRole("button", { name: "Edit", exact: true }));
    await userEvent.fill(screen.getByRole("textbox", { name: "Bio" }), "Reading field journals.");
    await expect.element(screen.getByText("Saved", { exact: true })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await userEvent.click(screen.getByRole("button", { name: "Sign in with Google" }));
    await expect.element(screen.getByText("Signed in with Google")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Appearance", exact: true }));
    await userEvent.click(screen.getByRole("radio", { name: "Ocean" }));
    await expect
      .element(screen.getByTestId("specimen-option-ocean"))
      .toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByTestId("specimen-option-dark"));
    await expect.element(screen.getByRole("radio", { name: "Dark" })).toBeChecked();
    await openScene(screen, "study-chat");
    await userEvent.click(screen.getByTestId("shell-cluster-settings"));
    await expect.element(screen.getByText("Reading field journals.")).toBeVisible();
  });

  it.each(EXODUS_THEME_IDS)("opens the narrow inbox and workbench sheet in %s", async (theme) => {
    await page.viewport(1440, 900);
    await using screen = await render(<SpecimenPage />, { router: false });
    await userEvent.click(screen.getByTestId("specimen-option-" + theme));
    await userEvent.click(screen.getByTestId("specimen-option-narrow"));
    const inbox = screen.getByRole("button", { name: "收件匣，1 项运行中" });
    await userEvent.click(inbox);
    await expect.element(page.getByRole("dialog", { name: "收件匣", exact: true })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "关闭收件匣" }));
    await expect.element(inbox).toHaveAttribute("aria-expanded", "false");
    await openScene(screen, "precision-workbench");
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
