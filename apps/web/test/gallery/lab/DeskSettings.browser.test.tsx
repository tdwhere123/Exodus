import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { LabPage } from "~/gallery/lab/LabPage";
import { render } from "../../render";

async function desk() {
  await page.viewport(1280, 900);
  return render(
    <LabPage initial={{ experiment: "collage", variant: "celadon", locale: "zh", timeMs: 8100 }} />,
    { router: false },
  );
}

it("installs only after confirming, retains Bot choices across settings and clears them on removal", async () => {
  await using screen = await desk();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const tab = (name: string) => screen.getByRole("tab", { name, exact: true });
  const mira = screen.getByRole("switch", { name: "Mira", exact: true });
  await button("设置").click();
  await button("插件与技能").click();
  await tab("技能").click();
  await button("安装 · 每周回顾").click();
  await mira.click();
  await button("取消").click();
  await button("安装 · 每周回顾").click();
  await expect.element(mira).not.toBeChecked();
  await mira.click();
  await button("安装到预览").click();
  await button("返回工作区").click();
  await screen.getByRole("tab", { name: /^Mira .*回复/ }).click();
  const card = screen.getByRole("dialog", { name: "伴侣小卡" });
  await card.getByRole("button", { name: /个人资料/ }).click();
  const profile = page.getByRole("dialog", { name: "Mira · 个人资料" });
  await profile.getByRole("button", { name: /^能力/ }).click();
  await expect.element(profile.getByRole("switch", { name: "每周回顾" })).toBeChecked();
  await profile.getByRole("button", { name: "管理插件与技能" }).click();
  await expect.element(profile).not.toBeInTheDocument();
  await tab("技能").click();
  await button("配置 · 每周回顾").click();
  await expect.element(mira).toBeChecked();
  await button("卸载").click();
  await button("确认卸载").click();
  await button("安装 · 每周回顾").click();
  await expect.element(mira).not.toBeChecked();
  await tab("MCP").click();
  await button("安装 · 本地资料库").click();
  const url = screen.getByRole("textbox", { name: "服务地址" });
  await url.fill("not a URL");
  await expect.element(button("安装到预览")).toBeDisabled();
  await url.fill("https://library.example.com/mcp");
  await button("安装到预览").click();
  await button("配置 · 本地资料库").click();
  await expect.element(url).toHaveValue("https://library.example.com/mcp");
});

it("keeps the editable mail example separate from authorization, subscriptions and automations", async () => {
  await using screen = await desk();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await button("设置").click();
  await button("监听与自动化").click();
  const hostRequired = screen.getByText("连接到工作区主机后才能管理外部账号。", {
    exact: true,
  });
  const signIn = button("开始登录");
  const subscribe = button("订阅");
  await expect.element(hostRequired).toBeVisible();
  await expect.element(button("Gmail")).not.toBeInTheDocument();
  await expect.element(signIn).not.toBeInTheDocument();

  await screen.getByText("示例 · 只关注出版社发来的新邮件", { exact: true }).click();
  const label = screen.getByRole("textbox", { name: "标签 ID（选填）", exact: true });
  const sender = screen.getByRole("textbox", { name: "发件人（选填）", exact: true });
  await expect
    .element(screen.getByRole("combobox", { name: "已连接的 Gmail 账号", exact: true }))
    .toHaveTextContent("示例邮箱");
  await expect.element(label).toHaveValue("INBOX");
  await expect.element(sender).toHaveValue("editor@example.com");
  await label.fill("PUBLISHERS");
  await expect.element(label).toHaveValue("PUBLISHERS");
  await expect
    .element(screen.getByText("邮件是个人观察来源。只有另行授权，Bot 才能读取。"))
    .toBeVisible();
  await expect.element(hostRequired).toBeVisible();
  await expect.element(signIn).not.toBeInTheDocument();
  await expect.element(subscribe).toBeVisible();

  await screen.getByRole("tab", { name: "自动化", exact: true }).click();
  await expect.element(button("新建规则")).toBeVisible();
  await expect.element(hostRequired).not.toBeInTheDocument();
  await expect.element(label).not.toBeInTheDocument();
  await expect.element(signIn).not.toBeInTheDocument();
  await expect.element(subscribe).not.toBeInTheDocument();
});

it("keeps the follow-up preference and usage window across section changes", async () => {
  await using screen = await desk();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const tab = (name: string) => screen.getByRole("tab", { name, exact: true });
  await button("设置").click();
  await button("通用").click();
  await tab("排队发送").click();
  await tab("完整回复").click();
  await button("模型与用量").click();
  await tab("用量").click();
  await tab("30 天").click();
  await tab("Tokens").click();
  await expect.element(screen.getByText("Tokens（30 天）", { exact: true })).toBeVisible();
  await button("通用").click();
  await expect.element(tab("排队发送")).toHaveAttribute("aria-selected", "true");
  await expect.element(tab("完整回复")).toHaveAttribute("aria-selected", "true");
  await button("模型与用量").click();
  await tab("用量").click();
  await expect.element(tab("30 天")).toHaveAttribute("aria-selected", "true");
});

it("keeps limits independent of the billing window and shows unknown as unreported", async () => {
  await using screen = await desk();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const tab = (name: string) => screen.getByRole("tab", { name, exact: true });
  await button("设置").click();
  await button("模型与用量").click();
  await tab("用量").click();
  await expect.element(screen.getByRole("table")).toBeVisible();
  await expect.element(screen.getByText("Bot 周期预算")).not.toBeVisible();
  await tab("账户额度").click();
  await expect.element(tab("7 天")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("meter", { name: "Codex · 7 d" }))
    .toHaveAttribute("aria-valuenow", "20");
  await expect.element(screen.getByText("暂未提供", { exact: true })).toBeVisible();
  await screen.getByText("预算与消费上限", { exact: true }).click();
  await expect.element(screen.getByText("Bot 周期预算")).toBeVisible();
});
