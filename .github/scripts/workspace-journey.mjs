import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { registerProjectInSettings } from "./project-fixture-journey.mjs";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const composer = (page) => page.locator('[data-slot="composer-input"]:visible');

export async function exerciseOnboarding({ page, bot, prompt, reply, endpoint, markStage }) {
  markStage("onboarding-skip-default");
  await page.getByRole("combobox", { name: "Default model", exact: true }).click();
  await page.getByRole("option", { name: "No default model (configure later)" }).click();
  await button(page, "Continue").click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(bot.name);
  await page.getByText("This Bot will be created as unready until you connect a model.").waitFor();
  await button(page, "Create Bot").click();

  markStage("onboarding-unconfigured-draft");
  const input = composer(page);
  await input.fill(prompt);
  const send = page.locator('[data-slot="composer-send-button"]:visible');
  NodeAssert.equal(await send.isDisabled(), true);
  await input.press("Enter");
  NodeAssert.equal(await input.inputValue(), prompt);
  NodeAssert.equal(endpoint.requestCount, 0);

  markStage("onboarding-select-local-model");
  await button(page, "Choose model and effort").click();
  await page.locator('[data-slot="composer-model-search-input"]').fill("deterministic");
  await page.getByRole("menuitemradio", { name: /deterministic/i }).click();
  NodeAssert.equal(await input.inputValue(), prompt);
  NodeAssert.equal(endpoint.requestCount, 0);
  markStage("onboarding-send-once");
  await send.click();
  const timeline = page.locator('[data-slot="conversation-timeline-message"]');
  for (const text of [prompt, reply]) {
    const message = timeline.getByText(text, { exact: true });
    await message.waitFor();
    NodeAssert.equal(await message.count(), 1);
  }
}

export async function exerciseInbox({ page, prompt, markStage }) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await composer(page).fill(prompt);
  markStage("inbox-empty-cards");
  const inbox = page.locator('[data-slot="navigation-inbox"]');
  await button(inbox, "Inbox").click();
  const cards = inbox.locator('[data-inbox-page="cards"]');
  await cards.getByText(/Add a subscription in Environment monitoring/).waitFor();
  markStage("inbox-timeline-return");
  await button(inbox, "Timeline").click();
  await inbox.locator("[data-inbox-timeline]").waitFor();
  await button(inbox, "Cards").click();
  await cards.waitFor();
  await button(inbox, "Cards").press("Escape");
  await inbox.locator('[data-slot="navigation-inbox-toggle"][aria-expanded="false"]').waitFor();
  NodeAssert.equal(await composer(page).inputValue(), prompt);
  markStage("inbox-all-activity");
  await button(inbox, "Inbox").click();
  await button(inbox, "View all activity").click();
  await page.locator('[data-slot="activity-feed-view"]').waitFor();
  await inbox.locator('[data-slot="navigation-inbox-list"]').waitFor({ state: "hidden" });
  NodeAssert.equal(await composer(page).inputValue(), prompt);
}

async function openDailyFiles(page, bot, markStage) {
  markStage("daily-project-settings");
  await page.getByTestId("shell-cluster-settings").click();
  await page.locator('[data-slot="settings-nav-item"][data-section="projects"]').click();
  const folder = page.locator('[data-slot="partner-folder-trigger"]').filter({ hasText: bot.name });
  markStage("daily-partner-folder");
  await folder.waitFor();
  if ((await folder.getAttribute("aria-expanded")) === "false") await folder.click();
  markStage("daily-open-partner-files");
  await button(page, "Organize in Daily files").click();
  const daily = page.locator('[data-slot="daily-files"]:visible');
  markStage("daily-show-panel");
  await daily.waitFor();
  return daily;
}

