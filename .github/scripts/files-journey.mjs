// The fixture directory lives beside the disposable Host profile. Only the browser
// registers, opens and modifies the file through the same controls a person uses.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const folderName = "journey-project-files";
const fileName = "journey-notes.md";
const before = {
  title: "Workspace notes before",
  paragraph: "这段文字来自原始文件。",
};
const after = {
  title: "Workspace notes after",
  paragraph: "这段文字由浏览器编辑器保存。",
};
const markdown = ({ title, paragraph }) => `# ${title}\n\n${paragraph}`;
const filesStage = (page) => page.locator('[data-slot="file-explorer-workspace"]:visible');

async function registerProject(page, workspace) {
  await page.getByTestId("shell-cluster-settings").click();
  await page.locator('[data-slot="settings-nav-item"][data-section="projects"]').click();
  await page.getByRole("button", { name: "Add folder", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add project folder" });
  await dialog.getByRole("textbox", { name: "Project folder path" }).fill(workspace);
  await dialog.getByRole("button", { name: "Add folder", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .locator('[data-slot="project-folder-item"]')
    .getByText(workspace, { exact: true })
    .waitFor();
  await page.getByRole("button", { name: "Back to workspace", exact: true }).click();
}

async function openFile(page, markStage, phase) {
  markStage(`files-${phase}-workbench`);
  const toggle = page.getByRole("button", { name: "Workbench", exact: true });
  await toggle.waitFor();
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await page.getByRole("button", { name: "Add view", exact: true }).click();
  await page.getByRole("menuitem", { name: "File", exact: true }).click();

  markStage(`files-${phase}-tree`);
  const explorer = filesStage(page);
  const treeToggle = explorer.locator('[data-slot="file-explorer-tree-toggle"]');
  await treeToggle.waitFor();
  if ((await treeToggle.getAttribute("aria-expanded")) !== "true") await treeToggle.click();
  await explorer.getByRole("treeitem", { name: fileName, exact: true }).click();
  return explorer;
}

async function assertPreview(explorer, { title, paragraph }) {
  const preview = explorer.locator(
    '[data-slot="file-explorer-preview-shell"][data-mode="preview"]',
  );
  await preview.getByRole("heading", { name: title, exact: true }).waitFor();
  await preview.getByText(paragraph, { exact: true }).waitFor();
}

export async function exerciseProjectFiles({ initialLink, openBot, restartHost, temp, markStage }) {
  const workspace = NodePath.join(NodeFS.realpathSync(temp), folderName);
  const file = NodePath.join(workspace, fileName);
  markStage("files-seed-disposable-project");
  NodeFS.mkdirSync(workspace, { mode: 0o700 });
  NodeFS.writeFileSync(file, markdown(before), { flag: "wx", mode: 0o600 });

  markStage("files-register-project");
  const { context, page } = await openBot(initialLink);
  await registerProject(page, workspace);
  const explorer = await openFile(page, markStage, "initial");
  markStage("files-initial-preview");
  await assertPreview(explorer, before);

  markStage("files-edit-source");
  await explorer
    .getByRole("group", { name: "View mode", exact: true })
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  const editor = explorer.getByRole("region", { name: "Project file editor", exact: true });
  const source = editor.getByRole("textbox", { name: "File contents", exact: true });
  const dirty = editor.getByRole("img", { name: "Unsaved changes", exact: true });
  await source.fill(markdown(after));
  await dirty.waitFor();
  NodeAssert.equal(NodeFS.readFileSync(file, "utf8"), markdown(before));

  markStage("files-save-edit");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await dirty.waitFor({ state: "hidden" });
  NodeAssert.equal(await editor.getByRole("alert").count(), 0);
  markStage("files-saved-exact-bytes");
  NodeAssert.equal(NodeFS.readFileSync(file, "utf8"), markdown(after));

  markStage("files-refresh-preview");
  await explorer
    .getByRole("group", { name: "View mode", exact: true })
    .getByRole("button", { name: "Preview", exact: true })
    .click();
  await assertPreview(explorer, after);
  await context.close();

  markStage("files-restart-host");
  const restored = await openBot(await restartHost());
  const reopened = await openFile(restored.page, markStage, "reopened");
  markStage("files-reopened-preview");
  await assertPreview(reopened, after);
  NodeAssert.equal(NodeFS.readFileSync(file, "utf8"), markdown(after));
  await restored.context.close();
}
