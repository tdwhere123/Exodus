import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render, type Screen } from "../../render";
import { EXODUS_THEME_IDS } from "~/ui/theme";
import { SpecimenPage } from "~/gallery/specimen/SpecimenPage";

type Target = Parameters<typeof expect.element>[0];

async function openSpecimen(width = 1440, height = 900) {
  await page.viewport(width, height);
  return render(<SpecimenPage />, { router: false });
}

const openScene = (s: Screen, scene: string) =>
  userEvent.click(s.getByTestId(`specimen-option-${scene}`));
const clickBtn = (s: Screen, name: string | RegExp, exact = false) =>
  userEvent.click(s.getByRole("button", { name, exact }));
const clickTab = (s: Screen, name: string | RegExp, exact = false) =>
  userEvent.click(s.getByRole("tab", { name, exact }));
const clickId = (s: Screen, id: string) => userEvent.click(s.getByTestId(id));
const expectVisible = (target: Target) => expect.element(target).toBeVisible();
const expectAbsent = (target: Target) => expect.element(target).not.toBeInTheDocument();
const expectAttr = (target: Target, attr: string, value: string) =>
  expect.element(target).toHaveAttribute(attr, value);
const expectText = (target: Target, text: string) => expect.element(target).toHaveTextContent(text);
const q = (s: Screen, sel: string) => s.container.querySelector<HTMLElement>(sel);
const qa = (s: Screen, sel: string) => s.container.querySelectorAll<HTMLElement>(sel);
const rectOf = (el: { element(): Element }) => el.element().getBoundingClientRect();

