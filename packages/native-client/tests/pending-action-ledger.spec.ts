import { expect, it } from 'vitest'
import {
  pendingActionPrefix, readPendingActions, reconcilePendingActions, recordPendingAction,
} from '../src/client/shell/pending-action-ledger.ts'
import type { ActionRequiredItem } from '@exodus/protocol'

function makeStorage() {
  const data = new Map<string, string>()
  return {
    get length() { return data.size },
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
  }
}
const action: ActionRequiredItem = {
  actionId: 'verify', bindingId: 'main', dshSessionId: null, workItemId: null, attemptId: null,
  attemptEpoch: null, kind: 'native_approval', nativeRef: 'verify-tool', status: 'pending',
  version: 1, summary: 'Confirm access', payload: {}, resolution: null, createdAt: 1, updatedAt: 1,
}
const intent = { actionId: action.actionId, expectedVersion: action.version, expectedAttemptEpoch: null, decision: 'allow' }

it('keeps persisted intent across reload and missing or pending reads until Host reports finality', () => {
  const storage = makeStorage()
  const prefix = pendingActionPrefix('live')
  recordPendingAction(storage, prefix, intent)
  storage.setItem(prefix + 'malformed', '{')
  const reloaded = readPendingActions(storage, prefix)
  expect(reloaded.get(action.actionId)).toEqual(intent)
  expect(readPendingActions(storage, pendingActionPrefix('mock_unwired')).size).toBe(0)
  expect(reconcilePendingActions(storage, prefix, reloaded, [])).toBe(reloaded)
  expect(reconcilePendingActions(storage, prefix, reloaded, [action])).toBe(reloaded)
  expect(reconcilePendingActions(storage, prefix, reloaded, [{ ...action, status: 'interrupted', version: action.version + 1 }]).size).toBe(0)
  expect(readPendingActions(storage, prefix).size).toBe(0)
})

it('preserves a newer submission from another tab when clearing a stale stored receipt', () => {
  const storage = makeStorage()
  const prefix = pendingActionPrefix('live')
  recordPendingAction(storage, prefix, intent)
  const oldTab = readPendingActions(storage, prefix)
  const replacement = { ...intent, expectedVersion: intent.expectedVersion + 2, decision: 'deny' }
  recordPendingAction(storage, prefix, replacement)
  reconcilePendingActions(storage, prefix, oldTab, [{ ...action, status: 'invalidated', version: intent.expectedVersion + 1 }])
  expect(readPendingActions(storage, prefix).get(action.actionId)).toEqual(replacement)
})
