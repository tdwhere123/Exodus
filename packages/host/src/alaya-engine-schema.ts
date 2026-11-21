import { createHash } from 'node:crypto'
import {
  parseMemoryScope,
  parseSurfaceReceipt,
  memoryRef,
  sourceRef,
  type MemoryRef,
  type MemoryScope,
  type SourceRef,
  type SurfaceReceipt,
} from '@exodus/protocol'
import type { HostStore } from './store.ts'

export const ALAYA_ENGINE_MIGRATION_SQL = `
CREATE TABLE alaya_engine_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  binary_path TEXT,
  data_dir TEXT,
  updated_at INTEGER NOT NULL
);
`

const ALAYA_ENGINE_AUX_SQL = `
CREATE TABLE IF NOT EXISTS alaya_engine_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  binary_path TEXT,
  data_dir TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS alaya_governance_requests (
  request_id TEXT PRIMARY KEY,
  payload_digest TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS alaya_memory_workspace_index (
  memory_ref TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  scope_json TEXT NOT NULL,
  source_refs_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`

export type StoredAlayaEngineConfig = {
  readonly enabled: boolean
  readonly binaryPath: string | null
  readonly dataDir: string | null
  readonly updatedAt: number | null
}

type EngineConfigRow = {
  enabled: number
  binary_path: string | null
  data_dir: string | null
  updated_at: number
}

type GovernanceRequestRow = {
  payload_digest: string
  receipt_json: string
}

type MemoryWorkspaceIndexRow = {
  memory_ref: string
  workspace_id: string
  scope_json: string
  source_refs_json: string
  updated_at: number
}

const parseMemoryReceipt = parseSurfaceReceipt(value => {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error('expected memoryRef')
  return memoryRef(value)
})

/** Idempotently initializes the Alaya engine config and governance receipt tables. */
export function ensureAlayaEngineTable(store: HostStore): void {
  store.db.exec(ALAYA_ENGINE_AUX_SQL)
}

export function readStoredAlayaEngineConfig(store: HostStore): StoredAlayaEngineConfig {
  ensureAlayaEngineTable(store)
  const row = store.db.prepare(
    'SELECT enabled, binary_path, data_dir, updated_at FROM alaya_engine_config WHERE id = 1',
  ).get() as EngineConfigRow | undefined
  if (row === undefined) {
    return { enabled: false, binaryPath: null, dataDir: null, updatedAt: null }
  }
  return {
    enabled: row.enabled === 1,
    binaryPath: row.binary_path,
    dataDir: row.data_dir,
    updatedAt: row.updated_at,
  }
}

export function writeStoredAlayaEngineConfig(
  store: HostStore,
  config: {
    readonly enabled: boolean
    readonly binaryPath: string | null
    readonly dataDir: string | null
    readonly updatedAt?: number
  },
): StoredAlayaEngineConfig {
  ensureAlayaEngineTable(store)
  const updatedAt = config.updatedAt ?? Date.now()
  store.db.prepare(`
    INSERT INTO alaya_engine_config (id, enabled, binary_path, data_dir, updated_at)
    VALUES (1, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      enabled = excluded.enabled,
      binary_path = excluded.binary_path,
      data_dir = excluded.data_dir,
      updated_at = excluded.updated_at
  `).run(config.enabled ? 1 : 0, config.binaryPath, config.dataDir, updatedAt)
  return {
    enabled: config.enabled,
    binaryPath: config.binaryPath,
    dataDir: config.dataDir,
    updatedAt,
  }
}

export function digestGovernancePayload(input: {
  readonly memoryRef: MemoryRef
  readonly action: string
  readonly note?: string
  readonly correctedText?: string
}): string {
  return createHash('sha256').update(JSON.stringify({
    memoryRef: input.memoryRef,
    action: input.action,
    note: input.note ?? null,
    correctedText: input.correctedText ?? null,
  })).digest('hex')
}

export function readStoredGovernanceReceipt(
  store: HostStore,
  requestId: string,
): { readonly payloadDigest: string, readonly receipt: SurfaceReceipt<MemoryRef> } | null {
  ensureAlayaEngineTable(store)
  const row = store.db.prepare(
    'SELECT payload_digest, receipt_json FROM alaya_governance_requests WHERE request_id = ?',
  ).get(requestId) as GovernanceRequestRow | undefined
  if (row === undefined) return null
  return {
    payloadDigest: row.payload_digest,
    receipt: parseMemoryReceipt(JSON.parse(row.receipt_json)),
  }
}

export function writeStoredGovernanceReceipt(
  store: HostStore,
  input: {
    readonly requestId: string
    readonly payloadDigest: string
    readonly receipt: SurfaceReceipt<MemoryRef>
    readonly createdAt?: number
  },
): void {
  ensureAlayaEngineTable(store)
  store.db.prepare(`
    INSERT OR IGNORE INTO alaya_governance_requests (request_id, payload_digest, receipt_json, created_at)
    VALUES (?, ?, ?, ?)
  `).run(input.requestId, input.payloadDigest, JSON.stringify(input.receipt), input.createdAt ?? Date.now())
}

export function upsertMemoryWorkspaceEntry(
  store: HostStore,
  input: {
    readonly memoryRef: MemoryRef
    readonly workspaceId: string
    readonly scope: MemoryScope
    readonly sourceRefs: readonly SourceRef[]
    readonly updatedAt?: number
  },
): void {
  ensureAlayaEngineTable(store)
  store.db.prepare(`
    INSERT INTO alaya_memory_workspace_index (memory_ref, workspace_id, scope_json, source_refs_json, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(memory_ref) DO UPDATE SET
      workspace_id = excluded.workspace_id,
      scope_json = excluded.scope_json,
      source_refs_json = excluded.source_refs_json,
      updated_at = excluded.updated_at
  `).run(
    input.memoryRef,
    input.workspaceId,
    JSON.stringify(input.scope),
    JSON.stringify(input.sourceRefs),
    input.updatedAt ?? Date.now(),
  )
}

export function readMemoryWorkspaceEntry(
  store: HostStore,
  ref: MemoryRef,
): {
  readonly memoryRef: MemoryRef
  readonly workspaceId: string
  readonly scope: MemoryScope
  readonly sourceRefs: readonly SourceRef[]
  readonly updatedAt: number
} | null {
  ensureAlayaEngineTable(store)
  const row = store.db.prepare(
    'SELECT memory_ref, workspace_id, scope_json, source_refs_json, updated_at FROM alaya_memory_workspace_index WHERE memory_ref = ?',
  ).get(ref) as MemoryWorkspaceIndexRow | undefined
  if (row === undefined) return null
  const parsedRefs = JSON.parse(row.source_refs_json) as unknown
  return {
    memoryRef: memoryRef(row.memory_ref),
    workspaceId: row.workspace_id,
    scope: parseMemoryScope(JSON.parse(row.scope_json)),
    sourceRefs: Array.isArray(parsedRefs) ? parsedRefs.filter((v): v is string => typeof v === 'string' && v.length > 0).map(sourceRef) : [],
    updatedAt: row.updated_at,
  }
}
