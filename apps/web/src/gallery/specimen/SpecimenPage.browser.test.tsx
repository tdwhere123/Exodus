import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render, type Screen } from "../../../test/render";
import { EXODUS_THEME_IDS } from "../../ui/theme";
import { SpecimenPage } from "./SpecimenPage";

async function openSpecimen(width = 1440, height = 900) {
  await page.viewport(width, height);
  return render(<SpecimenPage />, { router: false });
}

async function openScene(screen: Screen, scene: string) {
  await userEvent.click(screen.getByTestId(`specimen-option-${scene}`));
}

describe("Visual north star specimen", () => {
  it("opens the main conversation with desktop chrome, a floating composer and its branch rail", async () => {
    await using screen = await openSpecimen();
    await expect.element(screen.getByTestId("specimen-timeline")).toBeVisible();
    const studioBar = screen.container.querySelector<HTMLElement>('[data-sp~="studio"]')!;
    expect(studioBar.getBoundingClientRect().height).toBeLessThanOrEqual(36);
    const runningInbox = screen.getByRole("button", { name: "收件匣，2 项运行中" });
    await expect.element(runningInbox).toHaveAttribute("data-indicator", "running");
    const wordmark = screen.container.querySelector("[data-ex-wordmark] svg");
    expect(wordmark?.getAttribute("data-variant")).toBe("l2");
    expect(screen.container.querySelector('[data-testid="specimen-option-l2"]')).toBeNull();
    const cluster = screen.container.querySelector("[data-ex-shell-topbar-actions]")!;
    expect(Array.from(cluster.children, (action) => action.getAttribute("aria-label"))).toEqual([
      "收件匣，2 项运行中",
      "伴侣小卡",
      "打开工作台",
    ]);
    await userEvent.click(screen.getByTestId("space-switcher-trigger"));
    expect(screen.container.querySelectorAll('[data-testid^="space-option-"]')).toHaveLength(1);
    await userEvent.click(screen.getByTestId("space-create-new"));
    await expect.element(screen.getByTestId("space-switcher-trigger")).toHaveTextContent("空间 2");
    await expect.element(screen.getByTestId("specimen-composer")).toBeVisible();
    await expect.element(screen.getByRole("navigation", { name: "会话分支" })).toBeVisible();
    const toggle = screen.getByRole("button", { name: "收起导航" });
    await userEvent.click(toggle);
    await expect
      .element(screen.getByRole("button", { name: "展开导航" }))
      .toHaveAttribute("aria-expanded", "false");
    await userEvent.click(screen.getByRole("button", { name: "展开导航" }));
    const controls = screen.getByRole("button", { name: "最小化窗口" });
    expect(controls.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(
      runningInbox.element().getBoundingClientRect().right,
    );
    await userEvent.click(screen.getByRole("button", { name: "最大化窗口" }));
    await expect.element(screen.getByRole("button", { name: "还原窗口" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "待处理演示" }));
    const inbox = screen.getByRole("button", { name: "收件匣，2 项等你处理" });
    const neighborPositions = () =>
      [cluster.children[1]!, cluster.children[2]!, controls.element()].map(
        (button) => button.getBoundingClientRect().left,
      );
    const initialPositions = neighborPositions();
    await userEvent.hover(inbox);
    await expect
      .poll(
        () =>
          getComputedStyle(inbox.element().querySelector('[data-slot="inbox-anchor-label-track"]')!)
            .opacity,
      )
      .toBe("1");
    expect(neighborPositions()).toEqual(initialPositions);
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

  it("keeps fork conclusions, paused queues and reading histories with their neighbors", async () => {
    await using screen = await openSpecimen();
    const rail = screen.getByRole("navigation", { name: "通讯录" });
    const select = (name: RegExp) => userEvent.click(rail.getByRole("button", { name }).first());
    await expect.element(rail.getByText("邻居", { exact: true })).toBeVisible();
    await expect.element(rail.getByText("聊天室", { exact: true })).toBeVisible();
    await select(/^Ren/);
    await expect.element(screen.getByText("已停止 · 2 条排队已暂停")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "继续", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: /已自动压缩/ }));
    await userEvent.click(screen.getByRole("button", { name: "进入分支" }));
    await expect.element(screen.getByRole("button", { name: "返回主线" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "带回结论" }));
    expect(screen.container.querySelectorAll('[data-sp="msg"][data-role="user"]')).toHaveLength(4);
    await select(/^Xi/);
    await expect
      .element(screen.getByTestId("specimen-timeline").getByText("雨停以后，再读一遍这封信。"))
      .toBeVisible();
    expect(screen.container.querySelector('[data-slot="connected-right-panel"]')).toBeNull();
    await expect.element(screen.getByTestId("specimen-workbench-toggle")).not.toBeInTheDocument();
    await select(/^Ellis/);
    await expect.element(screen.getByTestId("specimen-workbench-toggle")).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: /正在核对两条书目/ })).toBeVisible();
    await select(/^架构评审室/);
    await userEvent.click(screen.getByRole("button", { name: "@Ren", exact: true }));
    await expect.element(screen.getByRole("button", { name: "移除收件人 Ren" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "停止 Ren" }));
    await userEvent.click(screen.getByRole("button", { name: "重新投递给 Xi" }));
    await expect.element(screen.getByRole("button", { name: "停止 Xi" })).toBeVisible();
    await expect.element(screen.getByText("正在核对…")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "聊天室伴侣小卡" }));
    await expect.element(screen.getByRole("complementary", { name: "架构评审室" })).toBeVisible();
  });

  it("opens the responsible Worker and keeps references in the originating composer", async () => {
    await using screen = await openSpecimen();
    await userEvent.click(screen.getByRole("button", { name: /已切入项目 Exodus/ }));
    await expect.element(screen.getByRole("button", { name: /跳到来源/ })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /查阅 3 个文件/ }));
    await userEvent.click(screen.getByRole("button", { name: "vp test contacts/order" }));
    expect(
      screen.container.querySelector('[data-slot="tool-trace-detail"] pre code')?.textContent,
    ).toBe("8 passed");
    const stack = screen.getByRole("button", { name: /2 位临时助手.*1 个等待批准 · 1 个进行中/ });
    await expect.element(stack).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(stack);
    await userEvent.click(screen.getByRole("button", { name: /打开工作副本.*docs\/notes/ }));
    await expect
      .element(screen.getByRole("button", { name: /独立副本 · 整理文档/ }).first())
      .toBeVisible();
    const timeline = screen.getByTestId("specimen-timeline").element();
    expect(timeline.scrollWidth).toBeLessThanOrEqual(timeline.clientWidth);
    await userEvent.click(screen.getByTestId("specimen-workbench-toggle"));
    await userEvent.click(screen.getByRole("button", { name: "查看助手：修复联系人排序" }));

    await expect.element(screen.getByText(/由 Mira 回答/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "停止", exact: true }));
    await expect
      .element(screen.getByRole("button", { name: "批准", exact: true }))
      .not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "重试", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "拒绝", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "重试", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "补充你的更正" }));
    await userEvent.fill(screen.getByRole("textbox", { name: "你的更正" }), "按原顺序展示");
    await userEvent.click(screen.getByRole("button", { name: "保存更正" }));
    await expect.element(screen.getByText("按原顺序展示")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "批准", exact: true }));
    await expect.element(screen.getByText("已批准", { exact: true })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "带入当前对话" }));
    await expect.element(screen.getByRole("button", { name: /移除引用 后台助手/ })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "查看 Diff" }));
    await userEvent.click(screen.getByRole("button", { name: "带入当前对话" }).first());
    await expect
      .element(screen.getByRole("button", { name: /移除引用 feat\/sort-fix/ }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("tab", { name: "Git", exact: true }));
    await userEvent.click(
      screen.getByRole("button", { name: /独立副本 · 修复联系人排序/ }).first(),
    );
    await userEvent.click(page.getByRole("menuitemradio", { name: /主工作区/ }));
    await expect.element(screen.getByRole("button", { name: "主工作区 · main" })).toBeVisible();
  });

  it("edits a Bot's project grant and skill and inspects its persona revisions", async () => {
    await using screen = await openSpecimen();
    await openScene(screen, "companion-card");
    await userEvent.click(screen.getByRole("button", { name: /^人格：/ }));
    await expect
      .element(page.getByRole("dialog").getByText("长期约定", { exact: true }))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "配置 Mira", exact: true }));
    const dialog = page.getByRole("dialog");
    await userEvent.click(dialog.getByRole("button", { name: "项目准入", exact: true }));
    const grant = dialog.getByRole("switch").first();
    await userEvent.click(grant);
    await expect.element(grant).toHaveAttribute("aria-checked", "false");
    await userEvent.click(dialog.getByRole("button", { name: "技能", exact: true }));
    const skill = dialog.getByRole("switch").first();
    await userEvent.click(skill);
    await expect.element(skill).toHaveAttribute("aria-checked", "false");
    await userEvent.click(dialog.getByRole("button", { name: "人格", exact: true }));
    await userEvent.click(dialog.getByText("版本记录").first());
    await userEvent.click(dialog.getByText("v1", { exact: true }).first());
    await expect.element(dialog.getByText("先弄清问题。", { exact: true })).toBeVisible();
  });

  it("creates a neighbor and room and keeps their histories independent", async () => {
    await using screen = await openSpecimen();
    await userEvent.click(screen.getByRole("button", { name: "创建 Bot" }));
    let dialog = page.getByRole("dialog");
    await userEvent.fill(dialog.getByRole("textbox").first(), "Jun");
    await userEvent.click(dialog.getByRole("button", { name: "创建 Bot", exact: true }));
    await expect.element(screen.getByTestId("specimen-conversation-name")).toHaveTextContent("Jun");
    await userEvent.fill(
      screen.getByTestId("specimen-composer").getByRole("textbox"),
      "周六去看展",
    );
    await userEvent.click(screen.getByRole("button", { name: "发送", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "创建聊天室", exact: true }));
    dialog = page.getByRole("dialog");
    await userEvent.fill(dialog.getByRole("textbox"), "周末读书会");
    await userEvent.click(dialog.getByRole("checkbox", { name: "Jun" }));
    await userEvent.click(dialog.getByRole("combobox", { name: "协调者" }));
    await userEvent.click(page.getByRole("option", { name: "Jun", exact: true }));
    await userEvent.click(dialog.getByRole("button", { name: "创建聊天室", exact: true }));
    await expect.element(screen.getByRole("heading", { name: "周末读书会" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "@Jun" })).toBeVisible();
    await expect
      .element(screen.getByTestId("specimen-timeline").getByText("周六去看展"))
      .not.toBeInTheDocument();
  });

  it("unlocks file edits and compares external changes before reloading", async () => {
    await using screen = await openSpecimen();
    await openScene(screen, "precision-workbench");
    await userEvent.click(screen.getByRole("tab", { name: "文件 · 2" }));
    await userEvent.click(screen.getByRole("tab", { name: /sync-notes\.md.*Mira 正在编辑/ }));
    expect(
      screen.container.querySelector(
        '[data-sp="doc-stage"][data-ai-editing] [data-slot="active-writer-veil"]',
      ),
    ).toBeTruthy();
    expect(screen.container.querySelector('[data-slot="file-writer-banner"]')).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "仍要编辑" }));
    expect(screen.container.querySelector('[data-slot="active-writer-veil"]')).toBeNull();
    const editor = screen.getByRole("textbox", { name: "docs/sync-notes.md" });
    await userEvent.fill(editor, "本地笔记");
    await userEvent.click(screen.getByRole("button", { name: "恢复只读" }));
    await expect.element(editor).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "更多文件操作" }));
    await userEvent.click(page.getByRole("menuitem", { name: "模拟外部修改" }));
    await userEvent.click(screen.getByRole("button", { name: "对比 Diff" }));
    expect(
      screen.container.querySelector('[data-sp="doc-tab"] [data-slot="diff-surface"]'),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    await expect.element(screen.getByText("外部修订：已复核时间戳。")).toBeVisible();
    await expect.element(screen.getByText("本地笔记", { exact: true })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "带入当前对话" }));
    const chip = screen.getByRole("button", { name: /移除引用.*docs\/sync-notes.md/ });
    await userEvent.click(chip);
    await expect.element(chip).not.toBeInTheDocument();
  });

  it("keeps Room recipients aligned with the composer and the card below its toggle", async () => {
    await using screen = await openSpecimen();
    await userEvent.click(
      screen
        .getByRole("navigation", { name: "通讯录" })
        .getByRole("button", { name: /^架构评审室/ })
        .first(),
    );
    const toggle = screen.getByRole("button", { name: "聊天室伴侣小卡", exact: true });
    const composer = screen.getByTestId("specimen-composer").element();
    const recipientBar = screen
      .getByRole("group", { name: "收件人", exact: true })
      .element().parentElement!;
    const initialLeft = composer.getBoundingClientRect().left;
    await userEvent.click(toggle);
    const card = screen.getByRole("complementary", { name: "架构评审室" });
    await expect.element(card).toBeVisible();
    expect(card.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
      toggle.element().getBoundingClientRect().bottom,
    );
    await expect.poll(() => composer.getBoundingClientRect().left).toBeLessThan(initialLeft);
    expect(recipientBar.getBoundingClientRect().width).toBeCloseTo(
      composer.getBoundingClientRect().width,
      0,
    );
    expect(recipientBar.getBoundingClientRect().left).toBeCloseTo(
      composer.getBoundingClientRect().left,
      0,
    );
    await userEvent.click(toggle);
    await userEvent.click(screen.getByTestId("specimen-option-narrow"));
    await userEvent.click(toggle);
    const popover = page.getByRole("dialog", { name: "架构评审室" });
    const shellTop = screen.container
      .querySelector("[data-ex-shell-topbar]")!
      .getBoundingClientRect().top;
    await expect.element(popover).toBeVisible();
    await expect
      .poll(() => popover.element().getBoundingClientRect().top - shellTop)
      .toBeGreaterThanOrEqual(82);
    await userEvent.click(popover.getByRole("button", { name: "配置聊天室" }));
    const config = page.getByRole("dialog", { name: "配置 架构评审室" });
    await userEvent.click(config.getByRole("combobox", { name: "协调者" }));
    await userEvent.click(page.getByRole("option", { name: "Ren", exact: true }));
    await expect.element(screen.getByText("协调者：Ren", { exact: true })).toBeVisible();
  });

  it.each(EXODUS_THEME_IDS)("renders every scene in the %s theme", async (theme) => {
    await using screen = await openSpecimen();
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
    await expect.element(screen.getByText("GPT-6.2 Astra").first()).toBeVisible();

    await openScene(screen, "precision-workbench");
    await expect.element(screen.getByRole("tablist", { name: "资源区" })).toBeVisible();
    expect(
      screen.container.querySelector('[data-slot="diff-surface"][data-navigation="rail"]'),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("tab", { name: "Git", exact: true }));
    await expect.element(screen.getByText("主工作区 · main").first()).toBeVisible();
    await userEvent.click(screen.getByRole("tab", { name: "图谱" }));
    const rows = screen.container.querySelectorAll<HTMLElement>('[data-slot="git-graph-row"]');
    expect(rows.length).toBeGreaterThanOrEqual(12);
    await userEvent.click(rows[2]!);
    await expect.element(screen.getByRole("complementary", { name: "提交详情" })).toBeVisible();

    await userEvent.click(screen.getByRole("tab", { name: "文件 · 2" }));
    await userEvent.click(screen.getByRole("tab", { name: /sync-notes\.md.*Mira 正在编辑/ }));
    await expect.element(screen.getByText("离线批注同步设计笔记")).toBeVisible();
    await expect.element(screen.getByText("Mira 正在编辑此文件")).toBeVisible();
    await userEvent.click(screen.getByRole("tab", { name: "源代码" }));
    await expect.element(screen.getByText("# 离线批注同步设计笔记")).toBeVisible();
    await userEvent.click(screen.getByRole("tab", { name: "预览", exact: true }));
    await openScene(screen, "settings");
    await expect.element(screen.getByTestId("specimen-workbench-toggle")).not.toBeInTheDocument();
    await expect.element(screen.getByRole("heading", { name: "关于我" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "模型与 Pi 运行时" }));
    await expect.element(screen.getByRole("heading", { name: "模型与 Pi 运行时" })).toBeVisible();

    await openScene(screen, "neighbor-bench");
    expect(screen.container.querySelectorAll('[data-testid^="specimen-bench-"]')).toHaveLength(12);
    const bench = screen.container.querySelector('[data-sp="wordmark-bench"]')!;
    const samples = bench.querySelectorAll('svg[data-variant="l2"]');
    expect(Array.from(samples, (sample) => sample.getAttribute("height"))).toEqual(["17", "36"]);
  });

  it("docks the companion card on the right even at 1280px desktop width", async () => {
    await using screen = await openSpecimen(1280, 800);
    await openScene(screen, "companion-card");
    const dock = screen.getByRole("complementary", { name: "Mira" });

    await expect.element(dock).toBeVisible();
    const rect = dock.element().getBoundingClientRect();
    expect(rect.left).toBeGreaterThan(800);
    expect(1280 - rect.right).toBeLessThan(32);
  });

  it("keeps automation drafts unsent and shares approvals and grants with Settings", async () => {
    await using screen = await openSpecimen();
    await openScene(screen, "companion-card");
    await userEvent.click(screen.getByRole("button", { name: "待处理演示" }));
    await userEvent.click(screen.getByRole("button", { name: /自动化 2 项/ }));
    await userEvent.click(screen.getByRole("button", { name: "新建", exact: true }));
    const editor = page.getByRole("dialog", { name: "新建自动化" });
    await expect.element(editor).toHaveAttribute("data-ex-glass", "dropdown");
    await expect
      .element(editor.getByRole("combobox", { name: "负责 Bot" }))
      .toHaveTextContent("Mira");
    await userEvent.fill(editor.getByRole("textbox", { name: "名称" }), "晨读");
    await userEvent.click(editor.getByRole("button", { name: "创建", exact: true }));
    await expect
      .element(screen.getByRole("complementary", { name: "Mira" }).getByText("晨读"))
      .toBeVisible();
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
    await using screen = await openSpecimen();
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
    await using screen = await openSpecimen();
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
    await userEvent.click(screen.getByRole("tab", { name: "中文", exact: true }));
    await userEvent.click(screen.getByRole("tab", { name: "自适应圆点" }));
    await userEvent.click(screen.getByRole("button", { name: "空间与视图" }));
    const terminal = screen.getByRole("switch", { name: "终端" });
    await userEvent.click(terminal);
    await expect.element(terminal).toHaveAttribute("aria-checked", "false");
    await openScene(screen, "study-chat");
    expect(screen.container.querySelector('[data-sp="effort-dots"]')).toBeTruthy();
    await userEvent.click(screen.getByTestId("shell-cluster-settings"));
    await expect.element(screen.getByText("Reading field journals.")).toBeVisible();
  });

  it.each(EXODUS_THEME_IDS)("opens the narrow inbox and workbench sheet in %s", async (theme) => {
    await using screen = await openSpecimen();
    await userEvent.click(screen.getByTestId("specimen-option-" + theme));
    await userEvent.click(screen.getByTestId("specimen-option-narrow"));
    const inbox = screen.getByRole("button", { name: "收件匣，2 项运行中" });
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
