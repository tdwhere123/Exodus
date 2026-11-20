import { afterEach, describe, expect, it } from 'vitest'
import { insertBinding } from '../src/bindings.ts'
import { createBot, setBotLifecycle } from '../src/identity.ts'
import { permanentlyDeleteBot } from '../src/lifecycle.ts'
import {
  createRoutine,
  evaluateRoutineTrigger,
  listRoutines,
  updateRoutine,
} from '../src/routines.ts'
import { HostStore } from '../src/store.ts'
import { FakeNative } from './fake-native.ts'

const stores: HostStore[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
})

function open(): HostStore {
  const store = new HostStore(':memory:')
  stores.push(store)
  return store
}

function seed() {
  const store = open()
  const bot = createBot(store, { name: 'Owner' })
  const binding = insertBinding(store, { kind: 'bot_main', botId: bot.botId, dshSessionId: 'main', cwd: null })
  const routine = createRoutine(store, {
    requestId: 'rtn-1',
    ownerBotId: bot.botId,
    originBindingId: binding.bindingId,
    title: 'Morning digest',
    sourceKind: 'schedule',
    triggerSpec: { cron: '0 9 * * *' },
    policyScope: { kind: 'bot_private' },
    cooldownMs: 60_000,
    graceWindowMs: 5_000,
  })
  return { store, bot, binding, routine }
}

function dispatchCount(store: HostStore): number {
  return (store.db.prepare('SELECT COUNT(*) AS n FROM routine_occurrences').get() as { n: number }).n
}

