import * as NodeAssert from "node:assert/strict";
import * as NodeSqlite from "node:sqlite";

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
  await previewExtension(detail, bot, "# **Local sample**", "Local sample", markStage);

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

async function directory(page) {
  await button(page.getByRole("navigation", { name: "Extension directory" }), "Extensions").click();
}

export async function openExtensionSources(page) {
  await page.getByTestId("shell-cluster-capabilities").press("Enter");
  await page.locator('[data-extension-origin="add"]').click();
  return page.locator("[data-market-add]");
}

async function findPackage(page, id, withdrawn = false) {
  await page.getByRole("searchbox", { name: "Search extensions" }).fill(id);
  const item = page.locator(`[data-extension-origin="package:${id}"]`);
  if (withdrawn) await item.getByText("Withdrawn", { exact: true }).waitFor();
  await item.click();
  const detail = page.locator("[data-market-package]");
  await detail.getByText(id, { exact: true }).waitFor();
  return detail;
}

export async function previewExtension(detail, bot, input, expected, markStage) {
  await checkDisabled(detail, bot);
  markStage?.("extensions-local-preview-without-grant");
  await button(detail, "Enable").click();
  await detail.locator("header").getByText("Enabled", { exact: true }).waitFor();
  const preview = detail.locator("[data-extension-preview]");
  await preview.getByLabel("Manual preview input").fill(input);
  await button(preview, "Run preview").click();
  await preview.getByRole("status").getByText(expected, { exact: true }).waitFor();
}

async function exerciseRegistryUpgrade({ page, bot, markStage }, registry, detail, first, sample) {
  markStage("extensions-registry-upgrade-consent");
  const upgrade = JSON.parse(registry.publishUpgrade());
  await directory(page);
  await button(page, "Discover from registry").click();
  await findPackage(page, upgrade.manifest.id);
  const next = detail.locator("[data-extension-release]").filter({
    has: page.getByText(upgrade.manifest.version, { exact: true }),
  });
  await button(next, "Upgrade").click();
  await next
    .getByText("This version adds event title transformations for authorized monitors.")
    .waitFor();
  await button(next, "Cancel").click();
  await button(detail, `Revoke access for ${bot.name}`).waitFor();
  await button(next, "Upgrade").click();
  await button(next, "Allow new permissions and install").click();
  await previewExtension(detail, bot, sample.input, upgrade.tests[0].expected);
  await button(detail, `Allow ${bot.name}`).click();
  await button(detail, `Revoke access for ${bot.name}`).waitFor();

  markStage("extensions-registry-rollback");
  await button(first, "Roll back").click();
  await first
    .getByText(
      `Replacing version ${upgrade.manifest.version} disables the extension and clears access for 1 Bot`,
    )
    .waitFor();
  await button(first, "Allow new permissions and install").click();
  await previewExtension(detail, bot, sample.input, sample.expected);
  await button(detail, `Allow ${bot.name}`).click();
  await button(detail, `Revoke access for ${bot.name}`).waitFor();
}

