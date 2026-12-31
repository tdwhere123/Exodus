import * as NodeAssert from "node:assert/strict";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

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
  return findProjectInSettings(page, workspace);
}

// The row exposes the exact path as its accessible description, not an always
// visible implementation detail. Keep registration assertions on identity.
export async function findProjectInSettings(page, workspace) {
  const project = page.locator('[data-slot="project-folder-item"]').filter({
    has: page.getByRole("button", { name: NodePath.basename(workspace), exact: true }),
  });
  await project.waitFor();
  NodeAssert.equal(
    await project.locator('[data-slot="project-folder-expand"]').getAttribute("aria-description"),
    workspace,
  );
  return project;
}

// A project decision can change the grant or permit the operation once. Only the
// separate native confirmation in the work phase should ever be accepted.
export async function declineProjectOperations({
  cards,
  declineLabel,
  workspace,
  databasePath,
  bot,
  phase,
  calls,
  markStage,
}) {
  const operations = calls.filter(({ name }) => name === "write" || name === "bash");
  for (const { name, arguments: args } of operations) {
    markStage(`project-${phase}-decline-${name}`);
    const request = cards
      .filter({ hasText: workspace })
      .filter({ hasText: args.path ?? args.command })
      .filter({ hasText: "Allow edits and commands" });
    for (const label of ["Allow once", "Allow for project"]) {
      await request.getByRole("button", { name: label, exact: true }).waitFor();
    }
    await request.getByRole("button", { name: declineLabel, exact: true }).click();
    await request.waitFor({ state: "hidden" });
  }
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    const revision = phase === "read" ? 1 : 3;
    const grant = db
      .prepare(`SELECT status, access, revision FROM exodus_bot_project_grants
      WHERE bot_id=? AND project_id=(SELECT project_id FROM exodus_projects WHERE workspace_root=?)`)
      .get(bot.id, workspace);
    NodeAssert.deepEqual({ ...grant }, { status: "active", access: "read", revision });
    const decisions = db
      .prepare(`SELECT json_extract(pending_payload_json, '$.operation.tool') AS tool, status
      FROM exodus_project_grant_requests WHERE bot_id=? AND requested_workspace_root=?
      AND requested_access='work' AND json_extract(pending_payload_json, '$.target.grantRevision')=?
      ORDER BY tool`)
      .all(bot.id, workspace, revision);
    NodeAssert.deepEqual(
      decisions.map((row) => ({ ...row })),
      operations
        .map(({ name }) => name)
        .sort()
        .map((tool) => ({ tool, status: "rejected" })),
    );
  } finally {
    db.close();
  }
}
