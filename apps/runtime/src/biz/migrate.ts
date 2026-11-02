import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { ErrorCode } from "@exodus/contracts";

/** Current authoritative business schema version. Bump only with an explicit migration path. */
export const BIZ_SCHEMA_VERSION = 4;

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

/**
 * Explicit v2 → v3: dedupe content fingerprint for idempotency conflict detection.
 * payload_json remains the sole authority for message refs/content; fingerprint is
 * a durable compare key bound to requestId (dedupe_key).
 */
export function migrateV2ToV3(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(dedupe_registry)`).all() as Array<{
    name: string;
  }>;
  const names = new Set(cols.map((c) => c.name));
  if (!names.has("content_fingerprint")) {
    db.exec(`ALTER TABLE dedupe_registry ADD COLUMN content_fingerprint TEXT`);
  }

  // Backfill fingerprints from stored messages so replay comparison works on old rows.
  const rows = db
    .prepare(
      `SELECT d.dedupe_key AS dedupe_key,
              m.room_id AS room_id,
              m.author_kind AS author_kind,
              m.author_id AS author_id,
              m.payload_json AS payload_json,
              m.work_item_id AS work_item_id
       FROM dedupe_registry d
       JOIN biz_messages m ON m.message_id = d.message_id
       WHERE d.content_fingerprint IS NULL OR d.content_fingerprint = ''`,
    )
    .all() as Array<{
    dedupe_key: string;
    room_id: string;
    author_kind: string;
    author_id: string;
    payload_json: string;
    work_item_id: string | null;
  }>;

  const upd = db.prepare(
    `UPDATE dedupe_registry SET content_fingerprint = ? WHERE dedupe_key = ?`,
  );
  for (const r of rows) {
    let payload: unknown = {};
    try {
      payload = JSON.parse(r.payload_json);
    } catch {
      payload = { raw: r.payload_json };
    }
    const fp = fingerprintBusinessIntent({
      roomId: r.room_id,
      authorKind: r.author_kind,
      authorId: r.author_id,
      workItemId: r.work_item_id,
      payload,
    });
    upd.run(fp, r.dedupe_key);
  }

  // Any remaining null (orphan dedupe without message) gets a sentinel — fail closed on compare.
  db.prepare(
    `UPDATE dedupe_registry SET content_fingerprint = 'legacy-orphan'
     WHERE content_fingerprint IS NULL OR content_fingerprint = ''`,
  ).run();
}

/**
 * Explicit v3 → v4: WorkItem acceptance / waiting_reason; Attempt frozen assignment_epoch
 * and waiting_reason. Epoch write-guard for outcomes lives in domain apply path.
 */
export function migrateV3ToV4(db: DatabaseSync): void {
  const wiCols = db.prepare(`PRAGMA table_info(work_items)`).all() as Array<{ name: string }>;
  const wiNames = new Set(wiCols.map((c) => c.name));
  if (!wiNames.has("acceptance_json")) {
    db.exec(`ALTER TABLE work_items ADD COLUMN acceptance_json TEXT NOT NULL DEFAULT '{}'`);
  }
  if (!wiNames.has("waiting_reason")) {
    db.exec(`ALTER TABLE work_items ADD COLUMN waiting_reason TEXT`);
  }

  const attCols = db.prepare(`PRAGMA table_info(attempts)`).all() as Array<{ name: string }>;
  const attNames = new Set(attCols.map((c) => c.name));
  if (!attNames.has("assignment_epoch")) {
    db.exec(`ALTER TABLE attempts ADD COLUMN assignment_epoch INTEGER NOT NULL DEFAULT 0`);
  }
  if (!attNames.has("waiting_reason")) {
    db.exec(`ALTER TABLE attempts ADD COLUMN waiting_reason TEXT`);
  }
}

/** Canonical fingerprint of authoritative message intent fields (for idempotency). */
export function fingerprintBusinessIntent(input: {
  roomId: string;
  authorKind: string;
  authorId: string;
  workItemId?: string | null;
  payload: unknown;
}): string {
  const p =
    input.payload && typeof input.payload === "object"
      ? (input.payload as Record<string, unknown>)
      : {};
  const contentParts = Array.isArray(p.contentParts)
    ? p.contentParts
    : p.text != null
      ? [{ type: "text", text: String(p.text) }]
      : [];
  const recipients = Array.isArray(p.recipientAgentIds)
    ? [...p.recipientAgentIds].map(String).sort()
    : [];
  const canonical = {
    roomId: input.roomId,
    authorKind: input.authorKind,
    authorId: input.authorId,
    workItemId: input.workItemId ?? null,
    recipientAgentIds: recipients,
    replyTo: p.replyTo ?? null,
    threadId: p.threadId ?? null,
    causationId: p.causationId ?? null,
    correlationId: p.correlationId ?? null,
    sourceRef: p.sourceRef ?? null,
    visibility: p.visibility ?? "members",
    contentParts,
  };
  return stableStringify(canonical);
}

function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(obj).sort()) {
      out[k] = sortKeys(obj[k]);
    }
    return out;
  }
  return value;
}

type ForwardMigration = (db: DatabaseSync) => void;

/** Map: fromVersion → migrator that advances to fromVersion+1. */
const FORWARD: Record<number, ForwardMigration> = {
  1: migrateV1ToV2,
  2: migrateV2ToV3,
  3: migrateV3ToV4,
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
