import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { LabPage } from "~/gallery/lab/LabPage";
import { exportPalette, importPalette } from "~/appearance/deskPalette";
import { render } from "../../render";

async function desk(variant: "celadon" | "nightfall" = "celadon") {
  await page.viewport(1440, 900);
  return render(
    <LabPage initial={{ experiment: "work-log", variant, locale: "zh", timeMs: 8100 }} />,
    { router: false },
  );
}

it("keeps the connected rail inside the conversation with a solid current stop", async () => {
  await using screen = await desk();
  const rail = screen.getByRole("navigation", { name: "会话分支" });
  await expect.element(rail).toBeVisible();
  const paths = rail.element().querySelector('[data-branch-part="rail-paths"]')!;
  // The connector is drawn after measuring the rail, not when the shell first becomes visible.
  await expect.poll(() => paths.querySelector("path")).not.toBeNull();
  expect(getComputedStyle(paths).display).not.toBe("none");
  const currentDot = () => rail.element().querySelector("[data-current] [data-branch-dot]");
  await expect.poll(currentDot).not.toBeNull();
  const dot = currentDot()!;
  expect(dot.getBoundingClientRect().width).toBeCloseTo(dot.getBoundingClientRect().height);
  const other = rail
    .element()
    .querySelector('[data-role="user"]:not([data-current]) [data-branch-dot]')!;
  expect(getComputedStyle(dot).backgroundImage).toBe("none");
  expect(getComputedStyle(dot).backgroundColor).not.toBe(getComputedStyle(other).backgroundColor);
  const stage = rail.element().closest('[data-slot="conversation-timeline-stage"]')!;
  expect(rail.element().getBoundingClientRect().right).toBeLessThanOrEqual(
    stage.getBoundingClientRect().right,
  );
});

it("derives a larger reading role from the interface size for messages, notes and drafts", async () => {
  await using screen = await desk();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await expect.element(screen.getByRole("textbox", { name: "消息输入框" })).toBeVisible();
  const size = (selector: string) =>
    getComputedStyle(screen.container.querySelector(selector)!).fontSize;
  const note = "[data-reading-sheet] textarea";
  const editor = '[data-slot="composer-input"]';
  const writingSizes = () => [size(note), size(editor)];
  expect(writingSizes()).toEqual(["15px", "15px"]);
  expect(getComputedStyle(screen.container.querySelector(editor)!, "::placeholder").fontSize).toBe(
    size(editor),
  );
  const sizes = () =>
    ["user", "assistant"].map((role) => size(`[data-author="${role}"] .chat-markdown`));
  await expect.poll(sizes).toEqual(["15px", "15px"]);
  await button("设置").click();
  await button("外观").click();
  await expect.poll(() => size('[data-slot="settings-page-title"]')).toBe("17px");
  await screen.getByRole("combobox", { name: "界面字号" }).click();
  await page.getByRole("option", { name: "14 px", exact: true }).click();
  await expect.poll(() => size('[data-slot="settings-page-title"]')).toBe("18px");
  expect(size('[data-desk-font="ui"] [data-font-preview]')).toBe("14px");
  expect(size("[data-font-preview] code")).toBe("12px");
  await button("返回工作区").click();
  await expect.poll(sizes).toEqual(["16px", "16px"]);
  expect(writingSizes()).toEqual(["16px", "16px"]);
});

