import * as NodeAssert from "node:assert/strict";

const button = (root, name) => root.getByRole("button", { name, exact: true });

async function openMarkdown(page, installed = false) {
  await page.getByTestId("shell-cluster-capabilities").press("Enter");
  if (installed) {
    await page.getByRole("tab", { name: "已安装与连接" }).click();
  }
  await page
    .getByRole("searchbox", {
      name: installed ? "搜索已安装或连接的扩展" : "Search extensions",
    })
    .fill("exodus.markdown");
  await page.locator('[data-extension-origin="package:exodus.markdown"]').click();
  const detail = page.locator("[data-market-package]");
  await detail.getByRole("heading", { name: "Markdown selection", exact: true }).waitFor();
  await detail.getByText("exodus.markdown", { exact: true }).waitFor();
  return detail;
}

async function checkDisabled(detail, bot, chinese = false) {
  await detail
    .locator("header")
    .getByText(chinese ? "已停用" : "Disabled", { exact: true })
    .waitFor();
  const allow = button(detail, chinese ? `允许 ${bot.name}` : `Allow ${bot.name}`);
  await allow.waitFor();
  NodeAssert.equal(await allow.getAttribute("aria-pressed"), "false");
  NodeAssert.equal(await detail.locator("[data-extension-preview]").count(), 0);
}

export async function exerciseExtensions({ page, bot, reopen, markStage }) {
  markStage("extensions-bundled-discovery");
  const draft = page.locator('[data-slot="composer-input"]');
  const text = "Keep this draft while trying an extension";
  await draft.fill(text);
  const detail = await openMarkdown(page);
  await detail.locator("header").getByText("Not installed", { exact: true }).waitFor();
  const release = detail.locator("[data-extension-release]").filter({
    has: page.getByText("1.3.0", { exact: true }),
  });
  await release.getByText("Exodus · bundled", { exact: true }).waitFor();
  await release.getByText("Manual input", { exact: true }).waitFor();

  // Inspect the bundled data in the UI before allowing any installation or preview.
  markStage("extensions-review-source");
  await button(release, "View source").click();
  const source = JSON.parse(await release.getByLabel("Package source").inputValue());
  NodeAssert.equal(source.manifest.id, "exodus.markdown");
  NodeAssert.equal(source.manifest.version, "1.3.0");
  NodeAssert.equal(source.author, "Exodus");
  NodeAssert.deepEqual(source.permissions, ["selection", "manualInput", "observationSummary"]);
  NodeAssert.deepEqual(source.program, {
    apiVersion: 1,
    steps: [{ op: "stripMarkdownHeadings" }, { op: "replace", find: "**", with: "" }],
  });

  markStage("extensions-install-disabled");
  await button(release, "Install").click();
  await checkDisabled(detail, bot);

  markStage("extensions-local-preview-without-grant");
  await button(detail, "Enable").click();
  await detail.locator("header").getByText("Enabled", { exact: true }).waitFor();
  const preview = detail.locator("[data-extension-preview]");
  await preview.getByLabel("Manual preview input").fill("# **Local sample**");
  await button(preview, "Run preview").click();
  await preview.getByRole("status").getByText("Local sample", { exact: true }).waitFor();

  markStage("extensions-grant-revoke-disable");
  const allow = button(detail, `Allow ${bot.name}`);
  await allow.click();
  const revoke = button(detail, `Revoke access for ${bot.name}`);
  NodeAssert.equal(await revoke.getAttribute("aria-pressed"), "true");
  await revoke.click();
  await allow.waitFor();
  await button(detail, "Disable").click();
  await checkDisabled(detail, bot);

  markStage("extensions-workspace-return");
  await button(page, "Back to workspace").press("Enter");
  await page.getByTestId("shell-cluster-capabilities").and(page.locator(":focus")).waitFor();
  NodeAssert.equal(await draft.inputValue(), text);

  markStage("extensions-switch-language");
  const restarted = await reopen();
  await restarted.page.getByTestId("shell-cluster-settings").press("Enter");
  await restarted.page
    .locator('[data-slot="settings-nav-item"][data-section="general"]')
    .press("Enter");
  await restarted.page.getByText("中文", { exact: true }).click();
  await restarted.page.locator('html[lang="zh"]').waitFor();
  await restarted.page.keyboard.press("Escape");
  await restarted.page.locator('[data-slot="settings-surface"]').waitFor({ state: "hidden" });
  markStage("extensions-restart-readback");
  await restarted.page.setViewportSize({ width: 720, height: 900 });
  const restored = await openMarkdown(restarted.page, true);
  markStage("extensions-installed-disabled");
  await checkDisabled(restored, bot, true);
  markStage("extensions-installed-version");
  await restored
    .locator("[data-extension-release]")
    .filter({
      has: restarted.page.getByText("1.3.0", { exact: true }),
    })
    .locator("[data-extension-actions]")
    .filter({ hasText: "已安装" })
    .waitFor();
  markStage("extensions-uninstall");
  await button(restored, "卸载").click();
  await restored.locator("header").getByText("未安装", { exact: true }).waitFor();
}
