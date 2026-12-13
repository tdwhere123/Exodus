import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { LabPage } from "~/gallery/lab/LabPage";
import { render } from "../../render";

it("applies the available default to new neighbors without changing open conversations", async () => {
  await page.viewport(1360, 860);
  await using screen = await render(
    <LabPage initial={{ experiment: "collage", variant: "celadon", locale: "zh", timeMs: 8100 }} />,
    { router: false },
  );
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const current = button("选择模型与推理强度");
  const setting = screen.getByRole("combobox", { name: "默认模型" });
  const dialog = page.getByRole("dialog", { name: "新建邻伴" });
  const preset = dialog.getByRole("combobox", { name: "默认模型" });
  await button("设置").click();
  await button("模型与 Pi 运行时").click();
  await setting.click();
  await page.getByRole("option", { name: /Claude Sonnet 5\.5/ }).click();
  await button("返回工作区").click();
  await expect.element(current.getByText("Claude Opus 5.5", { exact: true })).toBeInTheDocument();

  await button("创建 Bot").click();
  await expect.element(preset).toHaveTextContent("Claude Sonnet 5.5");
  await preset.click();
  await expect.element(page.getByRole("option", { name: "Claude Opus 5.5" })).toBeVisible();
  await page.getByRole("option", { name: "Claude Sonnet 5.5" }).click();
  await dialog.getByRole("textbox", { name: "名字" }).fill("小满");
  await dialog.getByRole("button", { name: "创建并见面" }).click();
  await expect.element(current.getByText("Claude Sonnet 5.5", { exact: true })).toBeInTheDocument();

  await button("设置").click();
  await button("模型与 Pi 运行时").click();
  await expect.element(setting).toHaveTextContent("Claude Sonnet 5.5");
  await screen.getByTestId("provider-row-anthropic").getByRole("button").first().click();
  await screen.getByRole("switch", { name: "在模型选择器中显示 Claude Sonnet 5.5" }).click();
  await expect.element(setting).toHaveTextContent("Claude Opus 5.5");
  await button("返回工作区").click();
  await expect.element(current.getByText("Claude Sonnet 5.5", { exact: true })).toBeInTheDocument();
  await button("创建 Bot").click();
  await expect.element(preset).toHaveTextContent("Claude Opus 5.5");
  await preset.click();
  await expect.element(page.getByRole("option", { name: "Claude Opus 5.5" })).toBeVisible();
  await expect
    .element(page.getByRole("option", { name: "Claude Sonnet 5.5" }))
    .not.toBeInTheDocument();
});

it.each(["celadon", "nightfall"] as const)(
  "opens a fresh conversation without importing a sample or losing the previous draft in %s",
  async (variant) => {
    await page.viewport(1360, 860);
    await using screen = await render(
      <LabPage initial={{ experiment: "work-log", variant, locale: "zh", timeMs: 8100 }} />,
      { router: false },
    );
    const draft = screen.getByRole("textbox", { name: "消息输入框" });
    await draft.fill("Mira 的草稿");
    const create = screen.getByRole("button", { name: "创建 Bot" });
    await create.click();
    const dialog = page.getByRole("dialog", { name: "新建邻伴" });
    const name = dialog.getByRole("textbox", { name: "名字" });
    const submit = dialog.getByRole("button", { name: "创建并见面" });
    await name.fill("  ");
    await expect.element(submit).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    await expect.element(draft).toHaveValue("Mira 的草稿");
    await create.click();
    await expect.element(name).toHaveValue("");
    await dialog.getByRole("button", { name: "Clara 头像" }).click();
    await name.fill("小满");
    await dialog.getByRole("combobox", { name: "默认模型" }).click();
    await page.getByRole("option", { name: "Claude Sonnet 5.5" }).click();
    await submit.click();
    await expect.element(screen.getByText("你好，我是小满。")).toBeVisible();
    await expect.element(draft).toHaveValue("");
    const portrait = screen.getByRole("button", { name: "小满 的伴侣小卡" });
    await expect.element(portrait).toBeVisible();
    await expect.element(screen.getByText("Claude Sonnet 5.5").first()).toBeVisible();
    await portrait.click();
    const card = screen.getByRole("dialog", { name: "伴侣小卡" });
    await expect.element(card.getByText("初次见面")).toBeVisible();
    await card.getByRole("button", { name: /个人资料/ }).click();
    const profile = page.getByRole("dialog", { name: "小满 · 个人资料" });
    await expect.element(profile.getByText("暂无约定")).toBeVisible();
    await expect.element(profile.getByText("一起聊过")).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    const userMessages = () =>
      Array.from(
        draft
          .element()
          .closest("[data-desk-chat]")!
          .querySelectorAll('[data-author="user"] .chat-markdown'),
        (element) => element.textContent,
      );
    await draft.fill("叫我阿禾吧。");
    await userEvent.keyboard("{Enter}");
    await expect.poll(userMessages).toEqual(["叫我阿禾吧。"]);
    await expect.element(screen.getByText("你好，很高兴认识你。今天想从哪里聊起？")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "小满 已回复" })).toBeVisible();
    await screen.getByRole("tab", { name: "Mira", exact: true }).click();
    await expect.element(draft).toHaveValue("Mira 的草稿");
    await screen.getByRole("tab", { name: "小满", exact: true }).click();
    await expect.poll(userMessages).toEqual(["叫我阿禾吧。"]);
  },
);