describe("Visual north star specimen", () => {
  it("opens the main conversation with desktop chrome, a floating composer and its branch rail", async () => {
    await using screen = await openSpecimen();
    await expectVisible(screen.getByTestId("specimen-timeline"));
    expect(q(screen, '[data-sp~="studio"]')!.getBoundingClientRect().height).toBeLessThanOrEqual(
      36,
    );
    const runningInbox = screen.getByRole("button", { name: "收件匣，2 项运行中" });
    await expectAttr(runningInbox, "data-indicator", "running");
    expect(q(screen, "[data-ex-wordmark] svg")?.getAttribute("data-variant")).toBe("l2");
    expect(q(screen, '[data-testid="specimen-option-l2"]')).toBeNull();
    const cluster = q(screen, "[data-ex-shell-topbar-actions]")!;
    expect(Array.from(cluster.children, (a) => a.getAttribute("aria-label"))).toEqual([
      "收件匣，2 项运行中",
      "伴侣小卡",
      "打开工作台",
    ]);
    await clickId(screen, "space-switcher-trigger");
    expect(document.querySelectorAll('[data-testid^="space-option-"]')).toHaveLength(1);
    await userEvent.click(page.getByTestId("space-create-new"));
    await expectText(screen.getByTestId("space-switcher-trigger"), "空间 2");
    await expectVisible(screen.getByTestId("specimen-composer"));
    await expectVisible(screen.getByRole("navigation", { name: "会话分支" }));
    await clickBtn(screen, "收起导航");
    await expectAttr(screen.getByRole("button", { name: "展开导航" }), "aria-expanded", "false");
    await clickBtn(screen, "展开导航");
    const controls = screen.getByRole("button", { name: "最小化窗口" });
    expect(rectOf(controls).left).toBeGreaterThanOrEqual(rectOf(runningInbox).right);
    await clickBtn(screen, "最大化窗口");
    await expectVisible(screen.getByRole("button", { name: "还原窗口" }));
    await clickBtn(screen, "待处理演示");
    const inbox = screen.getByRole("button", { name: "收件匣，2 项等你处理" });
    const neighborLefts = () =>
      [cluster.children[1]!, cluster.children[2]!, controls.element()].map(
        (el) => el.getBoundingClientRect().left,
      );
    const initialLefts = neighborLefts();
    await userEvent.hover(inbox);
    await expect
      .poll(
        () =>
          getComputedStyle(inbox.element().querySelector('[data-slot="inbox-anchor-label-track"]')!)
            .opacity,
      )
      .toBe("1");
    expect(neighborLefts()).toEqual(initialLefts);
    await userEvent.click(inbox);
    await expectVisible(screen.getByRole("tab", { name: /等你处理.*2/ }));
    await clickBtn(screen, "返回 Mira");
    await expectVisible(screen.getByRole("complementary", { name: "Mira" }));
    await clickId(screen, "specimen-conversation-name");
    const modelTrigger = screen.getByRole("button", { name: "选择模型与推理强度" });
    await userEvent.click(modelTrigger);
    const slider = page.getByRole("slider", { name: "推理强度" });
    await expectVisible(slider);
    expect(document.querySelector('[data-slot="composer-model-popover"]')).toBeTruthy();
    // Model default clears the override; the remaining stops are the model's choices.
    const stops = async (labels: string[]) => {
      await expectAttr(slider, "aria-valuemax", String(labels.length));
      await expect
        .poll(() =>
          Array.from(
            document.querySelectorAll('[data-slot="effort-slider-stop"]'),
            (el) => el.textContent,
          ),
        )
        .toEqual(["模型默认值", ...labels]);
    };
    const selectEffort = (name: string) =>
      userEvent.click(page.getByRole("menuitemradio", { name, exact: true }));
    await stops(["关闭", "低", "中", "高", "极高"]);
    await expectAttr(slider, "aria-valuenow", "3");
    await expectAttr(slider, "aria-valuetext", "中");
    await selectEffort("关闭");
    await expectAttr(slider, "aria-valuenow", "1");
    await expectAttr(slider, "aria-valuetext", "关闭");
    await selectEffort("高");
    await expectAttr(slider, "aria-valuenow", "4");
    await expectAttr(slider, "aria-valuetext", "高");
    (slider.element() as HTMLElement).focus();
    await userEvent.keyboard("{ArrowRight}");
    await expectAttr(slider, "aria-valuenow", "5");
    await expectAttr(slider, "aria-valuetext", "极高");
    await userEvent.click(page.getByRole("menuitemradio", { name: /Claude Opus 5\.5/ }));
    await stops(["低", "中", "高", "极高"]);
    await expectAttr(slider, "aria-valuenow", "0");
    await expectAttr(slider, "aria-valuetext", "模型默认值");
    await selectEffort("高");
    await expectText(modelTrigger, "Claude Opus 5.5 · 高");
    await selectEffort("模型默认值");
    await expect.element(modelTrigger).not.toHaveTextContent("· 高");
    await userEvent.click(page.getByRole("menuitemradio", { name: /Gemini 4 Neon/ }));
    await stops(["低", "中", "高"]);
    await expectAttr(slider, "aria-valuenow", "0");
    await selectEffort("高");
    await userEvent.click(page.getByRole("menuitemradio", { name: /Gemini 4 Hydrogen/ }));
    await stops(["标准", "深度"]);
    await expectAttr(slider, "aria-valuenow", "0");
    await selectEffort("深度");
    await expectAttr(slider, "aria-valuetext", "深度");
    // Drag from the high stop to the middle, model-specific Standard stop.
    const sliderEl = slider.element() as HTMLElement;
    const sliderRect = sliderEl.getBoundingClientRect();
    sliderEl.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        pointerId: 1,
        clientX: sliderRect.right - 14,
        clientY: sliderRect.top + sliderRect.height / 2,
      }),
    );
    sliderEl.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        pointerId: 1,
        clientX: sliderRect.left + sliderRect.width / 2,
        clientY: sliderRect.top + sliderRect.height / 2,
      }),
    );
    await expectAttr(slider, "aria-valuenow", "1");
    await expectAttr(slider, "aria-valuetext", "标准");
    sliderEl.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        button: 0,
        pointerId: 1,
        clientX: sliderRect.left + sliderRect.width / 2,
        clientY: sliderRect.top + sliderRect.height / 2,
      }),
    );
    await expectText(modelTrigger, "Gemini 4 Hydrogen · 标准");
    // Restore Claude Opus 5.5 · 高
    await userEvent.click(page.getByRole("menuitemradio", { name: /Claude Opus 5\.5/ }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "高", exact: true }));
    await expectText(modelTrigger, "Claude Opus 5.5 · 高");
  });

  it("filters contacts with ExpandableSearch and manages Room members and coordinators", async () => {
    await using screen = await openSpecimen();
    const rail = screen.getByRole("navigation", { name: "通讯录" });
    const select = (name: RegExp) => userEvent.click(rail.getByRole("button", { name }).first());
    expect(q(screen, '[data-relation="contact-inspect"]')).toBeNull();
    await expectVisible(rail.getByText("邻居", { exact: true }));
    await expectVisible(rail.getByText("聊天室", { exact: true }));

    await userEvent.click(rail.getByRole("button", { name: "搜索邻伴、聊天室和聊天内容" }));
    await userEvent.fill(rail.getByRole("searchbox", { name: "搜索邻伴、聊天室和聊天内容" }), "Xi");
    await expectVisible(rail.getByRole("button", { name: /^Xi/ }));
    await expectAbsent(rail.getByRole("button", { name: /^Mira/ }));
    await userEvent.click(rail.getByRole("button", { name: "清除搜索" }));
    await userEvent.keyboard("{Escape}");

    await select(/^Ren/);
    await expectVisible(screen.getByText("已停止 · 2 条排队已暂停"));
    await clickBtn(screen, "继续", true);
    await clickBtn(screen, /已自动压缩/);
    await clickBtn(screen, "进入分支");
    await expectVisible(screen.getByTestId("fork-composer-banner"));
    expect(q(screen, '[data-slot="fork-header"] [data-slot="fork-actions"]')).toBeNull();
    await expectVisible(screen.getByText("来自 Ren 的分支"));
    await expectVisible(screen.getByRole("button", { name: "返回主线" }));
    await clickBtn(screen, "带回结论");
    expect(qa(screen, '[data-sp="msg"][data-role="user"]')).toHaveLength(4);
    await select(/^Xi/);
    await expectVisible(
      screen.getByTestId("specimen-timeline").getByText("雨停以后，再读一遍这封信。"),
    );
    expect(q(screen, '[data-slot="connected-right-panel"]')).toBeNull();
    await expectAbsent(screen.getByTestId("specimen-workbench-toggle"));
    await select(/^Ellis/);
    await expectAbsent(screen.getByTestId("specimen-workbench-toggle"));
    await expectVisible(screen.getByRole("button", { name: /正在核对两条书目/ }));

    await select(/^架构评审室/);
    await clickBtn(screen, "聊天室伴侣小卡");
    await expectVisible(screen.getByRole("complementary", { name: "架构评审室" }));
    await clickBtn(screen, "添加成员");
    await userEvent.click(page.getByRole("menuitem", { name: "Ellis" }));
    await expectVisible(screen.getByText("4 位成员").first());
    await clickBtn(screen, "Ren 的成员操作");
    await userEvent.click(page.getByRole("menuitem", { name: "设为协调者" }));
    await expectVisible(screen.getByRole("group", { name: "协调者：Ren" }));
    await clickBtn(screen, "聊天室伴侣小卡");

    await clickBtn(screen, "@Ren", true);
    await expectVisible(screen.getByRole("button", { name: "移除收件人 Ren" }));
    const deliveryTrigger = q(screen, '[data-slot="room-delivery-trigger"]')!;
    expect(deliveryTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(deliveryTrigger.textContent).toContain("4 位成员");
    expect(deliveryTrigger.textContent).toContain("1 个核对中");
    await userEvent.click(deliveryTrigger);
    await clickBtn(screen, "停止 Ren");
    await clickBtn(screen, "重新投递给 Xi");
    await expectVisible(screen.getByRole("button", { name: "停止 Xi" }));
    await expectVisible(
      screen.getByRole("listitem").filter({ hasText: "Ellis" }).getByText("正在核实状态…"),
    );
  });

  it("opens the responsible Worker and keeps references in the originating composer", async () => {
    await using screen = await openSpecimen();
    await clickBtn(screen, /已切入项目 Exodus/);
    await expectVisible(screen.getByRole("button", { name: /跳到来源/ }));
    await clickBtn(screen, /查阅 3 个文件/);
    await clickBtn(screen, /运行 vp test contacts\/order/);
    expect(q(screen, '[data-slot="tool-trace-detail"] pre code')?.textContent).toContain(
      "8 passed",
    );
    const stack = screen.getByRole("button", { name: /2 位临时助手.*1 个等待批准 · 1 个进行中/ });
    await expectAttr(stack, "aria-expanded", "false");
    expect(
      Array.from(stack.element().querySelectorAll('[data-slot="provider-mark"]'), (el) =>
        el.getAttribute("data-provider-mark"),
      ),
    ).toEqual(["anthropic", "openai"]);
    await userEvent.click(stack);
    await clickBtn(screen, /打开工作副本.*docs\/notes/);
    await expectVisible(screen.getByRole("button", { name: /独立副本 · 整理文档/ }).first());
    const timeline = screen.getByTestId("specimen-timeline").element();
    expect(timeline.scrollWidth).toBeLessThanOrEqual(timeline.clientWidth);
    await clickId(screen, "specimen-workbench-toggle");
    await clickBtn(screen, "查看助手：修复联系人排序");

    await expectVisible(screen.getByText(/由 Mira 回答/));
    expect(q(screen, '[data-slot="worker-readonly-bar"]')).toBeTruthy();
    await expectVisible(screen.getByText("后台助手只读视图"));
    await expectVisible(screen.getByRole("button", { name: /查阅 2 个文件/ }));
    await clickBtn(screen, "停止", true);
    await expectAbsent(screen.getByRole("button", { name: "批准", exact: true }));
    await clickBtn(screen, "重试", true);
    await clickBtn(screen, "拒绝", true);
    await clickBtn(screen, "重试", true);
    await clickBtn(screen, "补充你的更正");
    await userEvent.fill(
      screen.getByRole("textbox", { name: /同名联系人要按最近聊天时间重排吗/ }),
      "按原顺序展示",
    );
    await clickBtn(screen, "发送回答");
    await expect
      .poll(() => q(screen, '[data-slot="worker-user-note-body"]')?.textContent)
      .toBe("按原顺序展示");
    await clickBtn(screen, "批准", true);
    await expectVisible(screen.getByText("已批准", { exact: true }));
    await expectVisible(screen.getByText("同名联系人现在保持原有顺序，置顶联系人始终排在最前。"));
    await clickBtn(screen, "带入当前对话");
    await expectVisible(screen.getByRole("button", { name: /移除引用 后台助手/ }));
    await clickBtn(screen, "查看 Diff");
    await userEvent.click(screen.getByRole("button", { name: "带入当前对话" }).first());
    await expectVisible(screen.getByRole("button", { name: /移除引用 feat\/sort-fix/ }));
    await clickTab(screen, "Git", true);
    await userEvent.click(
      screen.getByRole("button", { name: /独立副本 · 修复联系人排序/ }).first(),
    );
    await userEvent.click(page.getByRole("menuitemradio", { name: /主工作区/ }));
    await expectVisible(screen.getByRole("button", { name: "主工作区 · main" }));
  });

  it("edits a Bot's project grant and skill and inspects its persona revisions", async () => {
    await using screen = await openSpecimen();
    await openScene(screen, "companion-card");
    await clickBtn(screen, /^人格：/);
    await expectVisible(page.getByRole("dialog").getByText("长期约定", { exact: true }));
    await userEvent.keyboard("{Escape}");
    await clickBtn(screen, "配置 Mira", true);
    const dialog = page.getByRole("dialog");
    await userEvent.click(dialog.getByRole("button", { name: "项目准入", exact: true }));
    const grant = dialog.getByRole("switch").first();
    await userEvent.click(grant);
    await expectAttr(grant, "aria-checked", "false");
    await userEvent.click(dialog.getByRole("button", { name: "技能", exact: true }));
    const skill = dialog.getByRole("switch").first();
    await userEvent.click(skill);
    await expectAttr(skill, "aria-checked", "false");
    await userEvent.click(dialog.getByRole("button", { name: "人格", exact: true }));
    await userEvent.click(dialog.getByText("版本记录").first());
    await userEvent.click(dialog.getByText("v1", { exact: true }).first());
    await expectVisible(dialog.getByText("先弄清问题。", { exact: true }));
  });

  it("creates a neighbor and room and keeps their histories independent", async () => {
    await using screen = await openSpecimen();
    await clickBtn(screen, "创建 Bot");
    let dialog = page.getByRole("dialog");
    await userEvent.fill(dialog.getByRole("textbox").first(), "Jun");
    await userEvent.click(dialog.getByRole("button", { name: "创建 Bot", exact: true }));
    await expectText(screen.getByTestId("specimen-conversation-name"), "Jun");
    await userEvent.fill(
      screen.getByTestId("specimen-composer").getByRole("textbox"),
      "周六去看展",
    );
    await clickBtn(screen, "发送", true);
    await clickBtn(screen, "创建聊天室", true);
    dialog = page.getByRole("dialog");
    await userEvent.fill(dialog.getByRole("textbox"), "周末读书会");
    await userEvent.click(dialog.getByRole("checkbox", { name: "Jun" }));
    await userEvent.click(dialog.getByRole("combobox", { name: "协调者" }));
    await userEvent.click(page.getByRole("option", { name: "Jun", exact: true }));
    await userEvent.click(dialog.getByRole("button", { name: "创建聊天室", exact: true }));
    await expectVisible(screen.getByRole("heading", { name: "周末读书会" }));
    await expectVisible(screen.getByRole("button", { name: "@Jun" }));
    await expectAbsent(screen.getByTestId("specimen-timeline").getByText("周六去看展"));
  });

  it("unlocks file edits, opens unclipped add-view menu, and compares external changes", async () => {
    await using screen = await openSpecimen();
    await openScene(screen, "precision-workbench");
    await clickId(screen, "connected-tab-add");
    const addTerminal = page.getByRole("menuitem", { name: "终端" });
    await expectVisible(addTerminal);
    expect(rectOf(addTerminal).right).toBeLessThanOrEqual(1440);
    expect(rectOf(addTerminal).bottom).toBeLessThanOrEqual(900);
    await userEvent.keyboard("{Escape}");

    await clickTab(screen, "文件 · 2");
    const fileTree = screen.getByRole("tree", { name: "文件" });
    await expectVisible(fileTree);
    await userEvent.click(
      fileTree.getByRole("treeitem", {
        name: "mergeAnnotations.ts",
        exact: true,
      }),
    );
    expect(q(screen, '[data-slot="document-breadcrumb"]')?.textContent).toContain(
      "mergeAnnotations.ts",
    );
    await expect
      .poll(() => q(screen, "diffs-container")?.shadowRoot?.textContent ?? "")
      .toContain("mergeAnnotations");
    await userEvent.click(
      fileTree.getByRole("treeitem", {
        name: "order.ts",
        exact: true,
      }),
    );
    expect(q(screen, '[data-slot="document-breadcrumb"]')?.textContent).toContain("order.ts");
    await expect
      .poll(() => q(screen, "diffs-container")?.shadowRoot?.textContent ?? "")
      .toContain("orderContacts");
    await clickTab(screen, /sync-notes\.md.*Mira 正在编辑/);
    expect(q(screen, '[data-slot="document-breadcrumb"]')?.textContent).toContain("sync-notes.md");
    await userEvent.click(
      screen.getByRole("group", { name: "视图模式" }).getByRole("button", {
        name: "编辑",
        exact: true,
      }),
    );
    await expect
      .poll(() =>
        Boolean(
          q(
            screen,
            '[data-slot="writer-stage"][data-ai-editing="true"] [data-slot="active-writer-veil"]',
          ),
        ),
      )
      .toBe(true);
    expect(q(screen, '[data-slot="file-writer-banner"]')).toBeNull();
    await clickBtn(screen, "仍要编辑");
    expect(q(screen, '[data-slot="active-writer-veil"]')).toBeNull();
    const editor = screen.getByRole("textbox", { name: "文件内容" });
    const save = screen.getByRole("button", { name: "保存", exact: true });
    const draft = () =>
      q(screen, '[data-slot="project-file-editor-source"]')?.getAttribute("data-draft");
    await expect.element(editor).not.toHaveAttribute("aria-readonly");
    await expect.element(editor).toHaveAttribute("contenteditable", "true");
    const originalContents = draft();
    expect(originalContents).toContain("离线批注同步设计笔记");
    // Let CodeMirror own select-all before typing. fill() selects only the DOM;
    // an editor reconfiguration can restore its old selection before text input.
    await userEvent.click(editor);
    await userEvent.keyboard("{Control>}a{/Control}");
    await expect
      .poll(() => {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount !== 1) return null;
        const range = selection.getRangeAt(0);
        const content = editor.element();
        return content.contains(range.startContainer) && content.contains(range.endContainer)
          ? range.cloneContents().textContent
          : null;
      })
      .toBe(editor.element().textContent);
    // Delete the selected document through CodeMirror before typing into an empty editor.
    // Replacing the multiline DOM selection with insertText can leave a block break.
    await userEvent.keyboard("{Backspace}");
    await expect.poll(draft).toBe("");
    await userEvent.keyboard("本地笔记");
    await expect.poll(draft).toBe("本地笔记");
    await expect.element(editor).toHaveTextContent("本地笔记");
    await expect.element(save).toBeEnabled();
    await clickBtn(screen, "恢复只读");
    await expect.element(editor).toHaveAttribute("aria-readonly", "true");
    await expect.element(save).toBeDisabled();
    await expect.poll(draft).toBe("本地笔记");
    await clickBtn(screen, "仍要编辑");
    await expect.element(editor).not.toHaveAttribute("aria-readonly");
    await expect.element(save).toBeEnabled();
    await clickBtn(screen, "更多文件操作");
    await userEvent.click(page.getByRole("menuitem", { name: "模拟外部修改" }));
    await expect.poll(draft).toBe("本地笔记");
    await expect.element(editor).toHaveTextContent("本地笔记");
    await expect.element(save).toBeEnabled();
    await userEvent.click(save);
    const compare = screen.getByRole("button", { name: "对比 Diff" });
    await expectVisible(compare);
    await expect.element(save).toBeDisabled();
    await expect.poll(draft).toBe("本地笔记");
    await userEvent.click(compare);
    expect(q(screen, '[data-slot="project-file-editor"] [data-slot="diff-surface"]')).toBeTruthy();
    await clickBtn(screen, "重新加载");
    await expect.poll(draft).toBe(`${originalContents}\n\n外部修订：已复核时间戳。`);
    await expect.poll(() => editor.element().textContent).toContain("外部修订：已复核时间戳。");
    expect(editor.element().textContent).not.toContain("本地笔记");
    await userEvent.click(screen.getByRole("button", { name: "带入当前对话" }).first());
    const chip = screen.getByRole("button", { name: /移除引用.*docs\/sync-notes.md/ });
    await userEvent.click(chip);
    await expectAbsent(chip);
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
    const composer = q(screen, '[data-slot="composer-surface"]')!;
    const recipientBar = screen
      .getByRole("group", { name: "收件人", exact: true })
      .element().parentElement!;
    const initialLeft = composer.getBoundingClientRect().left;
    await userEvent.click(toggle);
    const card = screen.getByRole("complementary", { name: "架构评审室" });
    await expectVisible(card);
    expect(rectOf(card).top).toBeGreaterThanOrEqual(rectOf(toggle).bottom);
    await expect.poll(() => composer.getBoundingClientRect().left).toBeLessThan(initialLeft);
    const barRect = recipientBar.getBoundingClientRect();
    const compRect = composer.getBoundingClientRect();
    expect(barRect.width).toBeCloseTo(compRect.width, 0);
    expect(barRect.left).toBeCloseTo(compRect.left, 0);
    await userEvent.click(toggle);
    await clickId(screen, "specimen-option-narrow");
    await userEvent.click(toggle);
    const popover = page.getByRole("dialog", { name: "架构评审室" });
    const shellTop = q(screen, "[data-ex-shell-topbar]")!.getBoundingClientRect().top;
    await expectVisible(popover);
    await expect.poll(() => rectOf(popover).top - shellTop).toBeGreaterThanOrEqual(82);
    await userEvent.click(popover.getByRole("button", { name: "配置聊天室" }));
    const config = page.getByRole("dialog", { name: "配置 架构评审室" });
    await userEvent.click(config.getByRole("combobox", { name: "协调者" }));
    await userEvent.click(page.getByRole("option", { name: "Ren", exact: true }));
    await userEvent.keyboard("{Escape}");
    await expectVisible(screen.getByRole("group", { name: "协调者：Ren" }));
  });

  it.each(EXODUS_THEME_IDS)("renders every scene in the %s theme", async (theme) => {
    const hostTheme = document.documentElement.dataset.exodusTheme;
    await using screen = await openSpecimen();
    await clickId(screen, `specimen-option-${theme}`);
    await expectAttr(screen.getByTestId("specimen-root"), "data-exodus-theme", theme);
    expect(document.documentElement.dataset.exodusTheme).toBe(hostTheme);
    expect(document.body.dataset.exodusTheme).toBe(theme);
    const rootStyle = getComputedStyle(document.body);
    const shellStyle = getComputedStyle(screen.getByTestId("specimen-root").element());
    expect(rootStyle.getPropertyValue("--ex-diff-add").trim()).toBe(
      shellStyle.getPropertyValue("--ex-diff-add").trim(),
    );
    expect(rootStyle.getPropertyValue("--ex-diff-add")).not.toContain("oklch");
    expect(rootStyle.getPropertyValue("--ex-focus-ring").trim()).toBe(
      rootStyle.getPropertyValue("--ex-accent").trim(),
    );

    await openScene(screen, "empty-option-c");
    await expectVisible(screen.getByTestId("specimen-first-meeting"));
    expect(qa(screen, '[data-sp="neighbor-chip"] [data-slot="portrait-stage"]')).toHaveLength(12);
    await clickId(screen, "specimen-neighbor-hugo");
    await expectVisible(screen.getByRole("heading", { name: "下午好，我是 Hugo。" }));

    await openScene(screen, "companion-card");
    await expectVisible(screen.getByRole("complementary", { name: "Mira" }));
    await expectVisible(screen.getByText("GPT-6.2 Astra").first());

    await openScene(screen, "precision-workbench");
    await expectVisible(screen.getByRole("tablist", { name: "资源区" }));
    expect(q(screen, '[data-slot="diff-surface"][data-navigation="rail"]')).toBeTruthy();
    await clickTab(screen, "Git", true);
    await expectVisible(screen.getByText("主工作区 · main").first());
    await clickTab(screen, "提交图");
    const rows = qa(screen, '[data-slot="git-graph-row"]');
    expect(rows.length).toBeGreaterThanOrEqual(12);
    await userEvent.click(rows[2]!);
    await expectVisible(screen.getByRole("complementary", { name: "提交详情" }));
    await clickTab(screen, "文件 · 2");
    await clickTab(screen, /sync-notes\.md.*Mira 正在编辑/);
    await expectVisible(screen.getByText("离线批注同步设计笔记"));
    await expectVisible(screen.getByText("Mira 正在编辑此文件"));
    const viewModeGroup = screen.getByRole("group", { name: "视图模式" });
    await userEvent.click(viewModeGroup.getByRole("button", { name: "编辑", exact: true }));
    const editor = screen.getByRole("textbox", { name: "文件内容" });
    await expect.poll(() => editor.element().textContent).toContain("# 离线批注同步设计笔记");
    await userEvent.click(viewModeGroup.getByRole("button", { name: "预览", exact: true }));
    await openScene(screen, "settings");
    await expectAbsent(screen.getByTestId("specimen-workbench-toggle"));
    await expectVisible(screen.getByRole("heading", { name: "关于我" }));
    await clickBtn(screen, "模型与 Pi 运行时");
    await expectVisible(screen.getByRole("heading", { name: "模型与 Pi 运行时" }));
    await userEvent.click(screen.getByTestId("provider-row-anthropic").getByRole("button").first());
    await expectVisible(screen.getByTestId("provider-row-anthropic").getByText("Claude Opus 5.5"));

    await openScene(screen, "neighbor-bench");
    expect(qa(screen, '[data-testid^="specimen-bench-"]')).toHaveLength(12);
    const bench = q(screen, '[data-sp="wordmark-bench"]')!;
    expect(
      Array.from(bench.querySelectorAll('svg[data-variant="l2"]'), (s) => s.getAttribute("height")),
    ).toEqual(["17", "36"]);
  });

  it("docks the companion card on the right even at 1280px desktop width", async () => {
    await using screen = await openSpecimen(1280, 800);
    await openScene(screen, "companion-card");
    const dock = screen.getByRole("complementary", { name: "Mira" });
    await expectVisible(dock);
    const rect = rectOf(dock);
    expect(rect.left).toBeGreaterThan(800);
    expect(1280 - rect.right).toBeLessThan(32);
  });

  it("keeps automation drafts unsent and shares approvals and grants with Settings", async () => {
    await using screen = await openSpecimen();
    await openScene(screen, "companion-card");
    await clickBtn(screen, "待处理演示");
    await clickBtn(screen, /自动化 2 项/);
    await clickBtn(screen, "新建", true);
    const editor = page.getByRole("dialog", { name: "新建自动化" });
    await expectAttr(editor, "data-ex-glass", "dropdown");
    await expectText(editor.getByRole("combobox", { name: "负责 Bot" }), "Mira");
    await userEvent.fill(editor.getByRole("textbox", { name: "名称" }), "晨读");
    await userEvent.click(editor.getByRole("button", { name: "创建", exact: true }));
    await expectVisible(screen.getByRole("complementary", { name: "Mira" }).getByText("晨读"));
    const toggle = screen.getByRole("switch").first();
    await userEvent.click(toggle);
    await expectAttr(toggle, "aria-checked", "false");
    await clickBtn(screen, "查看「整理新批注」");
    await expectAttr(screen.getByRole("tab", { name: /等你处理.*2/ }), "aria-selected", "true");
    await clickBtn(screen, "批准", true);
    await expectVisible(screen.getByRole("button", { name: "收件匣，1 项等你处理" }));
    await clickBtn(screen, "返回 Mira");
    await expect
      .poll(() =>
        Array.from(qa(screen, '[data-slot="right-dock-slot"]'), (el) =>
          el.getAttribute("data-active-slot"),
        ),
      )
      .toEqual(["companion"]);
    const group = q(screen, '[data-slot="bot-automations-trigger"]')!;
    if (group.getAttribute("aria-expanded") !== "true") await userEvent.click(group);
    const timeline = screen.getByTestId("specimen-timeline").element();
    const turns = timeline.querySelectorAll("[data-message-id]").length;
    await clickBtn(screen, "请 Mira 帮我设置");
    await expect
      .element(screen.getByTestId("specimen-composer").getByRole("textbox"))
      .toHaveValue("请帮我为 Mira 设置自动化：");
    expect(timeline.querySelectorAll("[data-message-id]")).toHaveLength(turns);
    await clickId(screen, "shell-cluster-settings");
    await clickBtn(screen, "项目与工作树");
    await userEvent.click(screen.getByRole("button", { name: /撤销|撤回/ }).first());
    await openScene(screen, "companion-card");
    expect(q(screen, '[data-slot="companion-project-row"]')?.getAttribute("data-bound")).toBe(
      "false",
    );
  });

  it("persists a dragged split in its Space and commits staged files into graph history", async () => {
    await using screen = await openSpecimen();
    await openScene(screen, "precision-workbench");
    const git = screen.getByRole("tab", { name: "Git", exact: true });
    await userEvent.click(git);
    await userEvent.fill(
      screen.getByRole("textbox", { name: "提交说明" }),
      "Keep both annotations",
    );
    await clickBtn(screen, "提交", true);
    await clickTab(screen, "提交图");
    await expectVisible(screen.getByText("Keep both annotations").first());
    const panel = screen.getByRole("region", { name: "资源区" });
    const rect = rectOf(panel);
    await userEvent.dragAndDrop(git, panel, {
      targetPosition: { x: Math.floor(rect.width) - 10, y: Math.floor(rect.height / 2) },
      force: true,
    });
    await expect
      .poll(
        () => qa(screen, '[data-presentation="docked"][data-slot="connected-right-panel"]').length,
      )
      .toBe(2);
    await clickId(screen, "space-switcher-trigger");
    await userEvent.click(page.getByTestId("space-create-new"));
    await expectText(screen.getByTestId("space-switcher-trigger"), "空间 2");
    expect(qa(screen, '[data-slot="connected-right-panel"]')).toHaveLength(2);
    await clickId(screen, "space-switcher-trigger");
    await userEvent.click(page.getByTestId("space-option-default"));
    expect(qa(screen, '[data-slot="connected-right-panel"]')).toHaveLength(2);
  });

  it("supports Theme Editor, live Provider models, and global view management in Settings", async () => {
    await using screen = await openSpecimen();
    await clickId(screen, "specimen-option-en");
    await openScene(screen, "settings");
    await clickBtn(screen, "Edit", true);
    await userEvent.fill(screen.getByRole("textbox", { name: "Bio" }), "Reading field journals.");
    await expectVisible(screen.getByText("Saved", { exact: true }));
    await clickBtn(screen, "Sign out");
    await clickBtn(screen, "Sign in with Google");
    await expectVisible(screen.getByText("Signed in with Google"));
    await clickBtn(screen, "Appearance & Editor", true);
    await clickBtn(screen, "Customize theme");
    await expectVisible(page.getByRole("dialog", { name: "Customize theme" }));
    await userEvent.click(page.getByRole("button", { name: "Close theme editor" }));
    const ocean = screen.getByRole("radio", { name: "Ocean" });
    await userEvent.click(ocean);
    await expect.element(ocean).toBeChecked();
    await expectAttr(screen.getByTestId("specimen-option-ocean"), "aria-pressed", "true");
    await clickId(screen, "specimen-option-dark");
    await expect.element(screen.getByRole("radio", { name: "Nightfall" })).toBeChecked();
    await clickBtn(screen, "General", true);
    await clickTab(screen, "中文", true);
    await clickBtn(screen, "外观与编辑器", true);
    await clickTab(screen, "自适应圆点");
    await clickBtn(screen, "模型与 Pi 运行时");
    await userEvent.click(screen.getByTestId("provider-row-anthropic").getByRole("button").first());
    const opusSwitch = screen.getByRole("switch", { name: "在模型选择器中显示 Claude Opus 5.5" });
    await expectAttr(opusSwitch, "aria-checked", "true");
    await userEvent.click(opusSwitch);
    await expectAttr(opusSwitch, "aria-checked", "false");
    await clickBtn(screen, "空间与视图");
    const views = screen.getByRole("region", { name: "全局视图", exact: true });
    await expectVisible(views);
    expect(views.element().querySelectorAll('[data-slot="view-store-card"]')).toHaveLength(6);
    const addedCount = views.getByRole("status");
    const terminal = views.getByRole("button", { name: "管理已添加视图：终端", exact: true });
    const addTerminal = views.getByRole("button", { name: "添加终端", exact: true });
    await expectText(addedCount, "已添加 5 / 6");
    await userEvent.click(terminal);
    await expectAttr(terminal, "aria-expanded", "true");
    await userEvent.click(views.getByRole("button", { name: "从全局视图移出", exact: true }));
    await expectVisible(views.getByText(/保存的布局和 Bot 权限不变/));
    await expectText(addedCount, "已添加 5 / 6");
    await userEvent.click(views.getByRole("button", { name: "确认移出", exact: true }));
    await expectVisible(addTerminal);
    await expectAbsent(terminal);
    await expectText(addedCount, "已添加 4 / 6");

    await openScene(screen, "study-chat");
    expect(q(screen, "[data-composer-effort-glyph]")).toBeTruthy();
    await clickId(screen, "shell-cluster-settings");
    await expectVisible(screen.getByText("Reading field journals."));
    await clickBtn(screen, "空间与视图");
    await expectVisible(addTerminal);
    await expectText(addedCount, "已添加 4 / 6");
    await userEvent.click(addTerminal);
    await expectVisible(terminal);
    await expectAttr(terminal, "aria-expanded", "false");
    await expectText(addedCount, "已添加 5 / 6");
  });

  it.each(EXODUS_THEME_IDS)("opens the narrow inbox and workbench sheet in %s", async (theme) => {
    await using screen = await openSpecimen();
    await clickId(screen, "specimen-option-" + theme);
    await clickId(screen, "specimen-option-narrow");
    const inbox = screen.getByRole("button", { name: "收件匣，2 项运行中" });
    await userEvent.click(inbox);
    await expectVisible(page.getByRole("dialog", { name: "收件匣", exact: true }));
    await userEvent.click(page.getByRole("button", { name: "关闭收件匣" }));
    await expectAttr(inbox, "aria-expanded", "false");
    await openScene(screen, "precision-workbench");
    await expectAttr(screen.getByRole("region", { name: "资源区" }), "data-presentation", "sheet");
    await clickId(screen, "specimen-option-en");
    await expectText(screen.getByTestId("specimen-option-study-chat"), "Study chat");
    await expectVisible(screen.getByRole("region", { name: "Resources" }));
  });

  it("curates the flat model switchboard, expands borderless credentials, and completes single-sheet onboarding", async () => {
    await using screen = await openSpecimen();
    await userEvent.click(screen.getByRole("button", { name: "选择模型与推理强度" }));
    await expectVisible(page.getByRole("slider", { name: "推理强度" }));
    const popoverEl = document.querySelector<HTMLElement>('[data-slot="composer-model-popover"]')!;
    expect(popoverEl).toBeTruthy();
    expect(popoverEl.getBoundingClientRect().width).toBeLessThanOrEqual(324);
    await userEvent.keyboard("{Escape}");

    await openScene(screen, "settings");
    await clickBtn(screen, "模型与 Pi 运行时");
    await userEvent.click(screen.getByTestId("provider-row-anthropic").getByRole("button").first());
    await expectVisible(screen.getByText("Claude Haiku 5.5"));
    await userEvent.click(
      screen.getByRole("switch", { name: "在模型选择器中显示 Claude Haiku 5.5" }),
    );
    await openScene(screen, "study-chat");
    await userEvent.click(screen.getByRole("button", { name: "选择模型与推理强度" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: /Claude Haiku 5\.5/ }));
    await expectAbsent(page.getByRole("slider", { name: "推理强度" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: /GPT-6\.2 Astra/ }));
    await expectVisible(page.getByRole("slider", { name: "推理强度" }));
    await userEvent.keyboard("{Escape}");

    await openScene(screen, "settings");
    await clickBtn(screen, "模型与 Pi 运行时");

    await userEvent.click(screen.getByTestId("provider-row-anthropic").getByRole("button").first());
    await expectVisible(screen.getByTestId("provider-inline-tray-anthropic"));
    await clickId(screen, "provider-start-oauth-anthropic");
    await expectVisible(screen.getByTestId("provider-oauth-waiting-anthropic"));
    await clickBtn(screen, "粘贴回调链接或授权码");
    await userEvent.fill(
      screen.getByRole("textbox", { name: "OAuth 回调链接或授权码" }),
      "http://localhost:54545/callback?code=specimen",
    );
    await clickBtn(screen, "提交", true);
    await expectAbsent(screen.getByTestId("provider-oauth-waiting-anthropic"));

    await userEvent.click(screen.getByTestId("provider-row-openai").getByRole("button").first());
    await clickId(screen, "provider-method-openai-oauth-device");
    await clickId(screen, "provider-start-oauth-openai");
    await expectVisible(screen.getByTestId("provider-device-card-openai"));
    await expectVisible(screen.getByText("WDJB-MJHT"));

    await userEvent.click(
      screen.getByTestId("provider-row-custom-endpoint").getByRole("button").first(),
    );
    await expectVisible(screen.getByTestId("provider-inline-tray-custom-endpoint"));
    await clickId(screen, "save-custom-endpoint-button");
    await expectVisible(screen.getByText("端点已保存"));

    await openScene(screen, "onboarding");
    await expectVisible(screen.getByTestId("specimen-onboarding"));
    await expectVisible(screen.getByRole("heading", { name: "欢迎来到 Exodus" }));
    await expectAbsent(screen.getByTestId("provider-inline-tray-anthropic"));
    await userEvent.click(screen.getByTestId("provider-row-anthropic").getByRole("button").first());
    await expectVisible(screen.getByTestId("provider-inline-tray-anthropic"));
    await userEvent.click(screen.getByTestId("provider-row-openai").getByRole("button").first());
    await expectAbsent(screen.getByTestId("provider-inline-tray-anthropic"));
    await expectVisible(screen.getByTestId("provider-inline-tray-openai"));
    await clickId(screen, "onboarding-neighbor-lan");
    await expect.element(screen.getByRole("textbox", { name: "邻居称呼" })).toHaveValue("Lan");
    await userEvent.click(
      screen.getByTestId("provider-row-custom-endpoint").getByRole("button").first(),
    );
    await expectVisible(screen.getByTestId("provider-inline-tray-custom-endpoint"));
    await clickId(screen, "onboarding-enter-study");
    await expectVisible(screen.getByTestId("specimen-timeline"));
  });
});
