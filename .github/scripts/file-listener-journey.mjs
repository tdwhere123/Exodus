import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { registerProjectInSettings } from "./project-fixture-journey.mjs";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const monitoring = (page) =>
  page.locator('[data-slot="settings-nav-item"][data-section="observation"]').click();

async function readListener(page, state) {
  const row = page.locator('[data-slot="local-watch-readback"]');
  await row.waitFor();
  await button(row, "Check status").click();
  await page.locator(`[data-slot="local-watch-readback"][data-state="${state}"]`).waitFor();
}

function readFacts(databasePath) {
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true, timeout: 750 });
  try {
    const subscriptions = db
      .prepare(`SELECT subscription_id, status FROM exodus_observation_subscriptions
      WHERE source_kind='builtin.workspace-files'`)
      .all();
    NodeAssert.equal(subscriptions.length, 1);
    const { subscription_id: id, status } = subscriptions[0];
    const events = db
      .prepare(`SELECT summary_title, json_extract(payload_json, '$.relativePath') AS path
      FROM exodus_observation_events WHERE subscription_id=? AND is_baseline=0 ORDER BY rowid`)
      .all(id);
    const workers = db.prepare("SELECT COUNT(*) AS count FROM exodus_work_attempts").get().count;
    NodeAssert.equal(workers, 0);
    const baseline = db
      .prepare("SELECT COUNT(*) AS count FROM exodus_observation_baselines WHERE subscription_id=?")
      .get(id).count;
    const files = db
      .prepare(
        "SELECT json_extract(state_json, '$.relativePath') AS file FROM exodus_observation_entities WHERE subscription_id=? ORDER BY file",
      )
      .all(id)
      .map((row) => row.file);
    return { id, status, events, baseline, files };
  } finally {
    db.close();
  }
}

export async function exerciseFileListener({ page, temp, databasePath, reopen, markStage }) {
  const name = "listener-journey";
  const workspace = NodePath.join(NodeFS.realpathSync(temp), name);
  NodeFS.mkdirSync(workspace, { mode: 0o700 });
  const write = (file) =>
    NodeFS.writeFileSync(NodePath.join(workspace, file), "synthetic\n", { flag: "wx" });
  await registerProjectInSettings(page, workspace, markStage);
  markStage("listener-configure");
  await monitoring(page);
  await button(page, "Add listener").click();
  const editor = page.locator('[data-slot="local-watch-editor"]');
  await editor.getByLabel("Registered project").selectOption({ label: name });
  await editor.getByLabel("Include globs").fill("*.txt");
  await button(editor, "Save listener configuration").click();
  markStage("listener-mounted");
  await readListener(page, "watching");
  const before = readFacts(databasePath);
  NodeAssert.equal(before.status, "active");
  write("visible-first.txt");
  markStage("listener-observe-first");
  await page
    .locator('[data-slot="local-watch-events"]')
    .getByText(/visible-first\.txt/)
    .waitFor();
  const active = readFacts(databasePath);
  NodeAssert.match(JSON.stringify(active.events), /visible-first\.txt/);
  markStage("listener-pause");
  await button(page, "Pause listener").click();
  await readListener(page, "paused");
  NodeAssert.equal(readFacts(databasePath).status, "paused");
  write("paused-online.txt");
  markStage("listener-restart-paused");
  const restarted = await reopen(() => write("paused-offline.txt"));
  const next = restarted.page;
  await next.getByTestId("shell-cluster-settings").click();
  await monitoring(next);
  await next
    .locator('[data-slot="local-watch-subscriptions"] button')
    .filter({ hasText: name })
    .click();
  await readListener(next, "paused");
  const paused = readFacts(databasePath);
  NodeAssert.equal(paused.id, before.id);
  NodeAssert.deepEqual(paused.events, active.events);
  markStage("listener-resume");
  await button(next, "Resume listener").click();
  await readListener(next, "watching");
  write("visible-second.txt");
  markStage("listener-observe-resumed");
  await next
    .locator('[data-slot="local-watch-events"]')
    .getByText(/visible-second\.txt/)
    .waitFor();
  const after = readFacts(databasePath);
  NodeAssert.equal(after.status, "active");
  NodeAssert.equal(after.id, before.id);
  NodeAssert.match(JSON.stringify(after.events), /visible-second\.txt/);
  NodeAssert.deepEqual(
    after.events.map((event) => event.path),
    ["visible-first.txt", "visible-second.txt"],
  );
  NodeAssert.ok(after.baseline > active.baseline);
  NodeAssert.deepEqual(after.files, [
    "paused-offline.txt",
    "paused-online.txt",
    "visible-first.txt",
    "visible-second.txt",
  ]);
  markStage("listener-activity");
  await button(next, "Open in Activity").click();
  const feed = next.locator('[data-slot="activity-feed-view"]:visible');
  await feed
    .getByText(/visible-second\.txt/)
    .first()
    .waitFor();
  NodeAssert.equal(await feed.getByText(/paused-(online|offline)\.txt/).count(), 0);
}
