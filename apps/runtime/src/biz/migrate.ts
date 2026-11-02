import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { ErrorCode } from "@exodus/contracts";

/** Current authoritative business schema version. Bump only with an explicit migration path. */
export const BIZ_SCHEMA_VERSION = 2;

const __dirname = dirname(fileURLToPath(import.meta.url));
export const SCHEMA_SQL_PATH = join(__dirname, "schema.sql");

export type MigrateResult =
  | { ok: true; from: number; to: number }
  | {
      ok: false;
      code: typeof ErrorCode.STORAGE_UNAVAILABLE | typeof ErrorCode.RUNTIME_INCOMPATIBLE;
      detail: string;
    };

function nowIso(): string {
  return new Date().toISOString();
}

export function readSchemaSql(): string {
  return readFileSync(SCHEMA_SQL_PATH, "utf8");
}

export function getSchemaVersion(db: DatabaseSync): number | null {
  const table = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name='meta_schema'`,
    )
    .get() as { name: string } | undefined;
  if (!table) return null;
  const row = db
    .prepare(`SELECT version FROM meta_schema WHERE singleton = 1`)
    .get() as { version: number } | undefined;
  return row ? Number(row.version) : null;
}

/** Explicit v1 → v2: persistent agents + immutable config revisions. */
export function migrateV1ToV2(db: DatabaseSync): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS agents (
  agent_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'archived')) DEFAULT 'active',
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  current_config_revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_config_revisions (
  agent_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  model_ref TEXT NOT NULL,
  thinking_profile TEXT NOT NULL,
  instructions TEXT NOT NULL,
  enabled_skill_ids TEXT NOT NULL,
  tool_policy_ref TEXT,
  resource_profile_ref TEXT,
  default_workspace_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, revision),
  FOREIGN KEY (agent_id) REFERENCES agents(agent_id)
);

CREATE INDEX IF NOT EXISTS idx_agents_status ON agents(status);
CREATE INDEX IF NOT EXISTS idx_agents_default ON agents(is_default) WHERE is_default = 1;
CREATE INDEX IF NOT EXISTS idx_agent_revisions_agent ON agent_config_revisions(agent_id);
`);
}

type ForwardMigration = (db: DatabaseSync) => void;

/** Map: fromVersion → migrator that advances to fromVersion+1. */
const FORWARD: Record<number, ForwardMigration> = {
  1: migrateV1ToV2,
};

function stampVersion(db: DatabaseSync, version: number): void {
  db.prepare(
    `UPDATE meta_schema SET version = ?, applied_at = ? WHERE singleton = 1`,
  ).run(version, nowIso());
}

/**
 * Apply schema. Explicit version paths only — never wipe/rebuild a damaged or unknown DB.
 * - empty / no meta → install current schema + stamp version
 * - matching version → no-op (IF NOT EXISTS ensure)
 * - older known version → run forward migrations
 * - newer / unknown → fail closed
 */
export function migrateBizDb(db: DatabaseSync): MigrateResult {
  db.exec("PRAGMA foreign_keys = ON;");

  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`)
    .all() as Array<{ name: string }>;
  const names = new Set(tables.map((t) => t.name));
  const version = getSchemaVersion(db);

  if (version === null) {
    // Empty file or pre-meta prototype: only allow install on truly empty DBs.
    const userTables = [...names].filter((n) => !n.startsWith("sqlite_"));
    if (userTables.length > 0) {
      return {
        ok: false,
        code: ErrorCode.STORAGE_UNAVAILABLE,
        detail: `biz db has tables ${userTables.join(",")} but no meta_schema version; refusing silent rebuild`,
      };
    }
    db.exec(readSchemaSql());
    db.prepare(
      `INSERT INTO meta_schema(singleton, version, applied_at) VALUES (1, ?, ?)`,
    ).run(BIZ_SCHEMA_VERSION, nowIso());
    return { ok: true, from: 0, to: BIZ_SCHEMA_VERSION };
  }

  if (version === BIZ_SCHEMA_VERSION) {
    // Ensure objects exist (IF NOT EXISTS) without changing version.
    db.exec(readSchemaSql());
    return { ok: true, from: version, to: version };
  }

  if (version > BIZ_SCHEMA_VERSION) {
    return {
      ok: false,
      code: ErrorCode.RUNTIME_INCOMPATIBLE,
      detail: `biz schema version ${version} is newer than runtime ${BIZ_SCHEMA_VERSION}`,
    };
  }

  let current = version;
  const from = version;
  while (current < BIZ_SCHEMA_VERSION) {
    const step = FORWARD[current];
    if (!step) {
      return {
        ok: false,
        code: ErrorCode.RUNTIME_INCOMPATIBLE,
        detail: `no migration path from biz schema ${current} to ${BIZ_SCHEMA_VERSION}`,
      };
    }
    step(db);
    const next = current + 1;
    stampVersion(db, next);
    current = next;
  }
  return { ok: true, from, to: current };
}
