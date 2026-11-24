// @effect-diagnostics nodeBuiltinImport:off - Tests exercise host SQLite and Git fixture seeding directly.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { describe, expect, it } from "@effect/vitest";

import {
  FIXTURE_ENVIRONMENT,
  FIXTURE_PRIMARY_THREAD_ID,
  FIXTURE_PROJECT,
  FIXTURE_THREADS,
  hasSeedableSchema,
  seedFixtureEnvironment,
} from "./fixtureEnvironment.ts";

const FIXTURE_NOW_MS = 1_700_000_000_000;

function createSeedableSchema(dbPath: string): void {
  NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
  const database = new NodeSqlite.DatabaseSync(dbPath);
  try {
    database.exec(`
      CREATE TABLE projection_projects (
        project_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        workspace_root TEXT NOT NULL,
        default_model_selection_json TEXT NOT NULL,
        scripts_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      );
      CREATE TABLE projection_threads (
        thread_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        title TEXT NOT NULL,
        model_selection_json TEXT NOT NULL,
        runtime_mode TEXT NOT NULL,
        interaction_mode TEXT NOT NULL,
        branch TEXT,
        worktree_path TEXT,
        latest_turn_id TEXT,
        latest_user_message_at TEXT,
        pending_approval_count INTEGER NOT NULL,
        pending_user_input_count INTEGER NOT NULL,
        has_actionable_proposed_plan INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived_at TEXT,
        deleted_at TEXT,
        settled_override TEXT,
        settled_at TEXT,
        snoozed_until TEXT,
        snoozed_at TEXT
      );
      CREATE TABLE projection_thread_sessions (
        thread_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        provider_name TEXT NOT NULL,
        provider_instance_id TEXT NOT NULL,
        provider_session_id TEXT,
        provider_thread_id TEXT,
        runtime_mode TEXT NOT NULL,
        active_turn_id TEXT,
        last_error TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE projection_thread_messages (
        message_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        is_streaming INTEGER NOT NULL,
        attachments_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  } finally {
    database.close();
  }
}

describe("fixtureEnvironment", () => {
  it("defines consistent primary project and journey thread fixtures", () => {
    expect(FIXTURE_ENVIRONMENT.projectId).toBe(FIXTURE_PROJECT.id);
    expect(FIXTURE_THREADS.length).toBe(3);
    expect(new Set(FIXTURE_THREADS.map((thread) => thread.id)).size).toBe(FIXTURE_THREADS.length);
    for (const thread of FIXTURE_THREADS) {
      expect(thread.projectId).toBe(FIXTURE_PROJECT.id);
    }
    const primary = FIXTURE_THREADS.find((thread) => thread.id === FIXTURE_PRIMARY_THREAD_ID);
    expect(primary?.title).toBe("Make remote coding feel local ✦");
    expect(FIXTURE_THREADS.map((thread) => thread.title)).toEqual([
      "Make remote coding feel local ✦",
      "Put the command center in your pocket",
      "Tune the handoff haptics",
    ]);
  });

  it("requires all projection tables and snooze columns before seeding", async () => {
    const tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "mobile-e2e-schema-"));
    try {
      const missingDb = NodePath.join(tempDir, "missing.sqlite");
      expect(hasSeedableSchema(missingDb)).toBe(false);

      const partialDb = NodePath.join(tempDir, "partial.sqlite");
      const db = new NodeSqlite.DatabaseSync(partialDb);
      db.exec("CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY)");
      db.close();
      expect(hasSeedableSchema(partialDb)).toBe(false);

      const readyDb = NodePath.join(tempDir, "ready.sqlite");
      createSeedableSchema(readyDb);
      expect(hasSeedableSchema(readyDb)).toBe(true);
    } finally {
      await NodeFSP.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("seeds the git workspace, projection tables, and terminal buffer deterministically", async () => {
    const baseDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "mobile-e2e-seed-"));
    try {
      const dbPath = NodePath.join(baseDir, "userdata", "statev2.sqlite");
      createSeedableSchema(dbPath);

      const seeded = await seedFixtureEnvironment({ baseDir, now: FIXTURE_NOW_MS });
      expect(seeded.dbPath).toBe(dbPath);

      const branch = NodeChildProcess.execFileSync(
        "git",
        ["-C", seeded.workspaceRoot, "branch", "--show-current"],
        { encoding: "utf8" },
      ).trim();
      expect(branch).toBe("feat/remote-command-center");

      const status = NodeChildProcess.execFileSync(
        "git",
        ["-C", seeded.workspaceRoot, "status", "--short"],
        { encoding: "utf8" },
      );
      expect(status).toContain("environmentPresence.ts");
      expect(status).toContain("RemoteHandoffCard.tsx");

      const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
      try {
        const projects = db.prepare("SELECT project_id, title FROM projection_projects").all();
        expect(projects).toEqual([
          { project_id: FIXTURE_PROJECT.id, title: FIXTURE_PROJECT.title },
        ]);

        const threads = db
          .prepare(
            "SELECT thread_id, title, pending_approval_count, settled_override FROM projection_threads ORDER BY rowid",
          )
          .all();
        expect(threads).toEqual([
          {
            thread_id: "remote-command-center",
            title: "Make remote coding feel local ✦",
            pending_approval_count: 0,
            settled_override: null,
          },
          {
            thread_id: "pocket-command-center",
            title: "Put the command center in your pocket",
            pending_approval_count: 1,
            settled_override: null,
          },
          {
            thread_id: "handoff-haptics",
            title: "Tune the handoff haptics",
            pending_approval_count: 0,
            settled_override: "settled",
          },
        ]);

        const messages = db
          .prepare("SELECT COUNT(*) AS count FROM projection_thread_messages")
          .get() as { count: number };
        expect(messages.count).toBe(6);
      } finally {
        db.close();
      }

      const safeId = Buffer.from(FIXTURE_PRIMARY_THREAD_ID).toString("base64url");
      const terminalLog = await NodeFSP.readFile(
        NodePath.join(baseDir, "userdata", "logs", "terminals", `terminal_${safeId}.log`),
        "utf8",
      );
      expect(terminalLog).toContain("612 passed");
    } finally {
      await NodeFSP.rm(baseDir, { recursive: true, force: true });
    }
  });
});
