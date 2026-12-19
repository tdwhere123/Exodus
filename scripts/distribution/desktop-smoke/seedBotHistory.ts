// @effect-diagnostics nodeBuiltinImport:off -- Seed only a disposable copy of the desktop release fixture.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { profileDatabaseIncompatibility } from "../../../apps/server/src/platform/sqlite/releaseDatabaseFormat.ts";

// A synthetic release-format database with one project and two independent native thread histories.
// Preview-profile rejection is tested separately; this smoke exercises packaged launch/navigation.
const FIXTURE_DB = NodePath.join(
  import.meta.dirname,
  "../../fixtures/desktop-launch/statev2.sqlite",
);
export const HOME_BOT_NAME = "Release home";
export const BOT_NAME = "Release launch check";
export const FRESH_BOT_NAME = "Packaged first send";

// Only the temporary copy receives contacts/bindings. The fixture already has the two distinct
// native thread histories; leave them untouched so navigation is tested against persisted data.
export function seedBotHistory({
  databasePath,
  exodusHome,
  model,
}: {
  readonly databasePath: string;
  readonly exodusHome: string;
  readonly model: { readonly instanceId: string; readonly slug: string } | null;
}) {
  const incompatible = profileDatabaseIncompatibility(FIXTURE_DB, true);
  if (incompatible) throw new Error(incompatible);
  NodeFS.mkdirSync(NodePath.dirname(databasePath), { recursive: true });
  NodeFS.copyFileSync(FIXTURE_DB, databasePath);
  const db = new NodeSqlite.DatabaseSync(databasePath);
  try {
    db.exec("PRAGMA foreign_keys = ON; BEGIN");
    const bot = db.prepare(`
      INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, is_main, default_provider_instance_id, default_model, version, created_at, updated_at)
      VALUES (?, ?, '#73786a', 'active', ?, ?, ?, 1, ?, ?)`);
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
      bot.run(botId, name, isMain, null, null, at, at);
      main.run(mainId, botId, at, at);
      binding.run(bindingId, mainId, botId, exodusHome, thread, at, at);
      current.run(bindingId, mainId, botId, at);
    }
    if (model !== null) {
      // The seeded history threads belong to a project, not to a projectless Main.
      // A new Main has no binding: the real send allocates its own scratch workspace and thread.
      const botId = "bot-packaged-first-send";
      bot.run(botId, FRESH_BOT_NAME, 0, model.instanceId, model.slug, at, at);
      main.run("main-packaged-first-send", botId, at, at);
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

// The packaged acceptance path calls this after booting an empty scratch profile with the
// actual installed Host and quitting normally. Keep this first send independent of navigation data.
export function seedFreshNativeBot({
  databasePath,
  model,
}: {
  readonly databasePath: string;
  readonly model: { readonly instanceId: string; readonly slug: string };
}) {
  if (!NodeFS.statSync(databasePath).isFile()) throw new Error("Expected initialized scratch DB.");
  const db = new NodeSqlite.DatabaseSync(databasePath);
  try {
    db.exec("PRAGMA foreign_keys = ON; BEGIN");
    // Verify the installed Host created the expected view columns.
    db.prepare("SELECT state_json, nodes_json FROM exodus_ui_views LIMIT 0").all();
    if (db.prepare("SELECT COUNT(*) AS count FROM exodus_bots").get()?.count !== 0)
      throw new Error("Expected an empty native acceptance profile.");
    const botId = "bot-packaged-first-send";
    const at = "2026-10-27T10:00:00.000Z";
    db.prepare(
      `INSERT INTO exodus_bots
       (bot_id, name, identity_color, lifecycle, is_main, default_provider_instance_id, default_model, version, created_at, updated_at)
       VALUES (?, ?, '#73786a', 'active', 1, ?, ?, 1, ?, ?)`,
    ).run(botId, FRESH_BOT_NAME, model.instanceId, model.slug, at, at);
    const conversationId = "main-packaged-first-send";
    db.prepare(
      `INSERT INTO exodus_conversations (conversation_id, kind, bot_id, version, created_at, updated_at)
       VALUES (?, 'main', ?, 1, ?, ?)`,
    ).run(conversationId, botId, at, at);
    db.exec("COMMIT");
    return conversationId;
  } finally {
    db.close();
  }
}
