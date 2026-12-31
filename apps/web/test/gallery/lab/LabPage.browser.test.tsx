import { StrictMode } from "react";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { LabPage } from "~/gallery/lab/LabPage";
import { STREAM_SCHEDULES } from "~/gallery/lab/streaming/streamingScript";
import { render, type Screen } from "../../render";

const list = '[data-slot="conversation-timeline-list"]';
const latest = '[data-slot="conversation-timeline-return"]';

async function openLab(timeMs: number) {
  await page.viewport(1280, 760);
  return render(
    <StrictMode>
      <LabPage initial={{ locale: "zh", timeMs }} />
    </StrictMode>,
    { router: false },
  );
}

function replyLength(container: Element) {
  const replies = container.querySelectorAll('article[data-author="assistant"]');
  return replies.item(replies.length - 1)?.textContent?.length ?? 0;
}

async function openReadingWorkLog() {
  await page.viewport(1440, 900);
  return render(
    <LabPage
      initial={{ experiment: "work-log", variant: "celadon", locale: "zh", timeMs: 8100 }}
    />,
    { router: false },
  );
}

function readingControls(screen: Screen) {
  return {
    trace: screen.getByRole("button", { name: /^4 次工具调用\s*待确认\s*8 秒$/ }),
    stack: screen.getByRole("button", { name: /2 个 Worker/ }),
    activeWorkers: () =>
      screen.container.querySelectorAll(
        '[role="tab"] [data-island-workers] [data-slot="worker-avatar"]',
      ),
  };
}

