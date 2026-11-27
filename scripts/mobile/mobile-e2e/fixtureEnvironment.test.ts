// @effect-diagnostics nodeBuiltinImport:off - Tests exercise host SQLite and Git fixture seeding directly.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import {
  OrchestrationV2AppThreadJson,
  OrchestrationV2ConversationMessageJson,
  OrchestrationV2RunJson,
  OrchestrationV2RuntimeRequestJson,
  OrchestrationV2TurnItemJson,
} from "@exodus/contracts/execution";
import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  FIXTURE_ENVIRONMENT,
  FIXTURE_PRIMARY_THREAD_ID,
  FIXTURE_PROJECT,
  FIXTURE_THREADS,
  hasSeedableSchema,
  seedFixtureEnvironment,
} from "./fixtureEnvironment.ts";

const decodeThread = Schema.decodeUnknownSync(Schema.fromJsonString(OrchestrationV2AppThreadJson));
const decodeRun = Schema.decodeUnknownSync(Schema.fromJsonString(OrchestrationV2RunJson));
const decodeMessage = Schema.decodeUnknownSync(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJson),
);
const decodeRuntimeRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(OrchestrationV2RuntimeRequestJson),
);
const decodeTurnItem = Schema.decodeUnknownSync(Schema.fromJsonString(OrchestrationV2TurnItemJson));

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
      CREATE TABLE orchestration_v2_projection_threads (
        thread_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        title TEXT NOT NULL,
        default_provider TEXT NOT NULL,
        provider_instance_id TEXT NOT NULL,
        runtime_mode TEXT NOT NULL,
        interaction_mode TEXT NOT NULL,
        active_provider_thread_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived_at TEXT,
        deleted_at TEXT,
        payload_json TEXT NOT NULL
      );
      CREATE TABLE orchestration_v2_projection_runs (
        run_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        ordinal INTEGER NOT NULL,
        provider TEXT NOT NULL,
        provider_instance_id TEXT NOT NULL,
        provider_thread_id TEXT,
        status TEXT NOT NULL,
        requested_at TEXT NOT NULL,
        completed_at TEXT,
        payload_json TEXT NOT NULL
      );
      CREATE TABLE orchestration_v2_projection_messages (
        message_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        run_id TEXT,
        node_id TEXT,
        role TEXT NOT NULL,
        streaming INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        search_text TEXT
      );
      CREATE TABLE orchestration_v2_projection_runtime_requests (
        runtime_request_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        provider_turn_id TEXT,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        resolved_at TEXT,
        payload_json TEXT NOT NULL
      );
      CREATE TABLE orchestration_v2_projection_turn_items (
        turn_item_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        run_id TEXT,
        node_id TEXT,
        provider_thread_id TEXT,
        provider_turn_id TEXT,
        parent_item_id TEXT,
        ordinal INTEGER NOT NULL,
        type TEXT NOT NULL,
        status TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        inline_work_output INTEGER NOT NULL DEFAULT 0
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

  it("requires all V2 projection tables and required columns before seeding", async () => {
    const tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "mobile-e2e-schema-"));
    try {
      const missingDb = NodePath.join(tempDir, "missing.sqlite");
      expect(hasSeedableSchema(missingDb)).toBe(false);

      const partialDb = NodePath.join(tempDir, "partial.sqlite");
      const db = new NodeSqlite.DatabaseSync(partialDb);
      db.exec("CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY)");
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

        const activeRows = db
          .prepare(
            `SELECT thread_id, title, payload_json
             FROM orchestration_v2_projection_threads
             WHERE deleted_at IS NULL AND archived_at IS NULL
             ORDER BY rowid`,
          )
          .all() as Array<{ thread_id: string; title: string; payload_json: string }>;
        const decoded = activeRows.map((row) => decodeThread(row.payload_json));
        expect(decoded.map((thread) => thread.title)).toEqual([
          "Make remote coding feel local ✦",
          "Put the command center in your pocket",
          "Tune the handoff haptics",
        ]);
        expect(decoded.map((thread) => thread.id)).toEqual(
          FIXTURE_THREADS.map((thread) => thread.id),
        );
        expect(decoded.every((thread) => thread.providerInstanceId === "pi")).toBe(true);
        expect(decoded.every((thread) => thread.modelSelection.instanceId === "pi")).toBe(true);
        expect(
          decoded.every((thread) => thread.deletedAt === null && thread.archivedAt === null),
        ).toBe(true);
        expect(decoded[2]?.settledOverride).toBe("settled");

        const runs = db
          .prepare("SELECT payload_json FROM orchestration_v2_projection_runs")
          .all() as Array<{ payload_json: string }>;
        expect(runs.map((row) => decodeRun(row.payload_json))).toHaveLength(3);

        const messages = db
          .prepare("SELECT payload_json FROM orchestration_v2_projection_messages")
          .all() as Array<{ payload_json: string }>;
        expect(messages.map((row) => decodeMessage(row.payload_json))).toHaveLength(6);

        const items = db
          .prepare("SELECT payload_json FROM orchestration_v2_projection_turn_items")
          .all() as Array<{ payload_json: string }>;
        const decodedItems = items.map((row) => decodeTurnItem(row.payload_json));
        expect(decodedItems.length).toBeGreaterThanOrEqual(6);

        const pendingApprovalRow = db
          .prepare(
            `SELECT payload_json
             FROM orchestration_v2_projection_runtime_requests
             WHERE thread_id = ? AND status = 'pending'
             ORDER BY (kind = 'user_input') ASC, created_at DESC, runtime_request_id DESC
             LIMIT 1`,
          )
          .get("pocket-command-center") as { payload_json: string } | undefined;
        expect(pendingApprovalRow).toBeDefined();
        const pendingApproval = decodeRuntimeRequest(pendingApprovalRow!.payload_json);
        expect(pendingApproval).toMatchObject({
          id: "pocket-command-center-approval",
          kind: "command",
          status: "pending",
          responseCapability: { type: "live" },
          resolvedAt: null,
        });
        const approvalItem = decodedItems.find((item) => item.type === "approval_request");
        expect(approvalItem).toMatchObject({
          type: "approval_request",
          requestId: pendingApproval.id,
          status: "waiting",
        });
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