it("uses the interface size for the context popover and restores default typography", async () => {
  await using screen = await desk();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await expect.element(screen.getByRole("textbox", { name: "消息输入框" })).toBeVisible();
  const size = (selector: string) =>
    getComputedStyle(screen.container.querySelector(selector)!).fontSize;
  const writingSizes = () => [
    size("[data-reading-sheet] textarea"),
    size('[data-slot="composer-input"]'),
  ];
  const sizes = () =>
    ["user", "assistant"].map((role) => size(`[data-author="${role}"] .chat-markdown`));
  await button("设置").click();
  await button("外观").click();
  await screen.getByRole("combobox", { name: "界面字号" }).click();
  await page.getByRole("option", { name: "14 px", exact: true }).click();
  await button("返回工作区").click();
  await expect.poll(sizes).toEqual(["16px", "16px"]);
  expect(writingSizes()).toEqual(["16px", "16px"]);
  await button("上下文 28%").click();
  await expect.element(page.getByText("剩余 143,580 tokens")).toBeVisible();
  const count = document.querySelector("[data-meter-count] strong")!;
  expect(getComputedStyle(count).fontSize).toBe("14px");
  await userEvent.keyboard("{Escape}");
  await button("设置").click();
  await button("外观").click();
  await button("恢复默认排版").click();
  await button("返回工作区").click();
  await expect.poll(writingSizes).toEqual(["15px", "15px"]);
  expect(sizes()).toEqual(["15px", "15px"]);
});

it("keeps the pane layout, drafts and independent light and dark colors when changing modes", async () => {
  await using screen = await desk();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const draft = screen.getByRole("textbox", { name: "消息输入框" });
  const note = screen.getByRole("textbox", { name: "笔记正文" });
  await draft.fill("读完再发");
  await note.fill("湖边");
  const paneIds = () =>
    Array.from(screen.container.querySelectorAll("[data-pane-id]"), (e) =>
      e.getAttribute("data-pane-id"),
    );
  const before = paneIds();
  expect(before.length).toBeGreaterThan(0);
  await button("设置").click();
  await button("外观").click();
  const shell = screen.getByTestId("exodus-shell");
  await button("浅色 · 暖纸").click();
  await expect.element(shell).toHaveAttribute("data-exodus-theme", "ember");
  const swatch = () =>
    getComputedStyle(button("浅色 · 暖纸").element().querySelector("[data-palette-swatch]")!)
      .backgroundImage;
  const light = swatch();
  await button("深色 · 青瓷").click();
  await expect.element(shell).toHaveAttribute("data-exodus-theme", "dark");
  expect(swatch()).toBe(light);
  await screen.getByRole("tab", { name: "跟随系统" }).click();
  await expect
    .element(shell)
    .toHaveAttribute(
      "data-exodus-theme",
      matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "ember",
    );
  await screen.getByRole("tab", { name: "浅色", exact: true }).click();
  await expect.element(shell).toHaveAttribute("data-exodus-theme", "ember");
  await expect.element(button("深色 · 青瓷")).toHaveAttribute("aria-pressed", "true");
  await button("返回工作区").click();
  await expect.element(draft).toHaveValue("读完再发");
  await expect.element(note).toHaveValue("湖边");
  expect(paneIds()).toEqual(before);
});

it("creates a theme from both current colors, cancels edits and restores only the removed selection", async () => {
  await using screen = await desk();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const name = screen.getByRole("textbox", { name: "主题名称" });
  await button("设置").click();
  await button("外观").click();
  await expect
    .poll(() => screen.container.querySelector('[data-font-preview="message"] strong')?.textContent)
    .toBe("exodus");
  await button("浅色 · 暖纸").click();
  await button("创建主题").click();
  const codes = () =>
    Array.from(
      screen.container.querySelectorAll("[data-palette-field] code"),
      (e) => e.textContent,
    );
  expect(codes()).toHaveLength(4);
  expect(codes()[1]).toBe(getComputedStyle(document.body).getPropertyValue("--ex-accent").trim());
  await name.fill("夜航");
  await expect.element(button("保存并应用")).toBeDisabled();
  await name.fill("晴川");
  await button("保存并应用").click();
  for (const side of ["浅色", "深色"]) {
    await expect.element(button(side + " · 晴川")).toHaveAttribute("aria-pressed", "true");
  }
  await button("编辑主题 · 晴川").click();
  await name.fill("未保存");
  await button("取消").click();
  await button("深色 · 青瓷").click();
  await button("编辑主题 · 晴川").click();
  await expect.element(name).toHaveValue("晴川");
  await name.fill("清川");
  await button("保存").click();
  await button("编辑主题 · 清川").click();
  await button("删除").click();
  await button("确认删除").click();
  for (const side of ["浅色", "深色"]) {
    await expect.element(button(side + " · 青瓷")).toHaveAttribute("aria-pressed", "true");
  }
  expect(document.body.style.getPropertyValue("--desk-light-tint")).toBe("");
});

