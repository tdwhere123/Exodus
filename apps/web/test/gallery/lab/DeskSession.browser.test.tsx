import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { LabPage } from "~/gallery/lab/LabPage";
import { render } from "../../render";

async function openLab(experiment: string, variant: string) {
  await page.viewport(2640, 1040);
  return render(
    <LabPage initial={{ experiment, variant, locale: "zh", focus: false, timeMs: 8100 }} />,
    { router: false },
  );
}

it("keeps the Queue setting across language and layout changes", async () => {
  await using screen = await openLab("collage", "celadon");
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const queue = screen.getByRole("tab", { name: "排队发送" });
  await button("设置").click();
  await button("通用").click();
  await queue.click();
  await expect.element(queue).toHaveAttribute("aria-selected", "true");
  await button("返回工作区").click();
  await screen.getByTestId("lab-option-en").click();
  await screen.getByTestId("lab-option-split").click();
  await expect.element(screen.getByTestId("lab-frame-original")).toBeVisible();
  await screen.getByTestId("lab-option-single").click();
  await screen.getByTestId("lab-option-zh").click();
  await button("设置").click();
  await button("通用").click();
  await expect.element(queue).toHaveAttribute("aria-selected", "true");
});

it("keeps edited documents and the selected conversation across language and layout changes", async () => {
  await using screen = await openLab("collage", "celadon");
  const note = screen.getByRole("tab", { name: "阅读笔记", exact: true });
  const plan = screen.getByRole("tab", { name: "本周计划", exact: true });
  await expect.element(note).toBeVisible();
  await expect.element(plan).toBeVisible();
  await screen.getByRole("textbox", { name: "笔记正文" }).fill("湖边随笔");
  await screen.getByRole("checkbox", { name: /合并重复/ }).click();
  await screen.getByRole("button", { name: /^Ren/ }).click();
  await screen.getByRole("textbox", { name: "消息输入框" }).fill("问问 Ren");
  await screen.getByTestId("lab-option-en").click();
  const desk = screen.getByTestId("lab-frame-celadon");
  await expect.element(desk.getByText("Where should I start tomorrow?")).toBeVisible();
  await expect.element(desk.getByRole("tab", { name: "Reading notes" })).toBeVisible();
  await expect.element(desk.getByRole("tab", { name: "Weekly plan" })).toBeVisible();
  await expect.element(desk.getByRole("textbox", { name: "Note text" })).toHaveValue("湖边随笔");
  await screen.getByTestId("lab-option-split").click();
  await expect.element(screen.getByTestId("lab-frame-original")).toBeVisible();
  await expect
    .element(desk.getByRole("textbox", { name: "Message composer" }))
    .toHaveValue("问问 Ren");
  await expect.element(desk.getByRole("checkbox", { name: /Merge duplicate/ })).toBeChecked();
  await screen.getByTestId("lab-option-single").click();
  await screen.getByTestId("lab-option-zh").click();
  await expect.element(note).toBeVisible();
  await expect.element(plan).toBeVisible();
  await expect.element(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue("湖边随笔");
  await expect.element(screen.getByRole("textbox", { name: "消息输入框" })).toHaveValue("问问 Ren");
});

it("isolates independently created neighbors with the same local ID and retains the primary desk", async () => {
  await using screen = await openLab("work-log", "nightfall");
  async function create(variant: string, name: string) {
    const frame = screen.getByTestId("lab-frame-" + variant);
    await frame.getByRole("button", { name: "创建 Bot" }).click();
    const dialog = page.getByRole("dialog", { name: "新建邻伴" });
    await dialog.getByRole("textbox", { name: "名字" }).fill(name);
    await dialog.getByRole("button", { name: "创建并见面" }).click();
    await expect.element(frame.getByText("你好，我是" + name + "。")).toBeVisible();
    return frame.getByRole("textbox", { name: "消息输入框" });
  }
  const primary = await create("nightfall", "白露");
  await primary.fill("白露的草稿");
  await screen.getByTestId("lab-option-split").click();
  const comparison = await create("celadon", "小满");
  await expect.element(comparison).toHaveValue("");
  await comparison.fill("小满的草稿");
  await expect.element(primary).toHaveValue("白露的草稿");
  await screen.getByTestId("lab-option-single").click();
  await screen.getByTestId("lab-option-en").click();
  await expect.element(screen.getByText("Hi, I’m 白露.")).toBeVisible();
  await expect
    .element(screen.getByRole("textbox", { name: "Message composer" }))
    .toHaveValue("白露的草稿");
});

it("translates the preset branch tab and its source without remounting the draft", async () => {
  await using screen = await openLab("work-log", "celadon");
  const branch = screen.getByRole("tab", { name: "书摘怎么分类", exact: true });
  const anchor = screen.getByRole("button", { name: "打开分支「书摘怎么分类」", exact: true });
  const draft = screen.getByRole("textbox", { name: "消息输入框" }).nth(1);
  await anchor.click();
  await expect.element(branch).toHaveAttribute("aria-selected", "true");
  await draft.fill("整理摘录");
  await screen.getByTestId("lab-option-en").click();
  await expect
    .element(screen.getByRole("tab", { name: "Organizing highlights", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(screen.getByRole("button", { name: "Open branch Organizing highlights", exact: true }))
    .toBeVisible();
  await screen.getByTestId("lab-option-zh").click();
  await expect.element(branch).toHaveAttribute("aria-selected", "true");
  await expect.element(draft).toHaveValue("整理摘录");
});

it("keeps a new branch beside its source when switching language and comparing desks", async () => {
  await using screen = await openLab("work-log", "celadon");
  const desk = screen.getByTestId("lab-frame-celadon");
  const editors = desk.getByRole("textbox", { name: "消息输入框" });
  await editors.first().fill("主线");
  const start = desk.getByRole("button", { name: "从这里分支", exact: true });
  await start.hover();
  await start.click();
  await editors.nth(1).fill("分支");
  await screen.getByTestId("lab-option-en").click();
  await screen.getByTestId("lab-option-split").click();
  await expect
    .element(desk.getByRole("button", { name: "Return to the conversation with Mira" }))
    .toBeVisible();
  await screen.getByTestId("lab-option-single").click();
  await screen.getByTestId("lab-option-zh").click();
  await expect.element(editors.first()).toHaveValue("主线");
  await expect.element(editors.nth(1)).toHaveValue("分支");
});

it("shares a single replay draft across timeline presentations until the experiment changes", async () => {
  await using screen = await openLab("streaming-reading", "glide");
  const draft = screen.getByRole("textbox", { name: "消息输入框" });
  await draft.fill("同一场回放");
  await screen.getByTestId("lab-option-split").click();
  const workspace = screen.getByTestId("lab-frame-workspace");
  await expect
    .element(workspace.getByRole("textbox", { name: "消息输入框" }))
    .toHaveValue("同一场回放");
  await screen.getByTestId("lab-option-single").click();
  await screen.getByTestId("lab-option-collage").click();
  await expect.element(draft).toHaveValue("");
});
