// The fixture directory lives beside the disposable Host profile. Only the browser
// registers, opens and modifies the file through the same controls a person uses.
import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeURL from "node:url";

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

const failureReasons = new Set([
  "workspace_path_outside_root",
  "resolved_path_outside_root",
  "path_not_file",
  "binary_file",
  "operation_failed",
  "file_conflict",
]);
const digest = (bytes) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

function fileContentShape(value, original, expected) {
  if (value == null) return "unavailable";
  if (value === expected) return "expected";
  if (value === original) return "original";
  if (value.length === 0) return "empty";
  if (value === expected + "\n") return "extra_final_lf";
  if (value === expected.replaceAll("\n", "\r\n")) return "crlf";
  if (value === expected.replaceAll("\n", "\r\n") + "\r\n") return "crlf_and_final";
  if (value === "\uFEFF" + expected) return "bom";
  if (
    value.includes(expected) &&
    (value.includes(original) || value.includes(original.split("\n")[0]))
  ) {
    return "expected_plus_original_fragment";
  }
  return "other";
}

function fileSaveRpc(workspace, original, expected) {
  const requests = [];
  const expectedDigest = digest(expected);
  const originalDigest = digest(original);
  let saveArmed = false;
  let seen = 0;
  let closed = 0;
  function packets(payload) {
    if (typeof payload !== "string" || payload.length > 262_144) return [];
    try {
      const frame = JSON.parse(payload);
      return Array.isArray(frame) ? frame : [frame];
    } catch {
      return [];
    }
  }
  function observe(page, origin) {
    page.on("websocket", (socket) => {
      const url = new NodeURL.URL(socket.url());
      if (url.origin !== origin.replace(/^http/, "ws") || url.pathname !== "/ws") return;
      const pending = new Map();
      socket.on("close", () => {
        if (saveArmed) closed = Math.min(closed + 1, 9);
      });
      socket.on("framesent", ({ payload }) => {
        if (!saveArmed) return;
        for (const frame of packets(payload)) {
          if (frame?._tag !== "Request" || frame.tag !== "projects.writeFile") continue;
          seen = Math.min(seen + 1, 9);
          if (requests.length === 4 || !["string", "number"].includes(typeof frame.id)) continue;
          const input = frame.payload;
          const contents = typeof input?.contents === "string" ? input.contents : null;
          const row = {
            cwdMatches: input?.cwd === workspace,
            relativePathMatches: input?.relativePath === fileName,
            contents: fileContentShape(contents, original, expected),
            expectedDigest:
              input?.expectedDigest === undefined
                ? "missing"
                : input.expectedDigest === originalDigest
                  ? "original"
                  : "other",
            forceOverwrite: input?.forceOverwrite === true,
            exit: { result: "unobserved" },
          };
          requests.push(row);
          pending.set(String(frame.id), {
            row,
            inputDigest: contents === null ? null : digest(contents),
          });
        }
      });
      socket.on("framereceived", ({ payload }) => {
        if (!saveArmed || pending.size === 0) return;
        for (const frame of packets(payload)) {
          if (frame?._tag !== "Exit") continue;
          const request = pending.get(String(frame.requestId));
          if (request === undefined) continue;
          pending.delete(String(frame.requestId));
          const exit = frame.exit;
          if (exit?._tag === "Success") {
            const value = exit.value;
            const reportedDigest =
              typeof value?.digest === "string" && /^[0-9a-f]{64}$/.test(value.digest)
                ? value.digest
                : null;
            request.row.exit = {
              result: "success",
              pathMatches: value?.relativePath === fileName,
              digest:
                reportedDigest === null
                  ? "missing"
                  : reportedDigest === expectedDigest
                    ? "expected"
                    : reportedDigest === originalDigest
                      ? "original"
                      : "other",
              digestMatchesInput: reportedDigest !== null && reportedDigest === request.inputDigest,
              byteSizeMatchesExpected: value?.byteSize === Buffer.byteLength(expected),
            };
            request.row.reportedDigest = reportedDigest;
          } else if (exit?._tag === "Failure" && Array.isArray(exit.cause)) {
            request.row.exit = {
              result: "failure",
              causes: exit.cause.slice(0, 3).map((entry) => {
                const error = entry?.error;
                if (entry?._tag === "Fail" && error?._tag === "ProjectWriteFileError")
                  return failureReasons.has(error.failure) ? error.failure : "project_write_error";
                if (entry?._tag === "Fail" && error?._tag === "EnvironmentAuthorizationError")
                  return "authorization";
                if (entry?._tag === "Interrupt") return "interrupted";
                return entry?._tag === "Die" ? "defect" : "other";
              }),
            };
          } else request.row.exit = { result: "unexpected" };
        }
      });
    });
  }
  return {
    observe,
    arm() {
      saveArmed = true;
    },
    evidence(diskDigest) {
      return {
        requestsSeen: seen,
        socketsClosed: closed,
        requests: requests.map(({ reportedDigest, ...row }) => ({
          ...row,
          ...(reportedDigest == null
            ? {}
            : { receiptMatchesObservedDisk: reportedDigest === diskDigest }),
        })),
      };
    },
  };
}