it("imports a new pair without carrying an identity or applying colors before confirmation", async () => {
  await using screen = await desk();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await button("设置").click();
  await button("外观").click();
  await expect
    .poll(() => screen.container.querySelector('input[type="file"][accept*="json"]'))
    .not.toBeNull();
  const pair = {
    id: "custom-local",
    name: "藤雾",
    light: { tint: "#8a76af", accent: "#73548d" },
    dark: { tint: "#9585ce", accent: "#d6b4eb" },
  } as const;
  const json = exportPalette(pair);
  expect(json).not.toContain(pair.id);
  expect(importPalette(json)?.id).not.toBe(pair.id);
  const upload = (text: string) =>
    userEvent.upload(
      screen.container.querySelector<HTMLInputElement>('input[type="file"][accept*="json"]')!,
      new File([text], "theme.json", { type: "application/json" }),
    );
  await upload(json.replace(pair.dark.tint, "invalid"));
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await upload(json);
  await expect.element(button("保存并应用")).toBeEnabled();
  await expect.element(button("浅色 · 青瓷")).toHaveAttribute("aria-pressed", "true");
  await button("保存并应用").click();
  const accent = (el: Element) => getComputedStyle(el).getPropertyValue("--ex-accent").trim();
  const shell = screen.getByTestId("exodus-shell").element();
  expect(accent(shell)).toBe(pair.light.accent);
  await button("深色 · 藤雾").click();
  expect(accent(shell)).toBe(pair.dark.accent);
  expect(accent(document.body)).toBe(pair.dark.accent);
});

async function readingDesk() {
  await page.viewport(1280, 800);
  return render(
    <LabPage
      initial={{ experiment: "collage", variant: "celadon", locale: "zh", timeMs: 14000 }}
    />,
    { router: false },
  );
}

it("changes monospace size and the default code wrap without resizing the reply", async () => {
  await using screen = await readingDesk();
  const table = screen.getByRole("table");
  await expect.element(table).toBeInTheDocument();
  const initialReply = table.element().closest(".chat-markdown")!;
  expect(initialReply.querySelector(".chat-markdown-codeblock")?.getAttribute("data-wrap")).toBe(
    "true",
  );
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await button("设置").click();
  await button("外观").click();
  await expect
    .poll(() => screen.container.querySelector('[data-slot="desk-code-options"] summary'))
    .not.toBeNull();
  await screen.container
    .querySelector<HTMLElement>('[data-slot="desk-code-options"] summary')!
    .click();
  await screen.getByRole("combobox", { name: "等宽字号" }).click();
  await page.getByRole("option", { name: "15 px", exact: true }).click();
  await screen.getByRole("switch", { name: "代码自动换行" }).click();
  expect(
    screen.container.querySelector("[data-font-preview=diff]")?.getAttribute("data-wrap"),
  ).toBe("false");
  await button("返回工作区").click();
  await page.viewport(850, 892);
  const replyMarkdown = () =>
    [...screen.container.querySelectorAll<HTMLElement>(".chat-markdown")].find(
      (element) => element.querySelector(".chat-markdown-codeblock") !== null,
    ) ?? null;
  await expect.poll(replyMarkdown).not.toBeNull();
  const reply = replyMarkdown()!;
  const codeBlock = reply.querySelector<HTMLElement>(".chat-markdown-codeblock")!;
  await expect.poll(() => reply.clientWidth).toBeLessThan(400);
  expect(codeBlock.getAttribute("data-wrap")).toBe("false");
  for (const selector of ["pre code", ":not(pre) > code"]) {
    expect(getComputedStyle(reply.querySelector(selector)!).fontSize).toBe("15px");
  }
  expect(getComputedStyle(reply).fontSize).toBe("15px");
  expect(reply.scrollWidth).toBeLessThanOrEqual(reply.clientWidth);
});

