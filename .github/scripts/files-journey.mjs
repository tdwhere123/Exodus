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

async function fileRootEvidence(page, phase, projectMenu) {
  const counts = await page.evaluate(
    ({ fixtureName }) => {
      const count = (selector, root = document) => root.querySelectorAll(selector).length;
      const visible = (node) =>
        Boolean(
          node?.getClientRects().length &&
          getComputedStyle(node).visibility === "visible" &&
          !node.closest("[inert]"),
        );
      const explorers = [...document.querySelectorAll('[data-slot="file-explorer-workspace"]')];
      const root = explorers.find(visible);
      const sidebar = root?.querySelector('[data-slot="file-explorer-sidebar"]');
      const disclosure = root?.querySelector('[data-slot="file-explorer-tree-toggle"]');
      const tree = sidebar?.querySelector('[role="tree"]');
      const status = root
        ?.querySelector('[data-slot="file-explorer-state-card"]')
        ?.getAttribute("data-status");
      const sidebarOpen = sidebar?.getAttribute("data-open");
      const expanded = disclosure?.getAttribute("aria-expanded");
      return {
        workbenchTabLists: count('[role="tablist"][aria-label="Resources"]'),
        workbenchAddButtons: count('[data-testid="connected-tab-add"]'),
        settingsProjectRows: count('[data-slot="project-folder-item"]'),
        explorerRoots: explorers.length,
        visibleExplorerRoots: explorers.filter(visible).length,
        status: ["empty", "no_project", "revoked", "missing"].includes(status ?? "")
          ? status
          : status == null
            ? "none"
            : "other",
        sidebarOpen: sidebarOpen === "true" ? true : sidebarOpen === "false" ? false : null,
        expanded: expanded === "true" ? true : expanded === "false" ? false : null,
        sidebarVisible: visible(sidebar),
        treeVisible: visible(tree),
        treeLoading: tree?.textContent?.includes("Loading project files...") ?? false,
        treeEmpty: tree?.textContent?.includes("No files in this project.") ?? false,
        rows: tree ? count('[role="treeitem"]', tree) : 0,
        fixtureRows: tree
          ? [...tree.querySelectorAll('[data-slot="file-explorer-tree-label"]')].filter(
              (label) => label.textContent?.trim() === fixtureName,
            ).length
          : 0,
      };
    },
    { fixtureName: fileName },
  );
  // Never log paths, file content, URLs, project labels, or raw locator/transport errors.
  console.error(`Files browser evidence: ${JSON.stringify({ phase, projectMenu, ...counts })}`);
}

async function openFile(page, markStage, phase) {
  let projectMenu;
  try {
    markStage(`files-${phase}-workbench`);
    const toggle = page.getByRole("button", { name: "Workbench", exact: true });
    await toggle.waitFor();
    if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();

    markStage(`files-${phase}-add-menu`);
    await page.getByRole("button", { name: "Add view", exact: true }).click();
    const choice = page.getByRole("menuitem", { name: "File", exact: true });
    await choice.waitFor();
    projectMenu = await choice.evaluate(
      (item, expectedFolder) => ({
        expectedProjectGroup:
          item
            .closest('[data-slot="menu-group"]')
            ?.querySelector('[data-slot="menu-label"]')
            ?.textContent?.trim() === `Project · ${expectedFolder}`,
        opensProjectSubmenu: item.getAttribute("aria-haspopup") === "menu",
        promptsForFolder: item.textContent?.includes("Add project folder") ?? false,
      }),
      folderName,
    );
    if (projectMenu.opensProjectSubmenu) {
      markStage(`files-${phase}-choose-project`);
      // Base UI opens a submenu through ArrowRight. A mouse click on this trigger
      // does not select a project. Click only the exact folder in the controlled menu.
      await choice.press("ArrowRight");
      const submenuId = await choice.getAttribute("aria-controls");
      NodeAssert.ok(submenuId);
      const submenu = page.locator(`[role="menu"][id=${JSON.stringify(submenuId)}]`);
      await submenu.getByRole("menuitem", { name: folderName, exact: true }).click();
    } else {
      markStage(`files-${phase}-choose-direct-project`);
      NodeAssert.equal(projectMenu.expectedProjectGroup, true);
      NodeAssert.equal(projectMenu.promptsForFolder, false);
      await choice.click();
    }

    markStage(`files-${phase}-explorer-root`);
    const explorer = filesStage(page);
    await explorer.waitFor();

    markStage(`files-${phase}-tree-disclosure`);
    const treeToggle = explorer.locator('[data-slot="file-explorer-tree-toggle"]');
    await treeToggle.waitFor();
    if ((await treeToggle.getAttribute("aria-expanded")) !== "true") await treeToggle.click();
    const tree = explorer.getByRole("tree", { name: "Files", exact: true });
    await tree.waitFor();

    markStage(`files-${phase}-file-row`);
    const row = tree.getByRole("treeitem", { name: fileName, exact: true });
    await row.waitFor();
    markStage(`files-${phase}-file-select`);
    await row.click();
    return explorer;
  } catch (error) {
    await fileRootEvidence(page, phase, projectMenu).catch(() => {
      console.error("Files browser evidence unavailable.");
    });
    throw error;
  }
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
