import type { BackupManifestSummary, BackupVerifyRequest } from "@exodus/contracts/host";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { SettingsJumpContext } from "~/domains/settings/navigation/SettingsJumpTarget";
import { BackupSettingsSection } from "~/domains/settings/sections/BackupSettingsSection";
import type { BackupSettingsActions } from "~/domains/settings/sections/storage/backupActions";
import { act, render } from "../../render";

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
    verify: vi.fn<BackupSettingsActions["verify"]>(async (request: BackupVerifyRequest) => {
      const targetPath = request.restorePreview?.remap[0]?.to ?? "/old/project";
      return {
        valid: true,
        manifest,
        restorePreview: {
          databasePresent: true,
          truncated: false,
          projects: [
            {
              projectId: "project-1",
              originalPath: "/old/project",
              targetPath,
              status:
                targetPath === "/old/project"
                  ? "missing"
                  : targetPath === "/conflicting/project"
                    ? "conflict"
                    : "present",
            },
          ],
        },
      };
    }),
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
  expect(view.container.querySelectorAll('[data-slot="backup-action"][open]')).toHaveLength(0);
  await page.getByText("Create backup", { exact: true }).click();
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
  await page.getByText("Verify and restore", { exact: true }).click();
  await page.getByLabelText("Backup archive path").fill("/backups/november.exodus-backup.tar.gz");
  await page.getByRole("button", { name: "Verify archive" }).click();
  await expect
    .poll(() => view.container.querySelector("time")?.getAttribute("datetime"))
    .toBe(createdAt);
  expect(view.container.querySelector("time")?.textContent).toBe(
    new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(createdAt),
    ),
  );
});

it("requires a nonempty matching strong passphrase before opting in to credential export", async () => {
  const actions = fakeActions();
  await using view = await mount(actions);
  await page.getByText("Create backup", { exact: true }).click();
  await page.getByLabelText("Destination folder").fill("/home/backup");
  await page.getByRole("switch", { name: "Include encrypted credentials" }).click();
  await expect.element(page.getByRole("switch", { name: "Encrypt entire backup" })).toBeChecked();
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
  await page.getByText("Verify and restore", { exact: true }).click();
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
  const confirmation = page.getByRole("checkbox", {
    name: /I understand this is an offline restore/,
  });
  const command = page.getByText(/exodus backup restore --base-dir/);
  await expect.element(command).not.toBeInTheDocument();
  await expect.element(confirmation).not.toBeInTheDocument();
  await expect
    .element(page.getByText("Verify the archive again to check the current folder mappings."))
    .toBeVisible();

  await verify.click();
  await expect.element(page.getByText("Folder exists", { exact: true })).toBeVisible();
  expect(actions.verify.mock.lastCall?.[0].restorePreview).toEqual({
    remap: [{ from: "/old/project", to: "/new/project" }],
  });
  await expect.element(command).not.toBeInTheDocument();
  await confirmation.click();
  await expect.element(command).toBeVisible();
  await expect.element(page.getByText("/old/project=/new/project", { exact: true })).toBeVisible();
  await archive.fill("/downloads/different.exodus-backup.tar.gz");
  await expect.element(restore).not.toBeInTheDocument();
});