it("scales long replies, weight and leading without overflowing a narrow pane", async () => {
  await using screen = await readingDesk();
  const table = screen.getByRole("table");
  await expect.element(table).toBeInTheDocument();
  const reply = table.element().closest(".chat-markdown")!;
  await page.viewport(850, 892);
  await expect.poll(() => reply.clientWidth).toBeLessThan(400);
  const textSize = (selector: string) =>
    parseFloat(getComputedStyle(reply.querySelector(selector)!).fontSize);
  const bodySize = textSize("p");
  const leading = () => parseFloat(getComputedStyle(reply).lineHeight) / textSize("p");
  const initialLeading = leading();
  expect(reply.querySelector(".chat-markdown-codeblock-header")?.textContent).toContain(
    "highlights.py",
  );
  expect(textSize(":not(pre) > code")).toBeGreaterThanOrEqual(bodySize * 0.9);
  expect(textSize("h2")).toBeGreaterThan(bodySize);
  expect(textSize("h2")).toBeLessThanOrEqual(1.25 * bodySize);
  for (const selector of ["li", "blockquote", "th", "td"]) {
    expect(textSize(selector)).toBe(bodySize);
  }
  expect(reply.scrollWidth).toBeLessThanOrEqual(reply.clientWidth);
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await button("设置").click();
  await button("外观").click();
  await screen.getByRole("combobox", { name: "界面字号" }).click();
  await page.getByRole("option", { name: "14 px", exact: true }).click();
  await screen.getByText("字重与行距").click();
  await screen.getByRole("tab", { name: "宽松" }).click();
  await screen.getByRole("tab", { name: "中等", exact: true }).click();
  await button("返回工作区").click();
  await expect.poll(() => textSize("td")).toBe(bodySize + 1);
  expect(textSize("pre code")).toBe(12);
  expect(leading()).toBeGreaterThan(initialLeading);
  expect(getComputedStyle(reply).fontWeight).toBe("500");
  expect(textSize(":not(pre) > code")).toBeCloseTo((bodySize + 1) * 0.9);
  expect(textSize("blockquote")).toBe(bodySize + 1);
  expect(textSize("h2")).toBeGreaterThan(bodySize + 1);
  expect(reply.scrollWidth).toBeLessThanOrEqual(reply.clientWidth);
});

it("gives search the whole row and restores the inbox on Escape", async () => {
  await using screen = await desk();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const inbox = button("收件箱，2 项待处理");
  await expect.element(inbox).toBeVisible();
  const trigger = inbox.element();
  const grip = button("收为头像轨道").element();
  const search = button("搜索邻伴、聊天室和聊天内容");
  expect(grip.getBoundingClientRect().top).toBe(trigger.getBoundingClientRect().top);
  expect(search.element().getBoundingClientRect().top).toBe(trigger.getBoundingClientRect().top);
  await expect.element(button("伴侣小卡")).not.toBeInTheDocument();
  await search.click();
  await expect.element(screen.getByRole("searchbox")).toBeVisible();
  expect(trigger.checkVisibility()).toBe(false);
  expect(grip.checkVisibility({ visibilityProperty: true })).toBe(false);
  await userEvent.keyboard("{Escape}");
  await expect.element(inbox).toBeVisible();
  await expect.element(button("收为头像轨道")).toBeVisible();
});

