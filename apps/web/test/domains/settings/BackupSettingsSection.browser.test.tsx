import type { BackupManifestSummary } from "@exodus/contracts/host";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import {
  BackupSettingsSection,
  type BackupSettingsActions,
} from "~/domains/settings/sections/BackupSettingsSection";
import { render } from "../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const manifest: BackupManifestSummary = {
  formatVersion: 1,
  databaseMigrationHead: 115,
  fileCount: 5,
  credentialsIncluded: false,
  exclusions: [],
};

function fakeActions() {
  return {
    create: vi.fn<BackupSettingsActions["create"]>(async (request) => ({
      archivePath: request.outputPath,
      manifest,
    })),
    verify: vi.fn<BackupSettingsActions["verify"]>(async () => ({ valid: true, manifest })),
  };
}

async function mount(actions: BackupSettingsActions | undefined) {
  return render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <BackupSettingsSection actions={actions} environmentLabel="Linux desktop" />
    </GTProvider>,
    { router: false },
  );
}

it("exports a fresh archive path on the selected host without credentials by default", async () => {
  const actions = fakeActions();
  await using view = await mount(actions);
  await page.getByLabelText("Destination folder").fill("C:\\Backups");
  await page.getByRole("button", { name: "Export backup" }).click();
  await expect
    .poll(() => view.container.querySelector('[role="status"]')?.textContent)
    .toContain("Backup saved at:");
  expect(actions.create).toHaveBeenCalledTimes(1);
  const request = actions.create.mock.calls[0]?.[0];
  expect(request).toEqual({
    confirmed: true,
    outputPath: expect.stringMatching(/^C:\\Backups\\Exodus-[\da-f-]+\.exodus-backup\.tar\.gz$/iu),
    includePiAgent: false,
    includeSecrets: false,
  });
});

it("shows when the verified archive was created, rather than its verification time", async () => {
  const createdAt = "2026-11-05T13:14:00.000Z";
  const actions = fakeActions();
  actions.verify.mockResolvedValueOnce({ valid: true, manifest: { ...manifest, createdAt } });
  await using view = await mount(actions);
  await page.getByLabelText("Backup archive path").fill("/backups/november.exodus-backup.tar.gz");
  await page.getByRole("button", { name: "Verify archive" }).click();
  await expect.poll(() => view.container.querySelector("time")?.getAttribute("datetime")).toBe(createdAt);
  expect(view.container.querySelector("time")?.textContent).toBe(
    new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(createdAt)),
  );
});

it("requires a nonempty matching strong passphrase before opting in to credential export", async () => {
  const actions = fakeActions();
  await using view = await mount(actions);
  await page.getByLabelText("Destination folder").fill("/home/backup");
  await page
    .getByRole("checkbox", { name: "Include encrypted credentials (off by default)" })
    .click();
  await page.getByLabelText("Backup passphrase").fill("too short");
  await page.getByLabelText("Confirm passphrase").fill("too short");
  await page.getByRole("button", { name: "Export backup" }).click();
  await expect
    .poll(() => view.container.querySelector('[role="alert"]')?.textContent)
    .toContain("at least 12");
  await page.getByLabelText("Backup passphrase").fill("mock-passphrase");
  await page.getByRole("button", { name: "Export backup" }).click();
  await expect
    .poll(() => view.container.querySelector('[role="alert"]')?.textContent)
    .toContain("do not match");
  expect(actions.create).not.toHaveBeenCalled();
  await page.getByLabelText("Confirm passphrase").fill("mock-passphrase");
  await page.getByRole("button", { name: "Export backup" }).click();
  await expect
    .poll(() => view.container.querySelector('[role="status"]')?.textContent)
    .toContain("Backup saved at:");
  expect(actions.create.mock.calls[0]?.[0]).toMatchObject({
    includeSecrets: true,
    passphrase: "mock-passphrase",
  });
  await expect.element(page.getByLabelText("Backup passphrase")).toHaveValue("");
});

it("only prepares offline restore after a successful checksum verification; editing invalidates it", async () => {
  const actions = fakeActions();
  actions.verify.mockRejectedValueOnce(new Error("fixture checksum mismatch"));
  await using view = await mount(actions);
  const archive = page.getByLabelText("Backup archive path");
  const verify = page.getByRole("button", { name: "Verify archive" });
  const restore = page.getByRole("button", { name: "Offline restore instructions" });
  await archive.fill("/downloads/data.exodus-backup.tar.gz");
  await verify.click();
  await expect
    .poll(() => view.container.querySelector('[role="alert"]')?.textContent)
    .toContain("No data was restored.");
  await expect.element(restore).not.toBeInTheDocument();
  await verify.click();
  await expect
    .poll(() => view.container.querySelector('[role="status"]')?.textContent)
    .toContain("Archive verified.");
  await expect.element(page.getByText("Not in this archive")).toBeVisible();
  await restore.click();
  const panelId = restore.element().getAttribute("aria-controls");
  const panel = panelId === null ? null : document.getElementById(panelId);
  expect(panel?.hasAttribute("hidden")).toBe(false);
  expect(panel?.textContent).toContain("local rollback snapshot");
  await page.getByLabelText("Original project path").fill("/old/project");
  await page.getByLabelText("New project path").fill("/new/project");
  await page.getByRole("button", { name: "Add path mapping" }).click();
  await expect.element(page.getByText("/old/project=/new/project")).toBeVisible();
  await archive.fill("/downloads/different.exodus-backup.tar.gz");
  await expect.element(restore).not.toBeInTheDocument();
});