it("blocks offline command preparation for conflicting mapped projects without attempting restore", async () => {
  const actions = fakeActions();
  await using _screen = await mount(actions);
  await page.getByText("Verify and restore", { exact: true }).click();
  await page.getByLabelText("Backup archive path").fill("/backups/verified.exodus-backup.tar.gz");
  const verify = page.getByRole("button", { name: "Verify archive" });
  await verify.click();
  await page.getByRole("button", { name: "Offline restore instructions" }).click();
  await expect.element(page.getByText("Folder missing; add a path mapping")).toBeVisible();
  await page.getByLabelText("Original project path").fill("/old/project");
  await page.getByLabelText("New project path").fill("/conflicting/project");
  await page.getByRole("button", { name: "Add path mapping" }).click();
  await verify.click();
  await expect
    .element(
      page.getByText("Resolve folder mapping conflicts before preparing the restore command."),
    )
    .toBeVisible();
  await expect
    .element(page.getByRole("checkbox", { name: /I understand this is an offline restore/ }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText(/exodus backup restore --base-dir/)).not.toBeInTheDocument();
  expect(actions.create).not.toHaveBeenCalled();
});

it("does not keep reporting an old archive verification during or after a failed recheck", async () => {
  const actions = fakeActions();
  await using _screen = await mount(actions);
  await page.getByText("Verify and restore", { exact: true }).click();
  await page.getByLabelText("Backup archive path").fill("/backups/current.exodus-backup.tar.gz");
  const verify = page.getByRole("button", { name: "Verify archive" });
  const success = page.getByText("Archive verified. No data was restored.", { exact: true });
  const metadata = page.getByText("Database migration", { exact: true });
  const command = page.getByText(/exodus backup restore --base-dir/);
  await verify.click();
  await expect.element(success).toBeVisible();
  await page.getByRole("button", { name: "Offline restore instructions" }).click();
  await page.getByLabelText("Original project path").fill("/old/project");
  await page.getByLabelText("New project path").fill("/new/project");
  await page.getByRole("button", { name: "Add path mapping" }).click();
  await verify.click();
  await expect.element(page.getByText("Folder exists", { exact: true })).toBeVisible();
  const confirmation = page.getByRole("checkbox", {
    name: /I understand this is an offline restore/,
  });
  await confirmation.click();
  await expect.element(command).toBeVisible();

  const recheck = Promise.withResolvers<Awaited<ReturnType<BackupSettingsActions["verify"]>>>();
  actions.verify.mockReturnValueOnce(recheck.promise);
  await verify.click();
  await expect.element(page.getByText("Verifying archive…", { exact: true })).toBeVisible();
  await expect.element(success).not.toBeInTheDocument();
  await expect.element(metadata).not.toBeInTheDocument();
  await expect.element(command).not.toBeInTheDocument();

  await act(() => recheck.reject(new Error("Fixture archive is no longer valid")));
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent(
      "Verification or folder preview failed. Check the archive, any path mappings, and the passphrase. No data was restored.",
    );
  await expect.element(success).not.toBeInTheDocument();
  await expect.element(metadata).not.toBeInTheDocument();
  await expect.element(page.getByText("/new/project", { exact: true })).toBeVisible();
  await expect.element(confirmation).not.toBeInTheDocument();
  await expect.element(command).not.toBeInTheDocument();

  await verify.click();
  await expect.element(success).toBeVisible();
  await expect.element(metadata).toBeVisible();
  await expect.element(page.getByText("Folder exists", { exact: true })).toBeVisible();
  expect(actions.verify.mock.lastCall?.[0]).toMatchObject({
    archivePath: "/backups/current.exodus-backup.tar.gz",
    restorePreview: { remap: [{ from: "/old/project", to: "/new/project" }] },
  });
  await expect.element(confirmation).not.toBeChecked();
  await expect.element(command).not.toBeInTheDocument();
  expect(actions.create).not.toHaveBeenCalled();
});

it("uses the preview digest and explicit confirmation for the supervised offline restart", async () => {
  const actions = fakeActions();
  const manage = vi.fn<NonNullable<BackupSettingsActions["manage"]>>(async () => ({
    schedule: null,
    history: [],
    canRestore: true,
    lastRestore: null,
    cache: { bytes: 2048, eligible: 128 },
    logs: null,
    attachments: null,
    workflows: null,
    documents: null,
    persona: null,
  }));
  actions.verify.mockResolvedValueOnce({
    valid: true,
    digest: "verified-copy",
    manifest,
    restorePreview: { databasePresent: true, truncated: false, projects: [] },
  });
  await using view = await mount({ ...actions, manage });
  await page.getByRole("button", { name: "Clear expired cache" }).click();
  expect(manage).toHaveBeenLastCalledWith({ confirmed: true, action: "clearCache" });
  await page.getByText("Verify and restore", { exact: true }).click();
  await page.getByLabelText("Backup archive path").fill("/downloads/transfer");
  await page.getByRole("button", { name: "Verify archive" }).click();
  await page.getByRole("button", { name: "Restore options" }).click();
  const restart = page.getByRole("button", { name: "Stop server and restore" });
  await expect.element(restart).not.toBeInTheDocument();
  await page.getByRole("checkbox", { name: /I understand this is an offline restore/ }).click();
  await restart.click();
  expect(manage).toHaveBeenLastCalledWith({
    confirmed: true,
    action: "restore",
    digest: "verified-copy",
    request: { confirmed: true, archivePath: "/downloads/transfer", remap: [] },
  });
  await expect.poll(() => view.container.textContent).toContain("Restart requested.");
});

it("opens the restore form when arriving from a settings jump without verifying anything", async () => {
  const actions = fakeActions();
  await using view = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <SettingsJumpContext value={{ section: "backup", row: "restore-archive" }}>
        <BackupSettingsSection actions={actions} environmentLabel="Linux desktop" />
      </SettingsJumpContext>
    </GTProvider>,
    { router: false },
  );
  await expect.element(page.getByLabelText("Backup archive path")).toBeVisible();
  expect(view.container.querySelectorAll('[data-slot="backup-action"][open]')).toHaveLength(1);
  expect(actions.verify).not.toHaveBeenCalled();
});
