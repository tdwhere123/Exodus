import {
  parseModelProviderProtocol,
  parseModelRouteModelSpec,
  type ModelProviderProtocol,
  type ModelRouteModelSpec,
} from '@exodus/protocol'
import type { HostStore } from './store.ts'

/**
 * Non-secret provider route metadata only.
 * API keys are strictly stored in DSH `ctx.credentials`, never in SQLite.
 */
export const MODEL_CONNECTIONS_MIGRATION_SQL = `
CREATE TABLE model_provider_routes (
  provider_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  protocol TEXT NOT NULL,
  base_url TEXT,
  credential_ref TEXT,
  keyless_allowed INTEGER NOT NULL CHECK (keyless_allowed IN (0, 1)),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  is_custom INTEGER NOT NULL CHECK (is_custom IN (0, 1)),
  models_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`

export type StoredModelRoute = {
  readonly providerId: string
  readonly displayName: string
  readonly protocol: ModelProviderProtocol
  readonly baseURL: string | null
  readonly credentialRef: string | null
  readonly keylessAllowed: boolean
  readonly enabled: boolean
  readonly isCustom: boolean
  readonly models: readonly ModelRouteModelSpec[]
  readonly updatedAt: number
}

type StoredModelRouteRow = {
  provider_id: string
  display_name: string
  protocol: string
  base_url: string | null
  credential_ref: string | null
  keyless_allowed: number
  enabled: number
  is_custom: number
  models_json: string
  updated_at: number
}

function parseStoredModels(raw: string): readonly ModelRouteModelSpec[] {
  const parsed = JSON.parse(raw) as unknown
  if (!Array.isArray(parsed)) return []
  return parsed.map(item => parseModelRouteModelSpec(item))
}

function rowToStoredRoute(row: StoredModelRouteRow): StoredModelRoute {
  return {
    providerId: row.provider_id,
    displayName: row.display_name,
    protocol: parseModelProviderProtocol(row.protocol),
    baseURL: row.base_url,
    credentialRef: row.credential_ref,
    keylessAllowed: row.keyless_allowed === 1,
    enabled: row.enabled === 1,
    isCustom: row.is_custom === 1,
    models: parseStoredModels(row.models_json),
    updatedAt: row.updated_at,
  }
}

export function listStoredModelRoutes(store: HostStore): StoredModelRoute[] {
  const rows = store.db.prepare(
    'SELECT * FROM model_provider_routes ORDER BY is_custom ASC, updated_at ASC, provider_id ASC',
  ).all() as StoredModelRouteRow[]
  return rows.map(rowToStoredRoute)
}

export function getStoredModelRoute(store: HostStore, providerId: string): StoredModelRoute | null {
  const row = store.db.prepare(
    'SELECT * FROM model_provider_routes WHERE provider_id = ?',
  ).get(providerId) as StoredModelRouteRow | undefined
  return row === undefined ? null : rowToStoredRoute(row)
}

export function upsertStoredModelRoute(store: HostStore, route: StoredModelRoute): StoredModelRoute {
  store.db.prepare(`
    INSERT INTO model_provider_routes (
      provider_id, display_name, protocol, base_url, credential_ref,
      keyless_allowed, enabled, is_custom, models_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider_id) DO UPDATE SET
      display_name = excluded.display_name,
      protocol = excluded.protocol,
      base_url = excluded.base_url,
      credential_ref = excluded.credential_ref,
      keyless_allowed = excluded.keyless_allowed,
      enabled = excluded.enabled,
      is_custom = excluded.is_custom,
      models_json = excluded.models_json,
      updated_at = excluded.updated_at
  `).run(
    route.providerId,
    route.displayName,
    route.protocol,
    route.baseURL,
    route.credentialRef,
    route.keylessAllowed ? 1 : 0,
    route.enabled ? 1 : 0,
    route.isCustom ? 1 : 0,
    JSON.stringify(route.models),
    route.updatedAt,
  )
  return route
}

export function deleteStoredModelRoute(store: HostStore, providerId: string): boolean {
  const result = store.db.prepare('DELETE FROM model_provider_routes WHERE provider_id = ?').run(providerId)
  return Number(result.changes) > 0
}
