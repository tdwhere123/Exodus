import { botId, roomId, type LifecycleImpact, type LifecycleOp } from '@exodus/protocol'
import { expect, it } from 'vitest'
import { archiveStepReady, lifecycleOpStatus, sameLifecycleImpact } from '../src/client/lifecycle/lifecycle-impact-model.ts'

const room = roomId('room-a'), successor = { botId: botId('next'), name: 'Next' }
const impact: LifecycleImpact = {
  version: 4, isPrimary: true, primaryCandidates: [successor],
  coordinatorRooms: [{ roomId: room, name: 'A', version: 6, eligibleSuccessors: [successor] }],
  memberRooms: [], activeWorkItems: [], pendingDeliveryCount: 0, enabledRoutineCount: 0,
}

it('requires explicit primary, per-Room and in-flight choices and detects changed impact', () => {
  expect(archiveStepReady(1, impact, undefined, {}, false)).toBe(false)
  expect(archiveStepReady(1, impact, null, {}, false)).toBe(true)
  expect(archiveStepReady(2, impact, null, {}, false)).toBe(false)
  expect(archiveStepReady(2, impact, null, { [room]: 'not-a-member' }, false)).toBe(false)
  expect(archiveStepReady(2, impact, null, { [room]: null }, false)).toBe(true)
  expect(archiveStepReady(2, impact, null, { [room]: successor.botId }, false)).toBe(true)
  expect(archiveStepReady(3, impact, null, {}, false)).toBe(false)
  expect(archiveStepReady(3, impact, null, {}, true)).toBe(true)
  expect(sameLifecycleImpact(impact, { ...impact, pendingDeliveryCount: 1 })).toBe(false)
})

it('keeps unwired and uncertain cleanup separate from completed cleanup', () => {
  const op: LifecycleOp = { opId: 'delete-a', kind: 'permanent_delete', botId: 'a', version: 3, items: [
    { kind: 'alaya_grants', state: 'unwired', detail: null },
    { kind: 'dsh_private_attachment', state: 'unknown_pending_reconcile', detail: null },
  ] }
  expect(lifecycleOpStatus(null)).toBe('pending')
  expect(lifecycleOpStatus(op)).toBe('retry')
  expect(lifecycleOpStatus({ ...op, items: [op.items[0]!] })).toBe('unwired')
})