async function exercisePublished(context, json, registry) {
  const { page, bot, markStage, databasePath } = context;
  const { manifest, title, author, tests } = JSON.parse(json);
  const source = registry ? "registry" : "local";
  markStage(`extensions-${source}-review`);
  const detail = await findPackage(page, manifest.id);
  await detail.getByRole("heading", { name: title, exact: true }).waitFor();
  await detail.locator("header").getByText("Not installed", { exact: true }).waitFor();
  const release = detail.locator("[data-extension-release]").filter({
    has: page.getByText(manifest.version, { exact: true }),
  });
  await release.getByText(manifest.version, { exact: true }).waitFor();
  await release.getByText(registry ? registry.origin : "Local catalog").waitFor();
  await release.getByText(`Listed author: ${author}`).waitFor();
  await release.getByText("Manual input", { exact: true }).waitFor();
  await button(release, "View source").click();
  NodeAssert.equal(await release.getByLabel("Package source").inputValue(), json);
  markStage(`extensions-${source}-install-preview-grant`);
  await button(release, "Install").click();
  await previewExtension(detail, bot, tests[0].input, tests[0].expected);
  await button(detail, `Allow ${bot.name}`).click();
  await button(detail, `Revoke access for ${bot.name}`).waitFor();

  if (registry) await exerciseRegistryUpgrade(context, registry, detail, release, tests[0]);
  markStage(`extensions-${source}-withdraw`);
  if (registry) {
    await registry.withdraw();
    await directory(page);
    await button(page, "Discover from registry").click();
    await findPackage(page, manifest.id, true);
  } else {
    await button(release, "Withdraw").click();
    await release.getByText(/It will also be uninstalled/).waitFor();
    await button(release, "Confirm withdrawal").click();
  }
  await detail.locator("header").getByText("Withdrawn", { exact: true }).waitFor();
  NodeAssert.equal(
    await detail.locator("[data-extension-preview], [data-extension-lifecycle]").count(),
    0,
  );
  NodeAssert.equal(await button(release, "Install").count(), 0);
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = db
      .prepare(
        `SELECT installed_digest, enabled, origin, withdrawn,
        (SELECT count(*) FROM exodus_document_grants WHERE extension_id=e.extension_id) AS grants
       FROM exodus_document_extensions e JOIN exodus_document_packages p USING(extension_id)
       WHERE e.extension_id=? AND p.document=?`,
      )
      .get(manifest.id, json);
    NodeAssert.deepEqual(
      { ...row },
      {
        installed_digest: null,
        enabled: 0,
        origin: registry?.origin ?? null,
        withdrawn: 1,
        grants: 0,
      },
    );
  } finally {
    db.close();
  }
}

export async function exerciseRegistryExtension(context) {
  const { page, registry, markStage } = context;
  markStage("extensions-registry-discover");
  NodeAssert.match(registry.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  NodeAssert.deepEqual(JSON.parse(registry.json).program, {
    apiVersion: 1,
    steps: [{ op: "stripMarkdownHeadings" }],
  });
  await page.getByTestId("shell-cluster-capabilities").press("Enter");
  await button(page, "Discover from registry").click();
  await exercisePublished(context, registry.json, registry);
}

export async function exerciseLocalExtension(context) {
  const { page, markStage } = context;
  markStage("extensions-local-import");
  const { buildDocumentPackage } =
    await import("../../packages/observation-core/src/documentPackage.ts");
  const json = buildDocumentPackage({
    manifest: {
      apiVersion: 1,
      id: "studio.labels",
      version: "1.0.0",
      provides: { name: "studio.labels", major: 1 },
      input: "document",
    },
    title: "Label cleaner",
    author: "Studio North",
    permissions: ["selection", "manualInput"],
    program: { apiVersion: 1, steps: [{ op: "replace", find: "TODO: ", with: "" }] },
    tests: [{ input: "TODO: Review", expected: "Review" }],
  });
  const sources = await openExtensionSources(page);
  await sources.locator('[data-extension-origin="plugin"]').click();
  const editor = page.locator("[data-extension-import]");
  const chooser = page.waitForEvent("filechooser");
  await button(editor, "Choose JSON file").click();
  await (
    await chooser
  ).setFiles({
    name: "labels.json",
    mimeType: "application/json",
    buffer: Buffer.from(json),
  });
  await button(editor, "Check package").click();
  await editor.getByRole("status").filter({ hasText: "Checks passed" }).waitFor();
  NodeAssert.equal(await editor.getByLabel("Document package JSON").inputValue(), json);
  await editor.getByText("Label cleaner · 1.0.0").waitFor();
  await editor.getByText("Requests selected text. Each Bot needs separate approval.").waitFor();
  await editor.getByText("Manual input", { exact: true }).waitFor();
  markStage("extensions-local-publish");
  await button(editor, "Publish to local catalog").click();
  await editor.getByText("Added to the local catalog.").waitFor();
  await directory(page);
  await exercisePublished(context, json);
}