it("resolves inbox requests without moving the conversation or counting updates", async () => {
  await using screen = await desk();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const draft = screen.getByRole("textbox", { name: "消息输入框" });
  await draft.fill("等会继续写");
  await button("收件箱，2 项待处理").click();
  await expect.element(button("设置")).toBeVisible();
  const gmail = button("Gmail · 林夏 · 周六的读书会改在湖边了");
  const mark = gmail.element().querySelector<HTMLImageElement>('[data-inbox-source="gmail"] img');
  await expect.poll(() => mark?.naturalWidth).toBeGreaterThan(0);
  expect(screen.container.querySelector('[data-inbox-source="mail"] svg')).not.toBeNull();
  await gmail.click();
  const mail = page.getByRole("dialog", { name: "周六的读书会改在湖边了" });
  await expect.element(mail).toBeVisible();
  await expect.element(mail.getByText("Gmail ·")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByText("2 项待处理 · 1 条动态")).toBeVisible();
  await button("允许导出").click();
  await expect
    .element(screen.getByRole("button", { name: /2 个 Worker.*1 项已完成/ }))
    .toBeVisible();
  await expect.element(screen.getByText("1 项待处理 · 1 条动态")).toBeVisible();
  await button("拒绝").click();
  await button("返回邻伴").click();
  await expect.element(button("收件箱")).toBeVisible();
  await expect.element(button("Ren 已拒绝访问 Exodus")).toBeVisible();
  await expect.element(draft).toHaveValue("等会继续写");
});

it("opens the inbox from the portrait rail and keeps details inside a narrow drawer viewport", async () => {
  await using screen = await desk();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await button("收为头像轨道").click();
  await button("收件箱，2 项待处理").click();
  await expect.element(button("允许访问")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(button("收件箱，2 项待处理")).toBeVisible();
  await page.viewport(390, 790);
  await button("展开导航").click();
  await button("收件箱，2 项待处理").click();
  await button("同步服务 · SSE · 平板上的批注已同步").click();
  const details = page.getByRole("dialog", { name: "平板上的批注已同步" });
  await expect.element(details).toBeVisible();
  const bounds = details.element().getBoundingClientRect();
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(390);
});

it("keeps one live composer and its draft across the reading split, sending and rejoining", async () => {
  await using screen = await desk();
  const editor = screen.getByRole("textbox", { name: "消息输入框" });
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await expect.element(button("章节标记")).not.toBeInTheDocument();
  await editor.fill("先把这三本书放在一起");
  await button("小窗对话").click();
  const panel = screen.container.querySelector("[data-chat-panel-bar]")!;
  expect(panel.querySelector("[data-chat-island]")?.textContent).toContain("Mira");
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveValue("先把这三本书放在一起");
  expect(getComputedStyle(editor.element()).fontSize).toBe("15px");
  expect(screen.container.querySelectorAll('[data-slot="conversation-timeline"]')).toHaveLength(2);
  await editor.click();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByText("先把这三本书放在一起")).toBeVisible();
  await editor.fill("下一条还没写完");
  await button("收起小窗").click();
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveValue("下一条还没写完");
  await expect.element(screen.getByText("先把这三本书放在一起")).toBeVisible();
  expect(screen.container.querySelectorAll('[data-slot="conversation-timeline"]')).toHaveLength(1);
});

it("keeps the selected collaborator and their draft separate from the focused note and other chats", async () => {
  await using screen = await desk();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const note = screen.getByRole("textbox", { name: "笔记正文" });
  const editor = screen.getByRole("textbox", { name: "消息输入框" });
  await note.fill("仍在湖边");
  await editor.fill("给 Mira 的草稿");
  await button("阅读笔记 的更多操作").click();
  await page.getByRole("menuitem", { name: "专注阅读", exact: true }).click();
  await button("与 Mira 对话").click();
  await expect.element(screen.getByTestId("shell-temporary-layer-bar")).not.toBeInTheDocument();
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveValue("给 Mira 的草稿");
  expect(getComputedStyle(editor.element()).fontSize).toBe("15px");
  expect(getComputedStyle(note.element()).fontSize).toBe("15px");
  const panel = editor.element().closest("[data-document-chat]")!;
  const bounds = (slot: string) =>
    panel.querySelector(`[data-slot="${slot}"]`)!.getBoundingClientRect();
  const stage = bounds("conversation-timeline-stage");
  const input = bounds("composer-surface");
  expect(panel.querySelector('[data-slot="composer-veil"]')).toBeNull();
  expect(input.left - stage.left).toBeCloseTo(stage.right - input.right, 0);
  await editor.fill("第一行\n第二行\n第三行");
  expect(bounds("composer-surface").height).toBeGreaterThan(input.height);
  await editor.fill("给 Mira 的草稿");
  await button("上下文 28%").click();
  await page.getByRole("button", { name: "压缩上下文" }).click();
  await userEvent.keyboard("{Escape}");
  await button("选择协作邻伴").click();
  await page.getByRole("menuitem", { name: "Xi", exact: true }).click();
  await expect.element(button("Xi 的伴侣小卡")).toBeVisible();
  await expect.element(editor).toHaveFocus();
  await expect.element(button("上下文 28%")).toBeVisible();
  await expect.element(editor).toHaveValue("");
  await editor.fill("给 Xi 的草稿");
  await userEvent.keyboard("{Escape}");
  await expect.element(button("与 Xi 对话")).toHaveFocus();
  await button("与 Xi 对话").click();
  await expect.element(editor).toHaveValue("给 Xi 的草稿");
  await expect.element(note).toHaveValue("仍在湖边");
  await button("收起小窗").click();
  await expect.element(button("与 Xi 对话")).toHaveFocus();
  await button("退出专注").click();
  await expect.element(editor).toHaveValue("给 Mira 的草稿");
  await expect.element(button("上下文 17%")).toBeVisible();
});