export async function exerciseDailyFiles({ app, bot, prompt, reopen, markStage }) {
  markStage("daily-create-without-project");
  await composer(app.page).fill(prompt);
  const daily = await openDailyFiles(app.page, bot, markStage);
  markStage("daily-new-document");
  await button(daily, "New document").click();
  await daily.getByRole("textbox", { name: "Document name" }).fill("Journey");
  markStage("daily-create-document");
  await button(daily, "Create").click();
  const editor = (root) => root.getByRole("textbox", { name: "Journey.md", exact: true });
  markStage("daily-create-result");
  const document = daily.locator('[data-slot="daily-document"]');
  await document.or(daily.getByRole("alert")).first().waitFor();
  markStage("daily-create-confirmed");
  NodeAssert.ok(await document.isVisible());
  markStage("daily-open-editor");
  await editor(daily).click();
  await app.page.keyboard.insertText(prompt);
  markStage("daily-save");
  await button(daily, "Save").click();
  await button(daily, "Discard").waitFor({ state: "hidden" });
  await button(daily, "Back to files").click();
  await daily.getByRole("button", { name: /Journey\.md/ }).waitFor();
  NodeAssert.equal(await composer(app.page).inputValue(), prompt);

  markStage("daily-trash-cancel-purge-restore");
  const row = daily.getByRole("button", { name: /Journey\.md/ });
  await button(daily, "Select").click();
  await row.click();
  await button(daily, "Move to trash").click();
  await row.waitFor({ state: "hidden" });
  await button(daily, "Trash").click();
  await button(daily, "Select").click();
  await row.click();
  await button(daily, "Delete permanently").click();
  const confirmation = app.page.getByRole("alertdialog");
  await confirmation.getByText(/Journey\.md/).waitFor();
  await button(confirmation, "Cancel").click();
  await confirmation.waitFor({ state: "hidden" });
  await button(daily, "Restore").click();
  await row.waitFor({ state: "hidden" });
  await button(daily, "Trash").click();
  await row.waitFor();

  markStage("daily-restart-readback");
  const fresh = await reopen();
  const files = await openDailyFiles(fresh.page, bot, markStage);
  await files.getByRole("button", { name: /Journey\.md/ }).click();
  await editor(files).waitFor();
  NodeAssert.equal((await editor(files).innerText()).trim(), prompt);
}

export async function exerciseAccess({ app, bot, temp, databasePath, reopen, markStage }) {
  const projectName = "access-journey";
  const workspace = NodePath.join(NodeFS.realpathSync(temp), projectName);
  NodeFS.mkdirSync(workspace, { mode: 0o700 });
  const { page } = app;
  const project = await registerProjectInSettings(page, workspace, markStage);
  const advanced = page.locator("details").filter({ hasText: "Advanced development settings" });
  await advanced.waitFor();
  NodeAssert.equal(await advanced.evaluate((details) => details.open), false);
  await project.locator('[data-slot="project-folder-expand"]').click();
  const grant = project.getByRole("combobox", {
    name: `Grant ${bot.name} access to ${projectName}`,
    exact: true,
  });
  function checkGrant(status, access, revision) {
    const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
    try {
      const rows = db
        .prepare("SELECT status, access, revision FROM exodus_bot_project_grants WHERE bot_id=?")
        .all(bot.id);
      NodeAssert.deepEqual(
        rows.map((row) => ({ ...row })),
        [{ status, access, revision }],
      );
    } finally {
      db.close();
    }
  }
  await project.getByText("No Bots granted").waitFor();
  for (const [revision, access] of [
    [1, "read"],
    [2, "work"],
    [3, "read"],
  ]) {
    markStage(`project-access-${revision}-${access}`);
    const name = access === "read" ? "Read only" : "Can work";
    await grant.click();
    await page.getByRole("option", { name, exact: true }).click();
    await grant.getByText(name, { exact: true }).waitFor();
    checkGrant("active", access, revision);
  }
  markStage("project-access-revoke");
  await button(project, "Remove access").click();
  await project.getByText("No Bots granted").waitFor();
  checkGrant("revoked", "read", 4);
  markStage("project-access-restart");
  const fresh = await reopen();
  await fresh.page.getByTestId("shell-cluster-settings").click();
  await fresh.page.locator('[data-slot="settings-nav-item"][data-section="projects"]').click();
  await fresh.page
    .locator('[data-slot="project-folder-item"]')
    .filter({ hasText: workspace })
    .getByText("No Bots granted")
    .waitFor();
  checkGrant("revoked", "read", 4);
}
