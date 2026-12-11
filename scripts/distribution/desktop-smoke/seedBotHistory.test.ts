// @effect-diagnostics nodeBuiltinImport:off -- Verify both modes against isolated SQLite fixture copies.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { expect, it } from "vite-plus/test";
import { BOT_NAME, HOME_BOT_NAME, seedBotHistory } from "./seedBotHistory.ts";

it.each([
  { mode: "unpackaged navigation", model: null },
  {
    mode: "packaged macOS conversation",
    model: { instanceId: "pi", slug: "exodus-smoke/desktop" },
  },
])("seeds release history for $mode", ({ model }) => {
  const exodusHome = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-history-seed-"));
  const databasePath = NodePath.join(exodusHome, "userdata/statev2.sqlite");
  try {
    seedBotHistory({ exodusHome, databasePath, model });
    const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(
        db
          .prepare(`
        SELECT b.name, b.is_main, b.default_provider_instance_id AS provider, b.default_model AS model,
          binding.cwd, binding.thread_id
        FROM exodus_bots b
        JOIN exodus_conversations c ON c.bot_id = b.bot_id
        JOIN exodus_current_bindings current ON current.conversation_id = c.conversation_id
        JOIN exodus_execution_bindings binding ON binding.binding_id = current.binding_id
        ORDER BY b.is_main DESC
      `)
          .all(),
      ).toEqual([
        {
          name: HOME_BOT_NAME,
          is_main: 1,
          provider: model?.instanceId ?? null,
          model: model?.slug ?? null,
          cwd: exodusHome,
          thread_id: "launch-check-other",
        },
        {
          name: BOT_NAME,
          is_main: 0,
          provider: model?.instanceId ?? null,
          model: model?.slug ?? null,
          cwd: exodusHome,
          thread_id: "launch-check-thread",
        },
      ]);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      db.close();
    }
  } finally {
    NodeFS.rmSync(exodusHome, { recursive: true, force: true });
  }
});