it.each(["celadon", "nightfall"] as const)(
  "opens a new fork from a completed reply and returns to its source with independent drafts in %s",
  async (variant) => {
    await using screen = await desk(variant);
    const editors = screen.getByRole("textbox", { name: "消息输入框" });
    await editors.first().fill("这里继续排每周的阅读计划");
    const start = screen.getByRole("button", { name: "从这里分支", exact: true });
    await start.hover();
    await start.click();
    await expect.element(editors.nth(1)).toHaveValue("");
    await expect.element(editors.nth(1)).toHaveFocus();
    const origin = screen.getByRole("button", { name: "返回 Mira 的原对话" });
    expect(origin.element().textContent).toContain("先别急着全部整理");
    await editors.nth(1).fill("如果只挑三句，怎么选？");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText(/再看看它们之间有没有联系/)).toBeVisible();
    await expect.element(editors.nth(1)).toHaveFocus();
    await editors.nth(1).fill("还有一种选法吗？");
    await origin.click();
    await expect.element(editors.first()).toHaveValue("这里继续排每周的阅读计划");
    await expect.element(editors.first()).toHaveFocus();
    const link = screen.getByRole("button", { name: "打开分支「先别急着全部整理」" });
    await expect.element(link).toBeVisible();
    await expect
      .poll(() => link.element().closest("[data-timeline-anchor]")?.textContent)
      .toContain("先别急着全部整理");
    await link.click();
    await expect.element(editors.nth(1)).toHaveValue("还有一种选法吗？");
    await expect.element(editors.nth(1)).toHaveFocus();
  },
);

it("links a completed reply to its titled fork and keeps the two drafts separate across closing and reopening", async () => {
  await using screen = await desk();
  const editors = screen.getByRole("textbox", { name: "消息输入框" });
  const anchor = screen.getByRole("button", { name: "打开分支「书摘怎么分类」", exact: true });
  const tab = screen.getByRole("tab", { name: "书摘怎么分类", exact: true });
  await editors.first().fill("主线草稿");
  await anchor.click();
  await expect.element(tab).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByRole("button", { name: "返回 Mira 的原对话" })).toBeVisible();
  expect(tab.element().closest("[data-ex-resources-column]")).not.toBeNull();
  await expect.element(editors.nth(1)).toHaveValue("");
  await editors.nth(1).fill("这个留在旁边讨论");
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByText("这个留在旁边讨论")).toBeVisible();
  await expect.element(editors.first()).toHaveValue("主线草稿");
  await editors.nth(1).fill("分支草稿");
  await screen.getByRole("button", { name: "关闭 书摘怎么分类" }).click();
  await expect.element(tab).not.toBeInTheDocument();
  await expect.element(screen.getByText("这个留在旁边讨论")).not.toBeInTheDocument();
  await anchor.click();
  await expect.element(editors.nth(1)).toHaveValue("分支草稿");
  await expect.element(screen.getByText("这个留在旁边讨论")).toBeVisible();
  await expect.element(editors.first()).toHaveValue("主线草稿");
});

