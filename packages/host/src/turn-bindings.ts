import type { FrozenSendSnapshot } from '@exodus/protocol'
import type { HostStore } from './store.ts'

export function turnSnapshot(store: HostStore, dshSessionId: string, turn: number): FrozenSendSnapshot | undefined {
  const row = store.db.prepare(
    'SELECT snapshot_json FROM turn_bindings WHERE dsh_session_id = ? AND turn = ?',
  ).get(dshSessionId, turn) as { snapshot_json: string } | undefined
  return row === undefined ? undefined : JSON.parse(row.snapshot_json) as FrozenSendSnapshot
}

export function latestTurnBinding(store: HostStore, dshSessionId: string): { requestId: string, snapshot: FrozenSendSnapshot } | undefined {
  const row = store.db.prepare(
    'SELECT request_id, snapshot_json FROM turn_bindings WHERE dsh_session_id = ? ORDER BY turn DESC LIMIT 1',
  ).get(dshSessionId) as { request_id: string, snapshot_json: string } | undefined
  return row === undefined ? undefined : { requestId: row.request_id, snapshot: JSON.parse(row.snapshot_json) as FrozenSendSnapshot }
}

export function bindTurnSnapshot(
  store: HostStore,
  dshSessionId: string,
  turn: number,
  requestId: string,
  snapshot: FrozenSendSnapshot,
): FrozenSendSnapshot {
  const existing = turnSnapshot(store, dshSessionId, turn)
  if (existing !== undefined) return existing
  store.db.prepare(
    'INSERT INTO turn_bindings (dsh_session_id, turn, request_id, snapshot_json) VALUES (?, ?, ?, ?)',
  ).run(dshSessionId, turn, requestId, JSON.stringify(snapshot))
  return snapshot
}