describe('routines', () => {
  it('returns no_event without recording a dispatch', () => {
    const { store, routine } = seed()
    const result = evaluateRoutineTrigger(store, {
      routineId: routine.routineId,
      dedupeKey: 'occ-1',
      hasNewEvent: false,
      now: 10_000,
    })
    expect(result.status).toBe('no_event')
    expect(result.deliveryId).toBeNull()
    expect(dispatchCount(store)).toBe(0)
  })

  it('dedupes an already recorded occurrence and enforces cooldown', () => {
    const { store, routine } = seed()
    const first = evaluateRoutineTrigger(store, {
      routineId: routine.routineId,
      dedupeKey: 'occ-1',
      hasNewEvent: true,
      eventPayload: { cron: '0 9 * * *' },
      now: 10_000,
      occurrenceAt: 10_000,
    })
    expect(first.status).toBe('dispatched')
    expect(first.deliveryId).not.toBeNull()
    const again = evaluateRoutineTrigger(store, {
      routineId: routine.routineId,
      dedupeKey: 'occ-1',
      hasNewEvent: true,
      eventPayload: { cron: '0 9 * * *' },
      now: 10_500,
    })
    expect(again.status).toBe('deduped')
    expect(again.deliveryId).toBe(first.deliveryId)
    const cooling = evaluateRoutineTrigger(store, {
      routineId: routine.routineId,
      dedupeKey: 'occ-2',
      hasNewEvent: true,
      eventPayload: { cron: '0 9 * * *' },
      now: 10_500,
    })
    expect(cooling.status).toBe('cooldown')
    expect(dispatchCount(store)).toBe(1)
    const later = evaluateRoutineTrigger(store, {
      routineId: routine.routineId,
      dedupeKey: 'occ-2',
      hasNewEvent: true,
      eventPayload: { cron: '0 9 * * *' },
      now: 70_000,
    })
    expect(later.status).toBe('dispatched')
    expect(dispatchCount(store)).toBe(2)
  })

  it('marks a scheduled occurrence missed after the grace window and does not catch up', () => {
    const { store, routine } = seed()
    const missed = evaluateRoutineTrigger(store, {
      routineId: routine.routineId,
      dedupeKey: 'sleep-wake',
      hasNewEvent: true,
      eventPayload: { cron: '0 9 * * *' },
      now: 20_000,
      occurrenceAt: 10_000,
    })
    expect(missed.status).toBe('policy_denied')
    expect(missed.reason).toMatch(/grace window/)
    const row = store.db.prepare('SELECT status FROM routine_occurrences WHERE dedupe_key = ?').get('sleep-wake') as { status: string }
    expect(row.status).toBe('missed')
    const replay = evaluateRoutineTrigger(store, {
      routineId: routine.routineId,
      dedupeKey: 'sleep-wake',
      hasNewEvent: true,
      eventPayload: { cron: '0 9 * * *' },
      now: 80_000,
      occurrenceAt: 10_000,
    })
    expect(replay.status).toBe('deduped')
    expect(dispatchCount(store)).toBe(1)
  })

  it('denies triggers when emergency stop is active or the owner bot is archived', () => {
    const { store, bot, binding, routine } = seed()
    store.db.prepare('UPDATE workspace_settings SET global_emergency_stop = 1, version = version + 1 WHERE id = 1').run()
    const stopped = evaluateRoutineTrigger(store, {
      routineId: routine.routineId,
      dedupeKey: 'stop-1',
      hasNewEvent: true,
      now: 10_000,
    })
    expect(stopped.status).toBe('policy_denied')
    expect(stopped.reason).toMatch(/emergency stop/)
    expect(dispatchCount(store)).toBe(0)

    store.db.prepare('UPDATE workspace_settings SET global_emergency_stop = 0, version = version + 1 WHERE id = 1').run()
    const disabled = updateRoutine(store, routine.routineId, routine.version, false)
    expect(disabled.enabled).toBe(false)
    expect(evaluateRoutineTrigger(store, {
      routineId: routine.routineId, dedupeKey: 'off-1', hasNewEvent: true, now: 10_000,
    }).status).toBe('disabled')

    const other = createRoutine(store, {
      requestId: 'rtn-2',
      ownerBotId: bot.botId,
      originBindingId: binding.bindingId,
      title: 'Archive check',
      sourceKind: 'event',
      triggerSpec: { source: 'mail' },
      policyScope: {},
      cooldownMs: 0,
    })
    setBotLifecycle(store, bot.botId, 'archived')
    expect(evaluateRoutineTrigger(store, {
      routineId: other.routineId, dedupeKey: 'arch-1', hasNewEvent: true, now: 10_000,
    }).status).toBe('policy_denied')
    expect(listRoutines(store, { ownerBotId: bot.botId })).toHaveLength(2)
  })

  it('scopes dispatch dedupe per routine and requires a matching stored contract', () => {
    const { store, binding, routine } = seed()
    const other = createRoutine(store, {
      requestId: 'rtn-other',
      ownerBotId: binding.botId!,
      originBindingId: binding.bindingId,
      title: 'Other digest',
      sourceKind: 'schedule',
      triggerSpec: { cron: '0 10 * * *' },
      policyScope: { kind: 'bot_private' },
      cooldownMs: 0,
    })
    const first = evaluateRoutineTrigger(store, {
      routineId: routine.routineId, dedupeKey: 'shared', hasNewEvent: true, now: 10_000,
      eventPayload: { cron: '0 9 * * *' },
    })
    const second = evaluateRoutineTrigger(store, {
      routineId: other.routineId, dedupeKey: 'shared', hasNewEvent: true, now: 10_000,
      eventPayload: { cron: '0 10 * * *' },
    })
    expect(first.status).toBe('dispatched')
    expect(second.status).toBe('dispatched')
    expect(second.deliveryId).not.toBe(first.deliveryId)
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM outbox').get()).toMatchObject({ n: 2 })
    const mismatch = evaluateRoutineTrigger(store, {
      routineId: routine.routineId, dedupeKey: 'mismatch', hasNewEvent: true, now: 20_000,
      eventPayload: { cron: '0 10 * * *' },
    })
    expect(mismatch.status).toBe('policy_denied')
    expect(mismatch.reason).toMatch(/trigger spec/)
    expect(evaluateRoutineTrigger(store, {
      routineId: routine.routineId, dedupeKey: 'missing', hasNewEvent: true, now: 20_000,
    }).status).toBe('policy_denied')
    expect(evaluateRoutineTrigger(store, {
      routineId: routine.routineId, dedupeKey: 'partial', hasNewEvent: true, now: 20_000, eventPayload: {},
    }).status).toBe('policy_denied')
    expect(dispatchCount(store)).toBe(2)
  })

  it('rejects cross-bot routine origin bindings and scrubs routine deliveries on permanent delete', async () => {
    const { store, bot, routine } = seed()
    const other = createBot(store, { name: 'Other' })
    const otherBinding = insertBinding(store, { kind: 'bot_main', botId: other.botId, dshSessionId: 'other-main', cwd: null })
    expect(() => createRoutine(store, {
      requestId: 'rtn-cross-bot',
      ownerBotId: bot.botId,
      originBindingId: otherBinding.bindingId,
      title: 'Cross bot',
      sourceKind: 'schedule',
      triggerSpec: { cron: '0 9 * * *' },
      policyScope: { kind: 'bot_private' },
      cooldownMs: 0,
    })).toThrow(/ownerBotId/)

    const dispatched = evaluateRoutineTrigger(store, {
      routineId: routine.routineId, dedupeKey: 'del-1', hasNewEvent: true, now: 10_000,
      eventPayload: { cron: '0 9 * * *', secret: 'payload' },
    })
    expect(dispatched.status).toBe('dispatched')
    const native = new FakeNative()
    native.ensureSession('main')
    await permanentlyDeleteBot(store, native, bot.botId, null)
    const remaining = store.db.prepare(
      'SELECT COUNT(*) AS n FROM outbox WHERE request_id LIKE ?',
    ).get(`routine:${routine.routineId}:%`) as { n: number }
    expect(remaining.n).toBe(0)
  })
})
