import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { LabPage } from "~/gallery/lab/LabPage";
import { render, type Screen } from "../../render";

const palettes = ["celadon", "nightfall"] as const;

async function openDesk(variant: (typeof palettes)[number]) {
  await page.viewport(1360, 860);
  return render(
    <LabPage initial={{ experiment: "work-log", variant, locale: "zh", timeMs: 8100 }} />,
    { router: false },
  );
}

async function inviteNeighbors(screen: Screen) {
  await screen.getByRole("button", { name: "创建聊天室", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新建聊天室" });
  const submit = dialog.getByRole("button", { name: "创建聊天室" });
  await dialog.getByRole("textbox", { name: "聊天室名称" }).fill("周末读书会");
  await expect.element(submit).toBeDisabled();
  const lead = dialog.getByRole("combobox", { name: "协调者" });
  const invite = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
  await invite("Ren");
  await expect.element(lead).toHaveTextContent("自动 · Ren");
  await invite("Xi");
  await invite("Mira");
  await expect.element(lead).toHaveTextContent("自动 · Mira");
  return { invite, lead, submit };
}

it.each(palettes)(
  "recovers the coordinator and keeps the main and @everyone Room drafts separate in %s",
  async (variant) => {
    await using screen = await openDesk(variant);
    const draft = screen.getByRole("textbox", { name: "消息输入框" });
    await draft.fill("给 Mira 的草稿");
    const { lead, invite, submit } = await inviteNeighbors(screen);
    await lead.click();
    await page.getByRole("option", { name: "Xi", exact: true }).click();
    await invite("Xi");
    await expect.element(lead).toHaveTextContent("自动 · Mira");
    await invite("Xi");
    await submit.click();
    await expect.element(draft).toHaveValue("");
    await expect.element(screen.getByRole("group", { name: "默认接话人：Mira" })).toBeVisible();
    await draft.fill("@");
    await page.getByRole("option", { name: /所有人/ }).click();
    for (const person of ["Mira", "Ren", "Xi"])
      await expect
        .element(screen.getByRole("button", { name: "从接收方移除 " + person }))
        .toBeVisible();
    await screen.getByRole("button", { name: "从接收方移除 Mira" }).click();
    await expect
      .element(screen.getByRole("button", { name: "从接收方移除 Mira" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "从接收方移除 Ren" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "从接收方移除 Xi" })).toBeVisible();
    await draft.fill("房间草稿");
    await screen.getByRole("tab", { name: "Mira", exact: true }).click();
    await expect.element(draft).toHaveValue("给 Mira 的草稿");
    await screen.getByRole("tab", { name: "周末读书会", exact: true }).click();
    await expect.element(draft).toHaveValue("房间草稿");
  },
);

it.each(palettes)(
  "routes a Room message to selected neighbors and the next to its coordinator in %s",
  async (variant) => {
    await using screen = await openDesk(variant);
    const { submit } = await inviteNeighbors(screen);
    await submit.click();
    const draft = screen.getByRole("textbox", { name: "消息输入框" });
    await expect.element(draft).toHaveValue("");
    const room = () => screen.container.querySelector("[data-room-chat]");
    const participants = () =>
      Array.from(room()!.querySelectorAll("article"), (node) => node.getAttribute("aria-label"));
    await expect.element(screen.getByRole("group", { name: "默认接话人：Mira" })).toBeVisible();
    expect(participants()).toEqual([]);
    const ask = (name: string) => screen.getByRole("button", { name, exact: true }).last().click();
    await ask("Ren");
    await ask("Xi");
    await draft.fill("周末一起读《瓦尔登湖》，你们想怎么安排？");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByRole("img", { name: "Xi 思考中" })).toBeVisible();
    expect(participants()).toEqual(["Ren", "Xi"]);
    const replyTops = () =>
      Array.from(room()!.querySelectorAll("article"), (node) => node.getBoundingClientRect().top);
    const waiting = replyTops();
    await expect.element(screen.getByRole("img", { name: "Ren 正在回复" })).toBeVisible();
    await expect.element(screen.getByRole("img", { name: "Ren 已回复" })).toBeVisible();
    await expect.element(screen.getByRole("img", { name: "Xi 已回复" })).toBeVisible();
    expect(replyTops()).toEqual(waiting);
    expect(participants()).toEqual(["Ren", "Xi"]);
    await expect.element(screen.getByRole("group", { name: "默认接话人：Mira" })).toBeVisible();
    await draft.fill("把两个想法合在一起吧。");
    const followUp = screen.getByRole("button", { name: "接着问 Ren" });
    await followUp.click();
    await followUp.click();
    await expect.element(draft).toHaveFocus();
    await expect.element(draft).toHaveValue("把两个想法合在一起吧。");
    const remove = (name: string) =>
      screen.getByRole("button", { name: "从接收方移除 " + name }).click();
    await screen.getByRole("button", { name: "选择收件人" }).click();
    await expect.element(page.getByRole("menuitemcheckbox", { name: "Ren" })).toBeChecked();
    await page.getByRole("menuitemcheckbox", { name: "Xi" }).click();
    await userEvent.keyboard("{Escape}");
    await remove("Xi");
    await remove("Ren");
    await expect.element(screen.getByRole("group", { name: "默认接话人：Mira" })).toBeVisible();
    await draft.click();
    await userEvent.keyboard("{Enter}");
    await expect.poll(participants).toEqual(["Ren", "Xi", "Mira"]);
    await expect.element(screen.getByRole("img", { name: "Mira 已回复" })).toBeVisible();
  },
);