it("saves a visible fork and its neighboring panes as a new space and keeps the original reversible", async () => {
  await using screen = await desk();
  const menu = screen.getByTestId("space-switcher-trigger");
  const tab = screen.getByRole("tab", { name: "书摘怎么分类" });
  await screen.getByRole("button", { name: "打开分支「书摘怎么分类」" }).click();
  await expect.element(tab).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByTestId("shell-temporary-layer-bar")).not.toBeInTheDocument();
  await menu.click();
  await page.getByRole("menuitem", { name: "存为新空间" }).click();
  await expect.element(menu).toHaveTextContent("空间 2");
  await expect.element(tab).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByRole("tab", { name: "本周计划" })).toBeVisible();
  await menu.click();
  await page.getByTestId("space-option-default").click();
  await menu.click();
  await expect.element(page.getByRole("menuitem", { name: "更新当前空间" })).toBeVisible();
  await page.getByRole("menuitem", { name: "返回上一布局" }).click();
  await expect.element(tab).not.toBeInTheDocument();
  await menu.click();
  await page.getByRole("menuitemradio", { name: "空间 2" }).click();
  await expect.element(tab).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByText("如果不按书名分，第一类叫什么？")).toBeVisible();
  const pane = tab.element().closest("[data-pane-id]")!;
  await expect
    .poll(() => {
      const list = pane.querySelector<HTMLElement>('[data-slot="conversation-timeline-list"]');
      return list && list.clientHeight > 0 && list.scrollHeight === list.clientHeight;
    })
    .toBe(true);
  await expect
    .poll(() => pane.querySelector('[data-slot="conversation-timeline-return"]'), { timeout: 2000 })
    .toBeNull();
});

