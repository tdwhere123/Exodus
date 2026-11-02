import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { ErrorCode } from "@exodus/contracts";

/** Current authoritative business schema version. Bump only with an explicit migration path. */
export const BIZ_SCHEMA_VERSION = 1;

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

/**
 * Apply schema. Explicit version paths only — never wipe/rebuild a damaged or unknown DB.
 * - empty / no meta → install current schema + stamp version
 * - matching version → no-op
 * - older known version → run forward migrations (none yet beyond v1 install)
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

  // Forward migrations: currently none between 1..N; refuse unknown gaps.
  return {
    ok: false,
    code: ErrorCode.RUNTIME_INCOMPATIBLE,
    detail: `no migration path from biz schema ${version} to ${BIZ_SCHEMA_VERSION}`,
  };
}