function observeFixtureFile(file, originalIdentity, original, expected) {
  let fd;
  const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
  try {
    const named = NodeFS.lstatSync(file, { bigint: true });
    if (!named.isFile() || named.nlink !== 1n)
      return { evidence: { state: "not_single_regular_file" } };
    if (named.size > 4096n) return { evidence: { state: "oversize" } };
    fd = NodeFS.openSync(
      file,
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
    );
    const opened = NodeFS.fstatSync(fd, { bigint: true });
    if (!same(named, opened) || opened.mtimeNs !== named.mtimeNs)
      return { evidence: { state: "changed_during_sample" } };
    const buffer = Buffer.alloc(4097);
    const count = NodeFS.readSync(fd, buffer, 0, buffer.length, 0);
    const settled = NodeFS.lstatSync(file, { bigint: true });
    if (
      !same(opened, settled) ||
      settled.mtimeNs !== opened.mtimeNs ||
      settled.size !== opened.size
    )
      return { evidence: { state: "changed_during_sample" } };
    const bytes = buffer.subarray(0, count);
    return {
      diskDigest: digest(bytes),
      evidence: {
        state: "sampled",
        contents: fileContentShape(bytes.toString("utf8"), original, expected),
        sameFile: same(named, originalIdentity),
        mtimeChanged: named.mtimeNs !== originalIdentity.mtimeNs,
      },
    };
  } catch (error) {
    return { evidence: { state: error?.code === "ENOENT" ? "missing" : "unavailable" } };
  } finally {
    if (fd !== undefined) NodeFS.closeSync(fd);
  }
}