it("inspects context below the editor and reverses the compression preview", async () => {
  await using screen = await desk();
  const meter = screen.getByRole("button", { name: "上下文 28%" });
  await meter.click();
  await expect.element(page.getByText("剩余 143,580 tokens")).toBeVisible();
  await page.getByRole("button", { name: "文件", exact: true }).hover();
  await expect.element(page.getByText("文件 12,500 tokens")).toBeVisible();
  await expect.element(page.getByText("实验室预览，不影响实际会话。")).toBeVisible();
  await page.getByRole("button", { name: "压缩上下文" }).click();
  await expect.element(screen.getByRole("button", { name: "上下文 17%" })).toBeVisible();
  await expect.element(screen.getByText("上下文已压缩 · 演示")).toBeVisible();
  await page.getByRole("button", { name: "重置预览" }).click();
  await expect.element(screen.getByText("上下文已压缩 · 演示")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect.element(meter).toHaveFocus();
});

it("keeps independent conversations, workers and drafts when switching neighbors and moving the rail", async () => {
  await using screen = await desk();
  const draft = screen.getByRole("textbox", { name: "消息输入框" });
  const note = screen.getByRole("textbox", { name: "笔记正文" });
  await note.fill("仍在湖边");
  await draft.fill("Mira 的草稿");
  await screen.getByRole("button", { name: /^Ren/ }).click();
  await expect.element(screen.getByText("明早从哪里开始读？")).toBeVisible();
  await expect.element(draft).toHaveValue("");
  await draft.fill("Ren 的草稿");
  const opener = screen.getByRole("button", { name: "Ren 已回复" });
  await opener.click();
  const card = screen.getByRole("dialog", { name: "伴侣小卡" });
  await expect.element(card).toBeVisible();
  await expect.element(card.getByText("导出 Markdown")).not.toBeInTheDocument();
  await card.getByRole("button", { name: /个人资料/ }).click();
  const profile = page.getByRole("dialog", { name: "Ren · 个人资料" });
  await expect.element(profile.getByText("明早从哪里开始读？")).toBeVisible();
  await expect.element(profile.getByText(/Kindle/)).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  const grip = screen.getByRole("button", { name: "收为头像轨道" });
  await grip.click();
  const rail = screen.container.querySelector<HTMLElement>("[data-ex-nav-rail]")!;
  await expect.poll(() => rail.dataset.expanded).toBe("false");
  await userEvent.keyboard("{ArrowRight}");
  await expect.poll(() => rail.getBoundingClientRect().left).toBeGreaterThan(1100);
  await screen.getByRole("button", { name: "隐藏邻伴栏" }).click();
  await expect.poll(() => rail.getBoundingClientRect().width).toBe(0);
  await screen.getByRole("button", { name: "显示邻伴栏" }).click();
  await expect.poll(() => rail.getBoundingClientRect().left).toBeGreaterThan(1100);
  await screen.getByRole("tab", { name: "Mira", exact: true }).click();
  await expect
    .element(screen.getByRole("button", { name: /^Mira/ }).first())
    .toHaveAttribute("aria-current", "true");
  await expect.element(draft).toHaveValue("Mira 的草稿");
  await expect.element(screen.getByRole("button", { name: /4 次工具调用/ })).toBeVisible();
  await screen.getByRole("tab", { name: "Ren", exact: true }).click();
  await expect.element(draft).toHaveValue("Ren 的草稿");
  await expect.element(note).toHaveValue("仍在湖边");
});

it("drops a new neighbor into a document pane without moving the first conversation or losing its pending worker", async () => {
  await using screen = await desk();
  await screen.getByRole("textbox", { name: "消息输入框" }).fill("不跟着移动");
  const neighbor = screen.getByRole("button", { name: /^Xi/ }).first();
  await expect.element(neighbor).toHaveAttribute("data-attention", "unread");
  await userEvent.dragAndDrop(
    screen.getByRole("button", { name: /^Xi/ }),
    screen.getByRole("tab", { name: "本周计划" }),
  );
  const xi = screen.getByRole("tab", { name: "Xi", exact: true });
  await expect.element(xi).toHaveAttribute("aria-selected", "true");
  await expect
    .element(screen.getByRole("button", { name: /^Xi/ }).first())
    .toHaveAttribute("aria-current", "true");
  expect(xi.element().closest("[data-pane-id]")?.getAttribute("data-pane-id")).toBe("week");
  const editors = screen.getByRole("textbox", { name: "消息输入框" });
  await expect.element(editors.nth(1)).toHaveValue("");
  await expect.element(neighbor).not.toHaveAttribute("data-attention", "unread");
  const footer = editors
    .nth(1)
    .element()
    .closest('[data-slot="composer-main"]')!
    .querySelector('[data-slot="composer-footer"]')!;
  expect(footer.scrollWidth).toBeLessThanOrEqual(footer.clientWidth);
  expect(
    footer.querySelector('[data-slot="composer-send-button"]')!.getBoundingClientRect().right,
  ).toBeLessThanOrEqual(footer.getBoundingClientRect().right);
  await editors.nth(1).fill("给 Xi 的问题");
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByText("给 Xi 的问题")).toBeVisible();
  await expect.element(editors.first()).toHaveValue("不跟着移动");
  await editors.first().click();
  await expect
    .element(screen.getByRole("button", { name: /^Mira/ }).first())
    .toHaveAttribute("aria-current", "true");
  await editors.nth(1).click();
  await expect
    .element(screen.getByRole("button", { name: /^Xi/ }).first())
    .toHaveAttribute("aria-current", "true");
  await expect.element(screen.getByRole("button", { name: /4 次工具调用.*待确认/ })).toBeVisible();
  await screen.getByRole("tab", { name: "本周计划" }).click();
  await screen.getByRole("button", { name: /^Xi/ }).click();
  await expect.element(xi).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByText("给 Xi 的问题")).toBeVisible();
  await screen.getByRole("button", { name: /^Ren/ }).click();
  const ren = screen.getByRole("tab", { name: "Ren", exact: true });
  expect(ren.element().closest("[data-pane-id]")?.getAttribute("data-pane-id")).toBe("week");
  await expect.element(editors.first()).toHaveValue("不跟着移动");
});
