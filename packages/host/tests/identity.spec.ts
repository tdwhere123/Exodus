import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HostError } from '../src/errors.ts'
import {
  batchCreateBots,
  createBot,
  getBot,
  listBots,
  readSettings,
  retryBatchCreateFailures,
  setBotLifecycle,
  setPrimaryBot,
  updateBotDefaults,
  updateBotProfile,
  type ModelCatalogEntry,
} from '../src/identity.ts'
import { HostStore } from '../src/store.ts'

const dirs: string[] = []
const catalog: ModelCatalogEntry[] = [
  { providerId: 'exodus-fake', modelId: 'fake-model', efforts: ['low', 'high'], defaultEffort: 'low' },
  { providerId: 'exodus-fake', modelId: 'fake-model-alt', efforts: ['low', 'high'], defaultEffort: 'low' },
]

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function store() {
  const dir = mkdtempSync(join(tmpdir(), 'exodus-id-'))
  dirs.push(dir)
  return new HostStore(join(dir, 'exodus.sqlite'))
}

describe('bot identity', () => {
  it('creates an unready draft and becomes ready after a catalogued model is configured', () => {
    const db = store()
    const draft = createBot(db, { name: 'Alpha' })
    expect(draft.readinessState).toBe('model_unavailable')
    expect(draft.lifecycleState).toBe('active')
    expect(draft.avatarSpec).toEqual({ kind: 'hue', hueIndex: 0 })
    expect(readSettings(db).primaryBotId).toBe(draft.botId)
    const ready = updateBotDefaults(db, draft.botId, {
      expectedVersion: draft.version,
      defaultProviderId: 'exodus-fake',
      defaultModelId: 'fake-model',
      defaultEffort: 'medium',
      catalog,
    })
    expect(ready.readinessState).toBe('ready')
    expect(ready.defaultEffort).toBe('low')
    db.close()
  })

  it('switches the primary pointer without moving bot rows', () => {
    const db = store()
    const first = createBot(db, { name: 'One', catalog })
    const second = createBot(db, { name: 'Two', catalog })
    expect(first.avatarSpec).toEqual({ kind: 'hue', hueIndex: 0 })
    expect(second.avatarSpec).toEqual({ kind: 'hue', hueIndex: 5 })
    const before = listBots(db)
    setPrimaryBot(db, second.botId, null)
    expect(readSettings(db).primaryBotId).toBe(second.botId)
    expect(listBots(db)).toEqual(before.map(bot => bot.botId === second.botId || bot.botId === first.botId
      ? listBots(db).find(row => row.botId === bot.botId)
      : bot))
    expect(listBots(db).map(bot => bot.botId).sort()).toEqual([first.botId, second.botId].sort())
    db.close()
  })

  it('retries a partial batch create without duplicating successes', () => {
    const db = store()
    const items = [
      { itemId: 'a', name: 'A' },
      { itemId: 'b', name: 'B' },
      { itemId: 'c', name: 'C' },
    ]
    let failB = true
    const first = batchCreateBots(db, 'batch-1', items, catalog, {
      beforeItem: item => {
        if (failB && item.itemId === 'b') throw new Error('simulated_item_failure')
      },
    })
    expect(first.bots).toHaveLength(2)
    expect(first.failures).toEqual([{ itemId: 'b', reason: 'simulated_item_failure' }])
    failB = false
    const retry = retryBatchCreateFailures(db, 'batch-1', items, catalog)
    expect(retry.bots).toHaveLength(3)
    expect(retry.failures).toEqual([])
    expect(listBots(db)).toHaveLength(3)
    expect(() => batchCreateBots(db, 'batch-1', [{ itemId: 'a', name: 'Other' }], catalog)).toThrow(HostError)
    db.close()
  })

  it('rejects a stale expectedVersion on default updates', () => {
    const db = store()
    const bot = createBot(db, { name: 'V', catalog })
    expect(() => updateBotDefaults(db, bot.botId, {
      expectedVersion: bot.version + 1,
      defaultModelId: 'fake-model-alt',
      catalog,
    })).toThrow(/version/)
    db.close()
  })

  it('persists a custom orb hue and updates a photo crop under CAS', () => {
    const db = store()
    const created = createBot(db, { name: 'Ada', avatarSpec: { kind: 'orb', hue: '#4A9DF0' } })
    expect(created.avatarSpec).toEqual({ kind: 'orb', hue: '#4A9DF0' })
    expect(getBot(db, created.botId).avatarSpec).toEqual({ kind: 'orb', hue: '#4A9DF0' })
    const updated = updateBotProfile(db, {
      botId: created.botId,
      expectedVersion: created.version,
      name: 'Ada Prime',
      avatarSpec: { kind: 'photo', resourceRef: 'photo-1', crop: { x: 0.1, y: 0.2, scale: 1.5 } },
      skillFilterPolicy: null,
    })
    expect(updated.name).toBe('Ada Prime')
    expect(updated.avatarSpec).toEqual({
      kind: 'photo', resourceRef: 'photo-1', crop: { x: 0.1, y: 0.2, scale: 1.5 },
    })
    expect(updated.version).toBe(created.version + 1)
    expect(() => updateBotProfile(db, {
      botId: created.botId,
      expectedVersion: created.version,
      name: 'Stale',
    })).toThrow(/version/)
    db.close()
  })

  it('refuses profile updates on a permanently deleted bot', () => {
    const db = store()
    const bot = createBot(db, { name: 'Gone' })
    const tombstone = setBotLifecycle(db, bot.botId, 'deleted_tombstone')
    expect(() => updateBotProfile(db, {
      botId: bot.botId,
      expectedVersion: tombstone.version,
      name: 'Still here',
    })).toThrow(/deleted/)
    db.close()
  })
})
