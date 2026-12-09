// @effect-diagnostics nodeBuiltinImport:off globalConsole:off
// Launches a packaged desktop app against a seeded Exodus home, opens a thread, and checks its
// messages render. Release jobs run it so a build whose backend or bundle cannot start fails
// before it is published.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import { _electron, type ElectronApplication } from "playwright-core";

// A snapshot from an older build on purpose: the packaged server must migrate it forward, as it
// does for every upgrading user. It holds one project and two threads, nothing else.
const FIXTURE_DB = NodePath.join(import.meta.dirname, "../fixtures/desktop-launch/statev2.sqlite");
const HOME_BOT_NAME = "Release home";
const BOT_NAME = "Release launch check";
const THREAD_MESSAGE = "The release opens and shows this thread.";
const STEP_TIMEOUT_MS = 60_000;

const { values } = NodeUtil.parseArgs({
  options: {
    executable: { type: "string" },
    // An unpackaged app directory for a plain Electron executable, as PR CI runs it.
    app: { type: "string" },
    "artifacts-dir": { type: "string" },
  },
});
const executable = values.executable;
if (!executable)
  throw new Error(
    "Usage: smoke-desktop-app.ts --executable <app> [--app <dir>] [--artifacts-dir <dir>]",
  );
const artifactsDir = NodePath.resolve(values["artifacts-dir"] ?? "desktop-launch-check");

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-desktop-launch-"));
const exodusHome = NodePath.join(home, "exodus");
const databasePath = NodePath.join(exodusHome, "userdata/statev2.sqlite");

// This older database has native thread history but no Exodus contacts. Seed the relations a
// historical Bot owned before upgrade, in the temporary copy only. Do not import unowned threads
// into real user accounts. The two old threads and all their messages are left intact.
function seedBotHistory() {
  NodeFS.mkdirSync(NodePath.dirname(databasePath), { recursive: true });
  NodeFS.copyFileSync(FIXTURE_DB, databasePath);
  const db = new NodeSqlite.DatabaseSync(databasePath);
  try {
    db.exec("PRAGMA foreign_keys = ON; BEGIN");
    const bot = db.prepare(`
      INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at)
      VALUES (?, ?, '#73786a', 'active', ?, 1, ?, ?)`);
    const main = db.prepare(`
      INSERT INTO exodus_conversations (conversation_id, kind, bot_id, version, created_at, updated_at)
      VALUES (?, 'main', ?, 1, ?, ?)`);
    const binding = db.prepare(`
      INSERT INTO exodus_execution_bindings
        (binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id, status, version, created_at, updated_at)
      VALUES (?, ?, ?, 'bot_main', 1, ?, ?, 'valid', 1, ?, ?)`);
    const current = db.prepare(`
      INSERT INTO exodus_current_bindings
        (binding_id, conversation_id, bot_id, binding_kind, version, updated_at)
      VALUES (?, ?, ?, 'bot_main', 1, ?)`);
    const at = "2026-10-27T10:00:00.000Z";
    // Start on a different Main Bot so the click and the thread-specific text verify navigation.
    for (const [thread, name, isMain] of [
      ["launch-check-other", HOME_BOT_NAME, 1],
      ["launch-check-thread", BOT_NAME, 0],
    ] as const) {
      const botId = `bot-${thread}`;
      const mainId = `main-${thread}`;
      const bindingId = `binding-${thread}`;
      bot.run(botId, name, isMain, at, at);
      main.run(mainId, botId, at, at);
      binding.run(bindingId, mainId, botId, exodusHome, thread, at, at);
      current.run(bindingId, mainId, botId, at);
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

let step = "preparing the seeded Bot conversations";
let app: ElectronApplication | undefined;
try {
  seedBotHistory();
  step = "launching the app";
  app = await _electron.launch({
    executablePath: executable,
    // Linux CI runners do not allow the Chromium sandbox's user namespaces.
    args: [...(values.app ? [NodePath.resolve(values.app)] : []), "--no-sandbox"],
    // HOME stays real: on macOS a fake HOME has no login keychain, and safeStorage blocks the
    // main process on a keychain dialog. macOS keeps its Electron profile in the runner's HOME.
    env: {
      ...process.env,
      XDG_CONFIG_HOME: NodePath.join(home, ".config"),
      XDG_DATA_HOME: NodePath.join(home, ".local/share"),
      EXODUS_HOME: exodusHome,
      EXODUS_TELEMETRY_ENABLED: "false",
      EXODUS_DISABLE_AUTO_UPDATE: "true",
    },
    timeout: STEP_TIMEOUT_MS,
  });
  // A backend that never starts leaves no window, or only the "could not start" window, so the
  // thread wait below fails either way and its screenshot shows the startup error.
  step = "waiting for the first window";
  const page = await app.firstWindow({ timeout: STEP_TIMEOUT_MS });
  try {
    const contacts = page.locator('[data-relation="contacts-rail"]');
    const messages = page.locator('[data-slot="conversation-timeline-message"]');
    step = "reading the Main Bot's seeded conversation";
    await contacts
      .getByRole("button", { name: new RegExp(HOME_BOT_NAME) })
      .click({ timeout: STEP_TIMEOUT_MS });
    await messages
      .getByText("A second thread so the sidebar has a list.", { exact: true })
      .waitFor({ timeout: STEP_TIMEOUT_MS });
    step = `opening the "${BOT_NAME}" contact`;
    await contacts
      .getByRole("button", { name: new RegExp(BOT_NAME) })
      .click({ timeout: STEP_TIMEOUT_MS });
    step = "reading the seeded conversation message";
    await messages.getByText(THREAD_MESSAGE, { exact: true }).waitFor({ timeout: STEP_TIMEOUT_MS });
  } catch (error) {
    NodeFS.mkdirSync(artifactsDir, { recursive: true });
    await page
      .screenshot({ path: NodePath.join(artifactsDir, "window.png"), timeout: 10_000 })
      .catch(() => {});
    throw error;
  }
  console.log("Desktop launch check passed: the app opened and showed the seeded thread.");
} catch (error) {
  console.error(`Desktop launch check failed while ${step}.`);
  NodeFS.mkdirSync(artifactsDir, { recursive: true });
  console.error(error instanceof Error ? error.message : error);
  const logs = NodePath.join(exodusHome, "userdata/logs");
  if (NodeFS.existsSync(logs)) {
    NodeFS.cpSync(logs, NodePath.join(artifactsDir, "logs"), { recursive: true });
    const serverLog = NodePath.join(logs, "server-child.log");
    if (NodeFS.existsSync(serverLog)) {
      console.error("\nLast backend output (server-child.log):");
      console.error(NodeFS.readFileSync(serverLog, "utf8").split("\n").slice(-20).join("\n"));
    }
  }
  process.exitCode = 1;
} finally {
  if (app) {
    // A hung app never finishes closing; kill it so the job does not wait for its timeout.
    // Playwright drops the process handle once the app closes, so read it first.
    const child = app.process();
    const closed = app.close().catch(() => {});
    await Promise.race([closed, NodeTimersPromises.setTimeout(10_000, undefined, { ref: false })]);
    child.kill("SIGKILL");
  }
  NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
