import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { LabPage } from "~/gallery/lab/LabPage";
import { render } from "../../render";

async function desk() {
  await page.viewport(1280, 800);
  return render(
    <LabPage
      initial={{ experiment: "collage", variant: "nightfall", locale: "zh", timeMs: 4100 }}
    />,
    { router: false },
  );
}

const action = (name: string) => page.getByRole("menuitem", { name, exact: true });

it("keeps drafts and pane content across desktop preview controls and omits them on phones", async () => {
  await using screen = await desk();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const draft = screen.getByRole("textbox", { name: "消息输入框" });
  const note = screen.getByRole("textbox", { name: "笔记正文" });
  await draft.fill("待回复");
  await note.fill("未完的笔记");
  await button("还原窗口").click();
  await button("最大化窗口").click();
  await button("最小化窗口").click();
  await button("还原预览").click();
  await expect.element(draft).toHaveValue("待回复");
  await button("关闭窗口").click();
  await button("重新打开预览").click();
  await expect.element(note).toHaveValue("未完的笔记");
  await expect.element(draft).toHaveValue("待回复");
  await page.viewport(390, 800);
  await expect.element(button("关闭窗口")).not.toBeInTheDocument();
});

it("keeps pane and selected tab close actions visible without moving titles and protects the sole main tab", async () => {
  await using screen = await desk();
  const close = (name: string) => screen.getByRole("button", { name: "关闭 " + name, exact: true });
  const week = screen.getByRole("tab", { name: "本周计划" });
  const note = screen.getByRole("tab", { name: "阅读笔记" });
  const titleLeft = () => week.element().getBoundingClientRect().left;
  const opacity = (el: Element) => getComputedStyle(el).opacity;
  await expect.element(close("Mira")).not.toBeInTheDocument();
  await note.hover();
  const controls = close("本周计划").element().parentElement!;
  await expect.poll(() => opacity(controls)).toBe("1");
  const left = titleLeft();
  await week.hover();
  await expect.poll(() => opacity(controls)).toBe("1");
  expect(titleLeft()).toBe(left);
  await screen.getByTestId("connected-tab-add").nth(2).click();
  await action("Xi").click();
  const draft = screen.getByRole("textbox", { name: "消息输入框" }).nth(1);
  await draft.fill("明天去湖边吧");
  await note.hover();
  await expect.poll(() => opacity(close("本周计划").element())).toBe("0");
  await expect.poll(() => opacity(close("Xi").element())).toBe("1");
  await week.hover();
  await expect.poll(() => opacity(close("本周计划").element())).toBe("1");
  await close("本周计划").click();
  await expect.element(week).not.toBeInTheDocument();
  await expect.element(draft).toHaveValue("明天去湖边吧");
  const chat = screen.getByRole("tab", { name: /^Xi/ });
  await chat.hover();
  await expect.element(close("Xi")).toBeVisible();
  const add = screen.getByTestId("connected-tab-add").nth(2);
  expect(add.element().getBoundingClientRect().right).toBeLessThanOrEqual(
    screen.getByRole("button", { name: "Xi 的更多操作" }).element().getBoundingClientRect().left,
  );
  await close("Xi").click();
  await expect.element(chat).not.toBeInTheDocument();
  await expect.element(note).toBeVisible();
  await expect.element(screen.getByRole("tab", { name: /^Mira/ })).toBeVisible();
});

it("returns from lower-pane focus to live controls, splits the selected tab and restores the original width on merge", async () => {
  await using screen = await desk();
  const more = (name: string) => screen.getByRole("button", { name: name + " 的更多操作" });
  const note = screen.getByRole("textbox", { name: "笔记正文" });
  await note.fill("湖边");
  const column = () =>
    screen.container.querySelector("[data-ex-resources-column]")!.getBoundingClientRect().width;
  const single = column();
  await more("本周计划").click();
  await action("专注阅读").click();
  await expect.element(screen.getByRole("heading", { name: "简朴与专注" })).toBeVisible();
  await screen.getByRole("button", { name: "退出专注" }).click();
  expect(screen.container.querySelector("[data-ex-focus-stage]")).toBeNull();
  await screen.getByTestId("connected-tab-add").nth(2).click();
  await expect.element(action("本周计划")).not.toBeInTheDocument();
  await action("书单").click();
  await more("书单").click();
  await action("向右拆分").click();
  await expect.poll(column).toBeGreaterThan(single + 150);
  await page.viewport(1024, 768);
  const rail = () =>
    screen.container.querySelector("[data-ex-nav-rail]")!.getBoundingClientRect().width;
  await expect.poll(rail).toBeLessThan(80);
  await expect.poll(column).toBeGreaterThan(500);
  await page.viewport(1280, 800);
  await expect.poll(rail).toBeGreaterThan(200);
  await expect.element(screen.getByRole("heading", { name: "简朴与专注" })).toBeVisible();
  await more("书单").click();
  await action("并入 本周计划").click();
  await expect
    .element(screen.getByRole("tab", { name: "书单" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.poll(column).toBeCloseTo(single, 0);
  await more("书单").click();
  await action("关闭 书单").click();
  await expect
    .element(screen.getByRole("tab", { name: "本周计划" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(note).toHaveValue("湖边");
});

it("restores minimized views from the shell without covering the composer or replacing the note editor", async () => {
  await using screen = await desk();
  const note = screen.getByRole("textbox", { name: "笔记正文" });
  await note.fill("星期五再读");
  const original = note.element();
  const minimize = async (name: string) => {
    await screen.getByRole("button", { name: name + " 的更多操作" }).click();
    await action("浮动").click();
    await screen.getByRole("button", { name: "最小化", exact: true }).click();
  };
  await minimize("阅读笔记");
  const restore = screen.getByRole("button", { name: "还原窗口 阅读笔记" });
  await expect.element(restore).toBeVisible();
  expect(restore.element().closest("[data-ex-shell-topbar]")).not.toBeNull();
  const attach = screen.getByRole("button", { name: "添加附件" }).element();
  const box = attach.getBoundingClientRect();
  expect(attach.contains(document.elementFromPoint(box.x + box.width / 2, box.bottom - 2))).toBe(
    true,
  );
  await minimize("本周计划");
  const menu = screen.getByRole("button", { name: "还原窗口 (2)" });
  const restoreNote = action("阅读笔记");
  await menu.click();
  await expect.element(restoreNote).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(menu).toHaveFocus();
  await expect.element(menu).toHaveAttribute("aria-expanded", "false");
  // Focus returns immediately; the closing popup may still be mounted for its exit motion.
  await expect
    .poll(() => document.querySelector('[data-slot="menu-popup"][aria-label="还原窗口"]'))
    .toBeNull();
  await menu.click();
  await expect.element(menu).toHaveAttribute("aria-expanded", "true");
  await restoreNote.click();
  await expect.element(note).toHaveValue("星期五再读");
  expect(note.element()).toBe(original);
  await expect.element(screen.getByRole("button", { name: "还原窗口 本周计划" })).toBeVisible();
  await screen.getByRole("button", { name: "停靠回去" }).click();
  await expect.element(screen.getByRole("tab", { name: "阅读笔记" })).toBeVisible();
  expect(note.element()).toBe(original);
  await screen.getByRole("button", { name: "还原窗口 本周计划" }).click();
  await expect.element(screen.getByRole("button", { name: "停靠回去" })).toBeVisible();
  expect(screen.container.querySelector("[data-ex-restore-slot]")).toBeNull();
});
