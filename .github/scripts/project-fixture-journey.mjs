// Register a disposable directory through the same inspect/confirm UI as the user.
export async function registerProjectInSettings(page, workspace, markStage = () => {}) {
  markStage("project-settings");
  await page.getByTestId("shell-cluster-settings").click();
  await page.locator('[data-slot="settings-nav-item"][data-section="projects"]').click();
  await page.getByRole("button", { name: "Add folder", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add project folder", exact: true });
  markStage("project-inspect-folder");
  await dialog
    .getByRole("textbox", { name: "Existing folder or parent path", exact: true })
    .fill(workspace);
  await dialog.getByRole("button", { name: "Inspect folder", exact: true }).click();
  markStage("project-confirm-folder");
  await dialog.getByRole("button", { name: "Confirm registration", exact: true }).click();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  const project = page.locator('[data-slot="project-folder-item"]').filter({
    has: page.getByText(workspace, { exact: true }),
  });
  await project.waitFor();
  return project;
}