describe("design lab", () => {
  it("shows Worker details independently of the folded trace and its tool results", async () => {
    await using screen = await openReadingWorkLog();
    const { trace, stack, activeWorkers } = readingControls(screen);
    await expect.element(trace).toHaveAttribute("aria-expanded", "false");
    expect(activeWorkers()).toHaveLength(2);
    await expect.element(stack).toHaveAttribute("aria-expanded", "false");
    await stack.click();
    await expect.element(stack).toHaveAttribute("aria-expanded", "true");
    await expect.element(trace).toHaveAttribute("aria-expanded", "false");
    expect(screen.container.querySelectorAll('[data-slot="worker-delegation"]')).toHaveLength(2);
    await stack.click();
    expect(screen.container.querySelector("[data-work-step]")).toBeNull();
    await trace.click();
    const rows = screen.container.querySelectorAll("[data-work-step]");
    expect(rows).toHaveLength(6);
    const body = screen.container
      .querySelector('article[data-author="assistant"]')!
      .closest('[data-slot="conversation-timeline-row"]')!
      .getBoundingClientRect();
    for (const row of rows) {
      const bounds = row.getBoundingClientRect();
      expect(bounds.left).toBeCloseTo(body.left, 0);
      expect(bounds.right).toBeCloseTo(body.right, 0);
    }
    expect(
      screen.container.querySelectorAll('[data-work-step] [data-slot="worker-avatar"]'),
    ).toHaveLength(2);
    const message = screen.getByRole("button", { name: /Mira.*→ 书目助手.*已回复/ });
    await message.click();
    await expect.element(screen.getByText(/按章节排，保留每条标注的原始页码/)).toBeVisible();
    await expect.element(trace).toHaveAttribute("aria-expanded", "true");
    expect(screen.container.querySelector("dialog[open]")).toBeNull();
    await message.click();
    await screen.getByRole("button", { name: /派发.*核对书目.*进行中/ }).click();
    const task = screen.getByRole("dialog", { name: "核对书目" });
    await expect.element(task.getByText("exodus_start_worker")).toBeVisible();
    await expect.element(task.getByText(/按章节排，保留每条标注的原始页码/)).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await screen.getByRole("button", { name: "思考摘要" }).click();
    await expect.element(screen.getByText(/先从最近读完的三本书入手/)).toBeVisible();
    await screen.getByRole("button", { name: /read.*My Clippings.txt.*18 条标注/ }).click();
    await expect.element(screen.getByText(/《瓦尔登湖》\s+8 条/)).toBeVisible();
  });

  it("keeps the reading request reachable from a folded trace and the companion until resolved", async () => {
    await using screen = await openReadingWorkLog();
    const { trace, stack, activeWorkers } = readingControls(screen);
    await expect.element(trace).toHaveAttribute("aria-expanded", "false");
    expect(activeWorkers()).toHaveLength(2);
    await trace.click();
    const request = screen.getByRole("button", { name: /派发.*导出 Markdown.*待确认/ });
    await request.click();
    const dialog = screen.getByRole("dialog", { name: "导出 Markdown" });
    await expect.element(dialog).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(request).toBeVisible();
    await trace.click();
    await screen.getByRole("tab", { name: /Mira 正在核对书目/ }).click();
    await expect
      .poll(() => screen.container.querySelectorAll('[data-slot="companion-worker-row"]').length)
      .toBe(2);
    await screen
      .getByRole("dialog", { name: "伴侣小卡" })
      .getByRole("button", { name: /导出 Markdown.*待确认/ })
      .click();
    await expect.element(dialog).toBeVisible();
    await dialog.getByRole("button", { name: /拒绝|Deny/ }).click();
    await expect.element(request).not.toBeInTheDocument();
    expect(activeWorkers()).toHaveLength(1);
    await stack.click();
    await expect
      .poll(
        () =>
          screen.container.querySelector('[data-slot="worker-delegation"][data-status="cancelled"]')
            ?.textContent,
      )
      .toContain("导出 Markdown");
    await stack.click();
    await screen.getByRole("button", { name: /4 次工具调用.*运行中/ }).click();
    await expect.element(screen.getByText("已取消写入")).toBeVisible();
  });

  it("keeps an outstanding export separate from a finished answer in night mode", async () => {
    await page.viewport(1280, 860);
    await using screen = await render(
      <LabPage
        initial={{
          experiment: "work-log",
          variant: "nightfall",
          locale: "zh",
          timeMs: 30000,
        }}
      />,
      { router: false },
    );
    await expect.element(screen.getByText(/第四周，只留一页/)).toBeVisible();
    await expect.element(screen.getByRole("tab", { name: /Mira 等你确认导出/ })).toBeVisible();
    const portrait = () => screen.container.querySelector('[role="tab"] [data-island-portrait]');
    expect(portrait()?.getAttribute("data-pose")).toBe("wait");
    await screen.getByRole("button", { name: /2 个 Worker/ }).click();
    const exportTask = screen.getByRole("button", { name: /打开 Worker.*导出 Markdown/ });
    await exportTask.click();
    const dialog = screen.getByRole("dialog", { name: "导出 Markdown" });
    await dialog.getByRole("button", { name: /批准|Approve/ }).click();
    await expect.element(screen.getByRole("tab", { name: /Mira 已回复/ })).toBeVisible();
    expect(portrait()?.hasAttribute("data-pose")).toBe(false);
    expect(screen.container.querySelector('[role="tab"] [data-island-workers]')).toBeNull();
    expect(
      screen.container.querySelectorAll('[data-slot="worker-delegation"][data-status="completed"]'),
    ).toHaveLength(2);
    await exportTask.click();
    await expect.element(dialog).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await screen.getByRole("button", { name: /^4 次工具调用\s*已完成\s*9 秒$/ }).click();
    await expect.element(screen.getByText("已导出笔记")).toBeVisible();
  });

  it.each([
    [1000, "0 次工具调用", "思考中", "1 秒", "思考中"],
    [3100, "1 次工具调用", "运行中", "3 秒", "正在查找 *Clippings.txt"],
    [4900, "2 次工具调用", "运行中", "4 秒", "正在读取 My Clippings.txt"],
  ] as const)(
    "counts calls without counting thoughts at %i ms",
    async (timeMs, count, status, elapsed, activity) => {
      await using screen = await render(
        <LabPage initial={{ experiment: "work-log", variant: "celadon", locale: "zh", timeMs }} />,
        { router: false },
      );
      const summary = screen.getByRole("button", { name: [count, status, elapsed].join(" ") });
      await expect.element(summary).toBeVisible();
      const portrait = screen.container.querySelector('[role="tab"] [data-island-portrait]');
      expect(portrait?.getAttribute("data-pose")).toBe(timeMs === 1000 ? "think" : "read");
      expect(
        Array.from(
          summary.element().querySelectorAll("[data-work-duration], [data-work-line] > span"),
          (el) => el.textContent,
        ),
      ).toEqual(status === "思考中" ? [activity, elapsed] : ["已工作 " + elapsed, activity, count]);
      expect(screen.container.querySelector('[data-slot="worker-stack"]')).toBeNull();
    },
  );

  it("expands the companion at the solo conversation without moving the timeline or composer", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(
      <LabPage
        initial={{ experiment: "collage", variant: "celadon", locale: "zh", timeMs: 4100 }}
      />,
      { router: false },
    );
    const island = screen.getByRole("tab", { name: "Mira 正在回复" });
    await expect.element(island).toBeVisible();
    const rect = (selector: string) =>
      screen.container.querySelector(selector)!.getBoundingClientRect();
    const center = (selector: string) => {
      const area = rect(selector);
      return area.left + area.width / 2;
    };
    await expect
      .poll(() =>
        Math.abs(center('[role="tab"] [data-lab-island]') - center("[data-ex-activity-column]")),
      )
      .toBeLessThan(1);
    const name = rect('[role="tab"] [data-island-caption] > :first-child');
    const portrait = island.element().querySelector("[data-island-portrait]")!;
    expect(getComputedStyle(portrait).borderRadius).toBe("0px");
    expect(rect('[role="tab"] [data-island-portrait]').top).toBeGreaterThanOrEqual(
      island.element().getBoundingClientRect().top,
    );
    expect(rect('[role="tab"] [data-island-portrait]').bottom).toBeLessThan(name.top);
    expect(name.bottom).toBeLessThanOrEqual(rect('[role="tab"] [data-island-status]').top);
    const card = "[data-island-details]:popover-open";
    const composer = '[data-slot="composer-surface"]';
    expect(screen.container.querySelector(composer + ' [data-slot="context-ring"]')).toBeNull();
    expect(rect("[data-meter-toggle]").top).toBeGreaterThanOrEqual(rect(composer).bottom);
    const width = rect(list).width;
    const editor = rect(composer);
    await userEvent.click(island);
    await expect.element(screen.getByRole("dialog", { name: "伴侣小卡" })).toBeVisible();
    expect(Math.abs(center(card) - center("[data-ex-activity-column]"))).toBeLessThan(1);
    expect(
      screen.container.querySelector('[data-slot="companion-card"][data-status="ready"]'),
    ).toBeNull();
    expect(rect(list).width).toBe(width);
    expect(rect(composer).left).toBe(editor.left);
    expect(rect(composer).top).toBe(editor.top);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => screen.container.querySelector(card)).toBeNull();
  });

  it("keeps the island centered in the active merged conversation and hides it while reading", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(
      <LabPage
        initial={{ experiment: "collage", variant: "celadon", locale: "zh", timeMs: 4100 }}
      />,
      { router: false },
    );
    const solo = screen.getByRole("tab", { name: "Mira 正在回复" });
    const note = screen.getByRole("tab", { name: "阅读笔记" });
    const draft = screen.getByRole("textbox", { name: "消息输入框" });
    await draft.fill("明天再读");
    await userEvent.dragAndDrop(note, solo);
    const chat = screen.getByRole("tab", { name: "Mira", exact: true });
    await expect.element(note).toHaveAttribute("aria-selected", "true");
    const weight = (tab: Element) => Number(getComputedStyle(tab).fontWeight);
    expect(weight(note.element())).toBeGreaterThan(weight(chat.element()));
    const opener = screen.getByRole("button", { name: "Mira 正在回复" });
    await expect.element(opener).not.toBeInTheDocument();
    await userEvent.click(chat);
    await expect.element(draft).toHaveValue("明天再读");
    expect(weight(chat.element())).toBeGreaterThan(weight(note.element()));
    expect(screen.container.querySelector("[data-island-details]:popover-open")).toBeNull();
    await expect.element(opener).toBeVisible();
    const face = opener.element().getBoundingClientRect();
    const pane = screen.container
      .querySelector("[data-ex-activity-column]")!
      .getBoundingClientRect();
    expect(Math.abs(face.left + face.width / 2 - pane.left - pane.width / 2)).toBeLessThan(1);
    expect(chat.element().getBoundingClientRect().right).toBeLessThan(face.left);
    await userEvent.click(opener);
    const details = screen.getByRole("dialog", { name: "伴侣小卡" });
    await expect.element(details).toBeVisible();
    expect(details.element().getBoundingClientRect().left).toBeGreaterThan(
      note.element().getBoundingClientRect().right,
    );
    await userEvent.click(note);
    await expect.element(opener).not.toBeInTheDocument();
    await userEvent.keyboard("{Delete}");
    await expect.element(solo).toBeVisible();
    await expect.element(draft).toHaveValue("明天再读");
  });

  it("keeps agreements read-only and shares access settings with the pinned neighbor profile", async () => {
    await page.viewport(1300, 820);
    await using screen = await render(
      <LabPage
        initial={{ experiment: "collage", variant: "celadon", locale: "zh", timeMs: 4100 }}
      />,
      { router: false },
    );
    const draft = screen.getByRole("textbox", { name: "消息输入框" });
    await draft.fill("一起读下一章");
    const open = screen.getByRole("tab", { name: "Mira 正在回复" });
    const card = screen.getByRole("dialog", { name: "伴侣小卡" });
    await open.click();
    await card.getByRole("button", { name: /个人资料/ }).click();
    const sheet = page.getByRole("dialog", { name: "Mira · 个人资料" });
    const click = (name: RegExp) => sheet.getByRole("button", { name }).click();
    await expect.element(sheet.getByText("先弄清问题，再给出依据。")).toBeVisible();
    await expect.element(sheet.getByRole("textbox")).not.toBeInTheDocument();
    await expect.element(sheet.getByText(/这周想把 Kindle/)).toBeVisible();
    await sheet.getByText("改动记录 · v2").click();
    await click(/^回退上一版$/);
    await click(/^取消$/);
    await expect.element(sheet.getByText("先弄清问题，再给出依据。")).toBeVisible();
    await click(/^回退上一版$/);
    await click(/^确认$/);
    await expect.element(sheet.getByText("先弄清问题。", { exact: true })).toBeVisible();
    await click(/^回退上一版$/);
    await click(/^确认$/);
    await click(/^能力/);
    await sheet.getByRole("switch", { name: "阅读批注" }).click();
    await click(/Mira · 能力/);
    await click(/^项目权限/);
    await sheet.getByRole("switch", { name: /Field Notes/ }).click();
    await click(/Mira · 项目权限/);
    await click(/^自动化/);
    await sheet.getByRole("switch", { name: /周末阅读回顾/ }).click();
    await click(/^固定到右侧/);
    await expect.element(sheet).not.toBeInTheDocument();
    const profile = screen.getByRole("article", { name: "Mira", exact: true });
    await expect.element(profile.getByText("已启用 1 / 2")).toBeVisible();
    await expect.element(profile.getByText("Exodus · Field Notes")).toBeVisible();
    await expect.element(profile.getByText("先弄清问题，再给出依据。")).toBeVisible();
    await expect.element(profile.getByText(/变更审阅/)).toBeVisible();
    await expect.element(draft).toHaveValue("一起读下一章");
    await profile.getByRole("button", { name: /^能力/ }).click();
    await expect.element(profile.getByRole("switch", { name: "阅读批注" })).not.toBeChecked();
    await expect.element(profile.getByRole("switch", { name: "网页摘录" })).toBeChecked();
    await expect.element(profile.getByText("MCP")).toBeVisible();
  });

  it("adds a tab to the lower pane and closes only that pane, leaving the note and conversation intact", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(
      <LabPage
        initial={{ experiment: "collage", variant: "celadon", locale: "zh", timeMs: 4100 }}
      />,
      { router: false },
    );
    const note = screen.getByRole("textbox", { name: "笔记正文" });
    const draft = screen.getByRole("textbox", { name: "消息输入框" });
    await note.fill("上面的笔记");
    await draft.fill("消息草稿");
    await userEvent.click(screen.getByTestId("connected-tab-add").nth(2));
    await userEvent.click(page.getByRole("menuitem", { name: "书单" }));
    const books = screen.getByRole("heading", { name: "最近读完" });
    await expect.element(books).toBeVisible();
    expect(books.element().closest('[data-pane-id="week"]')).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "书单 的更多操作" }));
    await expect.element(page.getByRole("menuitem", { name: "关闭 书单" })).toBeVisible();
    await userEvent.click(page.getByRole("menuitem", { name: "关闭分区 2" }));
    await expect.element(books).not.toBeInTheDocument();
    await expect.element(screen.getByRole("tab", { name: "本周计划" })).not.toBeInTheDocument();
    await expect.element(note).toHaveValue("上面的笔记");
    await expect.element(draft).toHaveValue("消息草稿");
    await userEvent.dragAndDrop(
      screen.getByRole("tab", { name: "Mira 正在回复" }),
      screen.getByRole("heading", { name: "湖畔的清晨" }),
    );
    await expect.poll(() => draft.element().closest("[data-connected=panel]")).not.toBeNull();
    await expect.element(draft).toHaveValue("消息草稿");
    await expect.element(note).toHaveValue("上面的笔记");
    expect(draft.element().getBoundingClientRect().bottom).toBeLessThan(
      note.element().getBoundingClientRect().top,
    );
  });

  it("moves the conversation and its editor together, then restores a closed conversation from the main pane", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(
      <LabPage
        initial={{ experiment: "collage", variant: "nightfall", locale: "zh", timeMs: 4100 }}
      />,
      { router: false },
    );
    const draft = screen.getByRole("textbox", { name: "消息输入框" });
    const chat = screen.getByRole("tab", { name: /^Mira(?: |$)/ });
    await draft.fill("周末再读两章");
    const editor = draft.element();
    await userEvent.dragAndDrop(chat, screen.getByRole("tab", { name: "本周计划" }));
    await expect.poll(() => editor.closest('[data-pane-id="week"]')).not.toBeNull();
    expect(screen.container.querySelector('[role="tab"] [data-lab-island]')).toBeNull();
    await expect.element(draft).toHaveValue("周末再读两章");
    const addMain = screen.getByTestId("connected-tab-add").first();
    await userEvent.click(addMain);
    await userEvent.click(page.getByRole("menuitem", { name: "Mira 移到这里" }));
    await expect.poll(() => editor.closest("[data-ex-activity-column]")).not.toBeNull();
    await expect.element(screen.getByRole("tab", { name: "Mira 正在回复" })).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "简朴与专注" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Mira 的更多操作" }));
    await userEvent.click(page.getByRole("menuitem", { name: "关闭 Mira" }));
    await expect.element(chat).not.toBeInTheDocument();
    await userEvent.click(addMain);
    await userEvent.click(page.getByRole("menuitem", { name: "Mira", exact: true }));
    await expect.element(draft).toHaveValue("周末再读两章");
  });

  it.each([false, true])(
    "merges independent tabs with reduced motion set to %s",
    async (reducedMotion) => {
      await page.viewport(1440, 900);
      const root = document.documentElement;
      const previous = root.getAttribute("data-ex-reduced-motion");
      onTestFinished(() => {
        if (previous === null) root.removeAttribute("data-ex-reduced-motion");
        else root.setAttribute("data-ex-reduced-motion", previous);
      });
      root.setAttribute("data-ex-reduced-motion", String(reducedMotion));
      await using screen = await render(
        <LabPage
          initial={{ experiment: "collage", variant: "celadon", locale: "zh", timeMs: 4100 }}
        />,
        { router: false },
      );
      const tab = (name: string) => screen.getByRole("tab", { name, exact: true });
      const note = screen.getByRole("textbox", { name: "笔记正文" });
      await note.fill("保留这段");
      const from = tab("本周计划").element();
      const start = from.getBoundingClientRect();
      const end = tab("阅读笔记").element().getBoundingClientRect();
      const pointer = (type: string, x: number, y: number) =>
        new PointerEvent(type, {
          bubbles: true,
          isPrimary: true,
          pointerId: 23,
          pointerType: "mouse",
          button: 0,
          clientX: x,
          clientY: y,
        });
      from.dispatchEvent(pointer("pointerdown", start.left + 30, start.top + 14));
      window.dispatchEvent(pointer("pointermove", end.right - 12, end.top + 15));
      await expect
        .poll(() => screen.container.querySelector("[data-connected=drop-indicator]"))
        .not.toBeNull();
      expect(Boolean(screen.container.querySelector("[data-dock=fusion]"))).toBe(!reducedMotion);
      window.dispatchEvent(pointer("pointerup", end.right - 12, end.top + 15));
      await expect
        .poll(() => screen.container.querySelectorAll("[data-connected=panel]").length)
        .toBe(1);
      await expect.element(tab("本周计划")).toHaveAttribute("aria-selected", "true");
      await userEvent.click(tab("阅读笔记"));
      await expect.element(note).toHaveValue("保留这段");
      expect(screen.container.querySelector("[data-dock=fusion]")).toBeNull();
    },
  );

  it("separates the desk surfaces and snaps a detached note back by its title without losing edits", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(
      <LabPage
        initial={{ experiment: "collage", variant: "celadon", locale: "zh", timeMs: 4100 }}
      />,
      { router: false },
    );
    const note = screen.getByRole("textbox", { name: "笔记正文" });
    const plan = screen.getByRole("heading", { name: "简朴与专注" });
    await note.fill("留到周日");
    const area = (selector: string) =>
      screen.container.querySelector(selector)!.getBoundingClientRect();
    await expect
      .poll(() => area('[data-pane-id="notes"]').left - area("[data-ex-activity-column]").right)
      .toBeGreaterThan(6);
    await expect
      .poll(() => area('[data-pane-id="week"]').top - area('[data-pane-id="notes"]').bottom)
      .toBeGreaterThan(6);
    await userEvent.dragAndDrop(
      screen.getByRole("tab", { name: "阅读笔记" }),
      screen.getByRole("heading", { name: "每周节奏" }),
    );
    await expect.poll(() => note.element().closest("[data-ex-floating-pane]")).not.toBeNull();
    await expect.element(note).toHaveValue("留到周日");
    const floating = screen.container.querySelector<HTMLElement>("[data-ex-floating-title-text]")!;
    await userEvent.dragAndDrop(floating, plan);
    await expect.element(screen.getByRole("tab", { name: "阅读笔记" })).toBeVisible();
    await expect.element(note).toHaveValue("留到周日");
    expect(screen.container.querySelector("[data-ex-floating-pane]")).toBeNull();
    expect(note.element().getBoundingClientRect().bottom).toBeLessThan(
      plan.element().getBoundingClientRect().top,
    );
  });

  it("keeps the dock, checklist, note and message draft when comparing palettes", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(
      <LabPage
        initial={{ experiment: "collage", variant: "celadon", locale: "zh", timeMs: 4100 }}
      />,
      { router: false },
    );
    const note = screen.getByRole("textbox", { name: "笔记正文" });
    const draft = screen.getByRole("textbox", { name: "消息输入框" });
    const task = screen.getByRole("checkbox", { name: /合并重复/ });
    await note.fill("湖边");
    await draft.fill("读完再聊");
    await userEvent.click(task);
    const shell = screen.getByTestId("exodus-shell");
    const rail = () => getComputedStyle(shell.element()).getPropertyValue("--ex-rail");
    const initial = rail();
    await userEvent.keyboard("2");
    await expect.element(shell).toHaveAttribute("data-exodus-theme", "dark");
    expect(rail()).not.toBe(initial);
    expect(document.body.dataset.exodusTheme).toBe("dark");
    await expect.element(task).toBeChecked();
    await expect.element(note).toHaveValue("湖边");
    await expect.element(draft).toHaveValue("读完再聊");
    const addToNotes = screen.getByTestId("connected-tab-add").nth(1);
    await userEvent.click(addToNotes);
    await userEvent.click(page.getByRole("menuitem", { name: "书单" }));
    const books = screen.getByRole("heading", { name: "最近读完" });
    await expect.element(books).toBeVisible();
    // Palette shortcuts stay disabled until the menu releases keyboard focus.
    await expect.element(addToNotes).toHaveFocus();
    await userEvent.keyboard("1");
    await expect.element(screen.getByTestId("lab-frame-celadon")).toBeVisible();
    await expect.element(books).toBeVisible();
    await expect.element(task).toBeChecked();
    await userEvent.keyboard("3");
    await expect.element(screen.getByTestId("lab-frame-original")).toBeVisible();
    expect(rail()).toBe(getComputedStyle(document.body).getPropertyValue("--ex-rail"));
    // The split frames must actually be narrower than the sheet breakpoint.
    await page.viewport(1260, 900);
    await userEvent.keyboard("s");
    const original = screen.getByTestId("lab-frame-original");
    // A narrow workspace deliberately starts with the sheet hidden.
    const workbench = original.getByRole("button", { name: "工作台", exact: true });
    await expect.element(workbench).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(workbench);
    const sheet = original.getByRole("dialog", { name: "资源面板" });
    await expect.element(sheet).toBeVisible();
    await expect.poll(() => sheet.element().contains(document.activeElement)).toBe(true);
    // The narrower comparison frame turns its dock into a sheet. Global Lab
    // shortcuts must not run while that workspace owns keyboard focus.
    await userEvent.keyboard("2");
    await expect.element(screen.getByTestId("lab-frame-celadon")).toBeVisible();
    await expect.element(screen.getByTestId("lab-frame-nightfall")).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await expect.element(sheet).not.toBeInTheDocument();
    expect(document.activeElement?.closest('[role="dialog"]')).toBeNull();
    await userEvent.keyboard("2");
    await expect.element(original).toBeVisible();
    await expect.element(screen.getByTestId("lab-frame-nightfall")).toBeVisible();
    await expect.poll(() => screen.container.querySelectorAll("[data-lab-frame]").length).toBe(2);
  });

  it("uses the workspace shortcut from the editor and applies appearance changes to the same shell", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(
      <LabPage
        initial={{
          experiment: "streaming-reading",
          variant: "workspace",
          locale: "zh",
          theme: "ember",
          timeMs: 5200,
        }}
      />,
      { router: false },
    );
    const draft = screen.getByRole("textbox", { name: "消息输入框" });
    await draft.fill("等待继续输入");
    await userEvent.click(draft);
    await userEvent.keyboard("{Control>},{/Control}");
    const button = (name: string) => screen.getByRole("button", { name, exact: true });
    await userEvent.click(button("外观"));
    await userEvent.click(screen.getByRole("radio", { name: "青瓷" }));
    await userEvent.click(screen.getByRole("tab", { name: "适中" }));
    await userEvent.click(button("返回工作区"));
    await expect.element(draft).toHaveFocus();
    await expect.element(draft).toHaveValue("等待继续输入");
    const shell = screen.getByTestId("exodus-shell");
    await expect.element(shell).toHaveAttribute("data-exodus-theme", "grove");
    await expect.element(shell).toHaveAttribute("data-text-scale", "comfortable");
    expect(
      shell.element().querySelector('[data-slot="conversation-header-subject"]'),
    ).not.toBeNull();
  });

  it.each([
    ["streaming-reading", "workspace"],
    ["reading-desk", "page"],
    ["composable-space", "rail"],
  ])(
    "opens and closes workspace settings in %s without losing the draft",
    async (experiment, variant) => {
      await page.viewport(1440, 900);
      await using screen = await render(
        <LabPage initial={{ experiment, variant, locale: "zh", timeMs: 6500 }} />,
        { router: false },
      );
      const draft = screen.getByRole("textbox", { name: "消息输入框" });
      await draft.fill("保留这段草稿");
      const button = screen.getByTestId("shell-cluster-settings");
      await expect.element(button).toBeVisible();
      await userEvent.click(button);
      const dialog = screen.getByRole("dialog");
      await expect.element(dialog).toBeVisible();
      await expect.poll(() => dialog.element().contains(document.activeElement)).toBe(true);
      await userEvent.keyboard("1");
      await expect.element(screen.getByTestId("lab-frame-" + variant)).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(dialog).not.toBeInTheDocument();
      await expect.element(button).toHaveFocus();
      await expect.element(draft).toHaveValue("保留这段草稿");
    },
  );

  it("mounts each floating card in its own workspace and leaves the other card open", async () => {
    await page.viewport(1600, 900);
    await using screen = await render(
      <LabPage
        initial={{
          experiment: "reading-desk",
          variant: "page",
          locale: "zh",
          timeMs: 6900,
          layout: "split",
        }}
      />,
      { router: false },
    );
    const left = screen.getByTestId("lab-frame-corner");
    const right = screen.getByTestId("lab-frame-page");
    const button = { name: "伴侣小卡" };
    const card = '[data-slot="companion-card"][data-status="ready"]';
    await userEvent.click(left.getByRole("button", button));
    await expect.poll(() => left.element().querySelector(card)).not.toBeNull();
    expect(right.element().querySelector(card)).toBeNull();
    await userEvent.click(right.getByRole("button", button));
    await expect.poll(() => right.element().querySelector(card)).not.toBeNull();
    await userEvent.click(left.getByRole("button", button));
    await expect.poll(() => left.element().querySelector(card)).toBeNull();
    expect(right.element().querySelector(card)).not.toBeNull();
  });

  it("plays into the production transcript after StrictMode reattaches, and compares the same clock in the shell", async () => {
    await using screen = await openLab(0);
    const play = screen.getByTestId("lab-play");
    await expect.element(play).not.toBeInTheDocument();
    await userEvent.keyboard("f");
    await userEvent.click(play);
    await expect.poll(() => replyLength(screen.container), { timeout: 4000 }).toBeGreaterThan(6);
    const first = replyLength(screen.container);
    await expect
      .poll(() => replyLength(screen.container), { timeout: 4000 })
      .toBeGreaterThan(first);
    await userEvent.keyboard("k");
    await expect.element(play).toHaveAccessibleName("播放");
    await userEvent.keyboard("s");
    await expect.element(screen.getByTestId("exodus-shell")).toBeVisible();
    await expect.poll(() => screen.container.querySelectorAll(list).length).toBe(2);
    const frame = (id: string) => screen.getByTestId("lab-frame-" + id).element();
    await expect.poll(() => replyLength(frame("workspace")), { timeout: 4000 }).toBeGreaterThan(6);
    expect(replyLength(frame("workspace"))).toBe(replyLength(frame("glide")));
  });

  it("lets a reader scroll up during streaming and return to the live edge", async () => {
    await using screen = await openLab(6300);
    const viewport = () => screen.container.querySelector<HTMLElement>(list)!;
    const distance = () => viewport().scrollHeight - viewport().clientHeight - viewport().scrollTop;
    await expect.poll(() => viewport()?.scrollTop).toBeGreaterThan(140);
    await userEvent.keyboard("k");
    const height = viewport().scrollHeight;
    await expect.poll(() => viewport().scrollHeight).toBeGreaterThan(height);
    expect(screen.container.querySelector(latest)).toBeNull();
    viewport().dispatchEvent(new WheelEvent("wheel", { deltaY: -180, bubbles: true }));
    viewport().scrollTop = 30;
    await expect.poll(() => screen.container.querySelector(latest)).not.toBeNull();
    const pausedHeight = viewport().scrollHeight;
    await expect.poll(() => viewport().scrollHeight).toBeGreaterThan(pausedHeight);
    expect(viewport().scrollTop).toBeLessThan(80);
    await userEvent.click(screen.container.querySelector<HTMLButtonElement>(latest)!);
    await expect.poll(distance).toBeLessThan(3);
  });

  it("settles the final streaming edge but never returns a reader who scrolled away", async () => {
    for (const readerScrolls of [false, true]) {
      await using screen = await openLab(STREAM_SCHEDULES.zh.durationMs - 4000);
      const viewport = () => screen.container.querySelector<HTMLElement>(list)!;
      const distance = () =>
        viewport().scrollHeight - viewport().clientHeight - viewport().scrollTop;
      await expect.poll(() => viewport()?.scrollTop).toBeGreaterThan(100);
      await userEvent.keyboard("k");
      await expect
        .poll(() => screen.container.querySelector(".chat-markdown[data-streaming]"))
        .not.toBeNull();
      if (readerScrolls) {
        viewport().dispatchEvent(new WheelEvent("wheel", { deltaY: -180, bubbles: true }));
        viewport().scrollTop = 30;
        await expect.poll(() => screen.container.querySelector(latest)).not.toBeNull();
      }
      await expect
        .poll(() => screen.container.querySelector(".chat-markdown[data-streaming]"), {
          timeout: 12000,
        })
        .toBeNull();
      if (readerScrolls) {
        expect(viewport().scrollTop).toBeLessThan(80);
        expect(screen.container.querySelector(latest)).not.toBeNull();
      } else {
        await expect.poll(distance, { timeout: 3000 }).toBeLessThan(3);
      }
    }
  });

  it("keeps the production editor usable beside a docked card and isolates drafts by experiment", async () => {
    await page.viewport(1440, 900);
    const htmlTheme = document.documentElement.dataset.exodusTheme;
    await using screen = await render(
      <LabPage
        initial={{
          experiment: "reading-desk",
          variant: "page",
          theme: "dark",
          locale: "zh",
          timeMs: 11000,
        }}
      />,
      { router: false },
    );
    const draft = screen.getByRole("textbox", { name: "消息输入框" });
    await expect.element(draft).toBeVisible();
    const height = draft.element().getBoundingClientRect().height;
    await draft.fill("第一行\n第二行\n第三行");
    await expect.poll(() => draft.element().getBoundingClientRect().height).toBeGreaterThan(height);
    await userEvent.click(screen.getByRole("button", { name: "选择模型与推理强度" }));
    expect(document.documentElement.dataset.exodusTheme).toBe(htmlTheme);
    expect(document.body.dataset.exodusTheme).toBe("dark");
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "伴侣小卡" }));
    const notes = screen.getByRole("button", { name: "同步设计笔记" });
    const card = () =>
      screen.container.querySelector('[data-slot="companion-card"][data-status="ready"]');
    await expect
      .poll(
        () =>
          card() &&
          card()!.getBoundingClientRect().top >= notes.element().getBoundingClientRect().bottom,
      )
      .toBe(true);
    await userEvent.click(notes);
    await expect.element(screen.getByRole("heading", { name: "同步设计笔记" })).toBeVisible();
    await userEvent.keyboard("1");
    await expect.element(screen.getByTestId("lab-frame-corner")).toBeVisible();
    await expect.element(draft).toHaveValue("第一行\n第二行\n第三行");
    await userEvent.keyboard("f");
    await userEvent.click(screen.getByTestId("lab-option-composable-space"));
    await expect.element(draft).toHaveValue("");
  });

  it("submits locally through the real composer and starts another sample reply", async () => {
    await using screen = await openLab(STREAM_SCHEDULES.zh.durationMs);
    const draft = screen.getByRole("textbox", { name: "消息输入框" });
    await draft.fill("检查草稿 kfrs12");
    await userEvent.click(screen.getByRole("button", { name: "发送", exact: true }));
    await expect.element(draft).toHaveValue("");
    await expect.element(screen.getByText("检查草稿 kfrs12")).toBeVisible();
    await expect.poll(() => replyLength(screen.container), { timeout: 4000 }).toBeGreaterThan(6);
    const first = replyLength(screen.container);
    await expect
      .poll(() => replyLength(screen.container), { timeout: 4000 })
      .toBeGreaterThan(first);
  });
});
