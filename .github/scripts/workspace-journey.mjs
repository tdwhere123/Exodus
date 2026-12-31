import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { registerProjectInSettings, findProjectInSettings } from "./project-fixture-journey.mjs";
import { accessWorkspace, probeAccess } from "./project-execution-journey.mjs";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const composer = (page) => page.locator('[data-slot="composer-input"]:visible');

// A fresh profile opens onboarding on "Your profile"; skip it to reach the model step.
async function passProfileStep(page) {
  const profileSkip = button(page, "Skip");
  const modelChoice = page.getByRole("combobox", { name: "Default model", exact: true });
  await profileSkip.or(modelChoice).first().waitFor();
  if (await profileSkip.isVisible()) await profileSkip.click();
}

export async function exerciseOnboarding({ page, bot, prompt, reply, endpoint, markStage }) {
  markStage("onboarding-skip-default");
  await passProfileStep(page);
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
  markStage("daily-confirm-restore-name");
  await button(daily, "Restore").click();
  const restore = app.page.getByRole("alertdialog", { name: "Restore documents", exact: true });
  NodeAssert.equal(
    await restore.getByRole("textbox", { name: "Restore name for Journey.md" }).inputValue(),
    "Journey.md",
  );
  await button(restore, "Restore").click();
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

async function createProjectBot(page, profile, databasePath) {
  await passProfileStep(page);
  await page.getByRole("combobox", { name: "Default model", exact: true }).click();
  await page.getByRole("option", { name: /deterministic/i }).click();
  await button(page, "Continue").click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(profile.name);
  await button(page, "Create Bot").click();
  await composer(page).waitFor();
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    const bot = db
      .prepare("SELECT bot_id AS id, name FROM exodus_bots WHERE name=?")
      .get(profile.name);
    NodeAssert.ok(bot);
    return bot;
  } finally {
    db.close();
  }
}

export async function exerciseAccess({
  app,
  bot: profile,
  temp,
  databasePath,
  reopen,
  markStage,
  endpoint,
}) {
  const workspace = accessWorkspace(temp);
  const projectName = NodePath.basename(workspace);
  NodeFS.mkdirSync(workspace, { mode: 0o700 });
  const { page } = app;
  markStage("project-access-onboarding");
  const bot = await createProjectBot(page, profile, databasePath);
  const probe = (target, phase) =>
    probeAccess({ page: target, phase, workspace, databasePath, endpoint, bot, markStage });
  async function openProjects(target) {
    await target.getByTestId("shell-cluster-settings").click();
    await target.locator('[data-slot="settings-nav-item"][data-section="projects"]').click();
  }
  const project = await registerProjectInSettings(page, workspace, markStage);
  const expand = project.locator('[data-slot="project-folder-expand"]');
  await expand.click();
  const advanced = project.locator("details").filter({ hasText: "Advanced development settings" });
  await advanced.waitFor();
  NodeAssert.equal(await advanced.evaluate((details) => details.open), false);
  const grant = project.getByRole("combobox", {
    name: `Grant ${bot.name} access to ${projectName}`,
    exact: true,
  });
  function checkGrant(status = null, access = null, revision = null) {
    const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
    try {
      const rows = db
        .prepare("SELECT status, access, revision FROM exodus_bot_project_grants WHERE bot_id=?")
        .all(bot.id);
      NodeAssert.deepEqual(
        rows.map((row) => ({ ...row })),
        status === null ? [] : [{ status, access, revision }],
      );
    } finally {
      db.close();
    }
  }
  // A registered local folder has a read-only default, not a persisted grant.
  await grant.getByText("Read only", { exact: true }).waitFor();
  checkGrant();
  for (const [revision, access, phase] of [
    [1, "read", "read"],
    [2, "work", "work"],
    [3, "read", "downgrade"],
  ]) {
    markStage(`project-access-${revision}-${access}`);
    const name = access === "read" ? "Read only" : "Can work";
    await grant.click();
    await page.getByRole("option", { name, exact: true }).click();
    await grant.getByText(name, { exact: true }).waitFor();
    checkGrant("active", access, revision);
    await probe(page, phase);
    await openProjects(page);
    if ((await expand.getAttribute("aria-expanded")) === "false") await expand.click();
  }
  markStage("project-access-revoke");
  await button(project, "Remove access").click();
  await project.getByText("No Bots granted").waitFor();
  checkGrant("revoked", "read", 4);
  await probe(page, "revoked");
  markStage("project-access-restart");
  const fresh = await reopen();
  await openProjects(fresh.page);
  await (await findProjectInSettings(fresh.page, workspace)).getByText("No Bots granted").waitFor();
  checkGrant("revoked", "read", 4);
  await probe(fresh.page, "restart");
}