async function attachSaveUiWitness(page, original, expected) {
  // This listens to the actual Save click before the app handles it. It does
  // not dispatch/replace any event or record page contents.
  await page.evaluate(
    ({ original, expected }) => {
      const select = () =>
        [...document.querySelectorAll('[data-slot="project-file-editor"]')].find(
          (node) => node.getClientRects().length > 0 && !node.closest("[inert]"),
        );
      const sample = (editor) => {
        if (editor === undefined) return { state: "editor_absent" };
        const src = editor.querySelector('[data-slot="project-file-editor-source"][data-draft]');
        const draft = src?.getAttribute("data-draft");
        const button = editor.querySelector('button[aria-keyshortcuts="Meta+S Control+S"]');
        return {
          state: "editor_mounted",
          textboxPresent: Boolean(src?.querySelector('[role="textbox"]')),
          dirty: editor.querySelector('[data-slot="project-file-editor-dirty"]') !== null,
          alert: editor.querySelector('[role="alert"]') !== null,
          saveDisabled: button?.disabled ?? null,
          draft:
            draft == null
              ? "unavailable"
              : draft === expected
                ? "expected"
                : draft === original
                  ? "original"
                  : draft.length === 0
                    ? "empty"
                    : draft === expected + "\n"
                      ? "extra_final_lf"
                      : draft === expected.replaceAll("\n", "\r\n")
                        ? "crlf"
                        : "other",
        };
      };
      let clickedEditor;
      let clicked;
      document.addEventListener(
        "click",
        (event) => {
          const target =
            event.target instanceof Element
              ? event.target.closest('button[aria-keyshortcuts="Meta+S Control+S"]')
              : null;
          if (target === null || clicked !== undefined) return;
          clickedEditor = select();
          clicked = sample(clickedEditor);
        },
        { capture: true, passive: true },
      );
      globalThis.__exodusFilesSaveWitness = () => {
        const current = select();
        return {
          clicked,
          after: sample(current),
          sameEditor: current !== undefined && current === clickedEditor,
        };
      };
    },
    { original, expected },
  );
}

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
    // Activity and Resources each have their own Add view. The button is a
    // sibling of the tab scroller; the popup is portalled outside that shell.
    const resources = page.locator('[data-connected="tabbar-shell"]').filter({
      has: page.getByRole("tablist", { name: "Resources", exact: true }),
    });
    await resources.getByRole("button", { name: "Add view", exact: true }).click();
    markStage(`files-${phase}-file-menu-item`);
    const choice = page
      .getByRole("menu", { name: "Add view", exact: true })
      .getByRole("menuitem", { name: "File", exact: true });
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
  const original = markdown(before);
  const expected = markdown(after);
  NodeFS.writeFileSync(file, original, { flag: "wx", mode: 0o600 });
  const originalIdentity = NodeFS.lstatSync(file, { bigint: true });
  const rpc = fileSaveRpc(workspace, original, expected);

  markStage("files-register-project");
  const { context, page } = await openBot(initialLink, rpc.observe);
  await registerProject(page, workspace);
  const explorer = await openFile(page, markStage, "initial");
  markStage("files-initial-preview");
  await assertPreview(explorer, before);

  markStage("files-edit-source");
  await attachSaveUiWitness(page, original, expected);
  await explorer
    .getByRole("group", { name: "View mode", exact: true })
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  const editor = explorer.getByRole("region", { name: "Project file editor", exact: true });
  const source = editor.getByRole("textbox", { name: "File contents", exact: true });
  const dirty = editor.getByRole("img", { name: "Unsaved changes", exact: true });
  // CodeMirror owns selection state. Playwright fill selects only the DOM
  // before sending text; an editor update can reset that uncommitted range.
  await source.press("ControlOrMeta+a");
  await page.keyboard.insertText(expected);
  await dirty.waitFor();
  markStage("files-edit-replaced-exact");
  const draft = await editor
    .locator('[data-slot="project-file-editor-source"]')
    .getAttribute("data-draft");
  NodeAssert.equal(fileContentShape(draft, original, expected), "expected");
  NodeAssert.equal(NodeFS.readFileSync(file, "utf8"), original);

  markStage("files-save-edit");
  rpc.arm();
  let checkedBytes;
  try {
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await dirty.waitFor({ state: "hidden" });
    NodeAssert.equal(await editor.getByRole("alert").count(), 0);
    markStage("files-saved-exact-bytes");
    checkedBytes = NodeFS.readFileSync(file);
    NodeAssert.equal(checkedBytes.toString("utf8"), expected);
  } catch (error) {
    const disk = observeFixtureFile(file, originalIdentity, original, expected);
    const current = await Promise.race([
      page.evaluate(() => globalThis.__exodusFilesSaveWitness?.()).catch(() => undefined),
      NodeTimersPromises.setTimeout(1_000, undefined, { ref: false }),
    ]);
    console.error(
      `Files Save evidence: ${JSON.stringify({
        rpc: rpc.evidence(disk.diskDigest),
        disk: {
          ...disk.evidence,
          atAssertion: fileContentShape(checkedBytes?.toString("utf8"), original, expected),
          unchangedAfterAssertion:
            checkedBytes && disk.diskDigest ? digest(checkedBytes) === disk.diskDigest : null,
        },
        ui: current,
      })}`,
    );
    throw error;
  }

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
