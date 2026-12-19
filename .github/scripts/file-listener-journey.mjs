import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { registerProjectInSettings } from "./project-fixture-journey.mjs";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const monitoring = (page) =>
  page.locator('[data-slot="settings-nav-item"][data-section="observation"]').click();
const activity = (page) =>
  page.locator('[data-slot="activity-feed-view"]:visible:not([aria-hidden="true"] *)');

async function latestFile(page, pattern) {
  const title = page.locator('[data-slot="local-watch-events"]').getByText(pattern);
  await title.waitFor();
  return title.innerText();
}

async function recordedFile(feed, title) {
  const row = feed
    .locator('[data-entry-kind="environment_event"][data-alert-intensity="silent"]')
    .filter({ hasText: title });
  await row.getByText("Recorded", { exact: true }).waitFor();
  return row;
}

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
      .prepare(`SELECT event_id, source_id, source_revision, summary_title,
        json_extract(payload_json, '$.relativePath') AS path
      FROM exodus_observation_events WHERE subscription_id=? AND is_baseline=0 ORDER BY rowid`)
      .all(id);
    // Alert intensity is a presentation preference. Inbox delivery requires a separate record.
    const notices = db
      .prepare(`SELECT COUNT(*) AS count FROM exodus_observation_deliveries
        WHERE subscription_id=? AND channel='notification_view'`)
      .get(id).count;
    NodeAssert.equal(notices, 0);
    const readCursors = db
      .prepare(`SELECT conversation_id, cursor_version
        FROM exodus_conversation_read_cursors ORDER BY conversation_id`)
      .all();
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
    return { id, status, events, baseline, files, readCursors };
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
  const firstTitle = await latestFile(page, /visible-first\.txt/);
  const active = readFacts(databasePath);
  NodeAssert.deepEqual(
    active.events.map((event) => event.path),
    ["visible-first.txt"],
  );
  const first = active.events[0];
  NodeAssert.equal(first.summary_title, firstTitle);
  markStage("listener-pause");
  await button(page, "Pause listener").click();
  await readListener(page, "paused");
  NodeAssert.equal(readFacts(databasePath).status, "paused");
  write("paused-online.txt");
  markStage("listener-inbox-silent");
  await page.keyboard.press("Escape");
  await page.locator('[data-slot="settings-surface"]').waitFor({ state: "hidden" });
  const inbox = page.locator('[data-slot="navigation-inbox"]');
  await inbox.locator('[data-slot="navigation-inbox-toggle"]').click();
  await inbox.locator('[data-inbox-page="cards"]').waitFor();
  NodeAssert.equal(await inbox.getByText(/visible-first\.txt/).count(), 0);
  await button(inbox, "Timeline").click();
  await inbox.locator("[data-inbox-timeline]").waitFor();
  NodeAssert.equal(await inbox.getByText(/visible-first\.txt/).count(), 0);
  markStage("listener-inbox-all-activity");
  await button(inbox, "View all activity").click();
  const all = activity(page);
  await recordedFile(all, firstTitle);
  await button(all, "Background Work").click();
  await all.locator('[data-category-pill="background-work"][aria-pressed="true"]').waitFor();
  NodeAssert.equal(await all.getByText(/visible-first\.txt/).count(), 0);
  await button(all, "Environment").click();
  await recordedFile(all, firstTitle);
  NodeAssert.deepEqual(readFacts(databasePath).readCursors, before.readCursors);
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
  const secondTitle = await latestFile(next, /visible-second\.txt/);
  const after = readFacts(databasePath);
  NodeAssert.equal(after.status, "active");
  NodeAssert.equal(after.id, before.id);
  NodeAssert.deepEqual(after.events[0], first);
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
  await next.locator('[data-slot="settings-surface"]').waitFor({ state: "hidden" });
  const feed = activity(next).filter({
    has: next.locator('[data-slot="activity-feed-title-group"] [data-slot="badge"]'),
  });
  NodeAssert.equal(after.events[1].summary_title, secondTitle);
  markStage("listener-after-restart-second");
  await recordedFile(feed, secondTitle);
  markStage("listener-after-restart-first");
  const original = await recordedFile(feed, firstTitle);
  NodeAssert.equal(await feed.getByText(/paused-(online|offline)\.txt/).count(), 0);
  markStage("listener-restarted-fact-history");
  await button(original, "Inspect").click();
  markStage("listener-focused-event");
  const observation = next.locator(
    '[data-slot="observation-resource-view"]:visible:not([aria-hidden="true"] *)',
  );
  await observation.getByText(`Focused event: ${firstTitle}`, { exact: true }).waitFor();
  markStage("listener-history-list");
  const history = observation.locator('[data-slot="observation-history"] li');
  for (const title of [firstTitle, secondTitle]) {
    await history.getByText(title, { exact: true }).waitFor();
  }
  NodeAssert.equal(await history.filter({ hasText: /paused-(online|offline)\.txt/ }).count(), 0);
  const inspected = readFacts(databasePath);
  NodeAssert.deepEqual(inspected.events, after.events);
  NodeAssert.deepEqual(inspected.readCursors, after.readCursors);
}
