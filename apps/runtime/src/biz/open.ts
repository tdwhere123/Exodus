import { DatabaseSync } from "node:sqlite";
import { ErrorCode } from "@exodus/contracts";
import { migrateBizDb, type MigrateResult } from "./migrate.js";
import { ensureDefaultAgent } from "./agent-registry.js";
import { BizStore } from "./store.js";

export type OpenBizResult =
  | { ok: true; store: BizStore; migrate: Extract<MigrateResult, { ok: true }> }
  | {
      ok: false;
      code: typeof ErrorCode.STORAGE_UNAVAILABLE | typeof ErrorCode.RUNTIME_INCOMPATIBLE;
      detail: string;
    };

/**
 * Open independent business SQLite. Runs explicit schema migrate; never rebuilds on damage.
 */
export function openBizStore(dbPath: string): OpenBizResult {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbPath);
  } catch (err) {
    return {
      ok: false,
      code: ErrorCode.STORAGE_UNAVAILABLE,
      detail: `cannot open biz db: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const migrated = migrateBizDb(db);
  if (!migrated.ok) {
    try {
      db.close();
    } catch {
      /* ignore */
    }
    return { ok: false, code: migrated.code, detail: migrated.detail };
  }
  const store = new BizStore(db, dbPath);
  // Seed default entry agent when missing (idempotent; no skill/tool auto-grant).
  ensureDefaultAgent(store.db);
  return { ok: true, store, migrate: migrated };
}

